/**
 * A Paddle refund (or chargeback) reported before the payment it is about was
 * recorded here (server/routes/billing.ts, account/index.ts
 * findAccountPaymentByProviderPayment).
 *
 * Paddle's adjustment names only its transaction. `provider_payment_id` is
 * written when a payment is confirmed; until then the transaction id is on
 * the payment as its checkout reference (`provider_ref`). So:
 *
 *   - the refund of a payment that is not settled yet is ours: it is answered
 *     500, never acknowledged, and Paddle's next delivery of it takes the
 *     money back once the payment is settled;
 *   - the refund of a charge on one of our saved cards that is not on record
 *     yet (its subscription is our card's) is answered 500 for the same
 *     reason, unless the card's workspace is gone;
 *   - a refund that names nothing of ours is acknowledged, as before.
 *
 * The real router, Paddle provider and event claim; only the database is
 * stood in for.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import crypto from 'node:crypto';
import express from 'express';

type Row = Record<string, unknown>;

const WS = '11111111-1111-4111-8111-111111111111';
const PAYMENT = 'aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa';
const SECRET = 'pdl_ntfset_refund_before_payment';

const h = vi.hoisted(() => ({
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  /** A table whose read fails. */
  failing: null as string | null,
  refunds: [] as Array<Record<string, unknown>>,
}));

function fakeClient() {
  return {
    from(table: string) {
      let op: 'select' | 'insert' | 'update' = 'select';
      let payload: Row = {};
      const filters: Array<[string, unknown]> = [];
      const rows = () => (h.tables[table] ??= []);
      const run = (): { data: Row[] | null; error: { code?: string; message: string } | null } => {
        if (h.failing === table && op === 'select') return { data: null, error: { message: 'read failed' } };
        if (op === 'insert') {
          if (rows().some((r) => r.provider_name === payload.provider_name && r.provider_event_id === payload.provider_event_id)) {
            return { data: null, error: { code: '23505', message: 'duplicate key value' } };
          }
          const row = { id: `event-${rows().length + 1}`, created_at: new Date().toISOString(), ...payload };
          rows().push(row);
          return { data: [row], error: null };
        }
        const hits = rows().filter((r) => filters.every(([column, value]) => r[column] === value));
        if (op === 'update') for (const r of hits) Object.assign(r, payload);
        return { data: hits.map((r) => ({ ...r })), error: null };
      };
      const one = async () => {
        const { data, error } = run();
        return { data: data?.[0] ?? null, error };
      };
      const b: Record<string, unknown> = {
        select: () => b,
        order: () => b,
        limit: () => b,
        insert: (row: Row) => { op = 'insert'; payload = row; return b; },
        update: (row: Row) => { op = 'update'; payload = row; return b; },
        eq: (column: string, value: unknown) => { filters.push([column, value]); return b; },
        single: one,
        maybeSingle: one,
        then: (resolve: (v: unknown) => unknown) => resolve(run()),
      };
      return b;
    },
    // billing_account_refund_payment (264): refuses a payment that is not settled.
    rpc: async (name: string, args: Row) => {
      if (name !== 'billing_account_refund_payment') return { data: null, error: { message: `unexpected ${name}` } };
      const payment = h.tables.billing_account_payments.find((p) => p.id === args.p_payment_id);
      if (payment?.status !== 'succeeded') return { data: null, error: { message: 'billing_refund_unsettled_payment' } };
      h.refunds.push(args);
      return { data: { replayed: false, ledger_id: 'l1', debited_minor: args.p_amount_minor, shortfall_minor: 0 }, error: null };
    },
  };
}

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../../server/lib/serviceClient.js', () => ({ serviceClientFor: () => fakeClient() }));
vi.mock('../../../../server/services/billing/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../../server/services/billing/index.js')>()),
  resolvePlatformBillingConfig: async (_u: string, _k: string, name: string) => ({ provider: name, webhook_secret: SECRET }),
}));

const { billingWebhookRouter } = await import('../../../../server/routes/billing.js');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: unknown }).serverConfig = { supabaseUrl: 'http://db', supabaseServiceRoleKey: 'k' };
  next();
});
app.use('/api/billing/webhook', billingWebhookRouter);
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

/** One signed Paddle notification, delivered. */
function deliver(provider: string, event: Row): Promise<{ status: number; json: Row }> {
  const body = JSON.stringify(event);
  const ts = Math.floor(Date.now() / 1000);
  const h1 = crypto.createHmac('sha256', SECRET).update(`${ts}:${body}`).digest('hex');
  const port = (server.address() as import('node:net').AddressInfo).port;
  return new Promise((resolve, reject) => {
    const req = http.request({
      host: '127.0.0.1', port, path: `/api/billing/webhook/${provider}`, method: 'POST',
      headers: { 'content-type': 'application/json', 'paddle-signature': `ts=${ts};h1=${h1}`, connection: 'close' },
    }, (res) => {
      let data = '';
      res.on('data', (c) => (data += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, json: JSON.parse(data || '{}') }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** An approved refund as Paddle reports it: the transaction (and its subscription), nothing of ours. */
const refund = (over: Row = {}): Row => ({
  event_id: `evt_${crypto.randomUUID()}`,
  event_type: 'adjustment.updated',
  data: {
    id: 'adj_1', action: 'refund', status: 'approved', transaction_id: 'txn_1', subscription_id: null,
    currency_code: 'USD', totals: { total: '6000', tax: '1000' }, ...over,
  },
});

const payment = (over: Row = {}): Row => ({
  id: PAYMENT, workspace_id: WS, provider: 'paddle', currency: 'USD', amount_minor: 5000, net_minor: 5000, tax_minor: 0,
  purpose: 'topup', purpose_detail: {}, purpose_result: null, status: 'pending', source: 'checkout',
  provider_ref: 'txn_1', provider_payment_id: null, ...over,
});

let warn: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  h.tables = {
    billing_account_payments: [], billing_account_cards: [], billing_events: [], provider_configs: [], workspaces: [{ id: WS }],
  };
  h.failing = null;
  h.refunds = [];
  warn?.mockRestore();
  warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  vi.spyOn(console, 'error').mockImplementation(() => undefined);
});

describe('a refund before its payment is recorded', () => {
  it.each(['paddle', 'paddle_sandbox'])('%s: not acknowledged; the next delivery takes the money back once the payment is settled', async (provider) => {
    const row = payment({ provider });
    h.tables.billing_account_payments = [row];

    expect((await deliver(provider, refund())).status).toBe(500);
    expect(h.refunds).toEqual([]);
    expect(h.tables.billing_events).toMatchObject([{ workspace_id: WS, provider_event_id: 'adjustment_adj_1_approved', status: 'failed' }]);
    // Still unsettled: asked for again.
    expect((await deliver(provider, refund())).status).toBe(500);

    Object.assign(row, { status: 'succeeded', provider_payment_id: 'txn_1' });
    expect(await deliver(provider, refund())).toEqual({ status: 200, json: { received: true } });
    expect(h.refunds).toEqual([{ p_payment_id: PAYMENT, p_refund_id: 'adj_1', p_amount_minor: 5000 }]);
    expect(await deliver(provider, refund())).toEqual({ status: 200, json: { received: true, duplicate: true } });
    expect(h.refunds).toHaveLength(1);
  });

  it('a chargeback is kept the same way', async () => {
    h.tables.billing_account_payments = [payment()];
    expect((await deliver('paddle', refund({ action: 'chargeback' }))).status).toBe(500);
  });

  it('an attempt that was given up on may still be settled, so its refund waits too', async () => {
    h.tables.billing_account_payments = [payment({ status: 'expired' })];
    expect((await deliver('paddle', refund())).status).toBe(500);
  });

  it("another gateway's payment with the same reference is not taken for it", async () => {
    h.tables.billing_account_payments = [payment({ provider: 'paddle_sandbox' })];
    expect(await deliver('paddle', refund())).toEqual({ status: 200, json: { received: true, ignored: true } });
  });
});

describe('a refund of a charge on a saved card that is not on record yet', () => {
  const card = { provider: 'paddle', subscription_id: 'sub_1', workspace_id: WS };

  it('is not acknowledged while the charge is missing, then takes the money back', async () => {
    h.tables.billing_account_cards = [card];
    expect((await deliver('paddle', refund({ subscription_id: 'sub_1' }))).status).toBe(500);
    // Nothing is claimed, so the delivery that finds the charge is not a duplicate.
    expect(h.tables.billing_events).toEqual([]);

    h.tables.billing_account_payments = [payment({ status: 'succeeded', source: 'card_renewal', provider_payment_id: 'txn_1' })];
    expect(await deliver('paddle', refund({ subscription_id: 'sub_1' }))).toEqual({ status: 200, json: { received: true } });
    expect(h.refunds).toHaveLength(1);
  });

  it('of a workspace that is gone is kept for a person and acknowledged: that charge is never recorded', async () => {
    h.tables.billing_account_cards = [card];
    h.tables.workspaces = [];
    expect(await deliver('paddle', refund({ subscription_id: 'sub_1' }))).toEqual({ status: 200, json: { received: true, ignored: true } });
    expect(h.tables.billing_events).toMatchObject([{ status: 'success', metadata: { review: 'no_account_payment_or_card' } }]);
  });

  it('whether it is ours cannot be read right now: 500', async () => {
    h.tables.billing_account_cards = [card];
    h.failing = 'workspaces';
    expect((await deliver('paddle', refund({ subscription_id: 'sub_1' }))).status).toBe(500);
    expect(h.tables.billing_events).toEqual([]);
  });

  it("another installation's subscription is acknowledged and left alone", async () => {
    h.tables.billing_account_cards = [card];
    expect(await deliver('paddle', refund({ subscription_id: 'sub_other' }))).toEqual({ status: 200, json: { received: true, ignored: true } });
    expect(h.tables.billing_events).toEqual([]);
    expect(warn.mock.calls.flat().join(' ')).toContain('REVIEW');
  });
});
