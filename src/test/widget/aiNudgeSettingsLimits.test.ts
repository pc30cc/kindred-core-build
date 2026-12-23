// @vitest-environment node
/**
 * PATCH /api/workspaces/:id/ai-nudge-settings refuses a number the settings
 * cannot hold (messages per session 0-10, cooldown 0-3600 seconds) with 400
 * and its code, before anything is written, and answers the range the
 * workspace may choose from.
 *
 * The REAL router over an in-memory data layer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'user-1', role: 'owner' }),
}));
vi.mock('../../../server/services/widget/entitlements.js', () => ({
  resolveWidgetEntitlements: async () => ({ features: { widget_smart_engagement: true, ai_proactive_nudge: true } }),
}));
vi.mock('../../../server/services/ai-agent/platformGuards.js', () => ({ isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }) }));

const { workspaceSmartRulesRouter } = await import('../../../server/routes/workspaceSmartRules.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/workspaces', workspaceSmartRulesRouter);

const writes = () => state.db.inserts.filter((i) => i.table === 'widget_ai_nudge_settings').map((i) => i.row);
const patch = (body: Record<string, unknown>) => request(app).patch('/api/workspaces/ws-1/ai-nudge-settings').send(body);

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.widget_ai_nudge_settings = [{ workspace_id: 'ws-1', enabled: true, mode: 'balanced', max_per_session: 2, cooldown_seconds: 120 }];
  state.db.tables.platform_ai_agent_settings = [{ singleton_key: true, ai_proactive_max_per_session_ceiling: 4, ai_proactive_min_cooldown_seconds_ceiling: 90 }];
});

describe('the AI nudge settings\' numbers', () => {
  it.each([
    [{ max_per_session: 11 }, 'invalid_max_per_session'],
    [{ max_per_session: -1 }, 'invalid_max_per_session'],
    [{ max_per_session: 1.5 }, 'invalid_max_per_session'],
    [{ max_per_session: null }, 'invalid_max_per_session'],
    [{ cooldown_seconds: 3601 }, 'invalid_cooldown_seconds'],
    [{ cooldown_seconds: 'soon' }, 'invalid_cooldown_seconds'],
  ])('%j is refused and nothing is saved', async (body, code) => {
    const res = await patch({ ...body, mode: 'active' });
    expect(res.status).toBe(400);
    expect(res.body).toEqual({ error: code });
    expect(writes()).toEqual([]);
  });

  it('the ends of the ranges are saved, and other settings do not need the numbers', async () => {
    for (const body of [{ max_per_session: 10, cooldown_seconds: 3600 }, { max_per_session: 0, cooldown_seconds: 0 }, { mode: 'active' }]) {
      const res = await patch(body);
      expect(res.status).toBe(200);
      expect(res.body.settings).toMatchObject(body);
      expect(writes().at(-1)).toMatchObject({ workspace_id: 'ws-1', ...body });
    }
  });

  it('answers what the workspace may choose within the platform\'s limits, also while the nudges are off', async () => {
    const choice = { maxPerSessionCeiling: 4, minCooldownSeconds: 90 };
    const effective = async () => (await request(app).get('/api/workspaces/ws-1/ai-nudge-settings')).body.effective;
    expect(await effective()).toMatchObject({ available: true, ...choice });
    state.db.tables.widget_ai_nudge_settings[0].enabled = false;
    expect(await effective()).toMatchObject({ available: false, ...choice });
  });
});
