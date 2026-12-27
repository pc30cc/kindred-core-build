// @vitest-environment node
/**
 * Saving a workflow, or switching it on, stores its message and question steps
 * under the names the runtime runs (runtime/workflowSteps.ts), each with the id
 * its translations are kept by; renaming one or switching it off changes no
 * step.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { labelItemId } from '../../../server/services/contentTranslation/hash.js';

const STORED = [{ type: 'action', action: { type: 'send_ai_message', message: 'hello' } }];
const h = vi.hoisted(() => ({ written: [] as Array<Record<string, unknown>> }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const row = { id: 'w-1', workspace_id: 'ws-1', name: 'w', trigger_json: { type: 'human_requested' }, steps_json: STORED };
      const chain: Record<string, unknown> = {
        select: () => chain, eq: () => chain,
        insert: (p: Record<string, unknown>) => { h.written.push(p); return chain; },
        update: (p: Record<string, unknown>) => { h.written.push(p); return chain; },
        maybeSingle: async () => ({ data: row, error: null }), single: async () => ({ data: row, error: null }),
      };
      return chain;
    },
  }),
}));
vi.mock('../../../server/routes/ai-agent/shared.js', () => ({
  authorizeMember: async () => ({ userId: 'user-1', role: 'owner', isAdmin: false }),
  isOwnerOrAdmin: () => true,
  requireWorkspace: () => 'ws-1',
}));

const { automationRouter } = await import('../../../server/routes/ai-agent/automation.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { (req as unknown as { serverConfig: unknown }).serverConfig = {}; next(); });
app.use(automationRouter);

const RUNS = [{ id: labelItemId('hello'), type: 'action', action: { type: 'send_message', message: 'hello' } }];
beforeEach(() => { h.written.length = 0; });

it('a new one and an edited one', async () => {
  const workspaceId = '11111111-1111-4111-8111-111111111111';
  await request(app).post('/workflows').send({ workspaceId, name: 'w', trigger_json: { type: 'human_requested' }, steps_json: STORED }).expect(201);
  await request(app).patch('/workflows/w-1').send({ steps_json: STORED }).expect(200);
  expect(h.written.map((w) => w.steps_json)).toEqual([RUNS, RUNS]);
});

it('one switched on; not one renamed or switched off', async () => {
  await request(app).patch('/workflows/w-1').send({ enabled: true, status: 'active' }).expect(200);
  await request(app).patch('/workflows/w-1').send({ name: 'other' }).expect(200);
  await request(app).patch('/workflows/w-1').send({ enabled: false, status: 'paused' }).expect(200);
  expect(h.written.map((w) => w.steps_json)).toEqual([RUNS, undefined, undefined]);
});
