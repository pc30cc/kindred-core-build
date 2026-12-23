// @vitest-environment node
/**
 * GET /api/workspaces/:id/ai-nudge-settings/stats: a workspace sees what it
 * was charged for the AI, in its account's currency, and never the
 * provider's cost (server/routes/aiBilling.ts: final numbers only).
 *
 * The REAL router over an in-memory data layer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  currency: 'IRR' as string | null,
  rate: 1 as number | null,
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'user-1', role: 'viewer' }),
}));
vi.mock('../../../server/services/billing/account/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/billing/account/index.js')>()),
  accountCurrency: async () => {
    if (!state.currency) throw new Error('billing account read failed');
    return state.currency;
  },
}));

const { workspaceSmartRulesRouter } = await import('../../../server/routes/workspaceSmartRules.js');

const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/workspaces', workspaceSmartRulesRouter);

const run = (id: string, workspace: string, charge: string, entry = 'proactive_nudge') => ({
  id, workspace_id: workspace, entry_point: entry, customer_charge_irr: charge, provider_cost_usd: '0.0042', created_at: new Date().toISOString(),
});

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.rpc = (fn) => ({ data: fn === 'billing_ai_wallet_rate' ? state.rate : null, error: null });
  state.db.tables.ai_runs = [
    run('r1', 'ws-1', '1200.5'), run('r2', 'ws-1', '799.5'),
    run('r3', 'ws-1', '5000', 'widget_chat'), run('r4', 'ws-2', '9000'),
  ];
  state.currency = 'IRR';
  state.rate = 1;
});

const stats = () => request(app).get('/api/workspaces/ws-1/ai-nudge-settings/stats');

describe('AI nudge statistics: the workspace\'s own charge only', () => {
  it('in Rial for a Rial account, without the provider\'s cost', async () => {
    const res = await stats();
    expect(res.status).toBe(200);
    expect(res.body.aiUsage).toEqual({ charge: 2000, currency: 'IRR', runs: 2 });
    expect(JSON.stringify(res.body)).not.toMatch(/usd|provider|0\.0042/i);
  });

  it('in the account\'s currency elsewhere', async () => {
    state.currency = 'USD';
    state.rate = 1_600_000;
    expect((await stats()).body.aiUsage).toEqual({ charge: 0.00125, currency: 'USD', runs: 2 });
  });

  it('no amount without a rate or a currency, and the counters still load', async () => {
    state.currency = 'USD';
    state.rate = null;
    expect((await stats()).body.aiUsage).toEqual({ charge: null, currency: 'USD', runs: 2 });
    state.currency = null;
    const res = await stats();
    expect(res.status).toBe(200);
    expect(res.body.aiUsage).toEqual({ charge: null, currency: null, runs: 2 });
    expect(res.body.counters).toBeTruthy();
  });

  it('no amount when the charges cannot be read whole', async () => {
    state.db.failing.add('ai_runs');
    expect((await stats()).body.aiUsage.charge).toBeNull();
  });
});
