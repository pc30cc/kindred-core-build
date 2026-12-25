// @vitest-environment node
/**
 * A message trigger that sends a message has one: without it the rule can be
 * neither created nor switched on, and its dry run says it sends nothing. An
 * older rule without a message can still be renamed and turned off.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';

const h = vi.hoisted(() => ({ written: [] as Array<Record<string, unknown>>, row: {} as Record<string, unknown> }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const chain: Record<string, unknown> = {
        select: () => chain, eq: () => chain,
        insert: (p: Record<string, unknown>) => { h.written.push(p); return chain; },
        update: (p: Record<string, unknown>) => { h.written.push(p); return chain; },
        maybeSingle: async () => ({ data: h.row, error: null }), single: async () => ({ data: h.row, error: null }),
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

const RULE = { workspaceId: '11111111-1111-4111-8111-111111111111', name: 'r', event_type: 'visitor_first_message', action_type: 'send_message' };
const patch = (body: Record<string, unknown>) => request(app).patch('/message-triggers/t-1').send(body);

beforeEach(() => {
  h.written.length = 0;
  h.row = { id: 't-1', workspace_id: 'ws-1', event_type: 'visitor_first_message', action_type: 'send_message', action_json: { message: ' ' } };
});

it('a new rule', async () => {
  for (const action_json of [undefined, { message: '  ' }]) {
    const res = await request(app).post('/message-triggers').send({ ...RULE, action_json });
    expect([res.status, res.body]).toEqual([400, { error: 'message_required' }]);
  }
  expect(h.written).toHaveLength(0);
  await request(app).post('/message-triggers').send({ ...RULE, action_json: { message: 'سلام' } }).expect(201);
  await request(app).post('/message-triggers').send({ ...RULE, action_json: { translations: { fa: 'سلام' } } }).expect(201);
  await request(app).post('/message-triggers').send({ ...RULE, action_type: 'handoff' }).expect(201);
});

it('an older rule without a message', async () => {
  await patch({ enabled: true }).expect(400);
  await patch({ action_json: { message: '' } }).expect(400);
  await patch({ enabled: false }).expect(200);
  await patch({ name: 'renamed' }).expect(200);
  await patch({ enabled: true, action_json: { message: 'hi' } }).expect(200);
  const dryRun = await request(app).post('/message-triggers/t-1/test').expect(200);
  expect(dryRun.body.runtimeExecutionEnabled).toBe(false);
  expect(dryRun.body.note).toMatch(/no message/);
});
