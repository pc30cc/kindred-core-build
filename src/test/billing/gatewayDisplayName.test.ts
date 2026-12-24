/**
 * The name customers see for a payment gateway is the Super Admin's
 * (Finance → Gateways → edit name; owner, 2026-10-30): PUT
 * /api/admin/billing/gateways stores it normalized, refuses one a customer
 * could not read, and GET lists it; `zibal_test` has a name before its row.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import { GATEWAY_NAME_MAX, normalizeGatewayDisplayName } from '../../../shared/simpleBillingAdmin';
import { gatewayLabel } from '../../../src/pages/app/billing/account/accountUi';

const state = vi.hoisted(() => ({
  edition: 'iran' as 'iran' | 'international',
  tables: {} as Record<string, Array<Record<string, unknown>>>,
  upserts: [] as Array<{ table: string; row: Record<string, unknown> }>,
  /** What the database answers a save with (the whole row), when it is not just what was sent. */
  stored: null as Record<string, unknown> | null,
}));

vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/services/platformRegion.js')>();
  return { ...actual, getPlatformEdition: async () => state.edition };
});

function fakeClient() {
  return {
    from(table: string) {
      const filters: Array<(r: Record<string, unknown>) => boolean> = [];
      let upserted: Record<string, unknown> | null = null;
      const rows = () => (state.tables[table] || []).filter((r) => filters.every((f) => f(r)));
      const b: Record<string, unknown> = {};
      for (const m of ['select', 'order', 'limit']) b[m] = () => b;
      b.eq = (c: string, v: unknown) => (filters.push((r) => r[c] === v), b);
      b.upsert = (row: Record<string, unknown>) => {
        upserted = row;
        state.upserts.push({ table, row });
        return b;
      };
      b.maybeSingle = async () => ({ data: rows()[0] ?? null, error: null });
      b.single = async () => ({ data: state.stored ?? upserted ?? rows()[0] ?? null, error: null });
      b.then = (resolve: (v: unknown) => void) => resolve({ data: rows(), error: null, count: rows().length });
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
  };
}

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient() }));
vi.mock('../../../server/lib/serviceClient.js', () => ({ serviceClientFor: () => fakeClient() }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requirePlatformAdmin: async () => 'admin-1',
}));

const { adminBillingRouter } = await import('../../../server/routes/adminBilling.js');

beforeEach(() => {
  state.edition = 'iran';
  state.upserts = [];
  state.stored = null;
  state.tables = {
    billing_gateways: [
      { provider_name: 'zarinpal', is_active: true, is_test: false, currencies: ['IRR'], countries: [], sort_order: 1, display_name: { fa: 'زرین‌پال', en: 'ZarinPal', tr: 'ZarinPal' }, config: {} },
      { provider_name: 'zibal', is_active: false, is_test: false, currencies: ['IRR'], countries: [], sort_order: 3, display_name: { fa: 'زیبال', en: 'Zibal', tr: 'Zibal' }, config: {} },
    ],
    app_runtime_config: [],
  };
});

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: unknown }).serverConfig = { supabaseUrl: 'http://db', supabaseServiceRoleKey: 'k' };
  next();
});
app.use(express.json());
app.use('/api/admin/billing', adminBillingRouter);
const server = http.createServer(app).listen(0);
afterAll(() => server.close());

// eslint-disable-next-line @typescript-eslint/no-explicit-any
function call(method: string, path: string, body?: unknown): Promise<{ status: number; body: any }> {
  return new Promise((resolve, reject) => {
    const payload = body !== undefined ? JSON.stringify(body) : undefined;
    const r = http.request(
      { host: '127.0.0.1', port: (server.address() as { port: number }).port, path, method, headers: { 'content-type': 'application/json', connection: 'close' } },
      (res) => {
        let data = '';
        res.on('data', (c) => (data += c));
        res.on('end', () => resolve({ status: res.statusCode || 0, body: data ? JSON.parse(data) : {} }));
      },
    );
    r.on('error', reject);
    if (payload !== undefined) r.write(payload);
    r.end();
  });
}

describe('normalizeGatewayDisplayName', () => {
  it('trims, collapses white space and control characters, drops empty names, keeps ZWNJ', () => {
    expect(normalizeGatewayDisplayName({ fa: '  پرداخت‌آنلاین \n امن ', en: ' Online\tpayment ', tr: '   ' })).toEqual({
      names: { fa: 'پرداخت‌آنلاین امن', en: 'Online payment' },
    });
  });

  it('refuses no name at all, a name over the limit, and a language the panel does not have', () => {
    expect(normalizeGatewayDisplayName({ fa: ' ', en: '', tr: '\u0000' })).toEqual({ problem: 'GATEWAY_NAME_REQUIRED' });
    expect(normalizeGatewayDisplayName({})).toEqual({ problem: 'GATEWAY_NAME_REQUIRED' });
    expect(normalizeGatewayDisplayName(null)).toEqual({ problem: 'GATEWAY_NAME_REQUIRED' });
    expect(normalizeGatewayDisplayName(['Zibal'])).toEqual({ problem: 'GATEWAY_NAME_REQUIRED' });
    expect(normalizeGatewayDisplayName({ fa: 5 })).toEqual({ problem: 'GATEWAY_NAME_REQUIRED' });
    expect(normalizeGatewayDisplayName({ fa: 'x'.repeat(GATEWAY_NAME_MAX) })).toEqual({ names: { fa: 'x'.repeat(GATEWAY_NAME_MAX) } });
    expect(normalizeGatewayDisplayName({ fa: 'x'.repeat(GATEWAY_NAME_MAX + 1) })).toEqual({ problem: 'GATEWAY_NAME_TOO_LONG' });
    expect(normalizeGatewayDisplayName({ fa: 'زیبال', de: 'Zibal' })).toEqual({ problem: 'GATEWAY_NAME_LOCALE' });
  });
});

describe('gatewayLabel: the name a customer reads', () => {
  it('their language, else English, else Persian, else any stored name; the id only when none is stored', () => {
    expect(gatewayLabel({ fa: 'زیبال', en: 'Zibal' }, 'zibal', 'fa')).toBe('زیبال');
    expect(gatewayLabel({ fa: 'زیبال', en: 'Zibal' }, 'zibal', 'tr')).toBe('Zibal');
    expect(gatewayLabel({ fa: 'زیبال' }, 'zibal', 'en')).toBe('زیبال');
    // A Turkish-only name (the rule accepts it) is never replaced by the id.
    expect(gatewayLabel({ tr: 'Kredi kartı' }, 'paddle', 'fa')).toBe('Kredi kartı');
    expect(gatewayLabel({ tr: 'Kredi kartı' }, 'paddle', 'en')).toBe('Kredi kartı');
    expect(gatewayLabel({}, 'zibal_test', 'fa')).toBe('zibal_test');
    expect(gatewayLabel(null, 'zibal_test', 'fa')).toBe('zibal_test');
  });
});

describe('PUT /api/admin/billing/gateways: display_name', () => {
  it('stores the Super Admin\'s name, normalized, and nothing else it was not sent', async () => {
    const r = await call('PUT', '/api/admin/billing/gateways', { provider_name: 'zibal', display_name: { fa: '  پرداخت آنلاین ', en: 'Online payment', tr: '' } });
    expect(r.status).toBe(200);
    expect(state.upserts).toEqual([{ table: 'billing_gateways', row: { provider_name: 'zibal', display_name: { fa: 'پرداخت آنلاین', en: 'Online payment' } } }]);
  });

  it('refuses a name a customer could not read, and writes nothing', async () => {
    for (const [display_name, error] of [
      [{ fa: '', en: ' ', tr: '' }, 'GATEWAY_NAME_REQUIRED'],
      [{ fa: 'x'.repeat(GATEWAY_NAME_MAX + 1) }, 'GATEWAY_NAME_TOO_LONG'],
      [{ ru: 'Zibal' }, 'GATEWAY_NAME_LOCALE'],
    ] as const) {
      const r = await call('PUT', '/api/admin/billing/gateways', { provider_name: 'zibal', display_name });
      expect(r.status).toBe(400);
      expect(r.body.error).toBe(error);
    }
    expect(state.upserts).toEqual([]);
  });

  it('a switch or currency change leaves the name alone', async () => {
    expect((await call('PUT', '/api/admin/billing/gateways', { provider_name: 'zibal', is_active: true })).status).toBe(200);
    expect(state.upserts[0].row).toEqual({ provider_name: 'zibal', is_active: true });
  });

  it('the first switch of zibal_test (no row yet) stores its name, since receipts copy the stored one, and puts it last', async () => {
    expect((await call('PUT', '/api/admin/billing/gateways', { provider_name: 'zibal_test', is_active: true })).status).toBe(200);
    expect(state.upserts).toEqual([{ table: 'billing_gateways', row: {
      provider_name: 'zibal_test', is_active: true,
      display_name: { en: 'Zibal (test)', fa: 'زیبال (تست)', tr: 'Zibal (test)' },
      sort_order: 4,
    } }]);
  });

  it('a zibal_test row stored without a name gets it on its next change; its place is kept', async () => {
    state.tables.billing_gateways.push({ provider_name: 'zibal_test', is_active: false, is_test: false, currencies: [], countries: [], sort_order: 0, display_name: {}, config: {} });
    expect((await call('PUT', '/api/admin/billing/gateways', { provider_name: 'zibal_test', currencies: ['IRR'] })).status).toBe(200);
    expect(state.upserts[0].row).toEqual({ provider_name: 'zibal_test', currencies: ['IRR'], display_name: { en: 'Zibal (test)', fa: 'زیبال (تست)', tr: 'Zibal (test)' } });
  });

  it('the Super Admin\'s own name for zibal_test is kept, never replaced by the default', async () => {
    state.tables.billing_gateways.push({ provider_name: 'zibal_test', is_active: true, is_test: false, currencies: ['IRR'], countries: [], sort_order: 9, display_name: { fa: 'آزمایشی' }, config: {} });
    expect((await call('PUT', '/api/admin/billing/gateways', { provider_name: 'zibal_test', is_active: false })).status).toBe(200);
    expect(state.upserts[0].row).toEqual({ provider_name: 'zibal_test', is_active: false });
  });

  it('a gateway without a default name, switched on before it has a row, gets no invented name, only a place last', async () => {
    expect((await call('PUT', '/api/admin/billing/gateways', { provider_name: 'payping', is_active: true })).status).toBe(200);
    expect(state.upserts[0].row).toEqual({ provider_name: 'payping', is_active: true, sort_order: 4 });
  });

  it('the first switch of the other test gateways without a seeded row stores their name too', async () => {
    expect((await call('PUT', '/api/admin/billing/gateways', { provider_name: 'idpay_test', is_active: true })).status).toBe(200);
    expect((await call('PUT', '/api/admin/billing/gateways', { provider_name: 'iranpardakht_sandbox', is_active: true })).status).toBe(200);
    expect(state.upserts.map((u) => u.row.display_name)).toEqual([
      { en: 'IDPay (test)', fa: 'آیدی‌پی (تست)', tr: 'IDPay (test)' },
      { en: 'IranPardakht (test)', fa: 'ایران‌پرداخت (تست)', tr: 'IranPardakht (test)' },
    ]);
  });

  it('answers the saved gateway without its stored settings', async () => {
    state.stored = { provider_name: 'zarinpal', is_active: true, config: { merchant_id: 'older-merchant-id' } };
    const r = await call('PUT', '/api/admin/billing/gateways', { provider_name: 'zarinpal', is_active: true });
    expect(r.status).toBe(200);
    expect(r.body.gateway).toMatchObject({ provider_name: 'zarinpal', is_active: true });
    expect(r.body.gateway).not.toHaveProperty('config');
    expect(JSON.stringify(r.body)).not.toContain('older-merchant-id');
  });

  it('an Iranian gateway\'s name cannot be set in the International edition', async () => {
    state.edition = 'international';
    expect((await call('PUT', '/api/admin/billing/gateways', { provider_name: 'zibal', display_name: { en: 'Pay' } })).status).toBe(400);
    expect(state.upserts).toEqual([]);
  });
});

describe('GET /api/admin/billing/gateways', () => {
  it('lists the stored names, and zibal_test (no row yet) with its own name and the test marker', async () => {
    state.tables.billing_gateways[1].display_name = { fa: 'پرداخت آنلاین' };
    const r = await call('GET', '/api/admin/billing/gateways');
    expect(r.status).toBe(200);
    const byName = Object.fromEntries((r.body.gateways as Array<{ provider_name: string }>).map((g) => [g.provider_name, g]));
    expect(byName.zibal).toMatchObject({ display_name: { fa: 'پرداخت آنلاین' } });
    expect(byName.zibal_test).toMatchObject({ is_active: false, is_test: true, implemented: true, display_name: { fa: 'زیبال (تست)', en: 'Zibal (test)' } });
  });

  it('zibal_test switched on (its row has no name and no test marker) keeps both', async () => {
    state.tables.billing_gateways.push({ provider_name: 'zibal_test', is_active: true, is_test: false, currencies: [], countries: [], sort_order: 30, display_name: {}, config: {} });
    const r = await call('GET', '/api/admin/billing/gateways');
    const row = (r.body.gateways as Array<{ provider_name: string }>).find((g) => g.provider_name === 'zibal_test');
    expect(row).toMatchObject({ is_active: true, is_test: true, display_name: { en: 'Zibal (test)' } });
  });

  it.each([
    ['idpay_test', 'IDPay (test)'],
    ['iranpardakht_sandbox', 'IranPardakht (test)'],
  ])('%s, which has no seeded row either, is a test gateway with a name, before its first switch and after', async (name, en) => {
    const read = async () => ((await call('GET', '/api/admin/billing/gateways')).body.gateways as Array<{ provider_name: string }>).find((g) => g.provider_name === name);
    expect(await read()).toMatchObject({ is_active: false, is_test: true, display_name: { en } });
    state.tables.billing_gateways.push({ provider_name: name, is_active: true, is_test: false, currencies: [], countries: [], sort_order: 30, display_name: {}, config: {} });
    expect(await read()).toMatchObject({ is_active: true, is_test: true, display_name: { en } });
  });

  it('a gateway\'s stored settings never reach the browser, in either edition', async () => {
    state.tables.billing_gateways[0].config = { merchant_id: 'older-merchant-id' };
    state.tables.billing_gateways.push({ provider_name: 'stripe', is_active: true, is_test: false, currencies: ['USD'], countries: [], sort_order: 8, display_name: { en: 'Stripe' }, config: { secret_key: 'older-secret-key' } });
    for (const edition of ['iran', 'international'] as const) {
      state.edition = edition;
      const r = await call('GET', '/api/admin/billing/gateways');
      expect(r.status).toBe(200);
      expect(r.body.gateways.length).toBeGreaterThan(0);
      for (const g of r.body.gateways) expect(g).not.toHaveProperty('config');
      expect(JSON.stringify(r.body)).not.toMatch(/older-(merchant-id|secret-key)/);
    }
  });
});
