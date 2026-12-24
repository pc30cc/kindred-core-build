/* eslint-disable @typescript-eslint/no-explicit-any -- the Supabase double is intentionally loose. */
/**
 * GET /api/ai-billing/admin/pricing/coverage: every model that ran is checked
 * for a price, however many usage rows there are, and so is every enabled model
 * of the catalog, however long it is; nothing is said while a read fails (a
 * failed read would look like "all priced").
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';

/** What the data layer returns at most for one read (DATABASE_MAX_ROWS). */
const MAX_ROWS = 1000;
let tables: Record<string, Array<Record<string, any>>> = {};
let failing = '';

const answer = (name: string, rows: unknown[]) =>
  (failing === name ? { data: null, error: { message: `${name} read failed` } } : { data: rows.slice(0, MAX_ROWS), error: null });
const from = (table: string) => {
  let page: [number, number] = [0, Infinity];
  const q: any = {
    range: (first: number, last: number) => { page = [first, last + 1]; return q; },
    maybeSingle: async () => { const r = answer(table, tables[table] ?? []); return { ...r, data: r.data?.[0] ?? null }; },
    then: (ok: any, bad: any) => Promise.resolve(answer(table, (tables[table] ?? []).slice(...page))).then(ok, bad),
  };
  for (const m of ['select', 'eq', 'lte', 'or', 'limit', 'order']) q[m] = () => q;
  return q;
};
/** The distinct pairs of both tables, as migration 381b reads them. */
const usedModels = () => {
  const pairs = new Map<string, Record<string, unknown>>();
  for (const e of tables.ai_usage_events ?? []) {
    const model = e.actual_model || e.requested_model;
    pairs.set(`e/${e.provider}/${model}`, { provider: e.provider, model, source: 'usage_event' });
  }
  for (const l of tables.ai_usage_logs ?? []) pairs.set(`l/${l.provider_name}/${l.model}`, { provider: l.provider_name, model: l.model, source: 'legacy_log' });
  return [...pairs.values()];
};
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({ from, rpc: async (fn: string) => answer(fn, fn === 'ai_billing_used_models' ? usedModels() : []) }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  requirePlatformAdmin: async () => 'admin-1',
  serverConfigOf: () => ({}),
}));

let server: http.Server;
beforeAll(async () => {
  const { aiBillingRouter } = await import('../../../server/routes/aiBilling.js');
  const app = express();
  app.use(aiBillingRouter);
  server = app.listen(0, '127.0.0.1');
  await new Promise((r) => server.once('listening', r));
}, 60_000);
afterAll(() => new Promise((r) => server.close(r)));

const coverage = async () => {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/admin/pricing/coverage`);
  return { status: res.status, body: await res.json() as any };
};
const holding = (...types: string[]) => types.map((component_type) => ({ component_type, unit: 'TOKEN', unit_amount: '1', per_units: '1000000' }));
const used = (model: string) => ({ provider: 'openai', requested_model: model, actual_model: model });

beforeEach(() => {
  failing = '';
  tables = {
    ai_rate_cards: [{ id: 'c1', provider: 'openai', model_key: 'gpt-main', currency: 'USD', version: 1, ai_rate_card_components: holding('INPUT_TOKENS', 'OUTPUT_TOKENS') }],
    ai_exchange_rates: [{ id: 'f1', from_currency: 'USD', to_currency: 'IRR', rate: 1 }],
    ai_sell_policies: [{ id: 'p1', scope: 'GLOBAL', multiplier: 4 }],
    ai_usage_events: Array.from({ length: 1500 }, () => used('gpt-main')),
  };
});

describe('pricing coverage', () => {
  it('is ready when every model that ran has a price', async () => {
    expect((await coverage()).body).toMatchObject({ readyForEnforced: true, missingRates: [], runtimePaths: [{ model: 'gpt-main', source: 'usage_event' }] });
  });

  it('names a model without a price behind any number of other rows', async () => {
    tables.ai_usage_events.push(used('gpt-rare'));
    tables.ai_usage_logs = [...Array.from({ length: 1500 }, () => ({ provider_name: 'openai', model: 'gpt-main' })), { provider_name: 'other', model: 'old' }];
    const { body } = await coverage();
    expect(body.readyForEnforced).toBe(false);
    expect(body.missingRates.map((m: any) => `${m.provider}/${m.model}`)).toEqual(['openai/gpt-rare', 'other/old']);
  });

  it('names an enabled model without a price at the end of a long catalog', async () => {
    const listed = (model_key: string, selectable: boolean) => ({ id: model_key, provider: 'together', model_key, selectable });
    tables.ai_models = [...Array.from({ length: 1500 }, (_, i) => listed(`m-${i}`, false)), listed('last', true)];
    expect((await coverage()).body).toMatchObject({ readyForEnforced: false, missingRates: [{ provider: 'together', model: 'last', source: 'catalog' }] });
  });

  it('a card without the component its model is billed on is no price', async () => {
    const embedding = (components: unknown) => ({ id: 'c2', provider: 'openai', model_key: 'text-embedding-3-small', currency: 'USD', version: 1, ai_rate_card_components: components });
    tables.ai_usage_events.push(used('text-embedding-3-small'));
    const [chat] = tables.ai_rate_cards;
    tables.ai_rate_cards = [chat, embedding(holding('EMBEDDING_TOKENS'))];
    expect((await coverage()).body).toMatchObject({ readyForEnforced: true, missingRates: [] });
    tables.ai_rate_cards = [chat, embedding(holding('INPUT_TOKENS', 'OUTPUT_TOKENS'))];
    expect((await coverage()).body).toMatchObject({ readyForEnforced: false, missingRates: [{ model: 'text-embedding-3-small' }] });
    tables.ai_rate_cards = [{ ...chat, ai_rate_card_components: holding('INPUT_TOKENS') }, embedding(holding('EMBEDDING_TOKENS'))];
    expect((await coverage()).body.missingRates).toMatchObject([{ model: 'gpt-main' }]);
  });

  it.each(['ai_rate_cards', 'ai_exchange_rates', 'ai_sell_policies', 'ai_models', 'app_runtime_config', 'ai_billing_used_models', 'billing_plans'])(
    'says nothing while %s cannot be read', async (name) => {
      failing = name;
      expect(await coverage()).toEqual({ status: 500, body: { error: 'billing_rows_read_failed' } });
    });
});
