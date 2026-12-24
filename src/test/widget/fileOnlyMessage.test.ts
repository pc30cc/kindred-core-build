// @vitest-environment node
/**
 * POST /api/widget/message with a file and no text: the message is sent with
 * its file or not at all.
 *
 *   - A file that cannot be sent (any more) is 409 `attachment_unavailable`,
 *     which the widget shows as a message that was not sent, before a
 *     conversation, a message or a notice exists.
 *   - A resend of a message that did go out finds its file on it.
 *   - Of two messages naming one file at once one carries it, the other is
 *     taken back; a write that only failed is an error the widget tries again.
 *   - With a text the text goes on alone, as before.
 *
 * The REAL widgetRouter and attachment helpers run in-process against
 * fakeServiceDb.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

type Next = () => void;
const WS = '11111111-1111-4111-8111-111111111111';
const VISITOR = '33333333-3333-4333-8333-333333333333';
const FILE = '44444444-4444-4444-8444-444444444444';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  pushes: [] as unknown[],
  routed: [] as unknown[],
  published: [] as unknown[],
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/widget/security.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/security.js')>()),
  enforceWidgetToken: (req: Row, _res: unknown, next: Next) => { req.visitorId = '33333333-3333-4333-8333-333333333333'; next(); },
  enforceOrigin: (_req: unknown, _res: unknown, next: Next) => next(),
  widgetRateLimit: () => (_req: unknown, _res: unknown, next: Next) => next(),
}));
vi.mock('../../../server/services/widget/planGate.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/planGate.js')>()),
  widgetPlanDenied: async () => new Set(),
}));
vi.mock('../../../server/services/billing/conversationLimit.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/billing/conversationLimit.js')>()),
  enforceMaxConversationsLimit: async () => true,
}));
vi.mock('../../../server/services/push/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/push/index.js')>()),
  notifyInboundMessage: async (_c: unknown, p: unknown) => { state.pushes.push(p); },
}));
vi.mock('../../../server/services/chatRouting.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/chatRouting.js')>()),
  routeHumanBoundConversation: async (_c: unknown, a: unknown) => { state.routed.push(a); },
}));
vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async (...a: unknown[]) => { state.published.push(a); return { ok: true }; },
  publishOperatorEvent: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/conversationEvents.js', () => ({
  recordConversationEvent: async () => ({ ok: true }),
  recordAuditAndEvent: async () => undefined,
}));

const { widgetRouter } = await import('../../../server/routes/widget.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k' } }); next(); });
app.use(express.json());
app.use('/api/widget', widgetRouter);

const send = (body: Row) => request(app).post('/api/widget/message').send({ workspace_id: WS, ...body });
const tables = () => state.db.tables;
const messages = () => tables().conversation_messages ?? [];
const file = () => tables().conversation_attachments![0];
const quiet = () => { expect(state.pushes).toEqual([]); expect(state.routed).toEqual([]); expect(state.published).toEqual([]); };

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.now = () => new Date().toISOString();
  Object.assign(tables(), {
    widget_settings: [{ workspace_id: WS, enabled: true, chat_enabled: true }],
    conversations: [],
    conversation_messages: [],
    conversation_attachments: [{
      id: FILE, workspace_id: WS, status: 'uploaded', uploaded_by_type: 'visitor', uploaded_by_visitor_id: VISITOR,
      conversation_id: null, message_id: null,
    }],
  });
  state.db.rpc = (fn: string, args: Record<string, unknown>) => {
    if (fn !== 'ensure_active_conversation') return { data: null, error: null };
    const id = randomUUID();
    tables().conversations!.push({ id, workspace_id: WS, status: 'open', metadata: args.p_metadata, contact_id: args.p_contact_id, visitor_session_id: null });
    return { data: [{ id, created: true, matched_by: null }], error: null };
  };
  for (const list of [state.pushes, state.routed, state.published]) list.length = 0;
});

describe('a message that is only a file', () => {
  it('is sent with it', async () => {
    const res = await send({ attachment_id: FILE, client_message_id: 'local_1_file' });
    expect(res.status).toBe(200);
    expect(messages()).toHaveLength(1);
    expect(file()).toMatchObject({ status: 'attached', message_id: res.body.message_id, conversation_id: res.body.conversation_id });
  });

  it.each<[string, Row | null]>([
    ['its time as an unsent upload was over', null],
    ['it never finished uploading', { status: 'uploading' }],
    ['another message carries it', { status: 'attached', message_id: randomUUID() }],
    ['it is another visitor\'s', { uploaded_by_visitor_id: randomUUID() }],
    ['it is another workspace\'s', { workspace_id: randomUUID() }],
  ])('is refused when %s: nothing is written or told', async (_name, change) => {
    if (change) Object.assign(file(), change); else tables().conversation_attachments = [];
    const res = await send({ attachment_id: FILE, client_message_id: 'local_1_file' });
    expect(res.status).toBe(409);
    expect(res.body.code).toBe('attachment_unavailable');
    expect(messages()).toEqual([]);
    expect(tables().conversations).toEqual([]);
    quiet();
  });

  it('sent again after its answer was lost, is the message that went out', async () => {
    const first = await send({ attachment_id: FILE, client_message_id: 'local_1_file' });
    tables().conversations![0].metadata = { visitor_id: VISITOR };
    const again = await send({ conversation_id: first.body.conversation_id, attachment_id: FILE, client_message_id: 'local_1_file' });
    expect(again.status).toBe(200);
    expect(again.body.message_id).toBe(first.body.message_id);
    expect(messages()).toHaveLength(1);
  });

  it('whose file another message took a moment before is taken back; its conversation stays for the next one', async () => {
    state.db.beforeInsert = (table: string) => {
      if (table === 'conversation_messages') Object.assign(file(), { status: 'attached', message_id: randomUUID() });
    };
    const res = await send({ attachment_id: FILE, client_message_id: 'local_1_file' });
    expect(res.status).toBe(409);
    expect(messages()).toEqual([]);
    expect(tables().conversations).toHaveLength(1);
    quiet();
  });

  it('whose file could not be written to it is taken back and tried again', async () => {
    state.db.missingColumns = { conversation_attachments: ['message_id'] };
    const first = await send({ attachment_id: FILE, client_message_id: 'local_1_file' });
    expect(first.status).toBe(500);
    expect(messages()).toEqual([]);
    quiet();
    state.db.missingColumns = {};
    expect((await send({ attachment_id: FILE, client_message_id: 'local_1_file' })).status).toBe(200);
    expect(messages()).toHaveLength(1);
    expect(file().status).toBe('attached');
  });

  it('whose file could not be read is an error to try again, not a lost file', async () => {
    state.db.failing = new Set(['conversation_attachments']);
    const res = await send({ attachment_id: FILE, client_message_id: 'local_1_file' });
    expect(res.status).toBe(500);
    expect(messages()).toEqual([]);
    quiet();
  });
});

it('a text goes on without a file that is gone', async () => {
  tables().conversation_attachments = [];
  const res = await send({ message: 'سلام', attachment_id: FILE, client_message_id: 'local_1_text' });
  expect(res.status).toBe(200);
  expect(messages().map((m) => m.body)).toEqual(['سلام']);
});
