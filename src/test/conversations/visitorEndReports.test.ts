// @vitest-environment node
/**
 * A chat its visitor ended (closed_reason 'visitor', migration 453) in the
 * operator activity report: counted for the operator who had it as "ended by
 * the visitor", never as their resolve nor as closed automatically; a resolve
 * of theirs that the visitor ended later stays their resolve. The rest of the
 * report is what it was (operatorActivityReport.test.ts), and so is the
 * answer for a team none of whose visitors ended a chat, but for the zero.
 *
 * The weekly summary's count is read by the database itself:
 * src/test/integration/chatControlsRoutes.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from './fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: OWNER, isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => rows,
}));
vi.mock('../../../server/services/widget/operatorPresence.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/operatorPresence.js')>()),
  readRoutingPresence: async (_c: unknown, _ws: string, ids: string[]) => new Map(ids.map((id) => [id, { state: 'offline', lastActivityAt: null }])),
}));

const WS = '33333333-3333-4333-8333-333333333333';
const OWNER = '11111111-1111-4111-8111-111111111111';
const SARA = '22222222-2222-4222-8222-222222222222';

const { operatorActivityRouter } = await import('../../../server/routes/operatorActivity.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/operator-activity', operatorActivityRouter);

const report = async () => {
  const res = await request(app).get(`/api/operator-activity/${WS}/stats?days=7`);
  expect(res.status).toBe(200);
  return { totals: res.body.totals as Row, of: (id: string) => (res.body.operators as Row[]).find((o) => o.user_id === id)! };
};
const chat = (status: string, metadata: Row = {}, assigned_to: string | null = SARA): Row =>
  ({ id: randomUUID(), workspace_id: WS, assigned_to, status, metadata, created_at: new Date(Date.now() - 86_400_000).toISOString() });
const endedFrom = (closed_from: string, assigned_to?: string | null) => chat('closed', { closed_reason: 'visitor', closed_from }, assigned_to);
const counts = (row: Row) => [row.conversations_assigned, row.conversations_resolved, row.conversations_auto_closed, row.conversations_closed_by_visitor];

beforeEach(() => {
  state.db = createFakeServiceDb();
  Object.assign(state.db.tables, {
    workspace_members: [OWNER, SARA].map((user_id) => ({ workspace_id: WS, user_id, role: user_id === OWNER ? 'owner' : 'agent' })),
    profiles: [OWNER, SARA].map((id) => ({ id, full_name: id.slice(0, 4), email: null })),
    user_availability_prefs: [], conversations: [], conversation_messages: [], conversation_ratings: [], workspace_member_hidden_pairs: [],
  });
});

describe('the operator activity report', () => {
  it('counts a visitor\'s end apart from a resolve and from an automatic close', async () => {
    state.db.tables.conversations = [
      endedFrom('open'), endedFrom('pending'),
      endedFrom('resolved'), // resolved by them, ended by the visitor later: still their resolve
      chat('resolved'), chat('closed', { closed_reason: 'operator', closed_from: 'open' }), chat('closed'),
      chat('closed', { closed_reason: 'inactivity', closed_from: 'open' }),
      chat('open', { closed_reason: 'visitor', closed_from: 'open' }), // brought back: it has no end
      endedFrom('open', OWNER),
    ];
    const { totals, of } = await report();
    expect(counts(of(SARA))).toEqual([8, 4, 1, 2]);
    expect(counts(of(OWNER))).toEqual([1, 0, 0, 1]);
    expect(counts(totals)).toEqual([9, 4, 1, 3]);
  });

  it('one nobody had is nobody\'s, as every other end', async () => {
    state.db.tables.conversations = [endedFrom('open', null), chat('resolved', {}, null)];
    expect(counts((await report()).totals)).toEqual([0, 0, 0, 0]);
  });

  it('reads as it did where no visitor ended a chat', async () => {
    state.db.tables.conversations = [chat('resolved'), chat('open')];
    const { of } = await report();
    expect(counts(of(SARA))).toEqual([2, 1, 0, 0]);
  });
});
