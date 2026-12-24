// @vitest-environment node
/**
 * Open checkouts the job asks the gateway about
 * (server/services/billing/account/recheck.ts) against the real migration
 * chain in postgres-only mode. ZarinPal's API is answered here; the mails are
 * counted in the outbox.
 *
 *   R1 the gateway did not answer on the customer's return: the payment stays
 *      pending; once it answers, the job books it as the return would (the
 *      balance, one receipt, the plan opens);
 *   R2 two passes and the customer's own return at the same moment book once:
 *      one ledger row, the balance once, one receipt mail;
 *   R3 "not paid" and a gateway that is down leave the row unchanged;
 *   R4 a payment whose confirmation is recorded but not booked is booked
 *      without asking the gateway.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
if (process.env.REQUIRE_BILLING_DB === '1' && !DSN) {
  throw new Error('REQUIRE_BILLING_DB=1 but TEST_DATABASE_URL is not set — the open checkout suite is mandatory.');
}
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
let chain: FullChainDatabase;
let config: never;
let account: typeof import('../../../server/services/billing/account/index');
let recheck: typeof import('../../../server/services/billing/account/recheck');
let billing: typeof import('../../../server/services/billing/index');
const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

/** ZarinPal: 100 for the first verify of a paid authority, 101 after it, -51 while unpaid, an HTML 502 while down. */
const zarinpal = { down: false, paid: new Map<string, number>(), taken: new Set<string>(), asked: [] as string[] };
const realFetch = globalThis.fetch;

async function answer(url: string, init?: RequestInit): Promise<Response> {
  if (!url.endsWith('/pg/v4/payment/verify.json')) throw new Error(`outbound request refused by the test: ${url}`);
  const body = JSON.parse(String(init?.body)) as { authority: string; amount: number; merchant_id: string };
  zarinpal.asked.push(body.authority);
  await new Promise((r) => setTimeout(r, 20));
  if (zarinpal.down) return new Response('<html>Bad gateway</html>', { status: 502 });
  const refId = zarinpal.paid.get(body.authority);
  if (!refId) return Response.json({ data: [], errors: { code: -51, message: 'Session is not valid, session is not active paid try.' } });
  const code = zarinpal.taken.has(body.authority) ? 101 : 100;
  zarinpal.taken.add(body.authority);
  return Response.json({ data: { code, ref_id: refId }, errors: [] });
}

let seq = 0;
async function checkout(over: { purpose?: string; detail?: Row; minutesAgo?: number } = {}): Promise<{ ws: string; id: string; authority: string }> {
  const owner = randomUUID();
  const ws = randomUUID();
  await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `owner-${owner.slice(0, 6)}@test.local`]);
  await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, `shop-${ws.slice(0, 6)}`, owner]);
  await q(`SELECT public.billing_account_ensure($1, 'IRR')`, [ws]);
  seq += 1;
  const authority = `A${String(seq).padStart(35, '0')}`;
  const row = await one(
    `INSERT INTO public.billing_account_payments
       (workspace_id, provider, currency, amount_minor, net_minor, tax_minor, tax_percent, purpose, purpose_detail, provider_ref, created_by, created_at)
     VALUES ($1, 'zarinpal', 'IRR', 5500000, 5000000, 500000, 10, $2, $3, $4, $5, now() - make_interval(mins => $6)) RETURNING id`,
    [ws, over.purpose ?? 'topup', JSON.stringify(over.detail ?? {}), authority, owner, over.minutesAgo ?? 20],
  );
  return { ws, id: String(row.id), authority };
}

/** The customer's return, as the route asks (routes/billingAccount.ts, …/verify). */
async function customerReturn(p: { ws: string; id: string; authority: string }) {
  const payment = (await account.readAccountPayment(config, p.id))!;
  const gateway = (await billing.resolveNamedBillingConfig('', '', p.ws, 'zarinpal'))!;
  return account.verifyAccountPayment(config, { payment, providerConfig: gateway.config, params: { Authority: p.authority, Status: 'OK' } });
}

const paymentRow = (id: string) => one(`SELECT * FROM public.billing_account_payments WHERE id = $1`, [id]);
const ledger = (ws: string) => q(`SELECT kind, amount_minor FROM public.billing_account_ledger WHERE workspace_id = $1 ORDER BY created_at, kind`, [ws]);
const balance = async (ws: string) => Number((await one(`SELECT balance_minor FROM public.billing_accounts WHERE workspace_id = $1`, [ws])).balance_minor);
/** Receipt mails handed to the outbox. */
const receipts = async (ws: string) =>
  (await q(`SELECT 1 FROM public.email_outbox WHERE workspace_id = $1 AND template_slug = 'billing_payment_receipt'`, [ws])).length;

suite('open checkouts the job asks about (real PostgreSQL, whole chain)', () => {
  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `simplebilling_recheck_${Date.now()}`);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      APP_BASE_URL: 'http://127.0.0.1:5173',
    });
    delete process.env.DATABASE_MODE;
    await q(`UPDATE public.platform_settings SET region_mode = 'iran'`);
    await q(`INSERT INTO public.billing_provider_credentials (provider_name, config) VALUES ('zarinpal', $1::jsonb)
             ON CONFLICT (provider_name) DO UPDATE SET config = EXCLUDED.config`,
    [JSON.stringify({ merchant_id: '00000000-0000-4000-8000-000000000001', currency: 'IRR' })]);
    globalThis.fetch = ((input: Parameters<typeof fetch>[0], init?: RequestInit) =>
      answer(typeof input === 'string' ? input : input instanceof URL ? input.href : input.url, init)) as typeof fetch;
    const { loadConfig } = await import('../../../server/config.js');
    config = loadConfig() as never;
    account = await import('../../../server/services/billing/account/index');
    recheck = await import('../../../server/services/billing/account/recheck');
    billing = await import('../../../server/services/billing/index');
  }, 600_000);

  afterAll(async () => {
    globalThis.fetch = realFetch;
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer();
    await chain?.drop();
  });

  beforeEach(async () => {
    // Each test starts with its own open checkouts only.
    await q(`UPDATE public.billing_account_payments SET status = 'expired' WHERE status = 'pending'`);
    zarinpal.down = false;
    zarinpal.asked.length = 0;
  });

  it('R1 a plan the customer paid while the gateway was down opens on the next pass', async () => {
    const plan = await one(
      `INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, is_free, is_hidden, sort_order)
       VALUES ('Pro R1', 'pro-r1', '{"IRR":{"monthly":5000000,"yearly":50000000}}', '{"max_agents":5}', true, false, false, 10) RETURNING id`,
    );
    const p = await checkout({ purpose: 'plan', detail: { plan_id: plan.id, billing_interval: 'monthly', quoted_price_minor: 5_000_000 } });
    zarinpal.paid.set(p.authority, 1001);
    zarinpal.down = true;
    await expect(customerReturn(p)).rejects.toThrow(/unreachable/);
    expect(await recheck.recheckOpenCheckouts(config)).toMatchObject({ asked: 1, settled: 0, errors: [] });
    expect((await paymentRow(p.id)).status).toBe('pending');

    zarinpal.down = false;
    expect(await recheck.recheckOpenCheckouts(config)).toMatchObject({ asked: 1, settled: 1, errors: [] });
    expect(await paymentRow(p.id)).toMatchObject({ status: 'succeeded', provider_payment_id: '1001' });
    expect((await ledger(p.ws)).map((r) => [r.kind, Number(r.amount_minor)])).toEqual(expect.arrayContaining([['topup', 5_000_000]]));
    expect(await balance(p.ws)).toBe(0);
    const sub = await one(`SELECT plan_id, status FROM public.workspace_subscriptions WHERE workspace_id = $1`, [p.ws]);
    expect(sub).toMatchObject({ plan_id: plan.id, status: 'active' });
    await vi.waitFor(async () => expect(await receipts(p.ws)).toBe(1), { timeout: 10_000 });
    // Booked: nobody asks about it again.
    expect(await recheck.recheckOpenCheckouts(config)).toMatchObject({ asked: 0, settled: 0 });
  });

  it('R2 two passes and the customer\'s return at the same moment book once', async () => {
    const paid = [];
    for (let i = 0; i < 5; i += 1) {
      const p = await checkout();
      zarinpal.paid.set(p.authority, 2000 + i);
      paid.push(p);
    }
    const [a, b, ...returns] = await Promise.all([
      recheck.recheckOpenCheckouts(config),
      recheck.recheckOpenCheckouts(config),
      ...paid.map(customerReturn),
    ]);
    expect([...a.errors, ...b.errors]).toEqual([]);
    expect(returns.map((r) => r.status)).toEqual(paid.map(() => 'succeeded'));
    for (const p of paid) {
      expect((await ledger(p.ws)).map((r) => [r.kind, Number(r.amount_minor)])).toEqual([['topup', 5_000_000]]);
      expect(await balance(p.ws)).toBe(5_000_000);
      await vi.waitFor(async () => expect(await receipts(p.ws)).toBeGreaterThan(0), { timeout: 10_000 });
    }
    // Any second receipt would have been on its way by now.
    await new Promise((r) => setTimeout(r, 300));
    for (const p of paid) expect(await receipts(p.ws)).toBe(1);
  });

  it('R3 "not paid" and a silent gateway leave the row exactly as it is', async () => {
    const [x, y] = [await checkout(), await checkout()];
    const before = [await paymentRow(x.id), await paymentRow(y.id)];
    expect(await recheck.recheckOpenCheckouts(config)).toMatchObject({ asked: 2, settled: 0, errors: [] });
    zarinpal.down = true;
    zarinpal.asked.length = 0;
    expect(await recheck.recheckOpenCheckouts(config)).toMatchObject({ settled: 0, errors: [] });
    expect(zarinpal.asked).toHaveLength(1);
    expect([await paymentRow(x.id), await paymentRow(y.id)]).toEqual(before);
    expect(await ledger(x.ws)).toEqual([]);
  });

  it('R4 a recorded confirmation is booked without asking the gateway', async () => {
    const p = await checkout();
    await account.recordAccountPaymentVerification(config, { paymentId: p.id, amountMinor: 5_500_000, currency: 'IRR', providerPaymentId: '4001' });
    zarinpal.down = true;
    expect(await recheck.recheckOpenCheckouts(config)).toMatchObject({ asked: 0, settled: 1, errors: [] });
    expect(zarinpal.asked).toEqual([]);
    expect(await balance(p.ws)).toBe(5_000_000);
  });
});
