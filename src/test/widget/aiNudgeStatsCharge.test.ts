// @vitest-environment node
/**
 * GET /api/workspaces/:id/ai-nudge-settings/stats: a workspace sees what it
 * was charged for the AI, in its account's currency, and never the
 * provider's cost (server/routes/aiBilling.ts: final numbers only). A page
 * loaded before this answer changed formats `costUsd` as a number, so the two
 * old fields are still there, always 0. The figures come counted from the database (widget_ai_nudge_stats, migration
 * 323b; its own test: src/test/integration/smartEngagementStats323b.pg.test.ts).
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

const counted = {
  events: { shown: 12000, dismissed: 40, cta_clicked: 7, conversation_started: 3 },
  nudges: 12500,
  topics: [{ topic: 'pricing', count: 9000 }],
  pages: [{ page: '/pricing', count: 8000 }],
  runs: 2,
  charge_irr: 2000,
};
let answer: { data: unknown; error: unknown };

beforeEach(() => {
  state.db = createFakeServiceDb();
  answer = { data: counted, error: null };
  state.db.rpc = (fn) => (fn === 'widget_ai_nudge_stats' ? answer : { data: fn === 'billing_ai_wallet_rate' ? state.rate : null, error: null });
  state.currency = 'IRR';
  state.rate = 1;
});

/** What an open page of the release before still reads: numbers, that say nothing. */
const OLD = { costUsd: 0, chargeIrr: 0 };
const stats = () => request(app).get('/api/workspaces/ws-1/ai-nudge-settings/stats');

describe('AI nudge statistics: the workspace\'s own charge only', () => {
  it('in Rial for a Rial account, without the provider\'s cost', async () => {
    const res = await stats();
    expect(res.status).toBe(200);
    expect(res.body.aiUsage).toEqual({ charge: 2000, currency: 'IRR', runs: 2, ...OLD });
    expect(res.body.aiUsage.costUsd.toFixed(3)).toBe('0.000');
    expect(JSON.stringify({ ...res.body, aiUsage: { ...res.body.aiUsage, costUsd: undefined } })).not.toMatch(/usd|provider/i);
    const call = state.db.rpcs.find((c) => c.fn === 'widget_ai_nudge_stats');
    expect(call?.args.p_workspace_id).toBe('ws-1');
    expect(Date.now() - Date.parse(String(call?.args.p_since))).toBeGreaterThan(29.9 * 86_400_000);
  });

  it('answers the counts as the database counted them', async () => {
    expect((await stats()).body).toMatchObject({
      counters: { shown: 12000, dismissed: 40, cta_clicked: 7, widget_opened: 0, conversation_started: 3 },
      nudgesGenerated: 12500,
      topTopics: [{ topic: 'pricing', count: 9000 }],
      topPages: [{ page: '/pricing', count: 8000 }],
    });
  });

  it('in the account\'s currency elsewhere', async () => {
    state.currency = 'USD';
    state.rate = 1_600_000;
    expect((await stats()).body.aiUsage).toEqual({ charge: 0.00125, currency: 'USD', runs: 2, ...OLD });
  });

  it('no amount without a rate or a currency, and the counters still load', async () => {
    state.currency = 'USD';
    state.rate = null;
    expect((await stats()).body.aiUsage).toEqual({ charge: null, currency: 'USD', runs: 2, ...OLD });
    state.currency = null;
    const res = await stats();
    expect(res.status).toBe(200);
    expect(res.body.aiUsage).toEqual({ charge: null, currency: null, runs: 2, ...OLD });
    expect(res.body.counters.shown).toBe(12000);
  });

  it('an error when the figures cannot be read, never zeros: a code, and the reason in the log only', async () => {
    const log = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    answer = { data: null, error: { message: 'function widget_ai_nudge_stats(uuid) does not exist' } };
    const res = await stats();
    expect(res.status).toBe(500);
    expect(res.body).toEqual({ error: 'internal_error' });
    expect(log.mock.calls.flat()).toContain('function widget_ai_nudge_stats(uuid) does not exist');
    log.mockRestore();
  });
});

describe('smart rule statistics', () => {
  it('per rule, as the database counted them; opened counts the widget opened by the rule too', async () => {
    state.db.rpc = (fn) => ({
      data: fn === 'widget_smart_rule_stats'
        ? { 'rule-1': { shown: 9000, opened: 20, widget_opened: 5, dismissed: 30, cta_clicked: 4, conversation_started: 2 }, 'rule-2': { shown: 1 } }
        : null,
      error: null,
    });
    const res = await request(app).get('/api/workspaces/ws-1/smart-rules/stats');
    expect(res.status).toBe(200);
    expect(res.body.stats).toEqual({
      'rule-1': { shown: 9000, opened: 25, dismissed: 30, cta: 4, conversations: 2 },
      'rule-2': { shown: 1, opened: 0, dismissed: 0, cta: 0, conversations: 0 },
    });
    expect(state.db.rpcs.map((c) => [c.fn, c.args.p_workspace_id])).toEqual([['widget_smart_rule_stats', 'ws-1']]);
  });
});
