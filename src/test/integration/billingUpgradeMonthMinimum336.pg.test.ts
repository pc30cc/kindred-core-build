// @vitest-environment node
/**
 * 336 — a yearly plan's upgrade always pays for at least one month, against
 * real PostgreSQL built by the whole migration chain.
 *
 *   U1 in a yearly period's last month the upgrade costs one twelfth of the
 *      yearly difference: refused without it in the balance (the plan, the
 *      balance and the AI credit stay), taken with it;
 *   U2 with whole months left nothing changes: 9 months and some days are
 *      9/12, one month and some days 1/12;
 *   U3 a monthly plan is priced as before, in its month and over a longer
 *      window;
 *   U4 the price of a prepaid next period still follows the new plan, on top
 *      of the month;
 *   U5 an upgrade paid online in the last month is settled at the price
 *      quoted then;
 *   A  only service_role reaches the function; it keeps its options; 336
 *      runs twice.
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
  throw new Error('REQUIRE_BILLING_DB=1 but TEST_DATABASE_URL is not set — the 336 billing SQL tests are mandatory.');
}
const suite = DSN ? describe : describe.skip;

const DB = `billingupgrade336_${Date.now()}`;
const DIR = resolve(process.cwd(), 'database/migrations');
const FILE = '336_upgrade_cost_month_minimum.sql';

type Row = Record<string, unknown>;

let admin: pg.Client;
let db: pg.Client;
const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await db.query(sql, params)).rows as Row[];
const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];
const fn = async (sql: string, params: unknown[] = []): Promise<Row> => (await one(sql, params)).r as Row;

const PRO = { monthly: 2900, yearly: 29000 };
const BIZ = { monthly: 9900, yearly: 99000 };
/** One twelfth of the yearly difference. */
const MONTH = Math.round((BIZ.yearly - PRO.yearly) / 12);
let proId = '';
let bizId = '';

async function makePlan(slug: string, usd: { monthly: number; yearly: number }, aiIrr: number): Promise<string> {
  const row = await one(
    `INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, is_free, is_hidden, sort_order)
     VALUES ($1, $1, $2, $3, true, false, false, 10) RETURNING id`,
    [slug, JSON.stringify({ USD: usd }), JSON.stringify({ max_agents: 5, included_ai_allowance_irr: aiIrr })],
  );
  return String(row.id);
}

/** A workspace on the cheaper plan whose paid period ends at `end` (an SQL expression), with `balance` left. */
async function onPro(interval: 'monthly' | 'yearly', end: string, balance = 0): Promise<string> {
  const id = randomUUID();
  const owner = randomUUID();
  await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
  await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
  await q(`SELECT public.billing_account_ensure($1, 'USD')`, [id]);
  await credit(id, PRO[interval] + balance);
  await q(`SELECT public.billing_account_purchase_plan($1, $2, $3, $4)`, [id, proId, interval, randomUUID()]);
  await q(
    `UPDATE public.workspace_subscriptions
        SET current_period_end = ${end}, current_period_start = public.billing_add_months(${end}, $2)
      WHERE workspace_id = $1`, [id, interval === 'yearly' ? -12 : -1]);
  return id;
}

const credit = (ws: string, amount: number) =>
  q(`SELECT public.billing_account_admin_adjust($1, $2, 'USD', 'test', NULL, $3)`, [ws, amount, `k-${randomUUID()}`]);
const balanceOf = async (ws: string): Promise<number> =>
  Number((await one(`SELECT balance_minor FROM public.billing_accounts WHERE workspace_id = $1`, [ws])).balance_minor);
const planOf = async (ws: string) =>
  (await one(`SELECT plan_id FROM public.workspace_subscriptions WHERE workspace_id = $1`, [ws])).plan_id;
const upgradeLots = async (ws: string) =>
  (await q(`SELECT original_amount::float AS amount FROM public.workspace_ai_balance_lots
             WHERE workspace_id = $1 AND allowance_source = $2`, [ws, `upgrade:${bizId}`])).map((l) => l.amount);
const quote = (ws: string) => fn(`SELECT public.billing_account_upgrade_cost($1, $2) AS r`, [ws, bizId]);
const upgrade = (ws: string) => fn(`SELECT public.billing_account_upgrade($1, $2) AS r`, [ws, bizId]);

suite('336 — a yearly upgrade pays for at least one month (real PostgreSQL, whole chain)', () => {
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
    proId = await makePlan('u336-pro', PRO, 300_000);
    bizId = await makePlan('u336-biz', BIZ, 5_000_000);
  }, 600_000);

  afterAll(async () => {
    await db?.end();
    if (admin) {
      await admin.query(`DROP DATABASE IF EXISTS ${DB} WITH (FORCE)`);
      await admin.end();
    }
  });

  it("U1 in a yearly period's last month the upgrade costs one month: refused without it, taken with it", async () => {
    for (const end of [`now() + interval '27 days'`, `now() + interval '1 hour'`]) {
      const ws = await onPro('yearly', end);
      expect(await quote(ws)).toMatchObject({ upgrade: true, cost_minor: MONTH, months_left: 1, billing_interval: 'yearly' });

      await expect(upgrade(ws)).rejects.toThrow(/billing_insufficient_balance/);
      expect(await planOf(ws)).toBe(proId);
      expect(await balanceOf(ws)).toBe(0);
      expect(await upgradeLots(ws)).toEqual([]);

      await credit(ws, MONTH + 100);
      expect(await upgrade(ws)).toMatchObject({ action: 'upgraded', amount_minor: MONTH, months_left: 1, balance_minor: 100 });
      expect(await planOf(ws)).toBe(bizId);
      expect(await upgradeLots(ws)).toEqual([4_700_000]);
      const row = await one(
        `SELECT amount_minor::int AS amount FROM public.billing_account_ledger WHERE workspace_id = $1 AND kind = 'upgrade'`, [ws]);
      expect(row.amount).toBe(-MONTH);
    }
  });

  it('U2 with whole months left the cost is the months left / 12, as before', async () => {
    const nine = await onPro('yearly', `public.billing_add_months(now() - interval '1 day', 10)`);
    expect(await quote(nine)).toMatchObject({ months_left: 9, cost_minor: 52_500 });
    const single = await onPro('yearly', `public.billing_add_months(now(), 1) + interval '3 days'`);
    expect(await quote(single)).toMatchObject({ months_left: 1, cost_minor: MONTH });
  });

  it('U3 a monthly plan pays the monthly difference, for each whole month of a longer window', async () => {
    const month = await onPro('monthly', `now() + interval '5 days'`);
    expect(await quote(month)).toMatchObject({ months_left: null, cost_minor: 7000 });
    const longer = await onPro('monthly', `now() + interval '95 days'`);
    expect(await quote(longer)).toMatchObject({ months_left: 3, cost_minor: 21_000 });
  });

  it('U4 a prepaid next period follows the new plan, on top of the month', async () => {
    const ws = await onPro('yearly', `now() + interval '10 days'`, PRO.yearly);
    await q(`SELECT public.billing_account_renew($1)`, [ws]);
    const reprice = BIZ.yearly - PRO.yearly;
    expect(await quote(ws)).toMatchObject({ cost_minor: MONTH, prepaid_minor: PRO.yearly, next_price_minor: BIZ.yearly, reprice_minor: reprice });
    await credit(ws, MONTH + reprice);
    expect(await upgrade(ws)).toMatchObject({ amount_minor: MONTH, reprice_minor: reprice, balance_minor: 0, next_period_prepaid_minor: BIZ.yearly });
  });

  it('U5 an upgrade paid online in the last month is settled at the price quoted then', async () => {
    const ws = await onPro('yearly', `now() + interval '10 days'`);
    const row = await one(
      `INSERT INTO public.billing_account_payments
         (workspace_id, provider, currency, amount_minor, net_minor, tax_minor, purpose, purpose_detail, provider_ref)
       VALUES ($1, 'stripe', 'USD', $2, $2, 0, 'upgrade', $3, $4) RETURNING id`,
      [ws, MONTH, JSON.stringify({ plan_id: bizId, billing_interval: 'yearly', quoted_charge_minor: MONTH }), `cs_${randomUUID().slice(0, 12)}`],
    );
    await q(`SELECT public.billing_account_record_verification($1, $2, 'USD', $3)`, [row.id, MONTH, `pi_${randomUUID().slice(0, 12)}`]);
    const settled = await fn(`SELECT public.billing_account_settle_payment($1) AS r`, [row.id]);
    expect(settled).toMatchObject({ balance_minor: 0, purpose_result: { action: 'upgraded', amount_minor: MONTH } });
    expect(await planOf(ws)).toBe(bizId);
  });

  it('A only service_role reaches the function, which keeps its options', async () => {
    const f = await one(
      `SELECT p.prosecdef, p.provolatile, p.proconfig,
              has_function_privilege('service_role', p.oid, 'EXECUTE') AS service,
              has_function_privilege('anon', p.oid, 'EXECUTE') AS anon,
              has_function_privilege('authenticated', p.oid, 'EXECUTE') AS authenticated
         FROM pg_proc p WHERE p.oid = 'public.billing_account_upgrade_cost(uuid, uuid, timestamptz)'::regprocedure`);
    expect(f).toEqual({
      prosecdef: true, provolatile: 's', proconfig: ['search_path=public, pg_temp'], service: true, anon: false, authenticated: false,
    });
  });
});
