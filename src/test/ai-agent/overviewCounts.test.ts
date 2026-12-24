// @vitest-environment node
/** Overview, "right now, with the assistant" (GET /diagnostics): the conversations still going on, in this workspace. */
import { expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { createFakeServiceDb, fakeServiceClient } from '../conversations/fakeServiceDb.js';

const WS = '11111111-1111-4111-8111-111111111111';
const h = vi.hoisted(() => ({ db: null as unknown as ReturnType<typeof createFakeServiceDb> }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(h.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u-1', role: 'owner', isAdmin: false }),
}));
vi.mock('../../../server/middleware/featureGating.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/middleware/featureGating.js')>()),
  checkModuleAccess: async () => ({ allowed: true, plan: 'business' }),
}));
vi.mock('../../../server/services/ai/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai/index.js')>()),
  resolveAIConfig: async () => null,
}));
vi.mock('../../../server/services/ai-agent/settings.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/settings.js')>()),
  getOrCreateSettings: async () => ({ enabled: true, mode: 'auto' }),
}));

const { assistantRouter } = await import('../../../server/routes/ai-agent/assistant.js');

it('leaves out what is resolved, closed or spam', async () => {
  const row = (ai_state: string, status: string, is_spam = false, workspace_id = WS) => ({ workspace_id, ai_state, status, is_spam, metadata: {}, updated_at: '2026-12-01T00:00:00Z' });
  h.db = createFakeServiceDb();
  h.db.tables.conversations = [
    row('ai_managed', 'open'), row('ai_managed', 'pending'), row('ai_managed', 'closed'), row('ai_managed', 'resolved'), row('ai_managed', 'open', true),
    row('needs_human', 'open'), row('needs_human', 'closed'), row('human_active', 'closed'),
    row('human_active', 'open', false, '22222222-2222-4222-8222-222222222222'),
  ];
  const app = express();
  app.use((req, _res, next) => { (req as { serverConfig?: unknown }).serverConfig = {}; next(); });
  app.use('/ai', assistantRouter);
  const res = await request(app).get(`/ai/diagnostics?workspaceId=${WS}`);
  expect(res.body.automated_inbox).toMatchObject({ ai_managed: 2, needs_human: 1, human_active: 0 });
});
