/**
 * AI Usage Billing — REAL financial invariants against PostgreSQL.
 *
 * Money correctness lives in SQL (advisory locks, ON CONFLICT identity,
 * append-only triggers, lot allocation ordering). Mocking it in TypeScript
 * would prove nothing, so this suite applies the actual billing migration to a
 * live database and exercises the invariants end-to-end:
 *
 *   - duplicate beginAiRun (same key + same hash → resume; different hash → conflict)
 *   - duplicate identical usage ingestion → NOOP; conflicting → CONFLICT + UNRESOLVED
 *   - duplicate settlement → replayed, charged once
 *   - concurrent reservations never over-reserve a lot
 *   - top-up, insufficient balance, no negative balance
 *   - a settlement or a release gives back its own reservation only, and the
 *     ledger adds up to the balance, credit that expired under a hold included;
 *     an expiry waits for the settlement of its workspace
 *   - multi-lot ordering, expiration, refund routing and REFUND_COMPENSATION
 *   - duplicate commands/grants are idempotent; a manual credit is a positive
 *     amount or an error, and the audit log tells what the ledger holds
 *   - rate card / FX / sell policy immutability (append-only)
 *   - ledger + usage events append-only
 *   - ACL: anon/authenticated cannot execute financial functions
 *   - wallet reconciliation and stale reservation release
 *   - the recovery pass, through the in-process engine, settles a run whose
 *     usage costs arrive in exponent notation once, and never charges twice
 *   - the server's run boundary (beginAiRun / settleAiRun) under ENFORCED: a
 *     finished run, or one with nothing reserved, never pays for more work
 *   - a settlement that replays leaves the run SETTLED, and recovery reads the
 *     longest waiting runs first, charges recorded usage whatever the run's
 *     status says, and gives held credit back before it closes a row
 *
 * CI-MANDATORY: the ai-billing-db job sets REQUIRE_BILLING_DB=1, and in that
 * mode a missing TEST_DATABASE_URL FAILS the job instead of skipping — money
 * invariants must never pass by absence. Locally (no REQUIRE_BILLING_DB) the
 * suite still skips without a database.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { normalizeUsage } from '../../../server/services/ai-billing/normalize';

const DSN = process.env.TEST_DATABASE_URL;
const REQUIRED = process.env.REQUIRE_BILLING_DB === '1';

if (REQUIRED && !DSN) {
  // Hard gate: a merge/deploy must not proceed on skipped financial tests.
  throw new Error(
    'REQUIRE_BILLING_DB=1 but TEST_DATABASE_URL is not set — the AI Billing database test environment is mandatory in CI.',
  );
}

const suite = DSN ? describe : describe.skip;

const BILLING_MIGRATIONS = [
  'supabase/migrations/20260901094824_28a01e28-0db2-446d-9ca2-424187cd82dc.sql',
  'supabase/migrations/20260901103902_7a77e604-f85d-42c2-b0d9-94e51cff0dfb.sql',
  'supabase/migrations/20260901105630_5ba30ba4-19b7-4cc7-85fc-9aeb4a6bedc6.sql',
  'database/migrations/381c_ai_adjust_balance_positive.sql',
  'database/migrations/415b_ai_reservation_released_once.sql',
];

let client: import('pg').Client;
const WS = '11111111-1111-1111-1111-111111111111';

const q = async (sql: string, params?: unknown[]) => (await client.query(sql, params)).rows;
const one = async (sql: string, params?: unknown[]) => (await q(sql, params))[0];
const num = (v: unknown) => Number(v);

/** Fresh workspace id per test so lots/wallets never leak between cases. */
function wsId(): string {
  const h = () => Math.floor(Math.random() * 0xffff).toString(16).padStart(4, '0');
  return `${h()}${h()}-${h()}-4${h().slice(1)}-8${h().slice(1)}-${h()}${h()}${h()}`;
}

async function beginRun(ws: string, key: string, hash: string, extra: Partial<Record<string, unknown>> = {}) {
  return one(
    `SELECT * FROM public.ai_begin_run($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12)`,
    [
      ws, key, hash,
      extra.entryPoint ?? 'test',
      extra.channel ?? null,
      extra.conversationId ?? null,
      extra.mode ?? 'METER_ONLY',
      null, extra.sellMultiplier ?? 1.5,
      null, extra.fxRate ?? 600000,
      extra.overage ?? 'CAP_AND_ABSORB',
    ],
  );
}

async function openStep(runId: string, seq = 1, kind = 'COMPLETION', attempt = 1) {
  const r = await one(`SELECT public.ai_open_step($1,$2,$3,$4,$5,$6) AS id`, [
    runId, kind, seq, attempt, 'openai', 'gpt-test',
  ]);
  return r.id as string;
}

async function ingest(stepId: string, key: string, payload: Record<string, unknown>) {
  const r = await one(`SELECT public.ai_ingest_usage_event($1,$2,$3,$4::jsonb) AS result`, [
    stepId, 'COMPLETION_TOKENS', key, JSON.stringify(payload),
  ]);
  return r.result as string;
}

suite('AI billing financial invariants (PostgreSQL)', () => {
  beforeAll(async () => {
    const { Client } = await import('pg');
    client = new Client({ connectionString: DSN });
    await client.connect();
    await client.query('CREATE EXTENSION IF NOT EXISTS pgcrypto');
    await client.query(`
      DO $$ BEGIN
        CREATE ROLE anon NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
    await client.query(`
      DO $$ BEGIN
        CREATE ROLE authenticated NOLOGIN; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
    await client.query(`
      DO $$ BEGIN
        CREATE ROLE service_role NOLOGIN BYPASSRLS; EXCEPTION WHEN duplicate_object THEN NULL; END $$;`);
    for (const file of BILLING_MIGRATIONS) {
      await client.query(readFileSync(resolve(process.cwd(), file), 'utf8'));
    }
  }, 120_000);

  afterAll(async () => {
    await client?.end();
  });

  // ── Run identity / idempotency ──────────────────────────────────────────

  it('resumes the SAME run for the same idempotency key + same canonical hash', async () => {
    const ws = wsId();
    const a = await beginRun(ws, `k:${ws}`, 'hash-A');
    const b = await beginRun(ws, `k:${ws}`, 'hash-A');
    expect(b.id).toBe(a.id);
    const { rows } = await client.query(`SELECT count(*)::int c FROM public.ai_runs WHERE workspace_id=$1`, [ws]);
    expect(rows[0].c).toBe(1);
  });

  it('raises idempotency_conflict (never silently reuses) for same key + different hash', async () => {
    const ws = wsId();
    await beginRun(ws, `k:${ws}`, 'hash-A');
    await expect(beginRun(ws, `k:${ws}`, 'hash-B')).rejects.toThrow(/idempotency_conflict/);
    // The run is NOT mutated by the rejected attempt.
    const run = await one(`SELECT operation_request_hash FROM public.ai_runs WHERE workspace_id=$1`, [ws]);
    expect(run.operation_request_hash).toBe('hash-A');
    // The durable audit record is written by the server layer (the SQL insert
    // is rolled back together with the RAISE), see runContext.beginAiRun.
  });

  // ── Usage ingestion immutability ────────────────────────────────────────

  const usage = (overrides: Record<string, unknown> = {}) => ({
    provider: 'openai',
    actual_model: 'gpt-test',
    quantity: 1000,
    unit: 'TOKEN',
    provider_cost_amount: '0.002',
    provider_cost_currency: 'USD',
    provider_cost_usd: '0.002',
    internal_cost_irr: '1200',
    ...overrides,
  });

  it('ingests once, treats an identical replay as NOOP and never mutates the stored event', async () => {
    const ws = wsId();
    const run = await beginRun(ws, `k:${ws}`, 'h');
    const step = await openStep(run.id);
    expect(await ingest(step, 'u1', usage())).toBe('INSERTED');
    expect(await ingest(step, 'u1', usage())).toBe('NOOP');
    const events = await q(`SELECT * FROM public.ai_usage_events WHERE step_id=$1`, [step]);
    expect(events.length).toBe(1);
    expect(num(events[0].internal_cost_irr)).toBe(1200);
  });

  it('flags a conflicting replay of the same key as CONFLICT and marks the run UNRESOLVED', async () => {
    const ws = wsId();
    const run = await beginRun(ws, `k:${ws}`, 'h');
    const step = await openStep(run.id);
    await ingest(step, 'u1', usage());
    expect(await ingest(step, 'u1', usage({ internal_cost_irr: '9999' }))).toBe('CONFLICT');
    const events = await q(`SELECT * FROM public.ai_usage_events WHERE step_id=$1`, [step]);
    expect(events.length).toBe(1);
    expect(num(events[0].internal_cost_irr)).toBe(1200); // historical value untouched
    const conflicts = await q(`SELECT * FROM public.ai_usage_event_conflicts WHERE step_id=$1`, [step]);
    expect(conflicts.length).toBe(1);
    const after = await one(`SELECT billing_quality, unresolved_reason FROM public.ai_runs WHERE id=$1`, [run.id]);
    expect(after.billing_quality).toBe('UNRESOLVED');
    expect(after.unresolved_reason).toBe('INGESTION_CONFLICT');
  });

  it('records multi-provider / multi-currency usage under one run without collapsing events', async () => {
    const ws = wsId();
    const run = await beginRun(ws, `k:${ws}`, 'h');
    const s1 = await openStep(run.id, 1, 'EMBEDDING');
    const s2 = await openStep(run.id, 2, 'COMPLETION');
    await ingest(s1, 'e1', usage({ provider: 'openai', provider_cost_currency: 'USD', internal_cost_irr: '300' }));
    await ingest(s2, 'c1', usage({ provider: 'anthropic', provider_cost_currency: 'EUR', internal_cost_irr: '700' }));
    const total = await one(
      `SELECT SUM(internal_cost_irr) t FROM public.ai_usage_events WHERE run_id=$1`, [run.id]);
    expect(num(total.t)).toBe(1000);
  });

  it('keeps EVERY component of one multi-step business operation under the SAME run', async () => {
    const ws = wsId();
    const run = await beginRun(ws, `k:${ws}`, 'h', { entryPoint: 'agent_turn' });
    // retrieval embedding → main completion → retry of that completion →
    // fallback provider completion → tool call. One business operation.
    const steps = [
      await openStep(run.id, 1, 'EMBEDDING', 1),
      await openStep(run.id, 2, 'COMPLETION', 1),
      await openStep(run.id, 2, 'COMPLETION', 2), // retry, same logical step
      await openStep(run.id, 3, 'COMPLETION', 1), // fallback provider
      await openStep(run.id, 4, 'TOOL', 1),
    ];
    expect(new Set(steps).size).toBe(5);
    for (const [i, step] of steps.entries()) {
      await ingest(step, `u${i}`, usage({ internal_cost_irr: '100' }));
    }
    const agg = await one(
      `SELECT count(*)::int c, SUM(internal_cost_irr) t FROM public.ai_usage_events WHERE run_id=$1`, [run.id]);
    expect(agg.c).toBe(5);
    expect(num(agg.t)).toBe(500);
    // No usage escaped into another run for this workspace.
    const orphan = await one(
      `SELECT count(*)::int c FROM public.ai_usage_events WHERE workspace_id=$1 AND run_id <> $2`, [ws, run.id]);
    expect(orphan.c).toBe(0);
  });

  it('a failed failover attempt is a FAILED step with no events; only the answer is costed', async () => {
    const ws = wsId();
    const run = await beginRun(ws, `k:${ws}`, 'h', { entryPoint: 'agent_turn' });
    // Logical completion = step 1; attempt 1 (retired model) failed, attempt 2
    // (another provider) answered — runContext.recordFailedAttempt / recordStepUsage.
    const failed = await one(`SELECT public.ai_open_step($1,'COMPLETION',1,1,'openai','gone-model') AS id`, [run.id]);
    await client.query(`UPDATE public.ai_run_steps SET state='FAILED' WHERE id=$1`, [failed.id]);
    const answered = await one(`SELECT public.ai_open_step($1,'COMPLETION',1,2,'anthropic','claude-x') AS id`, [run.id]);
    expect(answered.id).not.toBe(failed.id);
    // Re-opening the failed attempt is idempotent (same step, still FAILED).
    const again = await one(`SELECT public.ai_open_step($1,'COMPLETION',1,1,'openai','gone-model') AS id`, [run.id]);
    expect(again.id).toBe(failed.id);
    await ingest(answered.id, 'COMPLETION:2:OUTPUT_TOKENS:100', usage({ provider: 'anthropic', internal_cost_irr: '700' }));
    const perStep = await client.query(
      `SELECT s.attempt_no, s.state, count(e.id)::int c, COALESCE(SUM(e.internal_cost_irr),0) t
         FROM public.ai_run_steps s LEFT JOIN public.ai_usage_events e ON e.step_id = s.id
        WHERE s.run_id=$1 GROUP BY s.attempt_no, s.state ORDER BY s.attempt_no`,
      [run.id],
    );
    expect(perStep.rows.map((r) => [r.attempt_no, r.state, r.c, num(r.t)])).toEqual([
      [1, 'FAILED', 0, 0],
      [2, 'PENDING', 1, 700],
    ]);
  });

  it('rejects UPDATE/DELETE on usage events (append-only)', async () => {
    const ws = wsId();
    const run = await beginRun(ws, `k:${ws}`, 'h');
    const step = await openStep(run.id);
    await ingest(step, 'u1', usage());
    await expect(client.query(`UPDATE public.ai_usage_events SET quantity = 1 WHERE step_id=$1`, [step]))
      .rejects.toThrow();
    await expect(client.query(`DELETE FROM public.ai_usage_events WHERE step_id=$1`, [step])).rejects.toThrow();
  });

  // ── Balance, reservations, concurrency ──────────────────────────────────

  it('grants and purchases idempotently by command key', async () => {
    const ws = wsId();
    const l1 = await one(`SELECT public.ai_grant_allowance($1,$2,$3,$4,$5,$6) id`,
      [ws, 100000, '2026-01', 'plan', new Date(Date.now() + 86400000), `grant:${ws}`]);
    const l2 = await one(`SELECT public.ai_grant_allowance($1,$2,$3,$4,$5,$6) id`,
      [ws, 100000, '2026-01', 'plan', new Date(Date.now() + 86400000), `grant:${ws}`]);
    expect(l2.id).toBe(l1.id);
    const p1 = await one(`SELECT public.ai_purchase_credit($1,$2,$3,$4) id`, [ws, 50000, `buy:${ws}`, 'topup']);
    const p2 = await one(`SELECT public.ai_purchase_credit($1,$2,$3,$4) id`, [ws, 50000, `buy:${ws}`, 'topup']);
    expect(p2.id).toBe(p1.id);
    const bal = await one(`SELECT public.ai_available_balance($1) b`, [ws]);
    expect(num(bal.b)).toBe(150000);
  });

  it('a manual credit is a positive amount, else an error and nothing is written', async () => {
    const ws = wsId();
    const adjust = (amount: unknown, key: string) => one(`SELECT public.ai_adjust_balance($1,$2,$3,$4,$5) id`, [ws, amount, 'correction', `${key}:${ws}`, null]);
    for (const amount of [-400, 0, null, '0.0000001', 'NaN']) {
      await expect(adjust(amount, `bad-${amount}`), String(amount)).rejects.toThrow(/invalid_amount/);
    }
    const trace = () => one(
      `SELECT (SELECT count(*)::int FROM public.workspace_ai_balance_lots WHERE workspace_id = $1) AS lots,
              (SELECT array_agg(amount::float8) FROM public.workspace_ai_ledger WHERE workspace_id = $1) AS ledger,
              (SELECT array_agg((details->>'amount')::float8) FROM public.ai_billing_audit_log WHERE workspace_id = $1 AND action = 'adjust_balance') AS audit,
              public.ai_available_balance($1)::float8 AS balance`, [ws]);
    expect(await trace()).toEqual({ lots: 0, ledger: null, audit: null, balance: 0 });

    const first = await adjust(1000.5, 'good');
    expect((await adjust(1000.5, 'good')).id).toBe(first.id);
    expect(await trace()).toEqual({ lots: 1, ledger: [1000.5], audit: [1000.5], balance: 1000.5 });
  });

  it('never over-reserves under concurrent reservations and never goes negative', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 1000, `buy:${ws}`, 'x']);
    const r1 = await beginRun(ws, `k1:${ws}`, 'h');
    const r2 = await beginRun(ws, `k2:${ws}`, 'h');

    const { Client } = await import('pg');
    const other = new Client({ connectionString: DSN });
    await other.connect();
    const [a, b] = await Promise.all([
      client.query(`SELECT public.ai_reserve($1,$2,$3,$4) r`, [ws, r1.id, 800, `res1:${ws}`]),
      other.query(`SELECT public.ai_reserve($1,$2,$3,$4) r`, [ws, r2.id, 800, `res2:${ws}`]),
    ]);
    await other.end();
    const reserved = num(a.rows[0].r.reserved) + num(b.rows[0].r.reserved);
    expect(reserved).toBe(1000); // exactly the funded amount, never 1600
    const bal = await one(`SELECT public.ai_available_balance($1) b`, [ws]);
    expect(num(bal.b)).toBe(0);
    const lot = await one(`SELECT remaining_amount, reserved_amount FROM public.workspace_ai_balance_lots WHERE workspace_id=$1`, [ws]);
    expect(num(lot.reserved_amount)).toBeLessThanOrEqual(num(lot.remaining_amount));
  });

  it('reports a shortfall instead of reserving unfunded amounts, and tops up when credit arrives', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 100, `buy:${ws}`, 'x']);
    const run = await beginRun(ws, `k:${ws}`, 'h');
    const res = await one(`SELECT public.ai_reserve($1,$2,$3,$4) r`, [ws, run.id, 500, `res:${ws}`]);
    expect(num(res.r.reserved)).toBe(100);
    expect(num(res.r.shortfall)).toBe(400);
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 400, `buy2:${ws}`, 'x']);
    const added = await one(`SELECT public.ai_topup_reservation($1,$2) a`, [run.id, 400]);
    expect(num(added.a)).toBe(400);
  });

  it('replays an identical reservation command instead of double-reserving', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 1000, `buy:${ws}`, 'x']);
    const run = await beginRun(ws, `k:${ws}`, 'h');
    const a = await one(`SELECT public.ai_reserve($1,$2,$3,$4) r`, [ws, run.id, 500, `res:${ws}`]);
    const b = await one(`SELECT public.ai_reserve($1,$2,$3,$4) r`, [ws, run.id, 500, `res:${ws}`]);
    expect(b.r.reservation_id).toBe(a.r.reservation_id);
    expect(b.r.replayed).toBe(true);
    expect(num((await one(`SELECT public.ai_available_balance($1) b`, [ws])).b)).toBe(500);
  });

  it('releases a stale reservation so a crashed run can never lock the balance forever', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 1000, `buy:${ws}`, 'x']);
    const run = await beginRun(ws, `k:${ws}`, 'h');
    const res = await one(`SELECT public.ai_reserve($1,$2,$3,$4) r`, [ws, run.id, 1000, `res:${ws}`]);
    await q(`UPDATE public.workspace_ai_reservations SET expires_at = now() - interval '1 hour' WHERE id=$1`,
      [res.r.reservation_id]);
    await q(`SELECT public.ai_release_reservation($1)`, [res.r.reservation_id]);
    expect(num((await one(`SELECT public.ai_available_balance($1) b`, [ws])).b)).toBe(1000);
    const state = await one(`SELECT state FROM public.workspace_ai_reservations WHERE id=$1`, [res.r.reservation_id]);
    expect(state.state).toBe('RELEASED');
  });

  // ── Settlement ──────────────────────────────────────────────────────────

  it('settles once and replays a duplicate settlement without charging twice', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 5000, `buy:${ws}`, 'x']);
    const run = await beginRun(ws, `k:${ws}`, 'h', { mode: 'ENFORCED' });
    await q(`SELECT public.ai_reserve($1,$2,$3,$4)`, [ws, run.id, 2000, `res:${ws}`]);
    const a = await one(`SELECT public.ai_settle_run($1,$2,$3,$4,$5,$6) s`,
      [run.id, `settle:${ws}`, 0.002, 1200, 1800, '2026-01']);
    const b = await one(`SELECT public.ai_settle_run($1,$2,$3,$4,$5,$6) s`,
      [run.id, `settle:${ws}`, 0.002, 1200, 1800, '2026-01']);
    expect(b.s.replayed).toBe(true);
    expect(num((await one(`SELECT count(*)::int c FROM public.ai_run_settlements WHERE run_id=$1`, [run.id])).c)).toBe(1);
    expect(num((await one(`SELECT public.ai_available_balance($1) b`, [ws])).b)).toBe(3200);
    expect(a.s).toBeTruthy();
  });

  it('caps the charge at the funded balance (CAP_AND_ABSORB) and never drives the wallet negative', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 500, `buy:${ws}`, 'x']);
    const run = await beginRun(ws, `k:${ws}`, 'h', { mode: 'ENFORCED', overage: 'CAP_AND_ABSORB' });
    await q(`SELECT public.ai_reserve($1,$2,$3,$4)`, [ws, run.id, 500, `res:${ws}`]);
    await q(`SELECT public.ai_settle_run($1,$2,$3,$4,$5,$6)`, [run.id, `settle:${ws}`, 0.01, 5000, 5000, '2026-01']);
    const bal = num((await one(`SELECT public.ai_available_balance($1) b`, [ws])).b);
    expect(bal).toBeGreaterThanOrEqual(0);
    const s = await one(
      `SELECT customer_charge_irr, platform_absorbed_amount FROM public.ai_run_settlements WHERE run_id=$1`, [run.id]);
    expect(num(s.customer_charge_irr) + num(s.platform_absorbed_amount)).toBe(5000);
    expect(num(s.customer_charge_irr)).toBeLessThanOrEqual(500);
  });

  /** The first lot, what its reservations hold and what the ledger adds up to. */
  const lotOf = async (ws: string) => one(
    `SELECT l.remaining_amount::float8 AS remaining, l.reserved_amount::float8 AS reserved, l.state,
            (SELECT COALESCE(SUM(ra.amount), 0)::float8 FROM public.workspace_ai_reservation_allocations ra WHERE ra.lot_id = l.id) AS held,
            (SELECT COALESCE(SUM(e.amount), 0)::float8 FROM public.workspace_ai_ledger e WHERE e.workspace_id = l.workspace_id) AS ledger,
            (SELECT COALESCE(SUM(CASE WHEN e.amount < 0 THEN -la.amount ELSE la.amount END), 0)::float8
               FROM public.workspace_ai_ledger_allocations la JOIN public.workspace_ai_ledger e ON e.id = la.ledger_entry_id
              WHERE la.lot_id = l.id) AS allocated,
            (SELECT reserved_amount::float8 FROM public.workspace_ai_wallets w WHERE w.workspace_id = l.workspace_id) AS wallet_reserved
       FROM public.workspace_ai_balance_lots l WHERE l.workspace_id = $1 ORDER BY l.created_at LIMIT 1`, [ws]);
  const reserveRun = async (ws: string, name: string, amount: number) => {
    const run = await beginRun(ws, `${name}:${ws}`, 'h', { mode: 'ENFORCED' });
    const { r } = await one(`SELECT public.ai_reserve($1,$2,$3,$4) r`, [ws, run.id, amount, `res-${name}:${ws}`]);
    return { id: run.id as string, reservation: r.reservation_id as string, reserved: num(r.reserved) };
  };
  const settle = async (runId: string, charge: number) =>
    (await one(`SELECT public.ai_settle_run($1,$2,$3,$4,$5,$6) s`, [runId, `settle:${runId}`, 0.001, charge, charge, '2026-01'])).s;

  it('a settlement gives back its own reservation only: what other runs hold of the lot stays held', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 1000, `buy:${ws}`, 'x']);
    const a = await reserveRun(ws, 'a', 400);
    const b = await reserveRun(ws, 'b', 500);
    // A used 300 of its 400: 100 of it is free again, and B still holds 500.
    expect(await settle(a.id, 300)).toMatchObject({ charged: 300, absorbed: 0, available_after: 200 });
    expect(await lotOf(ws)).toMatchObject({ remaining: 700, reserved: 500, held: 500, wallet_reserved: 500, ledger: 700 });

    // A third run can hold the free part only, so each of them is paid.
    const c = await reserveRun(ws, 'c', 500);
    expect(c.reserved).toBe(200);
    expect(await settle(b.id, 500)).toMatchObject({ charged: 500, absorbed: 0 });
    expect(await settle(c.id, 200)).toMatchObject({ charged: 200, absorbed: 0, available_after: 0 });
    expect(await lotOf(ws)).toMatchObject({ remaining: 0, reserved: 0, held: 0, state: 'DEPLETED', ledger: 0 });
  });

  it('a settlement that needed a top-up leaves the other holds of both lots alone', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 1000, `buy:${ws}`, 'x']);
    const a = await reserveRun(ws, 'a', 300);
    const b = await reserveRun(ws, 'b', 600);
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 1000, `buy2:${ws}`, 'x']);
    // 300 held, 100 more of the first lot, 200 of the second.
    expect(await settle(a.id, 600)).toMatchObject({ charged: 600, absorbed: 0, available_after: 800 });
    expect(await lotOf(ws)).toMatchObject({ remaining: 600, reserved: 600, held: 600 });
    await q(`SELECT public.ai_release_reservation($1)`, [b.reservation]);
    expect(await lotOf(ws)).toMatchObject({ remaining: 600, reserved: 0, held: 0, ledger: 1400 });
    expect(num((await one(`SELECT public.ai_available_balance($1) b`, [ws])).b)).toBe(1400);
  });

  it('credit that expires with its last reservation is in the ledger', async () => {
    for (const used of [null, 50, 400]) {
      const ws = wsId();
      await q(`SELECT public.ai_grant_allowance($1,$2,$3,$4,$5,$6)`,
        [ws, 1000, '2026-01', 'plan', new Date(Date.now() + 3600_000), `grant:${ws}`]);
      const a = await reserveRun(ws, 'a', 400);
      const b = await reserveRun(ws, 'b', 100);
      await q(`UPDATE public.workspace_ai_balance_lots SET expires_at = now() - interval '1 minute' WHERE workspace_id=$1`, [ws]);
      await q(`SELECT public.ai_expire_lots()`);
      expect(await lotOf(ws)).toMatchObject({ remaining: 500, reserved: 500, state: 'EXPIRING', ledger: 500 });

      if (used === null) await q(`SELECT public.ai_release_reservation($1)`, [a.reservation]);
      else expect(await settle(a.id, used)).toMatchObject({ charged: used, absorbed: 0 });
      // B still holds its part of the lot.
      expect(await lotOf(ws)).toMatchObject({ remaining: 500 - (used ?? 0), reserved: 100, state: 'EXPIRING' });
      await q(`SELECT public.ai_release_reservation($1)`, [b.reservation]);
      await q(`SELECT public.ai_release_reservation($1)`, [b.reservation]);
      expect(await lotOf(ws)).toMatchObject({ remaining: 0, reserved: 0, held: 0, state: 'EXPIRED', ledger: 0, allocated: 0 });
      const last = await one(
        `SELECT entry_type, amount::float8 AS amount, billing_cycle_id, reason FROM public.workspace_ai_ledger
          WHERE workspace_id = $1 ORDER BY created_at DESC LIMIT 1`, [ws]);
      expect(last).toEqual({ entry_type: 'EXPIRATION', amount: -(500 - (used ?? 0)), billing_cycle_id: '2026-01', reason: 'lot_expired' });
    }
  });

  it('credit that expires during a settlement of its workspace waits for it', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_grant_allowance($1,$2,$3,$4,$5,$6)`,
      [ws, 1000, '2026-01', 'plan', new Date(Date.now() + 3600_000), `grant:${ws}`]);
    const a = await reserveRun(ws, 'a', 400);
    await q(`UPDATE public.workspace_ai_balance_lots SET expires_at = now() - interval '1 minute' WHERE workspace_id=$1`, [ws]);

    const { Client } = await import('pg');
    const other = new Client({ connectionString: DSN });
    await other.connect();
    try {
      const { pid } = (await other.query(`SELECT pg_backend_pid() AS pid`)).rows[0];
      await q('BEGIN');
      await q(`SELECT public.ai_wallet_lock($1)`, [ws]); // what a settlement takes first
      const expiry = other.query(`SELECT public.ai_expire_lots()`).catch((err: Error) => err);
      await vi.waitFor(async () => expect(await q(`SELECT 1 FROM pg_locks WHERE pid = $1 AND NOT granted`, [pid])).not.toEqual([]));
      expect(await settle(a.id, 300)).toMatchObject({ charged: 300, absorbed: 0 });
      await q('COMMIT');
      expect(await expiry).not.toBeInstanceOf(Error);
    } finally {
      await q('ROLLBACK');
      await other.end();
    }
    expect(await lotOf(ws)).toMatchObject({ remaining: 0, reserved: 0, held: 0, state: 'EXPIRED', ledger: 0, allocated: 0 });
    expect(num((await one(`SELECT available_amount FROM public.workspace_ai_wallets WHERE workspace_id = $1`, [ws])).available_amount)).toBe(0);
  });

  // ── Refunds & expiration ────────────────────────────────────────────────

  it('refunds purchased consumption back to purchased balance, idempotently', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 5000, `buy:${ws}`, 'x']);
    const run = await beginRun(ws, `k:${ws}`, 'h', { mode: 'ENFORCED' });
    await q(`SELECT public.ai_reserve($1,$2,$3,$4)`, [ws, run.id, 2000, `res:${ws}`]);
    await q(`SELECT public.ai_settle_run($1,$2,$3,$4,$5,$6)`, [run.id, `settle:${ws}`, 0.002, 1200, 1800, '2026-01']);
    const r1 = await one(`SELECT public.ai_refund_run($1,$2,$3,$4,$5) r`, [run.id, 1800, 'test', `ref:${ws}`, null]);
    const r2 = await one(`SELECT public.ai_refund_run($1,$2,$3,$4,$5) r`, [run.id, 1800, 'test', `ref:${ws}`, null]);
    expect(r2.r.replayed).toBe(true);
    expect(r2.r.ledger_entry_id).toBe(r1.r.ledger_entry_id);
    expect(num((await one(`SELECT public.ai_available_balance($1) b`, [ws])).b)).toBe(5000);
    await expect(client.query(`SELECT public.ai_refund_run($1,$2,$3,$4,$5)`, [run.id, 1, 'again', `ref2:${ws}`, null]))
      .rejects.toThrow(/refund_cap_exceeded/);
  });

  it('routes a refund of expired plan allowance to a cycle-bound compensation lot, not to permanent credit', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_grant_allowance($1,$2,$3,$4,$5,$6)`,
      [ws, 3000, '2026-01', 'plan', new Date(Date.now() + 3600_000), `grant:${ws}`]);
    const run = await beginRun(ws, `k:${ws}`, 'h', { mode: 'ENFORCED' });
    await q(`SELECT public.ai_reserve($1,$2,$3,$4)`, [ws, run.id, 2000, `res:${ws}`]);
    await q(`SELECT public.ai_settle_run($1,$2,$3,$4,$5,$6)`, [run.id, `settle:${ws}`, 0.002, 1000, 2000, '2026-01']);
    // The plan lot expires before the refund arrives.
    await q(`UPDATE public.workspace_ai_balance_lots SET expires_at = now() - interval '1 minute'
             WHERE workspace_id=$1 AND source_type='PLAN_ALLOWANCE'`, [ws]);
    await q(`SELECT public.ai_expire_lots()`);
    await q(`SELECT public.ai_refund_run($1,$2,$3,$4,$5)`, [run.id, 2000, 'expired-refund', `ref:${ws}`, null]);
    const lots = await q(`SELECT source_type, remaining_amount, expires_at FROM public.workspace_ai_balance_lots
                          WHERE workspace_id=$1 AND remaining_amount > 0`, [ws]);
    expect(lots.length).toBe(1);
    expect(lots[0].source_type).toBe('REFUND_COMPENSATION');
    expect(lots[0].expires_at).not.toBeNull(); // never becomes non-expiring purchased credit
  });

  it('expires lots deterministically and consumes the earliest-expiring lot first', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_grant_allowance($1,$2,$3,$4,$5,$6)`,
      [ws, 1000, '2026-01', 'plan', new Date(Date.now() + 3600_000), `grant:${ws}`]);
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 1000, `buy:${ws}`, 'x']);
    const run = await beginRun(ws, `k:${ws}`, 'h');
    const res = await one(`SELECT public.ai_reserve($1,$2,$3,$4) r`, [ws, run.id, 1000, `res:${ws}`]);
    expect(num(res.r.reserved)).toBe(1000);
    const planLot = await one(`SELECT reserved_amount FROM public.workspace_ai_balance_lots
                               WHERE workspace_id=$1 AND source_type='PLAN_ALLOWANCE'`, [ws]);
    expect(num(planLot.reserved_amount)).toBe(1000); // expiring lot consumed first
  });

  // ── Pricing/FX/policy immutability ──────────────────────────────────────

  it('charges nothing in METER_ONLY but still records the metered settlement', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 5000, `buy:${ws}`, 'x']);
    const run = await beginRun(ws, `k:${ws}`, 'h', { mode: 'METER_ONLY' });
    await q(`SELECT public.ai_reserve($1,$2,$3,$4)`, [ws, run.id, 2000, `res:${ws}`]);
    await q(`SELECT public.ai_settle_run($1,$2,$3,$4,$5,$6)`, [run.id, `settle:${ws}`, 0.002, 1200, 1800, '2026-01']);
    expect(num((await one(`SELECT public.ai_available_balance($1) b`, [ws])).b)).toBe(5000);
    const s = await one(`SELECT internal_cost_irr, customer_charge_irr FROM public.ai_run_settlements WHERE run_id=$1`, [run.id]);
    expect(num(s.internal_cost_irr)).toBe(1200);
    expect(num(s.customer_charge_irr)).toBe(0);
  });

  it('keeps published rate cards, FX rates and sell policies append-only', async () => {
    const card = await one(
      `INSERT INTO public.ai_rate_cards(provider, model_key) VALUES ('openai', $1) RETURNING id`,
      [`m-${Date.now()}-${Math.random()}`]);
    await expect(client.query(`UPDATE public.ai_rate_cards SET provider='tampered' WHERE id=$1`, [card.id]))
      .rejects.toThrow(/append_only_pricing/);
    await expect(client.query(`DELETE FROM public.ai_rate_cards WHERE id=$1`, [card.id]))
      .rejects.toThrow(/append_only_pricing/);
    // Superseding an OPEN version by closing its window stays legal.
    await client.query(`UPDATE public.ai_rate_cards SET effective_to = now() + interval '1 day' WHERE id=$1`, [card.id]);

    const fx = await one(
      `INSERT INTO public.ai_exchange_rates(from_currency, to_currency, rate)
       VALUES ('USD', $1, 600000) RETURNING id`, [`X${Math.floor(Math.random() * 1e6)}`]);
    await expect(client.query(`UPDATE public.ai_exchange_rates SET rate=1 WHERE id=$1`, [fx.id]))
      .rejects.toThrow(/append_only_pricing/);

    const pol = await one(
      `INSERT INTO public.ai_sell_policies(scope, workspace_id, multiplier)
       VALUES ('WORKSPACE', $1, 1.5) RETURNING id`, [wsId()]);
    await expect(client.query(`UPDATE public.ai_sell_policies SET multiplier=99 WHERE id=$1`, [pol.id]))
      .rejects.toThrow(/append_only_pricing/);
  });

  it('keeps the ledger append-only', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 100, `buy:${ws}`, 'x']);
    await expect(client.query(`UPDATE public.workspace_ai_ledger SET amount = 1 WHERE workspace_id=$1`, [ws]))
      .rejects.toThrow();
    await expect(client.query(`DELETE FROM public.workspace_ai_ledger WHERE workspace_id=$1`, [ws]))
      .rejects.toThrow();
  });

  // ── Wallet reconciliation ───────────────────────────────────────────────

  it('reconciles the wallet projection back to the lot truth after drift', async () => {
    const ws = wsId();
    await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 2500, `buy:${ws}`, 'x']);
    await q(`UPDATE public.workspace_ai_wallets SET available_amount = 999999 WHERE workspace_id=$1`, [ws]);
    const rec = await one(`SELECT public.ai_reconcile_wallet($1) r`, [ws]);
    expect(rec).toBeTruthy();
    const wallet = await one(`SELECT available_amount FROM public.workspace_ai_wallets WHERE workspace_id=$1`, [ws]);
    expect(num(wallet.available_amount)).toBe(2500);
  });

  // ── Security / ACL ──────────────────────────────────────────────────────

  it('denies anon and authenticated EXECUTE on every financial function', async () => {
    const rows = await q(`
      SELECT p.oid::regprocedure::text AS sig,
             has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can,
             has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_can,
             has_function_privilege('service_role', p.oid, 'EXECUTE') AS svc_can
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.proname IN ('ai_begin_run','ai_open_step','ai_ingest_usage_event','ai_reserve',
                           'ai_topup_reservation','ai_release_reservation','ai_settle_run',
                           'ai_grant_allowance','ai_purchase_credit','ai_refund_run',
                           'ai_adjust_balance','ai_expire_lots')`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      expect(`${r.sig}:anon=${r.anon_can}`).toBe(`${r.sig}:anon=false`);
      expect(`${r.sig}:auth=${r.auth_can}`).toBe(`${r.sig}:auth=false`);
      expect(`${r.sig}:svc=${r.svc_can}`).toBe(`${r.sig}:svc=true`);
    }
  });

  it('pins search_path of every SECURITY DEFINER financial function to trusted schemas only', async () => {
    const rows = await q(`
      SELECT p.proname, p.proconfig
        FROM pg_proc p
       WHERE p.pronamespace = 'public'::regnamespace
         AND p.prosecdef
         AND p.proname LIKE 'ai\\_%'`);
    expect(rows.length).toBeGreaterThan(0);
    for (const r of rows) {
      const cfg = (r.proconfig || []).join(',');
      expect(`${r.proname}:${cfg}`).toMatch(/search_path=(public|public, pg_temp|public,pg_temp)/);
      expect(cfg).not.toMatch(/\$user/);
    }
  });

  it('isolates tenants: a run/usage/settlement always carries its own workspace', async () => {
    const wsA = wsId();
    const wsB = wsId();
    const runA = await beginRun(wsA, `k:${wsA}`, 'h');
    const stepA = await openStep(runA.id);
    await ingest(stepA, 'u1', usage());
    const leaked = await q(`SELECT 1 FROM public.ai_usage_events WHERE workspace_id=$1`, [wsB]);
    expect(leaked.length).toBe(0);
    const owned = await q(`SELECT 1 FROM public.ai_usage_events WHERE workspace_id=$1`, [wsA]);
    expect(owned.length).toBe(1);
    expect(WS).toBeTruthy();
  });
  describe('cluster-wide recovery lease', () => {
    it('lets exactly ONE of two concurrent runners own a pass', async () => {
      await q(`UPDATE public.ai_billing_recovery_lease SET owner = NULL, expires_at = NULL`);

      const [a, b] = await Promise.all([
        one(`SELECT public.ai_billing_try_acquire_recovery_lease($1, 240) AS ok`, ['runner-a']),
        one(`SELECT public.ai_billing_try_acquire_recovery_lease($1, 240) AS ok`, ['runner-b']),
      ]);
      expect([a.ok, b.ok].filter(Boolean)).toHaveLength(1);

      // The loser stays locked out for the whole pass.
      const loser = a.ok ? 'runner-b' : 'runner-a';
      const winner = a.ok ? 'runner-a' : 'runner-b';
      const retry = await one(`SELECT public.ai_billing_try_acquire_recovery_lease($1, 240) AS ok`, [loser]);
      expect(retry.ok).toBe(false);

      // Only the owner can release, and after release the other instance wins.
      const wrongRelease = await one(`SELECT public.ai_billing_release_recovery_lease($1) AS ok`, [loser]);
      expect(wrongRelease.ok).toBe(false);
      const release = await one(`SELECT public.ai_billing_release_recovery_lease($1) AS ok`, [winner]);
      expect(release.ok).toBe(true);
      const after = await one(`SELECT public.ai_billing_try_acquire_recovery_lease($1, 240) AS ok`, [loser]);
      expect(after.ok).toBe(true);
      await q(`SELECT public.ai_billing_release_recovery_lease($1)`, [loser]);
    });

    it('expires a crashed owner instead of blocking recovery forever', async () => {
      await q(
        `UPDATE public.ai_billing_recovery_lease SET owner = 'dead-node', expires_at = now() - interval '1 minute'`,
      );
      const row = await one(`SELECT public.ai_billing_try_acquire_recovery_lease($1, 240) AS ok`, ['runner-c']);
      expect(row.ok).toBe(true);
      await q(`SELECT public.ai_billing_release_recovery_lease($1)`, ['runner-c']);
    });

    it('rejects an invalid owner or TTL', async () => {
      await expect(q(`SELECT public.ai_billing_try_acquire_recovery_lease('', 240)`)).rejects.toThrow(
        /recovery_lease_owner_required/,
      );
      await expect(q(`SELECT public.ai_billing_try_acquire_recovery_lease('x', 5)`)).rejects.toThrow(
        /recovery_lease_ttl_out_of_range/,
      );
    });

    it('is not executable by anon or authenticated', async () => {
      const rows = await q(
        `SELECT p.proname,
                has_function_privilege('anon', p.oid, 'EXECUTE') AS anon_can,
                has_function_privilege('authenticated', p.oid, 'EXECUTE') AS auth_can
           FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
          WHERE n.nspname = 'public'
            AND p.proname LIKE 'ai_billing_%recovery_lease'`,
      );
      expect(rows.length).toBe(2);
      for (const r of rows) {
        expect(`${r.proname}:anon=${r.anon_can}`).toBe(`${r.proname}:anon=false`);
        expect(`${r.proname}:auth=${r.auth_can}`).toBe(`${r.proname}:auth=false`);
      }
    });
  });

  // ── Recovery through the server code ───────────────────────────────────
  //
  // Numerics reach the server as JSON numbers. 0.000000880000 became the
  // number 8.8e-7, String() printed it in exponent notation, and the decimal
  // parser rejected it: from 2026-09-20 every recovery pass in production
  // failed on such a run before settling anything. This drives the real
  // recovery pass and ledger through the in-process engine (as service_role)
  // against this database.
  describe('recovery pass over usage costs below 1e-6', () => {
    type Recovery = typeof import('../../../server/services/ai-billing/recovery');
    type Ledger = typeof import('../../../server/services/ai-billing/ledger');
    type ServiceClient = import('../../../server/supabase').ServiceClient;
    let recovery: Recovery;
    let ledger: Ledger;
    let serviceClient: () => ServiceClient;
    let closeDataLayer: () => Promise<void>;
    // Only getServiceClient reads it, and under DATABASE_MODE=postgres-only it ignores it.
    const config = {} as import('../../../server/config').ServerConfig;

    beforeAll(async () => {
      vi.stubEnv('DATABASE_URL', DSN!);
      vi.stubEnv('DATABASE_MODE', 'postgres-only');
      vi.stubEnv('DATABASE_POOL_MAX', '2');
      vi.resetModules();
      recovery = await import('../../../server/services/ai-billing/recovery');
      ledger = await import('../../../server/services/ai-billing/ledger');
      const supabase = await import('../../../server/supabase');
      serviceClient = () => supabase.getServiceClient(config);
      ({ closeDataLayer } = await import('../../../server/db/index'));
    });

    afterAll(async () => {
      await closeDataLayer?.();
      vi.unstubAllEnvs();
    });

    const state = async (ws: string, runId: string) =>
      one(
        `SELECT (SELECT status FROM public.ai_runs WHERE id = $2) AS status,
                (SELECT count(*)::int FROM public.ai_run_settlements WHERE run_id = $2) AS settlements,
                (SELECT count(*)::int FROM public.workspace_ai_ledger WHERE run_id = $2) AS ledger_entries,
                public.ai_available_balance($1)::text AS balance`,
        [ws, runId],
      );

    it('settles the run once at the exact charge; a second pass and a retried settlement charge nothing more', async () => {
      const ws = wsId();
      await q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, 5000, `buy:${ws}`, 'x']);
      const run = await beginRun(ws, `k:${ws}`, 'h', { mode: 'ENFORCED', sellMultiplier: 4 });
      await q(`SELECT public.ai_reserve($1,$2,$3,$4)`, [ws, run.id, 2000, `res:${ws}`]);
      const step = await openStep(run.id);
      // The two event shapes of the stuck production runs.
      await ingest(step, 'tiny', usage({ quantity: 11, provider_cost_amount: '0.00000088', provider_cost_usd: '0.00000088', internal_cost_irr: '1.95448' }));
      await ingest(step, 'main', usage({ provider_cost_amount: '0.000136', provider_cost_usd: '0.000136', internal_cost_irr: '302.056' }));
      await q(`UPDATE public.ai_runs SET status = 'USAGE_RECORDED', updated_at = now() - interval '10 minutes' WHERE id = $1`, [run.id]);

      // The value really does arrive in exponent notation.
      const { data: events, error } = await serviceClient()
        .from('ai_usage_events')
        .select('provider_cost_usd')
        .eq('run_id', run.id)
        .lt('provider_cost_usd', 0.000001);
      expect(error).toBeNull();
      expect(String(events?.[0]?.provider_cost_usd)).toBe('8.8e-7');

      const first = await recovery.runAiBillingRecovery(config);
      expect(first.settledRuns).toBeGreaterThanOrEqual(1);
      const settled = await state(ws, run.id);
      expect(settled).toMatchObject({ status: 'SETTLED', settlements: 1, ledger_entries: 1 });
      // 0.00000088 + 0.000136 USD; (1.95448 + 302.056) IRR x 4, rounded to 6 places only when stored.
      const exact = await one(
        `SELECT provider_cost_usd = 0.00013688 AS usd, internal_cost_irr = 304.01048 AS irr,
                customer_charge_irr = 1216.04192 AS charge, platform_absorbed_amount = 0 AS absorbed,
                public.ai_available_balance($2) = 5000 - 1216.04192 AS balance
           FROM public.ai_run_settlements WHERE run_id = $1`,
        [run.id, ws],
      );
      expect(exact).toEqual({ usd: true, irr: true, charge: true, absorbed: true, balance: true });

      // A second pass: the run is no longer pending; nothing more is charged.
      await recovery.runAiBillingRecovery(config);
      expect(await state(ws, run.id)).toEqual(settled);

      // A retried settlement with the command key the pass used replays.
      const replay = await ledger.settleRun(config, {
        runId: run.id,
        commandKey: `settle:${run.id}`,
        providerCostUsd: '0.00013688',
        internalCostIrr: '304.01048',
        customerChargeIrr: '1216.04192',
        billingCycleId: '2026-10',
      });
      expect(replay.replayed).toBe(true);
      expect(await state(ws, run.id)).toEqual(settled);
    });
  });

  // ── The run boundary of the server, ENFORCED ───────────────────────────
  //
  // Drives the real beginAiRun / recordStepUsage / settleAiRun / recovery
  // through the in-process engine against this database. The mode and the
  // prices are fixed here (their reads have unit tests of their own), so
  // nothing platform-wide is left in a database other suites share.
  describe('an operation repeated under ENFORCED', () => {
    type RunContext = typeof import('../../../server/services/ai-billing/runContext');
    type Recovery = typeof import('../../../server/services/ai-billing/recovery');
    let runs: RunContext;
    let recovery: Recovery;
    let closeDataLayer: () => Promise<void>;
    const config = {} as import('../../../server/config').ServerConfig;

    beforeAll(async () => {
      vi.stubEnv('DATABASE_URL', DSN!);
      vi.stubEnv('DATABASE_MODE', 'postgres-only');
      vi.stubEnv('DATABASE_POOL_MAX', '2');
      vi.resetModules();
      vi.doMock('../../../server/services/ai-billing/mode', () => ({ getBillingMode: async () => 'ENFORCED' }));
      vi.doMock('../../../server/services/ai-billing/rates', async (original) => ({
        ...(await original<typeof import('../../../server/services/ai-billing/rates')>()),
        resolveSellPolicy: async () => ({ id: null, multiplier: '4', overage_policy: 'CAP_AND_ABSORB' }),
        resolveFx: async () => ({ id: '', from_currency: 'USD', to_currency: 'IRR', rate: '1000000' }),
        resolveRateCard: async () => ({
          id: '', provider: 'openai', model_key: 'gpt-repeat', currency: 'USD', version: 1,
          components: [
            { component_type: 'INPUT_TOKENS', unit: 'TOKEN', unit_amount: '0.1', per_units: '1000000' },
            { component_type: 'OUTPUT_TOKENS', unit: 'TOKEN', unit_amount: '0.5', per_units: '1000000' },
          ],
        }),
      }));
      runs = await import('../../../server/services/ai-billing/runContext');
      recovery = await import('../../../server/services/ai-billing/recovery');
      ({ closeDataLayer } = await import('../../../server/db/index'));
    });

    afterAll(async () => {
      await closeDataLayer?.();
      vi.doUnmock('../../../server/services/ai-billing/mode');
      vi.doUnmock('../../../server/services/ai-billing/rates');
      vi.unstubAllEnvs();
    });

    const begin = (ws: string, key: string) => runs.beginAiRunGuarded(config, {
      workspaceId: ws,
      operationKey: key,
      payload: { ws, key },
      entryPoint: 'agent_turn',
      estimate: { promptChars: 400, maxTokens: 200, provider: 'openai', model: 'gpt-repeat' },
    });
    /** 1000 in + 200 out = 0.0002 USD = 200 IRR, x4 = 800 IRR for the customer. */
    const answer = (ctx: import('../../../server/services/ai-billing/runContext').AiRunContext, promptTokens = 1000) =>
      runs.recordStepUsage(config, ctx, {
        stepKind: 'COMPLETION',
        usage: normalizeUsage({
          provider: 'openai', requestedModel: 'gpt-repeat', actualModel: 'gpt-repeat',
          promptTokens, completionTokens: 200, kind: 'completion',
        }),
      });
    const balance = async (ws: string) => num((await one(`SELECT public.ai_available_balance($1) b`, [ws])).b);
    const statusOf = async (id: string) => (await one(`SELECT status FROM public.ai_runs WHERE id = $1`, [id])).status;
    const buy = (ws: string, amount: number) => q(`SELECT public.ai_purchase_credit($1,$2,$3,$4)`, [ws, amount, `buy:${ws}`, 'x']);

    it('charges the work done after the first run was settled, in a run of its own', async () => {
      const ws = wsId();
      await buy(ws, 10_000);
      const first = (await begin(ws, `op:${ws}`))!;
      await answer(first);
      expect(await runs.settleAiRun(config, first)).toMatchObject({ charged: 800, replayed: false });
      expect(await balance(ws)).toBe(9_200);

      const second = (await begin(ws, `op:${ws}`))!;
      expect(second.runId).not.toBe(first.runId);
      expect(second.reservationId).toBeTruthy();
      await answer(second);
      expect(await runs.settleAiRun(config, second)).toMatchObject({ charged: 800, replayed: false });
      expect(await balance(ws)).toBe(8_400);
      expect([await statusOf(first.runId), await statusOf(second.runId)]).toEqual(['SETTLED', 'SETTLED']);
    });

    it('asks for credit again after a refusal: the empty reservation never pays', async () => {
      const ws = wsId();
      await expect(begin(ws, `op:${ws}`)).rejects.toMatchObject({ code: 'ai_allowance_exhausted' });
      await expect(begin(ws, `op:${ws}`)).rejects.toMatchObject({ code: 'ai_allowance_exhausted' });
      await expect(begin(ws, `op:${ws}`)).rejects.toMatchObject({ code: 'ai_allowance_exhausted' });
      // A refused run is closed at once and holds nothing.
      const left = await one(
        `SELECT (SELECT count(*)::int FROM public.ai_runs WHERE workspace_id = $1 AND status <> 'FAILED') AS open_runs,
                (SELECT count(*)::int FROM public.workspace_ai_reservations WHERE workspace_id = $1 AND state = 'ACTIVE') AS held`,
        [ws],
      );
      expect(left).toEqual({ open_runs: 0, held: 0 });

      // With credit the same operation is served, and paid.
      await buy(ws, 5_000);
      const ctx = (await begin(ws, `op:${ws}`))!;
      await answer(ctx);
      expect(await runs.settleAiRun(config, ctx)).toMatchObject({ charged: 800 });
      expect(await balance(ws)).toBe(4_200);
    });

    it('a failed run is not reused either', async () => {
      const ws = wsId();
      await buy(ws, 5_000);
      const first = (await begin(ws, `op:${ws}`))!;
      await runs.failAiRun(config, first, 'provider down');
      const second = (await begin(ws, `op:${ws}`))!;
      expect(second.runId).not.toBe(first.runId);
      await answer(second);
      expect(await runs.settleAiRun(config, second)).toMatchObject({ charged: 800 });
    });

    it('a retry of an operation still in progress resumes the run and its reservation', async () => {
      const ws = wsId();
      await buy(ws, 5_000);
      const first = (await begin(ws, `op:${ws}`))!;
      const held = await balance(ws);
      const again = (await begin(ws, `op:${ws}`))!;
      expect(again).toMatchObject({ runId: first.runId, reservationId: first.reservationId, reused: true });
      expect(await balance(ws)).toBe(held);
    });

    it('settling a settled run again charges nothing and leaves it SETTLED', async () => {
      const ws = wsId();
      await buy(ws, 5_000);
      const ctx = (await begin(ws, `op:${ws}`))!;
      await answer(ctx);
      await runs.settleAiRun(config, ctx);
      await answer(ctx, 900);
      expect(await runs.settleAiRun(config, ctx)).toMatchObject({ replayed: true });
      expect(await statusOf(ctx.runId)).toBe('SETTLED');
      expect(await balance(ws)).toBe(4_200);
      await runs.failAiRun(config, ctx, 'late failure');
      expect(await statusOf(ctx.runId)).toBe('SETTLED');
    });

    it('recovery takes the longest waiting runs first and frees those that already have a settlement', async () => {
      const ws = wsId();
      await buy(ws, 100_000);
      // More than a batch of settled runs still marked pending ...
      await q(
        `INSERT INTO public.ai_runs(workspace_id, operation_idempotency_key, operation_request_hash, mode, status, updated_at)
         SELECT $1::uuid, 'stuck:' || $1::text || ':' || n, 'h', 'ENFORCED', 'SETTLEMENT_PENDING', now() - interval '1 hour'
           FROM generate_series(1, 60) n`,
        [ws],
      );
      await q(
        `INSERT INTO public.ai_run_settlements(run_id, workspace_id, billing_cycle_id)
         SELECT id, workspace_id, '2026-12' FROM public.ai_runs WHERE workspace_id = $1 AND status = 'SETTLEMENT_PENDING'`,
        [ws],
      );
      // ... and one whose process died before it settled, waiting longest.
      const lost = (await begin(ws, `lost:${ws}`))!;
      await answer(lost);
      await q(`UPDATE public.ai_runs SET updated_at = now() - interval '2 hours' WHERE id = $1`, [lost.runId]);

      await recovery.runAiBillingRecovery(config);
      expect(await statusOf(lost.runId)).toBe('SETTLED');
      expect(await balance(ws)).toBe(99_200);
      await recovery.runAiBillingRecovery(config);
      const pending = await one(`SELECT count(*)::int c FROM public.ai_runs WHERE workspace_id = $1 AND status <> 'SETTLED'`, [ws]);
      expect(pending.c).toBe(0);
    });

    it('recovery charges a run whose usage was recorded but whose status was not, and frees an unused one', async () => {
      const ws = wsId();
      await buy(ws, 10_000);
      const used = (await begin(ws, `used:${ws}`))!;
      await answer(used);
      const unused = (await begin(ws, `unused:${ws}`))!;
      const waits = (minutes: number) => q(
        `UPDATE public.ai_runs SET status = CASE WHEN id = $2 THEN 'RUNNING' ELSE status END,
                started_at = now() - make_interval(mins => $3), updated_at = now() - make_interval(mins => $3)
          WHERE workspace_id = $1 AND status IN ('RUNNING', 'USAGE_RECORDED')`, [ws, minutes === 10 ? used.runId : null, minutes]);
      await waits(10);
      await recovery.runAiBillingRecovery(config);
      expect([await statusOf(used.runId), await statusOf(unused.runId)]).toEqual(['USAGE_RECORDED', 'CANCELLED']);
      await waits(6);
      await recovery.runAiBillingRecovery(config);
      expect(await statusOf(used.runId)).toBe('SETTLED');
      expect(await balance(ws)).toBe(9_200);
    });

    it('a reservation past its time that cannot be released now is released by the next pass', async () => {
      const ws = wsId();
      await buy(ws, 10_000);
      const ctx = (await begin(ws, `op:${ws}`))!;
      const stateOf = async () => (await one(`SELECT state FROM public.workspace_ai_reservations WHERE id = $1`, [ctx.reservationId])).state;
      await q(`UPDATE public.workspace_ai_reservations SET expires_at = now() - interval '1 minute' WHERE id = $1`, [ctx.reservationId]);
      expect(await balance(ws)).toBeLessThan(10_000);

      // This workspace's lots refuse the write for a moment.
      await q(`CREATE FUNCTION public.test_lot_busy() RETURNS trigger LANGUAGE plpgsql AS 'BEGIN RAISE EXCEPTION ''busy''; END'`);
      await q(`CREATE TRIGGER test_lot_busy BEFORE UPDATE ON public.workspace_ai_balance_lots
                FOR EACH ROW WHEN (OLD.workspace_id = '${ws}') EXECUTE FUNCTION public.test_lot_busy()`);
      try {
        await recovery.runAiBillingRecovery(config);
      } finally {
        await q(`DROP TRIGGER test_lot_busy ON public.workspace_ai_balance_lots`);
        await q(`DROP FUNCTION public.test_lot_busy()`);
      }
      expect(await stateOf()).toBe('ACTIVE');
      await recovery.runAiBillingRecovery(config);
      expect(await stateOf()).toBe('EXPIRED');
      expect(await balance(ws)).toBe(10_000);
    });
  });

});
