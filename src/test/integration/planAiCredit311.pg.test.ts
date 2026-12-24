// @vitest-environment node
/**
 * 311 — a month's AI credit never adds up to more than the plan's own, across
 * upgrades, against real PostgreSQL built by the whole migration chain
 * (docs/billing/SIMPLE_BILLING.md, "AI credit").
 *
 *   U1 a plan without AI credit upgraded to one with it: the month has the new
 *      plan's credit once, and the hourly job adds nothing to it;
 *   U2 two upgrades in one month: the month has the last plan's credit;
 *   U3 an upgrade between two plans with AI credit still adds the difference;
 *   U4 an upgrade over a plan without AI credit in between adds only what the
 *      month is missing;
 *   U5 in a yearly period only the month of the upgrade is affected: the next
 *      month gets the new plan's credit in full;
 *   A  only service_role reaches the function, its search_path is pinned, and
 *      311 runs twice.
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
  throw new Error('REQUIRE_BILLING_DB=1 but TEST_DATABASE_URL is not set — the 311 AI credit SQL tests are mandatory.');
}
const suite = DSN ? describe : describe.skip;

const DB = `planaicredit310_${Date.now()}`;
const DIR = resolve(process.cwd(), 'database/migrations');
const FILE = '310_plan_ai_credit_once_a_month.sql';

type Row = Record<string, unknown>;

let admin: pg.Client;
let db: pg.Client;
const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await db.query(sql, params)).rows as Row[];
const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];
const fn = async (sql: string, params: unknown[] = []): Promise<Row> => (await one(sql, params)).r as Row;

/** Plans by price, with and without a monthly AI credit (Rial). */
let human = '';
let humanBig = '';
let aiSmall = '';
let ai = '';
let aiBig = '';

async function makePlan(slug: string, monthly: number, aiIrr: number): Promise<string> {
  const row = await one(
    `INSERT INTO public.billing_plans (name, slug, prices, limits, ai_allowance, is_active, is_free, is_hidden, sort_order)
     VALUES ($1, $1, $2, $3, $4, true, false, false, 10) RETURNING id`,
    [slug, JSON.stringify({ USD: { monthly, yearly: monthly * 10 } }), JSON.stringify({ max_agents: 5 }), JSON.stringify({ IRR: aiIrr })],
  );
  return String(row.id);
}

/** A workspace on `plan`, bought from the balance, with money left for upgrades. */
async function onPlan(plan: string, interval: 'monthly' | 'yearly' = 'monthly'): Promise<string> {
  const id = randomUUID();
  const owner = randomUUID();
  await db.query(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
  await db.query(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
  await q(`SELECT public.billing_account_admin_adjust($1, 1000000, 'USD', 'test', NULL, $2)`, [id, `k-${randomUUID()}`]);
  await q(`SELECT public.billing_account_purchase_plan($1, $2, $3, $4)`, [id, plan, interval, randomUUID()]);
  return id;
}

const upgrade = (ws: string, plan: string) => fn(`SELECT public.billing_account_upgrade($1, $2) AS r`, [ws, plan]);
/** The job's hourly step. */
const job = () => q(`SELECT public.billing_account_grant_due_allowances()`);
const lots = (ws: string) => q(
  `SELECT billing_cycle_id AS cycle, allowance_source AS source, original_amount::float AS amount
     FROM public.workspace_ai_balance_lots WHERE workspace_id = $1 AND source_type = 'PLAN_ALLOWANCE' ORDER BY created_at, allowance_source`, [ws]);
const totalOf = async (ws: string): Promise<number> => (await lots(ws)).reduce((sum, l) => sum + Number(l.amount), 0);
const availableOf = async (ws: string): Promise<number> => Number((await one(
  `SELECT coalesce(sum(remaining_amount - reserved_amount), 0) AS n FROM public.workspace_ai_balance_lots
    WHERE workspace_id = $1 AND state = 'ACTIVE'`, [ws])).n);

suite('311 — one AI credit per month (real PostgreSQL, whole chain)', () => {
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
    human = await makePlan('m310-human', 1000, 0);
    aiSmall = await makePlan('m310-ai-small', 2000, 300_000);
    humanBig = await makePlan('m310-human-big', 3000, 0);
    ai = await makePlan('m310-ai', 4000, 500_000);
    aiBig = await makePlan('m310-ai-big', 5000, 900_000);
  }, 600_000);

  afterAll(async () => {
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.end();
    }
  });

  it('U1 an upgrade from a plan without AI credit gives the month the new plan\'s credit once', async () => {
    const ws = await onPlan(human);
    expect(await totalOf(ws)).toBe(0);
    await upgrade(ws, ai);
    expect(await totalOf(ws)).toBe(500_000);
    await job();
    await job();
    expect((await lots(ws)).map((l) => [l.source, l.amount])).toEqual([[`upgrade:${ai}`, 500_000]]);
    expect(await availableOf(ws)).toBe(500_000);
  });

  it('U2 two upgrades in one month end at the last plan\'s credit', async () => {
    const ws = await onPlan(human);
    await upgrade(ws, ai);
    await upgrade(ws, aiBig);
    expect(await totalOf(ws)).toBe(900_000);
    await job();
    expect(await totalOf(ws)).toBe(900_000);
    expect(await availableOf(ws)).toBe(900_000);
  });

  it('U3 an upgrade between two plans with AI credit adds the difference', async () => {
    const ws = await onPlan(aiSmall);
    await upgrade(ws, ai);
    await job();
    expect((await lots(ws)).map((l) => [l.source, l.amount])).toEqual([['plan', 300_000], [`upgrade:${ai}`, 200_000]]);
    await upgrade(ws, aiBig);
    await job();
    expect(await totalOf(ws)).toBe(900_000);
  });

  it('U4 over a plan without AI credit in between, only what the month is missing is added', async () => {
    const ws = await onPlan(aiSmall);
    await upgrade(ws, humanBig);
    expect(await totalOf(ws)).toBe(300_000);
    await upgrade(ws, ai);
    await job();
    expect((await lots(ws)).map((l) => [l.source, l.amount])).toEqual([['plan', 300_000], [`upgrade:${ai}`, 200_000]]);
  });

  it('U5 in a yearly period the month after the upgrade gets the new plan\'s credit in full', async () => {
    const ws = await onPlan(human, 'yearly');
    await upgrade(ws, ai);
    await job();
    expect(await totalOf(ws)).toBe(500_000);
    const s = await one(`SELECT plan_id, current_period_start AS a, current_period_end AS b FROM public.workspace_subscriptions WHERE workspace_id = $1`, [ws]);
    expect(s.plan_id).toBe(ai);
    const nextMonth = () => one(
      `SELECT public.billing_account_grant_month($1, $2, $3, $4, 'plan', NULL, public.billing_add_months($3, 1) + interval '1 hour') AS n`,
      [ws, ai, s.a, s.b]);
    expect(Number((await nextMonth()).n)).toBe(500_000);
    expect(Number((await nextMonth()).n)).toBe(0);
    const all = await lots(ws);
    expect(all.map((l) => [l.source, l.amount])).toEqual([[`upgrade:${ai}`, 500_000], ['plan', 500_000]]);
    expect(new Set(all.map((l) => l.cycle)).size).toBe(2);
  });

  it('A only service_role reaches the function, and its search_path is pinned', async () => {
    const sig = 'public.billing_account_grant_month(uuid, uuid, timestamptz, timestamptz, text, numeric, timestamptz)';
    for (const role of ['anon', 'authenticated']) {
      expect((await one(`SELECT has_function_privilege($1, $2, 'EXECUTE') AS ok`, [role, sig])).ok).toBe(false);
    }
    expect((await one(`SELECT has_function_privilege('service_role', $1, 'EXECUTE') AS ok`, [sig])).ok).toBe(true);
    const f = await one(`SELECT prosecdef, proconfig FROM pg_proc WHERE oid = $1::regprocedure`, [sig]);
    expect(f.prosecdef).toBe(true);
    expect(f.proconfig).toEqual(['search_path=public, pg_temp']);
  });
});
