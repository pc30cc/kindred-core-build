/**
 * Open checkouts the job asks about (server/services/billing/account/recheck.ts):
 * when one is due, what is sent to the gateway, and that only a confirmation
 * has an effect. The bookings themselves run on PostgreSQL in
 * src/test/integration/simpleBillingRecheck.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  rows: [] as Array<Record<string, unknown>>,
  updates: [] as unknown[],
  rpc: vi.fn(),
  verify: vi.fn(),
  lease: { acquire: vi.fn(async () => true), release: vi.fn(async () => undefined) },
}));

vi.mock('../../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    rpc: (...a: unknown[]) => h.rpc(...a),
    from: () => {
      const tests: Array<(r: Record<string, unknown>) => boolean> = [];
      const b: Record<string, unknown> = {};
      const self = (test?: (r: Record<string, unknown>) => boolean) => { if (test) tests.push(test); return b; };
      b.select = () => self();
      b.order = () => self();
      b.update = (patch: unknown) => { h.updates.push(patch); return self(); };
      b.eq = (k: string, v: unknown) => self((r) => r[k] === v);
      b.gt = (k: string, v: string) => self((r) => String(r[k]) > v);
      b.lte = (k: string, v: string) => self((r) => String(r[k]) <= v);
      b.is = (k: string, v: unknown) => self((r) => (r[k] ?? null) === v);
      b.not = (k: string, _op: string, v: unknown) => self((r) => (r[k] ?? null) !== v);
      b.in = (k: string, v: unknown[]) => self((r) => v.includes(r[k]));
      b.limit = () => self();
      b.maybeSingle = async () => ({ data: null, error: null });
      b.then = (resolve: (v: unknown) => unknown) => resolve({ data: h.rows.filter((r) => tests.every((t) => t(r))), error: null });
      return b;
    },
  }),
}));
vi.mock('../../../../server/services/billing/index.js', () => {
  const provider = (name: string) => ({ name, verifyPayment: (_c: unknown, params: unknown) => h.verify(name, params) });
  return { getProvider: provider, resolveNamedBillingConfig: async (_u: string, _k: string, _w: string, name: string) => ({ provider: provider(name), config: {} }) };
});
vi.mock('../../../../server/services/observability/tickerLease.js', () => ({
  acquireTickerLease: h.lease.acquire,
  releaseTickerLease: h.lease.release,
}));

const { isRecheckDue, recheckOpenCheckouts } = await import('../../../../server/services/billing/account/recheck.js');
const { runSimpleBillingRecheck } = await import('../../../../server/services/billing/account/job.js');
const { verifyAccountPayment } = await import('../../../../server/services/billing/account/index.js');

const CFG = { supabaseUrl: 'u', supabaseServiceRoleKey: 'k' } as never;
const NOW = Date.parse('2026-12-24T12:00:00Z');
const MIN = 60_000;
const ago = (minutes: number) => new Date(NOW - minutes * MIN).toISOString();

let n = 0;
function payment(over: Record<string, unknown> = {}): Record<string, unknown> {
  n += 1;
  return {
    id: `p${n}`, workspace_id: `w${n}`, provider: 'zarinpal', currency: 'IRR', amount_minor: 1_100_000, net_minor: 1_000_000, tax_minor: 100_000,
    purpose: 'topup', purpose_detail: {}, status: 'pending', source: 'checkout', provider_ref: `A-${n}`, verified_at: null, created_at: ago(20), ...over,
  };
}
const asked = () => h.verify.mock.calls.map(([name, params]) => [name, params]);

beforeEach(() => {
  h.rows = [];
  h.updates = [];
  h.rpc.mockReset().mockResolvedValue({ data: { replayed: true, ledger_id: null, payment_id: 'x' }, error: null });
  h.verify.mockReset().mockResolvedValue({ verified: false, providerRef: '', status: 'pending' });
  h.lease.acquire.mockReset().mockResolvedValue(true);
  h.lease.release.mockReset().mockResolvedValue(undefined);
});

describe('when an open checkout is asked about', () => {
  it('never in its first 15 minutes or after a day; each pass in the first hour, then once an hour', () => {
    const due = (minutes: number) => isRecheckDue(ago(minutes), NOW);
    expect([0, 14.9, 24 * 60, 30 * 60].map(due)).toEqual([false, false, false, false]);
    expect([15, 20, 25, 59].map(due)).toEqual([true, true, true, true]);
    // A pass every 5 minutes meets each later hour exactly once.
    const passes = Array.from({ length: (24 * 60) / 5 }, (_, i) => 2 + i * 5).filter((m) => m > 60 && due(m));
    expect(passes).toHaveLength(23);
    expect(isRecheckDue('not a date', NOW)).toBe(false);
  });
});

describe('what is asked', () => {
  it('the gateway gets the stored reference and the server amount, as on the return', async () => {
    h.rows = [
      payment({ id: 'zp', provider: 'zarinpal', provider_ref: 'AUTH' }),
      payment({ id: 'zb', provider: 'zibal', provider_ref: '991' }),
      payment({ id: 'np', provider: 'nextpay', provider_ref: 'T1' }),
      payment({ id: 'idp', provider: 'idpay', provider_ref: 'I1' }),
    ];
    const report = await recheckOpenCheckouts(CFG, NOW);
    expect(report).toMatchObject({ asked: 4, settled: 0, errors: [] });
    const params = Object.fromEntries(asked()) as Record<string, Record<string, string>>;
    expect(params.zarinpal).toMatchObject({ Authority: 'AUTH', amount: '1100000' });
    expect(params.zibal).toMatchObject({ trackId: '991' });
    expect(params.nextpay).toMatchObject({ trans_id: 'T1' });
    expect(params.idpay).toMatchObject({ id: 'I1', order_id: 'idp' });
  });

  it('never SEP, PayPing, a card gateway, Apirone, a payment without a reference, another status or a card charge', async () => {
    h.rows = [
      ...['sep_shaparak', 'payping', 'paddle', 'stripe', 'paypal', 'apirone', 'internal_test'].map((provider) => payment({ provider })),
      payment({ provider_ref: null }),
      payment({ status: 'expired' }),
      payment({ status: 'failed' }),
      payment({ source: 'card_charge' }),
      payment({ created_at: ago(5) }),
      payment({ created_at: ago(25 * 60) }),
    ];
    expect(await recheckOpenCheckouts(CFG, NOW)).toMatchObject({ asked: 0, settled: 0 });
    expect(h.verify).not.toHaveBeenCalled();
    expect(h.rpc).not.toHaveBeenCalled();
  });

  it('at most 50 a pass, one of each workspace before the second of another', async () => {
    h.rows = [...Array.from({ length: 60 }, () => payment({ workspace_id: 'busy' })), payment({ workspace_id: 'other', provider_ref: 'OTHER' })];
    expect((await recheckOpenCheckouts(CFG, NOW)).asked).toBe(50);
    expect((asked()[1][1] as Record<string, string>).Authority).toBe('OTHER');
  });

  it('a gateway that does not answer is left alone for the rest of the pass, the others are asked', async () => {
    h.rows = [payment(), payment(), payment({ provider: 'zibal' }), payment({ provider: 'zibal' })];
    h.verify.mockImplementation(async (name: string) => {
      if (name === 'zarinpal') throw new Error('ZarinPal gateway unreachable: no answer within 20 s');
      return { verified: false, providerRef: '', status: 'pending' };
    });
    await recheckOpenCheckouts(CFG, NOW);
    expect(asked().map(([name]) => name)).toEqual(['zarinpal', 'zibal', 'zibal']);
  });
});

describe('only a confirmation has an effect', () => {
  it.each([
    ['not paid', { verified: false, providerRef: '', status: 'failed' }],
    ['cancelled', { verified: false, providerRef: '', status: 'canceled' }],
    ['another amount', { verified: true, providerRef: 'R', amount: 5, status: 'success' }],
  ])('%s leaves the payment as it is; the same answer on the return ends it', async (_name, answer) => {
    const row = payment();
    h.rows = [row];
    h.verify.mockResolvedValue(answer);
    expect(await recheckOpenCheckouts(CFG, NOW)).toMatchObject({ asked: 1, settled: 0, errors: [] });
    expect(h.updates).toEqual([]);
    expect(h.rpc).not.toHaveBeenCalled();

    await verifyAccountPayment(CFG, { payment: row as never, providerConfig: {} as never, params: { Authority: String(row.provider_ref) } });
    expect(h.updates).toHaveLength(1);
  });

  it('a recorded confirmation is booked without asking, whatever the gateway; one that fails does not stop the next', async () => {
    h.rows = [payment({ id: 'a', provider: 'sep_shaparak', verified_at: ago(18) }), payment({ id: 'b', provider: 'zarinpal', verified_at: ago(18) })];
    h.rpc.mockImplementation(async (_fn: string, args: { p_payment_id: string }) => (args.p_payment_id === 'a'
      ? { data: null, error: { message: 'billing_account_currency_mismatch' } }
      : { data: { replayed: true, payment_id: 'b' }, error: null }));
    const report = await recheckOpenCheckouts(CFG, NOW);
    expect(h.verify).not.toHaveBeenCalled();
    expect(h.rpc.mock.calls.map(([fn, args]) => [fn, args.p_payment_id])).toEqual([['billing_account_settle_payment', 'a'], ['billing_account_settle_payment', 'b']]);
    expect(report.errors).toHaveLength(1);
  });
});

describe('the job step', () => {
  it('runs under its own lease and releases it; skips while another process holds it', async () => {
    expect(await runSimpleBillingRecheck(CFG)).toMatchObject({ asked: 0, settled: 0 });
    expect(h.lease.acquire).toHaveBeenCalledWith(CFG, 'simple_billing_recheck');
    expect(h.lease.release).toHaveBeenCalledWith(CFG, 'simple_billing_recheck');
    h.lease.acquire.mockResolvedValue(false);
    expect(await runSimpleBillingRecheck(CFG)).toMatchObject({ skipped: true });
  });
});
