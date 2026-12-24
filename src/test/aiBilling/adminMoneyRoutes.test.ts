/* eslint-disable @typescript-eslint/no-explicit-any -- the Supabase double is intentionally loose. */
/**
 * Super Admin's money routes of the AI billing (/api/ai-billing/admin):
 *  - an amount, a rate or a multiplier is a positive number, else 400 and
 *    nothing is written: never a credit of zero recorded as a deduction, never
 *    a database error for a typing mistake;
 *  - the health page compares a wallet with the lots the wallet is made of.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

type Row = Record<string, any>;
let tables: Record<string, Row[]> = {};
let rpcError = '';
/** The table whose reads fail. */
let unreadable = '';
let edition = 'iran';
const rpc = vi.fn(async (_fn: string, _args: Row) => (rpcError ? { data: null, error: { message: rpcError } } : { data: 'id-1', error: null }));

function from(table: string) {
  const filters: Array<(r: Row) => boolean> = [];
  let limit = 1000;
  const run = () => {
    if (table === unreadable) return { data: null, error: { message: 'statement timeout' }, count: null };
    const rows = (tables[table] ?? []).filter((r) => filters.every((f) => f(r)));
    return { data: rows.slice(0, limit), error: null, count: rows.length };
  };
  const q: any = {
    select: () => q,
    order: () => q,
    limit: (n: number) => { limit = n; return q; },
    eq: (c: string, v: unknown) => { filters.push((r) => r[c] === v); return q; },
    in: (c: string, v: unknown[]) => { filters.push((r) => v.includes(r[c])); return q; },
    is: (c: string, v: unknown) => { filters.push((r) => (r[c] ?? null) === v); return q; },
    gt: (c: string, v: string) => { filters.push((r) => String(r[c]) > v); return q; },
    gte: (c: string, v: string) => { filters.push((r) => String(r[c]) >= v); return q; },
    lt: (c: string, v: string) => { filters.push((r) => String(r[c]) < v); return q; },
    range: (a: number, b: number) => { filters.push((r) => { const i = (tables[table] ?? []).indexOf(r); return i >= a && i <= b; }); return q; },
    maybeSingle: async () => { const { data, error } = run(); return { data: data?.[0] ?? null, error }; },
    insert: async () => ({ data: null, error: null }),
    then: (ok: any, bad: any) => Promise.resolve(run()).then(ok, bad),
  };
  return q;
}
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => ({ from, rpc }) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  requirePlatformAdmin: async () => 'admin-1',
  serverConfigOf: () => ({}),
}));
vi.mock('../../../server/services/billing/edition.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getPlatformEdition: async () => edition,
}));

let server: http.Server;
beforeAll(async () => {
  const { aiBillingRouter } = await import('../../../server/routes/aiBilling.js');
  const app = express();
  app.use(express.json(), aiBillingRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
}, 60_000);
afterAll(() => new Promise((r) => server.close(r)));
beforeEach(() => {
  tables = {};
  rpcError = '';
  unreadable = '';
  edition = 'iran';
  rpc.mockClear();
});

const call = async (path: string, body?: unknown) => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/admin${path}`, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  return { status: res.status, body: await res.json() as any };
};
const NOT_POSITIVE = ['abc', '', ' ', '-400', -400, 0, '0', '0.0000001', '1,000', '1'.repeat(30), 'NaN', 'Infinity'];
const command = { reason: 'correction', commandKey: 'cmd-123456' };

describe('a read that failed is an error, never an empty list or a zero', () => {
  it.each([
    ['/pricing', 'ai_rate_cards'], ['/pricing', 'ai_exchange_rates'], ['/pricing', 'ai_sell_policies'],
    ['/overview', 'ai_runs'], ['/overview', 'ai_run_settlements'],
    ['/runs', 'ai_runs'], ['/runs/run-1', 'ai_runs'], ['/runs/run-1', 'ai_usage_events'], ['/runs/run-1', 'ai_run_settlements'],
    ['/health', 'ai_runs'], ['/health', 'ai_usage_event_conflicts'], ['/health', 'workspace_ai_reservations'], ['/health', 'ai_billing_audit_log'], ['/health', 'ai_usage_events'],
  ])('%s without %s', async (path, table) => {
    tables = { ai_runs: [{ id: 'run-1', workspace_id: null }] };
    expect((await call(path)).status).toBe(200);
    unreadable = table;
    expect((await call(path)).status).toBe(500);
  });
});

describe('a typed amount', () => {
  it.each(['ADJUSTMENT', 'PURCHASE'])('of a credit (%s) is a positive number, else 400 and nothing is written', async (kind) => {
    for (const amount of NOT_POSITIVE) {
      const res = await call('/workspaces/ws-1/credit', { ...command, kind, amount });
      expect([amount, res.status, res.body]).toEqual([amount, 400, { error: 'invalid_amount' }]);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect((await call('/workspaces/ws-1/credit', { ...command, kind, amount: ' 1500.5 ' })).status).toBe(200);
    expect(rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_workspace_id: 'ws-1', p_amount: '1500.5' });
  });

  it('of a refund is a positive number, else 400 and nothing is written', async () => {
    for (const amount of NOT_POSITIVE) {
      const res = await call('/runs/run-1/refund', { ...command, amount });
      expect([amount, res.status, res.body]).toEqual([amount, 400, { error: 'invalid_amount' }]);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect((await call('/runs/run-1/refund', { ...command, amount: 1e5 })).status).toBe(200);
    expect(rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_run_id: 'run-1', p_amount: '100000' });
  });

  it('a run that charged nothing has nothing to refund: 400, not an internal error', async () => {
    rpcError = 'nothing_to_refund';
    expect(await call('/runs/run-1/refund', { ...command, amount: 10 })).toMatchObject({ status: 400, body: { error: 'nothing_to_refund' } });
  });
});

describe('a typed price', () => {
  it('of a model is a number from 0 up, per a positive number of units, else 400', async () => {
    const card = (component: Row) => call('/pricing/rate-cards', { provider: 'openai', modelKey: 'm', components: [{ component_type: 'INPUT_TOKENS', ...component }, { component_type: 'OUTPUT_TOKENS', unit_amount: '1' }] });
    for (const component of [{ unit_amount: '' }, { unit_amount: 'abc' }, { unit_amount: '-1' }, { unit_amount: '1', per_units: 0 }, { unit_amount: '1', per_units: 'x' }]) {
      expect([component, await card(component)]).toEqual([component, { status: 400, body: { error: 'invalid_price' } }]);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect((await card({ unit_amount: '0.10' })).status).toBe(200);
    expect((await card({ unit_amount: 0 })).status).toBe(200);
    expect(rpc.mock.calls.map(([, args]) => args.p_components[0])).toEqual(['0.1', '0'].map((unit_amount) => (
      { component_type: 'INPUT_TOKENS', unit: 'TOKEN', unit_amount, per_units: '1000000' })));
  });

  it('is given for every component the model is billed on, else 400', async () => {
    const card = (modelKey: string, ...types: string[]) => call('/pricing/rate-cards', {
      provider: 'openai', modelKey, components: types.map((component_type) => ({ component_type, unit_amount: '0.02' })),
    });
    for (const res of [
      await card('text-embedding-3-small', 'INPUT_TOKENS', 'OUTPUT_TOKENS'), await card('gpt-6-luna', 'INPUT_TOKENS'), await card('gpt-6-luna', 'EMBEDDING_TOKENS'),
    ]) expect(res).toMatchObject({ status: 400, body: { error: 'invalid_input', fields: { components: [expect.any(String)] } } });
    expect(rpc).not.toHaveBeenCalled();
    expect((await card('text-embedding-3-small', 'EMBEDDING_TOKENS')).status).toBe(200);
    expect((await card('gpt-6-luna', 'INPUT_TOKENS', 'OUTPUT_TOKENS')).status).toBe(200);
  });

  it('an exchange rate is a positive number, else 400', async () => {
    for (const rate of NOT_POSITIVE.filter((v) => v !== '0.0000001')) {
      expect([rate, await call('/pricing/exchange-rates', { from: 'USD', to: 'IRR', rate })]).toEqual([rate, { status: 400, body: { error: 'invalid_rate' } }]);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect((await call('/pricing/exchange-rates', { from: 'IRR', to: 'USD', rate: 0.0000005 })).status).toBe(200);
    expect(rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_rate: '0.0000005' });
  });

  it('the international edition publishes USD→IRR too, the AI credit\'s own scale, and no other rate in Rial', async () => {
    edition = 'international';
    expect((await call('/pricing/exchange-rates', { from: 'USD', to: 'IRR', rate: '1300000' })).status).toBe(200);
    expect(rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_from: 'USD', p_to: 'IRR', p_rate: '1300000' });
    rpc.mockClear();
    expect(await call('/pricing/exchange-rates', { from: 'IRR', to: 'USD', rate: 1 })).toEqual({ status: 400, body: { error: 'CURRENCY_NOT_AVAILABLE_IN_EDITION' } });
    expect(rpc).not.toHaveBeenCalled();
  });

  it('a multiplier is a positive number, else 400', async () => {
    for (const multiplier of [...NOT_POSITIVE, '10000000']) {
      expect([multiplier, await call('/pricing/sell-policies', { multiplier })]).toEqual([multiplier, { status: 400, body: { error: 'invalid_multiplier' } }]);
    }
    expect(rpc).not.toHaveBeenCalled();
    expect((await call('/pricing/sell-policies', { multiplier: '4.25' })).status).toBe(200);
    expect(rpc.mock.calls.at(-1)?.[1]).toMatchObject({ p_multiplier: '4.25' });
  });
});

describe('a body that does not read', () => {
  it.each([
    ['/pricing/rate-cards', { provider: '', modelKey: 'm', components: [] }, ['components', 'provider']],
    ['/pricing/exchange-rates', { from: 'USD', to: 'IRR' }, ['rate']],
    ['/pricing/sell-policies', {}, ['multiplier']],
    ['/workspaces/ws-1/credit', { amount: 1, commandKey: 'cmd-123456' }, ['reason']],
    ['/runs/run-1/refund', { amount: 1, reason: 'r' }, ['commandKey']],
  ])('%s: a code that is text, and the fields beside it', async (path, body, fields) => {
    const res = await call(path, body);
    expect(res).toMatchObject({ status: 400, body: { error: 'invalid_input' } });
    expect(Object.keys(res.body.fields).sort()).toEqual(fields);
    expect(rpc).not.toHaveBeenCalled();
  });
});

describe('the health page', () => {
  const mismatches = async () => (await call('/health')).body.validationChecklist.reconciliationMismatchWallets;

  it('counts an expiring lot that still holds a reservation as part of its wallet', async () => {
    tables.workspace_ai_wallets = [{ workspace_id: 'ws-1', available_amount: '100', reserved_amount: '40' }];
    tables.workspace_ai_balance_lots = [
      { id: 'lot-1', workspace_id: 'ws-1', state: 'ACTIVE', remaining_amount: '100', reserved_amount: '0' },
      { id: 'lot-2', workspace_id: 'ws-1', state: 'EXPIRING', remaining_amount: '40', reserved_amount: '40' },
      { id: 'lot-3', workspace_id: 'ws-1', state: 'EXPIRED', remaining_amount: '7', reserved_amount: '0' },
    ];
    expect(await mismatches()).toBe(0);
  });

  it('still reports a wallet that differs from its lots', async () => {
    tables.workspace_ai_wallets = [{ workspace_id: 'ws-1', available_amount: '100', reserved_amount: '0' }];
    tables.workspace_ai_balance_lots = [{ id: 'lot-1', workspace_id: 'ws-1', state: 'ACTIVE', remaining_amount: '90', reserved_amount: '0' }];
    expect(await mismatches()).toBe(1);
  });
});
