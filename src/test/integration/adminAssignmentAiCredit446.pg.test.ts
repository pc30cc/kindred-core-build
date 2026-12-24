// @vitest-environment node
/**
 * 446 — a Super Admin's assign or revoke ends what is left of the replaced
 * period's monthly AI credit, against real PostgreSQL built by the whole
 * migration chain (docs/billing/SIMPLE_BILLING.md, "AI credit").
 *
 *   E1 five assignments leave exactly the last plan's credit, and the ledger
 *      adds up to the balance;
 *   E2 an extension after most of the credit is used gives a whole month's;
 *   E3 a revoke takes the plan's credit back; the Free plan's running calendar
 *      month stays;
 *   E4 a bought pack, a manual credit, a billing v2 lot and a calendar lot are
 *      not this function's to end;
 *   E5 what a reply in flight has reserved stays until it settles;
 *   E6 a workspace with no billing account row is treated the same;
 *   E7 an upgrade's lot of the replaced period ends too, and the customer's own
 *      upgrade afterwards adds the difference to the new period;
 *   E8 the new period's months are never touched, however often it runs;
 *   A  only service_role reaches the functions, their search_path is pinned,
 *      and 446 runs twice.
 *
 * Its own database (CREATE DATABASE on the TEST_DATABASE_URL server); skipped
 * without TEST_DATABASE_URL; REQUIRE_BILLING_DB=1 makes that a failure.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import pg from 'pg';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
if (process.env.REQUIRE_BILLING_DB === '1' && !DSN) {
  throw new Error('REQUIRE_BILLING_DB=1 but TEST_DATABASE_URL is not set — the 446 AI credit SQL tests are mandatory.');
}
const suite = DSN ? describe : describe.skip;

const DB = `assignaicredit446_${Date.now()}`;
const DIR = resolve(process.cwd(), 'database/migrations');
const FILE = '446_admin_assignment_ends_plan_ai_credit.sql';

type Row = Record<string, unknown>;

let admin: pg.Client;
let db: pg.Client;
const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await db.query(sql, params)).rows as Row[];
const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

/** Plans by price, with their monthly AI credit (Rial). */
let small = '';
let big = '';
let bigger = '';

async function makePlan(slug: string, monthly: number, aiIrr: number): Promise<string> {
  const row = await one(
    `INSERT INTO public.billing_plans (name, slug, prices, limits, ai_allowance, is_active, is_free, is_hidden, sort_order)
     VALUES ($1, $1, $2, $3, $4, true, false, false, 10) RETURNING id`,
    [slug, JSON.stringify({ USD: { monthly, yearly: monthly * 10 } }), JSON.stringify({ max_agents: 5 }), JSON.stringify({ IRR: aiIrr })],
  );
  return String(row.id);
}

async function makeWorkspace(): Promise<string> {
  const id = randomUUID();
  const owner = randomUUID();
  await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
  await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
  return id;
}

const MIN = 60_000;
/** What POST /api/plans/admin/assign runs, in its order; `ago` minutes back. */
async function assign(ws: string, plan: string, ago = 0): Promise<void> {
  const start = new Date(Date.now() - ago * MIN);
  const end = new Date(start.getTime() + 28 * 1440 * MIN);
  await q(`SELECT public.billing_account_write_subscription($1, $2, 'monthly', $3, $4, 'active', 'admin_assign', NULL, '{"source":"admin_assign"}')`, [ws, plan, start, end]);
  await q(`SELECT public.billing_account_admin_replaced($1)`, [ws]);
  await q(`SELECT public.billing_account_grant_month($1, $2, $3, $4, 'plan', NULL, $3)`, [ws, plan, start, end]);
}
/** What POST /api/plans/admin/revoke runs. */
async function revoke(ws: string): Promise<void> {
  await q(`DELETE FROM public.workspace_subscriptions WHERE workspace_id = $1`, [ws]);
  await q(`SELECT public.billing_account_admin_replaced($1)`, [ws]);
}
const job = () => q(`SELECT public.billing_account_grant_due_allowances()`);
const wallet = async (ws: string): Promise<[number, number]> => {
  const w = await one(`SELECT available_amount::float AS a, reserved_amount::float AS r FROM public.workspace_ai_wallets WHERE workspace_id = $1`, [ws]);
  return [Number(w?.a ?? 0), Number(w?.r ?? 0)];
};
/** The ledger says the same as the lots. */
const ledgerSum = async (ws: string): Promise<number> =>
  Number((await one(`SELECT coalesce(sum(amount), 0)::float AS n FROM public.workspace_ai_ledger WHERE workspace_id = $1`, [ws])).n);
const lotOf = (ws: string, cycle: string) => one(
  `SELECT state, remaining_amount::float AS left FROM public.workspace_ai_balance_lots WHERE workspace_id = $1 AND billing_cycle_id = $2`, [ws, cycle]);
const run = async (ws: string): Promise<string> => String((await one(
  `SELECT * FROM public.ai_begin_run($1, $2, 'h', 'test', NULL, NULL, 'ENFORCED', NULL, 1.5, NULL, 600000, 'CAP_AND_ABSORB')`,
  [ws, `run-${randomUUID()}`])).id);
/** One reply that charges `amount`. */
async function use(ws: string, amount: number): Promise<void> {
  const id = await run(ws);
  await q(`SELECT public.ai_reserve($1, $2, $3, $4)`, [ws, id, amount, `res-${id}`]);
  await q(`SELECT public.ai_settle_run($1, $2, 0.001, $3, $3, '2026-01')`, [id, `settle-${id}`, amount]);
}

suite('446 — a replaced period\'s AI credit (real PostgreSQL, whole chain)', () => {
  beforeAll(async () => {
    const adminUrl = new URL(DSN!);
    adminUrl.pathname = '/postgres';
    admin = new pg.Client({ connectionString: adminUrl.toString() });
    await admin.connect();
    await admin.query(`DROP DATABASE IF EXISTS ${DB}`);
    await admin.query(`CREATE DATABASE ${DB}`);
    const url = new URL(DSN!);
    url.pathname = `/${DB}`;
    db = new pg.Client({ connectionString: url.toString() });
    await db.connect();
    await db.query('SET client_min_messages = warning');

    const files = readdirSync(DIR).filter((f) => f.endsWith('.sql')).sort();
    for (const file of files.filter((f) => f <= FILE)) {
      await applyMigrationSql(db, readFileSync(resolve(DIR, file), 'utf8'));
    }
    // Re-runnable.
    await applyMigrationSql(db, readFileSync(resolve(DIR, FILE), 'utf8'));
    await db.query(`UPDATE public.platform_settings SET region_mode = 'multi'`);
    small = await makePlan('m446-small', 1000, 500_000);
    big = await makePlan('m446-big', 2000, 3_000_000);
    bigger = await makePlan('m446-bigger', 3000, 4_000_000);
  }, 600_000);

  afterAll(async () => {
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.end();
    }
  });

  it('E1 five assignments leave exactly the last plan\'s credit', async () => {
    const ws = await makeWorkspace();
    for (const [i, plan] of [small, big, big, small, big].entries()) await assign(ws, plan, 5 - i);
    expect(await wallet(ws)).toEqual([3_000_000, 0]);
    expect(await ledgerSum(ws)).toBe(3_000_000);
    const ended = await q(`SELECT amount::float AS amount FROM public.workspace_ai_ledger WHERE workspace_id = $1 AND reason = 'plan_period_replaced' AND entry_type = 'EXPIRATION' ORDER BY created_at`, [ws]);
    expect(ended.map((r) => r.amount)).toEqual([-500_000, -3_000_000, -3_000_000, -500_000]);
    await job();
    expect(await wallet(ws)).toEqual([3_000_000, 0]);
  });

  it('E2 an extension after most of the credit is used gives a whole month\'s credit', async () => {
    const ws = await makeWorkspace();
    await assign(ws, big, 25 * 1440);
    await use(ws, 2_900_000);
    expect(await wallet(ws)).toEqual([100_000, 0]);
    await assign(ws, big);
    expect(await wallet(ws)).toEqual([3_000_000, 0]);
    expect(await ledgerSum(ws)).toBe(3_000_000);
  });

  it('E3 a revoke takes the plan\'s credit back and leaves Free\'s running month', async () => {
    const ws = await makeWorkspace();
    await assign(ws, big, 3);
    const month = String((await one(`SELECT 'cycle:account:' || to_char(date_trunc('month', now() AT TIME ZONE 'UTC'), 'YYYYMMDD"T"HH24MISS') AS c`)).c);
    await q(`SELECT public.ai_grant_allowance($1, 70000, $2, 'plan', now() + interval '1 day', NULL)`, [ws, month]);
    await revoke(ws);
    expect(await wallet(ws)).toEqual([70_000, 0]);
    // Revoked twice, nothing more ends.
    await revoke(ws);
    expect(await wallet(ws)).toEqual([70_000, 0]);
    // A plan assigned over Free replaces Free's month.
    await assign(ws, small);
    expect(await wallet(ws)).toEqual([500_000, 0]);
  });

  it('E4 a bought pack, a manual credit, a v2 lot and a calendar lot stay', async () => {
    const ws = await makeWorkspace();
    await assign(ws, big, 3);
    await q(`SELECT public.ai_purchase_credit($1, 1000, 'pack', $2)`, [ws, `pack-${ws}`]);
    await q(`INSERT INTO public.workspace_ai_balance_lots (workspace_id, source_type, billing_cycle_id, original_amount, remaining_amount)
             VALUES ($1, 'ADJUSTMENT', 'cycle:account:20260101T000000', 200, 200)`, [ws]);
    await q(`SELECT public.ai_grant_allowance($1, 30, 'cycle:v2-item', 'plan', now() + interval '9 days', NULL)`, [ws]);
    await q(`SELECT public.ai_grant_allowance($1, 4, '2026-01', 'plan', now() + interval '9 days', NULL)`, [ws]);
    await revoke(ws);
    expect(await wallet(ws)).toEqual([1_234, 0]);
  });

  it('E5 what a reply in flight has reserved stays until it settles', async () => {
    const ws = await makeWorkspace();
    await assign(ws, big, 3);
    const cycle = String((await one(`SELECT billing_cycle_id AS c FROM public.workspace_ai_balance_lots WHERE workspace_id = $1`, [ws])).c);
    const id = await run(ws);
    await q(`SELECT public.ai_reserve($1, $2, 1000, $3)`, [ws, id, `res-${id}`]);
    await assign(ws, small);
    expect(await lotOf(ws, cycle)).toEqual({ state: 'EXPIRING', left: 1_000 });
    expect(await wallet(ws)).toEqual([500_000, 1_000]);
    // The reply is charged to the credit it held; the rest of the hold ends.
    await q(`SELECT public.ai_settle_run($1, $2, 0.001, 600, 600, '2026-01')`, [id, `settle-${id}`]);
    expect(await lotOf(ws, cycle)).toMatchObject({ left: 0 });
    expect(await wallet(ws)).toEqual([500_000, 0]);
    expect(await ledgerSum(ws)).toBe(500_000);
  });

  it('E6 a workspace with no billing account row is treated the same', async () => {
    const ws = await makeWorkspace();
    await assign(ws, big, 3);
    await q(`DELETE FROM public.billing_accounts WHERE workspace_id = $1`, [ws]);
    await assign(ws, small);
    expect(await wallet(ws)).toEqual([500_000, 0]);
  });

  it('E7 an upgrade\'s lot ends with its period, and an upgrade afterwards adds the difference', async () => {
    const ws = await makeWorkspace();
    await q(`SELECT public.billing_account_admin_adjust($1, 1000000, 'USD', 'test', NULL, $2)`, [ws, `k-${ws}`]);
    await assign(ws, small, 9);
    await q(`SELECT public.billing_account_upgrade($1, $2)`, [ws, big]);
    expect(await wallet(ws)).toEqual([3_000_000, 0]);
    await assign(ws, big, 3);
    expect(await wallet(ws)).toEqual([3_000_000, 0]);
    await q(`SELECT public.billing_account_upgrade($1, $2)`, [ws, bigger]);
    await job();
    expect(await wallet(ws)).toEqual([4_000_000, 0]);
  });

  it('E8 the running period\'s own months are never touched', async () => {
    const ws = await makeWorkspace();
    await assign(ws, big, 3);
    await q(`SELECT public.billing_account_admin_replaced($1)`, [ws]);
    await q(`UPDATE public.workspace_subscriptions SET current_period_start = now() - interval '40 days', current_period_end = now() + interval '200 days' WHERE workspace_id = $1`, [ws]);
    await q(`SELECT public.billing_account_admin_replaced($1)`, [ws]);
    expect(await wallet(ws)).toEqual([3_000_000, 0]);
  });

  it('A only service_role reaches the functions, and their search_path is pinned', async () => {
    for (const sig of ['public.billing_account_admin_replaced(uuid)', 'public.billing_account_end_replaced_allowance(uuid)']) {
      for (const role of ['anon', 'authenticated']) {
        expect((await one(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, sig])).ok).toBe(false);
      }
      expect((await one(`SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS ok`, [sig])).ok).toBe(true);
      const f = await one(`SELECT prosecdef, proconfig FROM pg_proc WHERE oid = $1::regprocedure`, [sig]);
      expect(f.prosecdef).toBe(true);
      expect(f.proconfig).toEqual(['search_path=public, pg_temp']);
    }
  });
});
