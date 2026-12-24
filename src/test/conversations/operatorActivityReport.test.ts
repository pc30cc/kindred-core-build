// @vitest-environment node
/**
 * The operator activity report:
 *
 *   - "Replies sent" counts the replies an operator sent in the window, by
 *     the reply's own time, whenever its conversation began and however many
 *     they are, for the workspace asked about only;
 *   - two members hidden from each other (services/teamVisibility.ts) are in
 *     neither the rows nor the totals of the report the other one opens;
 *     anyone else sees both.
 *
 * The REAL route runs against an in-memory data layer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from './fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, viewer: '' }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: state.viewer, isAdmin: false, role: 'admin' }),
}));
vi.mock('../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => rows,
}));
vi.mock('../../../server/services/widget/operatorPresence.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/operatorPresence.js')>()),
  readRoutingPresence: async (_c: unknown, _ws: string, ids: string[]) =>
    new Map(ids.map((id) => [id, { state: 'active', lastActivityAt: Date.now() }])),
}));

const { operatorActivityRouter } = await import('../../../server/routes/operatorActivity.js');

const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/operator-activity', operatorActivityRouter);

const WS = randomUUID();
const OTHER_WS = randomUUID();
const OWNER = randomUUID();
const SARA = randomUUID();
const REZA = randomUUID();

const DAY = 24 * 3600_000;
const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
const reply = (sender: string, days: number, workspace = WS): Row => ({
  id: randomUUID(), conversation_id: randomUUID(), sender_type: 'agent', sender_id: sender,
  created_at: ago(days), 'conversations.workspace_id': workspace,
});

const report = async (viewer = OWNER, days = 7) => {
  state.viewer = viewer;
  const res = await request(app).get(`/api/operator-activity/${WS}/stats?days=${days}`);
  const operators = Object.fromEntries(((res.body.operators ?? []) as Row[]).map((o) => [o.user_id as string, o]));
  return { status: res.status, totals: res.body.totals as Row, operators };
};

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.workspace_members = [OWNER, SARA, REZA].map((user_id) => ({ workspace_id: WS, user_id, role: user_id === OWNER ? 'owner' : 'admin' }));
  state.db.tables.profiles = [OWNER, SARA, REZA].map((id) => ({ id, full_name: id.slice(0, 4), email: null }));
  state.db.tables.user_availability_prefs = [];
  state.db.tables.conversations = [];
  state.db.tables.conversation_messages = [];
  state.db.tables.conversation_ratings = [];
  state.db.tables.workspace_member_hidden_pairs = [];
});

describe('Replies sent', () => {
  it('counts a reply of the window in a conversation that began before it, and none sent before it', async () => {
    // The conversation began a month ago; two of its replies are this week's.
    const old = { id: randomUUID(), workspace_id: WS, assigned_to: SARA, status: 'open', created_at: ago(30), metadata: {} };
    state.db.tables.conversations = [old];
    state.db.tables.conversation_messages = [reply(SARA, 29), reply(SARA, 2), reply(SARA, 1)].map((m) => ({ ...m, conversation_id: old.id }));
    const { operators, totals } = await report();
    expect(operators[SARA]).toMatchObject({ replies_sent: 2, conversations_assigned: 0 });
    expect(totals.replies_sent).toBe(2);
    expect((await report(OWNER, 30)).operators[SARA]).toMatchObject({ replies_sent: 3 });
  });

  it('counts only this workspace\'s replies, and only the operators\' own', async () => {
    state.db.tables.conversation_messages = [
      reply(SARA, 1), reply(SARA, 1, OTHER_WS), reply(REZA, 1),
      { ...reply(SARA, 1), sender_type: 'ai' }, { ...reply(SARA, 1), sender_id: null },
    ];
    const { operators, totals } = await report();
    expect([operators[SARA].replies_sent, operators[REZA].replies_sent, totals.replies_sent]).toEqual([1, 1, 2]);
  });

  it('is not cut short for a busy team', async () => {
    state.db.tables.conversation_messages = [
      ...Array.from({ length: 10_500 }, () => reply(SARA, 1)), ...Array.from({ length: 40 }, () => reply(REZA, 1)),
    ];
    const { operators, totals } = await report();
    expect([operators[SARA].replies_sent, operators[REZA].replies_sent, totals.replies_sent]).toEqual([10_500, 40, 10_540]);
  });

  it('a failed count is an error, not a zero', async () => {
    state.db.failing.add('conversation_messages');
    expect((await report()).status).toBe(500);
  });
});

describe('members hidden from each other', () => {
  beforeEach(() => {
    const [user_a, user_b] = [SARA, REZA].sort();
    state.db.tables.workspace_member_hidden_pairs = [{ workspace_id: WS, user_a, user_b }];
    state.db.tables.conversation_messages = [reply(SARA, 1), reply(REZA, 1), reply(REZA, 1)];
    state.db.tables.conversations = [
      { id: randomUUID(), workspace_id: WS, assigned_to: REZA, status: 'resolved', created_at: ago(1), metadata: {} },
    ];
    state.db.tables.conversation_ratings = [
      { id: randomUUID(), workspace_id: WS, subject: 'operator', operator_id: SARA, score: 5, created_at: ago(1) },
      { id: randomUUID(), workspace_id: WS, subject: 'operator', operator_id: REZA, score: 1, created_at: ago(1) },
    ];
  });

  it('neither is in the report the other opens, nor in its totals', async () => {
    const mine = await report(SARA);
    expect(Object.keys(mine.operators).sort()).toEqual([OWNER, SARA].sort());
    expect(mine.totals).toMatchObject({ operators: 2, replies_sent: 1, conversations_assigned: 0, online_now: 2, csat_avg: 5, csat_count: 1 });
    expect(Object.keys((await report(REZA)).operators).sort()).toEqual([OWNER, REZA].sort());
  });

  it('everyone else sees both', async () => {
    const all = await report(OWNER);
    expect(Object.keys(all.operators)).toHaveLength(3);
    expect(all.totals).toMatchObject({ operators: 3, replies_sent: 3, conversations_assigned: 1, csat_avg: 3, csat_count: 2 });
  });

  it('the report is not served on a guess when the pairs cannot be read', async () => {
    state.db.failing.add('workspace_member_hidden_pairs');
    expect((await report(SARA)).status).toBe(500);
  });
});
