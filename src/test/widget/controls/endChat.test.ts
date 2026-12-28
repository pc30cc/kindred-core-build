// @vitest-environment node
/**
 * POST /api/widget/conversations/:id/close (docs/visitor-widget/P6.md §5.1)
 * where something fails, and what an end tells whom:
 *
 *   - what cannot be read, prepared or done is "not now" (503), never a
 *     refusal, with nothing half done: the database function is not asked
 *     when the closed line could not be prepared, and nothing is written
 *     around it;
 *   - the function gets the line and the thread's end, and its answer is the
 *     only thing that is echoed: once, as a close by the team is, with nobody
 *     as the actor; an end that was there before tells nobody again;
 *   - an echo that fails does not fail the visitor's answer;
 *   - the log says why, not who.
 *
 * The real widget router and services run on an in-memory data layer with the
 * function stood in for. The end itself, its races and every refusal are on a
 * real database in src/test/integration/chatControlsRoutes.pg.test.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../../conversations/fakeServiceDb';

type Next = () => void;
const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  plan: 'on' as 'on' | 'off' | 'unread',
  templateFails: false,
  echoFails: false,
  operators: [] as Array<Record<string, unknown>>,
  thread: [] as Array<Record<string, unknown>>,
  withdrawn: [] as unknown[],
  noted: [] as unknown[],
}));

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/entitlements.js')>()),
  resolveWidgetCapability: async (_c: unknown, _ws: string, key: string, unreadable?: () => void) => {
    if (state.plan === 'unread') unreadable?.();
    return key === 'widget_end_chat' && state.plan === 'on';
  },
}));
vi.mock('../../../../server/services/widget/visitorIdentity.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/visitorIdentity.js')>()),
  readVisitorCookie: () => ({ v: VISITOR }),
}));
vi.mock('../../../../server/services/widget/security.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/widget/security.js')>()),
  enforceWidgetToken: (_req: unknown, _res: unknown, next: Next) => next(),
  enforceOrigin: (_req: unknown, _res: unknown, next: Next) => next(),
}));
vi.mock('../../../../server/services/widget/configSnapshot.js', async (orig) => {
  const { chatWidgetTemplate } = await import('../../../../shared/widgetTemplates.js');
  return {
    ...(await orig<typeof import('../../../../server/services/widget/configSnapshot.js')>()),
    workspaceChatTemplate: async () => {
      if (state.templateFails) throw new Error('snapshot unavailable');
      return { id: 'default', descriptor: chatWidgetTemplate('default'), options: {} };
    },
  };
});
vi.mock('../../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => rows,
}));
vi.mock('../../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/realtime/publish.js')>()),
  publishOperatorEvent: async (_c: unknown, event: Record<string, unknown>) => { state.operators.push(event); if (state.echoFails) throw new Error('realtime is away'); },
  publishConversationEvent: async (_c: unknown, _ws: string, cid: string, envelope: Record<string, unknown>) => {
    state.thread.push({ cid, ...envelope });
    if (state.echoFails) throw new Error('realtime is away');
    return { ok: true };
  },
}));
vi.mock('../../../../server/services/calls/invitations.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/calls/invitations.js')>()),
  withdrawInvitationsOfConversations: async (_c: unknown, ws: string, ids: string[]) => { state.withdrawn.push([ws, ids]); },
}));
vi.mock('../../../../server/services/visitorRatingReminder.js', async (orig) => ({
  ...(await orig<typeof import('../../../../server/services/visitorRatingReminder.js')>()),
  noteRatingReminder: async (_c: unknown, chat: unknown) => { state.noted.push(chat); },
}));

const VISITOR = '55555555-5555-4555-8555-555555555555';
const WS = '33333333-3333-4333-8333-333333333333';
const SARA = '22222222-2222-4222-8222-222222222222';
const AT = '2026-12-27T10:00:00.123+00:00';
const UNAVAILABLE = [503, { error: 'end_chat_unavailable', code: 'END_CHAT_UNAVAILABLE' }];

const { widgetRouter } = await import('../../../../server/routes/widget.js');
const { __resetWidgetRateLimitsForTests } = await import('../../../../server/services/widget/security.js');
const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } }); next(); });
app.use('/api/widget', widgetRouter);

let chat = '';
/** What conversation_close_by_visitor answers. */
let answer: () => { data: unknown; error: unknown };
const closed = (over: Row = {}): Row => ({
  outcome: 'closed', from_status: 'open', closed_at: AT, line_id: 'line-1', line_created_at: AT, event_id: 'event-1', event_type: 'resolved', event_created_at: AT, closed_outcome: 'human', ...over,
});
const asked = () => state.db.rpcs.filter((r) => r.fn === 'conversation_close_by_visitor');
/** The answer, once what it left running is over. */
async function end(id: string = chat, body: Row = { workspace_id: WS }) {
  const res = await request(app).post(`/api/widget/conversations/${id}/close`).send(body);
  await new Promise((r) => setTimeout(r, 10));
  return res;
}
const toldNobody = () => expect([state.operators, state.thread, state.withdrawn, state.noted, state.db.rpcs.filter((r) => r.fn === 'chat_routing_skip'), state.db.inserts]).toEqual([[], [], [], [], [], []]);

const logged: string[] = [];
const spies = (['error', 'warn'] as const).map((level) => vi.spyOn(console, level).mockImplementation((...args: unknown[]) => { logged.push(args.map(String).join(' ')); }));
afterAll(() => { for (const spy of spies) spy.mockRestore(); });

beforeEach(() => {
  __resetWidgetRateLimitsForTests();
  Object.assign(state, { plan: 'on', templateFails: false, echoFails: false });
  for (const list of [state.operators, state.thread, state.withdrawn, state.noted, logged]) list.length = 0;
  state.db = createFakeServiceDb();
  chat = randomUUID();
  Object.assign(state.db.tables, {
    widget_settings: [{ workspace_id: WS, chat_enabled: true, end_chat_enabled: true }],
    conversations: [{ id: chat, workspace_id: WS, status: 'open', assigned_to: SARA, contact_id: null, visitor_session_id: null, metadata: { visitor_id: VISITOR }, updated_at: AT }],
    conversation_messages: [
      { id: randomUUID(), conversation_id: chat, sender_type: 'contact', sender_id: null, body: 'hi', metadata: {}, created_at: '2026-12-27T09:00:00Z' },
      { id: randomUUID(), conversation_id: chat, sender_type: 'agent', sender_id: SARA, body: 'hello', metadata: {}, created_at: '2026-12-27T09:01:00Z' },
    ],
    profiles: [{ id: SARA, full_name: 'Sara', avatar_storage_key: null }],
  });
  answer = () => ({ data: [closed()], error: null });
  state.db.rpc = (fn) => (fn === 'conversation_close_by_visitor' ? answer() : { data: null, error: null });
});

describe('"not now", with nothing done', () => {
  const before: Array<[string, () => void]> = [
    ['the settings cannot be read', () => state.db.failing.add('widget_settings')],
    ['the plan cannot be read', () => { state.plan = 'unread'; }],
    ['the conversation cannot be read', () => state.db.failing.add('conversations')],
    ['its messages cannot be read, so its line could not be written', () => state.db.failing.add('conversation_messages')],
    ['nor its template', () => { state.templateFails = true; }],
  ];
  it.each(before)('when %s: the end is not even asked for', async (_what, breaks) => {
    breaks();
    const res = await end();
    expect([res.status, res.body]).toEqual(UNAVAILABLE);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(asked()).toEqual([]);
    toldNobody();
  });

  it.each([
    ['fails', { data: null, error: { code: '57014', message: 'canceling statement due to lock timeout' } }],
    ['is not there (before 465)', { data: null, error: { code: '42883', message: 'function public.conversation_close_by_visitor does not exist' } }],
    ['answers nothing', { data: [], error: null }],
    ['answers something unknown', { data: [{ outcome: 'later' }], error: null }],
  ])('when the function %s; asked again, it ends', async (_how, broken) => {
    answer = () => broken;
    const res = await end();
    expect([res.status, res.body]).toEqual(UNAVAILABLE);
    toldNobody();
    answer = () => ({ data: closed(), error: null });
    expect((await end()).body).toEqual({ ok: true, status: 'closed', closed_id: 'line-1', already: false });
  });

  it('says why in the log, and not who', async () => {
    answer = () => ({ data: null, error: { code: '57014', message: 'canceling statement due to lock timeout' } });
    await end();
    expect(logged).toEqual([expect.stringContaining('canceling statement due to lock timeout')]);
    for (const id of [chat, VISITOR, WS]) expect(logged.join(' ')).not.toContain(id);
  });
});

describe('what the function is given', () => {
  it('the nameless line with whom the rating is about, and what the end of a thread clears', async () => {
    await end(chat.toUpperCase());
    expect(asked().map((r) => r.args)).toEqual([{
      p_workspace_id: WS, p_conversation_id: chat,
      p_thread_end: expect.objectContaining({ ai_state: null, routing_pending: false, ai_handoff_requested: false }),
      p_line_body: 'The conversation was closed',
      p_line_metadata: expect.objectContaining({ kind: 'conversation_closed', by: 'visitor', closed_reason: 'visitor', agent_name: null, operator_id: SARA, operator_name: 'Sara' }),
    }]);
  });

  it('no line where the thread still ends with one: the answer names that one, and nobody is sent it again', async () => {
    state.db.tables.conversation_messages.push({ id: 'line-0', conversation_id: chat, sender_type: 'system', sender_id: null, body: 'x', metadata: { kind: 'conversation_closed', status: 'closed' }, created_at: '2026-12-27T09:02:00Z' });
    answer = () => ({ data: [closed({ line_id: null, line_created_at: null, closed_outcome: 'ai_resolved' })], error: null });
    expect((await end()).body).toEqual({ ok: true, status: 'closed', closed_id: 'line-0', already: false });
    expect(asked()[0].args).toMatchObject({ p_line_body: null, p_line_metadata: null });
    expect([state.thread, state.noted, state.operators.length]).toEqual([[], [], 2]);
  });
});

describe('who is told of an end', () => {
  it.each([['open', 'conversation_resolved'], ['pending', 'conversation_resolved'], ['resolved', 'conversation_updated']])('from %s: the Inbox as of a close by the team, with nobody as its actor', async (from_status, kind) => {
    const event_type = from_status === 'resolved' ? 'status_changed' : 'resolved';
    answer = () => ({ data: [closed({ from_status, event_type })], error: null });
    expect((await end()).status).toBe(200);
    const ids = { conversation_id: chat, workspace_id: WS, actor_id: null };
    expect(state.operators).toEqual([
      { kind, ...ids, changes: { status: { from: from_status, to: 'closed' } }, reason: 'visitor', updated_at: AT },
      { kind: 'timeline_event', ...ids, event_id: 'event-1', event_type, actor_type: 'visitor', created_at: AT },
    ]);
    expect(state.thread).toEqual([{ cid: chat, type: 'message', payload: expect.objectContaining({ id: 'line-1', sender_type: 'system', body: 'The conversation was closed', created_at: AT, metadata: expect.objectContaining({ by: 'visitor' }) }) }]);
    expect(state.withdrawn).toEqual([[WS, [chat]]]);
    expect(state.db.rpcs.filter((r) => r.fn === 'chat_routing_skip').map((r) => r.args)).toEqual([{ p_workspace_id: WS, p_conversation_id: chat, p_user_id: null }]);
    expect(state.noted).toEqual([]);
  });

  it('a chat the AI solved is noted for its reminder, once, by its line', async () => {
    answer = () => ({ data: [closed({ closed_outcome: 'ai_resolved' })], error: null });
    await end();
    expect(state.noted).toEqual([{ workspaceId: WS, conversationId: chat, closedLineId: 'line-1' }]);
  });

  it('nobody, of an end that was there before, of a call that is on and of a chat that is not theirs', async () => {
    const outcomes: Array<[Row, number, Row]> = [
      [{ outcome: 'already', line_id: 'line-0' }, 200, { ok: true, status: 'closed', closed_id: 'line-0', already: true }],
      [{ outcome: 'already', line_id: null }, 200, { ok: true, status: 'closed', closed_id: null, already: true }],
      [{ outcome: 'call_active' }, 409, { error: 'call_active', code: 'CALL_ACTIVE' }],
      [{ outcome: 'not_widget' }, 403, { error: 'Access denied to this conversation', code: 'CONVERSATION_ACCESS_DENIED' }],
      [{ outcome: 'not_found' }, 403, { error: 'Access denied to this conversation', code: 'CONVERSATION_ACCESS_DENIED' }],
    ];
    for (const [row, status, body] of outcomes) {
      answer = () => ({ data: [closed({ event_id: null, ...row })], error: null });
      const res = await end();
      expect([row.outcome, res.status, res.body]).toEqual([row.outcome, status, body]);
    }
    toldNobody();
  });

  it('an echo that fails is not the visitor\'s: the chat has ended', async () => {
    state.echoFails = true;
    const rpc = state.db.rpc!;
    state.db.rpc = (fn, args) => (fn === 'chat_routing_skip' ? { data: null, error: { code: 'XX000', message: 'away' } } : rpc(fn, args));
    expect((await end()).body).toEqual({ ok: true, status: 'closed', closed_id: 'line-1', already: false });
    expect([state.operators.length, state.thread.length]).toEqual([2, 1]);
  });
});

describe('who may ask', () => {
  it('nobody without the plan or the workspace\'s switch: a plain no, before the conversation is looked at', async () => {
    const off: Array<() => void> = [
      () => { state.plan = 'off'; }, () => { state.db.tables.widget_settings[0].end_chat_enabled = false; },
      () => { state.db.tables.widget_settings[0].chat_enabled = false; }, () => { state.db.tables.widget_settings = []; },
      () => { delete state.db.tables.widget_settings[0].end_chat_enabled; }, // (before 465)
    ];
    for (const change of off) {
      Object.assign(state, { plan: 'on' });
      state.db.tables.widget_settings = [{ workspace_id: WS, chat_enabled: true, end_chat_enabled: true }];
      state.db.reads.length = 0;
      change();
      const res = await end();
      expect([res.status, res.body]).toEqual([403, { error: 'end_chat_disabled', code: 'END_CHAT_DISABLED' }]);
      expect(state.db.reads).not.toContain('conversations');
    }
    expect(asked()).toEqual([]);
  });

  it('a request that names no conversation or no workspace is none', async () => {
    for (const [id, body] of [['x', { workspace_id: WS }], [chat, { workspace_id: [WS] }], [chat, { workspace_id: { eq: WS } }], [chat, {}]] as Array<[string, Row]>) {
      expect((await end(id, body)).status).toBe(400);
    }
    expect(asked()).toEqual([]);
  });
});
