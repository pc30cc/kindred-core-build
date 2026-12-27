// @vitest-environment node
/**
 * A chat its visitor ended ("End chat", migration 465), as the team's side
 * of the server treats it:
 *
 *   - its closed line (conversationClosedNotice.ts, by 'visitor') names
 *     nobody as its closer, says why it ended and keeps who the rating is
 *     about; none is due where the thread already ends with one, and a failed
 *     read is thrown, never "none";
 *   - PATCH /api/conversations/:id: the team can reopen it, and change
 *     anything else about it; "Resolve", "Pending" and "Close" leave it as
 *     its visitor ended it, also when they were pressed at the same moment,
 *     so no second line, rating or resolve comes of them.
 *
 * The real route runs against an in-memory data layer. The end itself and the
 * same races against a held row lock: src/test/integration/
 * chatControlsRoutes.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from './fakeServiceDb';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  templateFails: false,
  events: [] as Array<Record<string, unknown>>,
  operatorEvents: [] as Array<Record<string, unknown>>,
  published: [] as unknown[],
  transcripts: [] as unknown[],
  /** Runs once between the PATCH's read of the conversation and its write. */
  meanwhile: null as null | (() => void),
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/widget/configSnapshot.js', async (orig) => {
  const { chatWidgetTemplate } = await import('../../../shared/widgetTemplates.js');
  return {
    ...(await orig<typeof import('../../../server/services/widget/configSnapshot.js')>()),
    workspaceChatTemplate: async () => {
      if (state.templateFails) throw new Error('snapshot unavailable');
      return { id: 'default', descriptor: chatWidgetTemplate('default'), options: {} };
    },
  };
});
vi.mock('../../../server/services/storage/urlResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/storage/urlResolver.js')>()),
  hydrateUserAvatars: async (_c: unknown, rows: Row[]) => rows,
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({
  publishConversationEvent: async (_c: unknown, _ws: string, _cid: string, envelope: unknown) => { state.published.push(envelope); return { ok: true }; },
  publishOperatorEvent: async (_c: unknown, payload: Record<string, unknown>) => { state.operatorEvents.push(payload); },
  buildMessageEnvelope: (m: Record<string, unknown>) => ({ type: 'message', payload: m }),
}));
vi.mock('../../../server/services/conversationEvents.js', () => ({
  recordConversationEvent: async (_c: unknown, input: Record<string, unknown>) => { state.events.push(input); return { ok: true }; },
  recordAuditAndEvent: async (_c: unknown, input: Record<string, unknown>) => { state.events.push(input); },
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: ALI, isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/contactChatLocks.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/contactChatLocks.js')>()),
  conversationLockedNow: async () => {
    const between = state.meanwhile;
    state.meanwhile = null;
    between?.();
    return { locked: false, state: null };
  },
}));
vi.mock('../../../server/services/conversationAssignment.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/conversationAssignment.js')>()),
  checkAssignmentTarget: async () => ({ ok: true }),
  announceManualAssignment: async () => undefined,
}));
vi.mock('../../../server/services/notificationEmail/producers.js', () => ({ queueTranscript: async (_c: unknown, input: unknown) => { state.transcripts.push(input); } }));
vi.mock('../../../server/services/platformSupport/service.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformSupport/service.js')>()),
  onSupportConversationChanged: async () => undefined,
}));

const ALI = '11111111-1111-4111-8111-111111111111';
const SARA = '22222222-2222-4222-8222-222222222222';
const WS = '33333333-3333-4333-8333-333333333333';
const ENDED = {
  closed_reason: 'visitor', closed_by: 'visitor', closed_at: '2026-12-27T10:00:00.000Z', closed_from: 'open', closed_outcome: 'human', closed_line_id: 'line-1',
};

const { prepareClosedLine } = await import('../../../server/services/conversationClosedNotice.js');
const { conversationsRouter } = await import('../../../server/routes/conversations.js');
const config = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as never;
const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: config }); next(); });
app.use('/api/conversations', conversationsRouter);

let clock = Date.parse('2026-12-27T09:00:00Z');
const tick = () => new Date((clock += 1000)).toISOString();

function conversation(fields: Row = {}): Row {
  const row: Row = { id: randomUUID(), workspace_id: WS, status: 'open', priority: 'normal', assigned_to: SARA, tags: [], metadata: {}, created_at: tick(), updated_at: tick(), ...fields };
  state.db.tables.conversations.push(row);
  return row;
}
const ended = (fields: Row = {}) => conversation({ status: 'closed', metadata: { ...ENDED }, ...fields });
function said(chat: Row, sender_type: string, metadata: Row = {}, sender_id: string | null = sender_type === 'agent' ? SARA : null): string {
  const id = randomUUID();
  state.db.tables.conversation_messages.push({ id, conversation_id: chat.id, sender_type, sender_id, body: 'hi', metadata, created_at: tick() });
  return id;
}
/** What the visitor's end leaves on the row, a moment after the team's request read it. */
const endsNow = (chat: Row) => () => { Object.assign(chat, { status: 'closed', metadata: { ...ENDED } }); };
const lines = (chat: Row) => state.db.tables.conversation_messages
  .filter((m) => m.conversation_id === chat.id && (m.metadata as Row).kind === 'conversation_closed');
const line = (chat: Row) => prepareClosedLine(config, { workspaceId: WS, conversationId: String(chat.id), by: 'visitor' });
/** The answer, once everything it left running is over. */
async function patch(chat: Row, body: Row) {
  const res = await request(app).patch(`/api/conversations/${chat.id}`).send({ workspace_id: WS, ...body });
  await new Promise((r) => setTimeout(r, 20));
  return res;
}
/** Nothing of a close or a resolve came of it. */
function leftAsItEnded(chat: Row) {
  expect([chat.status, chat.metadata]).toEqual(['closed', ENDED]);
  expect(lines(chat)).toEqual([]);
  expect(state.events.filter((e) => JSON.stringify(e).includes('status'))).toEqual([]);
  expect(state.operatorEvents.filter((e) => (e.changes as Row).status)).toEqual([]);
  expect([state.published, state.transcripts, state.db.rpcs.filter((r) => /thread|invitation/.test(r.fn))]).toEqual([[], [], []]);
}

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.now = tick;
  // Migration 057's merge: what the PATCH writes of an end, or clears.
  state.db.rpc = (fn, args) => {
    const row = fn === 'patch_conversation_metadata' ? state.db.tables.conversations.find((c) => c.id === args.p_conversation_id) : undefined;
    // (377: only while the row still reads as it was read.)
    const now = (key: string) => (key === 'status' || key === 'assigned_to' ? row?.[key] : (row?.metadata as Row)?.[key]) ?? null;
    if (row && Object.entries((args.p_expected ?? {}) as Row).some(([key, was]) => now(key) !== was)) return { data: null, error: null };
    if (row) row.metadata = { ...(row.metadata as Row), ...(args.p_patch as Row) };
    return { data: !!row, error: null };
  };
  Object.assign(state.db.tables, {
    conversations: [], conversation_messages: [], conversation_ratings: [],
    profiles: [{ id: ALI, full_name: 'Ali', avatar_storage_key: null }, { id: SARA, full_name: 'سارا', avatar_storage_key: null }],
  });
  Object.assign(state, { templateFails: false, meanwhile: null });
  for (const list of [state.events, state.operatorEvents, state.published, state.transcripts]) list.length = 0;
});

describe('the line of a visitor\'s end', () => {
  it('names no closer, says why, and keeps who the rating is about', async () => {
    const chat = conversation();
    said(chat, 'contact');
    said(chat, 'agent');
    expect(await line(chat)).toEqual({
      body: 'The conversation was closed',
      metadata: {
        kind: 'conversation_closed', by: 'visitor', closed_reason: 'visitor', status: 'closed',
        agent_id: null, agent_name: null, operator_id: SARA, operator_name: 'سارا',
      },
    });
    // Whoever holds it and never wrote is not whom it is about, and the AI is nobody.
    const byAi = conversation({ assigned_to: ALI });
    said(byAi, 'contact');
    said(byAi, 'ai');
    expect((await line(byAi))?.metadata).toMatchObject({ operator_id: null, operator_name: null, agent_id: null });
  });

  it('is none where the thread already ends with one, and due again once something was said', async () => {
    const chat = conversation();
    said(chat, 'contact');
    said(chat, 'system', { kind: 'conversation_closed', by: 'visitor', closed_reason: 'visitor', status: 'closed' });
    expect(await line(chat)).toBeNull();
    said(chat, 'contact');
    expect(await line(chat)).not.toBeNull();
  });

  it('a failed read is an error, not "none due"', async () => {
    const chat = conversation();
    said(chat, 'contact');
    for (const table of ['conversations', 'conversation_messages']) {
      state.db.failing.add(table);
      await expect(line(chat)).rejects.toMatchObject({ message: expect.stringContaining('unavailable') });
      state.db.failing.clear();
    }
    state.templateFails = true;
    await expect(line(chat)).rejects.toThrow('snapshot unavailable');
  });
});

describe('the team, on a chat its visitor ended', () => {
  it.each(['resolved', 'pending', 'closed'])('"%s" changes nothing of its end; the rest of the request is saved', async (status) => {
    const chat = ended();
    const alone = await patch(chat, { status });
    expect([alone.status, alone.body.conversation.status]).toEqual([200, 'closed']);
    leftAsItEnded(chat);
    const res = await patch(chat, { status, priority: 'high', tags: ['Refund'] });
    expect([res.status, res.body.conversation]).toEqual([200, expect.objectContaining({ status: 'closed', priority: 'high', tags: ['refund'] })]);
    leftAsItEnded(chat);
    expect(state.operatorEvents.map((e) => [e.kind, Object.keys(e.changes as Row)])).toEqual([['conversation_updated', ['priority', 'tags']]]);
  });

  it('"Reopen" brings it back, with nothing left of its end', async () => {
    const chat = ended();
    const res = await patch(chat, { status: 'open' });
    expect([res.status, chat.status]).toEqual([200, 'open']);
    for (const key of Object.keys(ENDED)) expect([key, (chat.metadata as Row)[key] ?? null]).toEqual([key, null]);
    // (its operator has it again, which the AI's own event says)
    expect(state.operatorEvents.map((e) => String(e.kind)).filter((kind) => kind.startsWith('conversation_'))).toEqual(['conversation_reopened']);
  });

  it('"Reopen" clears only the end it read: one the visitor made a moment later keeps its markers', async () => {
    const chat = ended();
    const again = { ...ENDED, closed_at: '2026-12-27T11:00:00.000Z', closed_line_id: 'line-2' };
    const rpc = state.db.rpc!;
    state.db.rpc = (fn, args) => {
      if (fn === 'patch_conversation_metadata' && chat.status === 'open') Object.assign(chat, { status: 'closed', metadata: again });
      return rpc(fn, args);
    };
    await patch(chat, { status: 'open' });
    expect(chat).toMatchObject({ status: 'closed', metadata: again });
  });

  it('one an operator or the quiet period closed is resolved as before', async () => {
    for (const closed_reason of ['operator', 'inactivity', undefined]) {
      const chat = conversation({ status: 'closed', metadata: { closed_reason } });
      await patch(chat, { status: 'resolved' });
      expect([closed_reason, chat.status]).toEqual([closed_reason, 'resolved']);
    }
  });
});

describe('the team at the same moment as the visitor', () => {
  it.each(['resolved', 'closed', 'pending', 'open'])('"%s" pressed as the visitor ended it: ended by the visitor, once; the rest is saved', async (status) => {
    const chat = conversation({ status: status === 'pending' ? 'open' : 'pending' });
    said(chat, 'agent');
    state.meanwhile = endsNow(chat);
    const res = await patch(chat, { status, priority: 'low' });
    expect([res.status, res.body.conversation]).toEqual([200, expect.objectContaining({ status: 'closed', priority: 'low' })]);
    leftAsItEnded(chat);
  });

  it('with a hand-over in the same request: the chat goes to the new one, ended as it is', async () => {
    const chat = conversation();
    state.meanwhile = endsNow(chat);
    const res = await patch(chat, { status: 'resolved', assigned_to: ALI, expected_assigned_to: SARA });
    expect([res.status, res.body.conversation]).toEqual([200, expect.objectContaining({ status: 'closed', assigned_to: ALI })]);
    leftAsItEnded(chat);
  });

  it('a holder that changed meanwhile is still a conflict, ended or not', async () => {
    for (const status of ['open', 'closed']) {
      const chat = conversation();
      state.meanwhile = () => { Object.assign(chat, { assigned_to: null, status }); };
      const res = await patch(chat, { status: 'resolved', assigned_to: ALI });
      expect([res.status, res.body]).toEqual([409, { error: 'assignment_changed', assigned_to: null }]);
      expect([chat.status, chat.assigned_to]).toEqual([status, null]);
    }
  });

  it('nothing else about a request that meets no end: resolved is resolved', async () => {
    const chat = conversation();
    const res = await patch(chat, { status: 'resolved' });
    expect([res.status, chat.status]).toEqual([200, 'resolved']);
    expect(state.operatorEvents.map((e) => e.kind)).toEqual(['conversation_resolved']);
    expect(state.transcripts).toHaveLength(1);
  });

  it('a chat that is gone is an error, not an end', async () => {
    const chat = conversation();
    state.meanwhile = () => { state.db.tables.conversations = []; };
    expect((await patch(chat, { status: 'resolved' })).status).toBe(500);
  });
});
