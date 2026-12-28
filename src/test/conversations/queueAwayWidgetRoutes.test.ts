// @vitest-environment node
/**
 * The queue's place and the away thread's first message (issue #340 g4), as
 * runtime-late.js calls them, plus the escaping of the offline-message mail:
 *
 *   GET  /api/widget/queue?workspace_id&conversation_id
 *        → { position, wait_minutes } (nulls when not waiting, or before 276)
 *   POST /api/widget/offline-messages {…, client_message_id}
 *        → the leave-a-message answer + message_id; the same id again within
 *          24 h answers the same ids with nothing inserted, pushed or mailed.
 *        Without client_message_id (the leave-a-message form) the request is
 *        checked, stored and answered exactly as before; the conversation
 *        names its visitor, so it is in their list without a session too.
 *        Either may name the department the visitor chose: stored on the
 *        message, as POST /message does.
 *   The owners' mail (`offline_message_received`): the visitor's name, address
 *   and message are text, never markup, and never in the subject or the
 *   template's text part.
 *
 * The REAL widgetRouter runs in-process against fakeServiceDb.ts; availability,
 * billing limits, push, the timeline and the email outbox are stand-ins.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import http from 'node:http';
import express from 'express';
import type { AddressInfo } from 'node:net';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from './fakeServiceDb';

// eslint-disable-next-line @typescript-eslint/no-explicit-any -- parsed JSON, asserted on its shape
type Body = Record<string, any>;
type Next = () => void;
const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  visitor: 'visitor-1' as string | null,
  sent: [] as Array<Record<string, unknown>>,
  pushes: [] as Array<Record<string, unknown>>,
  events: [] as Array<Record<string, unknown>>,
  /** Conversations the leave-a-message form handed to routing. */
  routed: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/widget/visitorIdentity.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/visitorIdentity.js')>()),
  readVisitorCookie: () => (state.visitor ? { v: state.visitor } : null),
}));
vi.mock('../../../server/services/widget/security.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/security.js')>()),
  enforceWidgetToken: (_req: unknown, _res: unknown, next: Next) => next(),
  enforceOrigin: (_req: unknown, _res: unknown, next: Next) => next(),
}));
vi.mock('../../../server/services/widget/availability.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/widget/availability.js')>()),
  resolveAvailability: async () => ({ state: 'offline', reason: 'outside_hours', next_open_at: null }),
}));
vi.mock('../../../server/services/billing/locks/state.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/billing/locks/state.js')>()),
  locksEnabled: async () => false,
}));
vi.mock('../../../server/services/billing/conversationLimit.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/billing/conversationLimit.js')>()),
  enforceMaxConversationsLimit: async () => true,
  checkMaxConversationsAllowance: async () => ({ allowed: true }),
}));
vi.mock('../../../server/services/push/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/push/index.js')>()),
  notifyInboundMessage: async (_c: unknown, p: Record<string, unknown>) => { state.pushes.push(p); },
}));
vi.mock('../../../server/services/chatRouting.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/chatRouting.js')>()),
  routeOfflineCapture: async (_c: unknown, a: Record<string, unknown>) => { state.routed.push(a); return { outcome: 'no_eligible_agent', assignedTo: null }; },
}));
vi.mock('../../../server/services/conversationEvents.js', () => ({
  recordConversationEvent: async (_c: unknown, input: Record<string, unknown>) => { state.events.push(input); return { ok: true }; },
  recordAuditAndEvent: async () => undefined,
}));
vi.mock('../../../server/services/email/outbox.js', () => ({
  enqueueEmail: async (_c: unknown, request: Record<string, unknown>) => { state.sent.push(request); return { queued: true, id: 'q' }; },
}));
vi.mock('../../../server/services/auth-email.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/auth-email.js')>()),
  resolveWorkspaceAppUrl: async (_c: unknown, _ws: string, path: string) => `https://app.test${path}`,
}));
vi.mock('../../../server/services/knowledge-base/locks.js', () => ({ resolveKbLock: async () => null, applyKbUnlockedFilter: (q: unknown) => q }));
vi.mock('../../../server/routes/widgetIdentity.js', () => ({ widgetIdentityRouter: express.Router() }));
vi.mock('../../../server/routes/widgetCallbacks.js', () => ({ widgetCallbacksRouter: express.Router() }));
vi.mock('../../../server/routes/widgetDepartments.js', () => ({ widgetDepartmentsRouter: express.Router() }));
vi.mock('../../../server/routes/widgetCallInvitations.js', () => ({ widgetCallInvitationsRouter: express.Router() }));
vi.mock('../../../server/routes/widgetAttachments.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/routes/widgetAttachments.js')>()),
  widgetAttachmentsRouter: express.Router(),
}));

const { widgetRouter, escapeMailText } = await import('../../../server/routes/widget.js');
const { __resetWidgetRateLimitsForTests } = await import('../../../server/services/widget/security.js');
const { __resetEmailQuotaMemoryForTests } = await import('../../../server/services/email/sendQuota.js');
const { invalidateDepartmentCache } = await import('../../../server/services/calls/departments.js');

const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k' } }); next(); });
app.use(express.json());
app.use('/api/widget', widgetRouter);
const server = http.createServer(app).listen(0);

const WS = '11111111-1111-4111-8111-111111111111';
const SARA = '22222222-2222-4222-8222-222222222222';
const NOW = Date.parse('2026-10-18T09:00:00Z');
const HOUR = 60 * 60 * 1000;

type Answer = { status: number; body: Body; headers: http.IncomingHttpHeaders };
function call(method: 'GET' | 'POST', path: string, body?: unknown): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : '';
    const req = http.request({
      host: '127.0.0.1', port: (server.address() as AddressInfo).port, path, method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': Buffer.byteLength(payload) },
    }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => resolve({ status: res.statusCode || 0, body: d ? JSON.parse(d) : null, headers: res.headers }));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  state.db = createFakeServiceDb();
  state.db.now = () => new Date().toISOString();
  state.db.tables.workspace_members = [{ workspace_id: WS, user_id: SARA, role: 'owner' }];
  // The widget and its chat on (POST /offline-messages checks them, as /message).
  (state.db.tables.widget_settings ||= []).push({ workspace_id: WS, enabled: true, chat_enabled: true });
  state.db.tables.profiles = [{ id: SARA, email: 'owner@example.com' }];
  state.visitor = 'visitor-1';
  state.sent.length = 0;
  state.pushes.length = 0;
  state.events.length = 0;
  state.routed.length = 0;
  __resetWidgetRateLimitsForTests();
  __resetEmailQuotaMemoryForTests();
});
afterEach(() => { vi.useRealTimers(); });

// ─── GET /queue ────────────────────────────────────────────────────────────
function queued(fields: Row = {}, meta: Row = {}): string {
  const id = randomUUID();
  (state.db.tables.conversations ||= []).push({
    id, workspace_id: WS, status: 'open', assigned_to: null, contact_id: null, visitor_session_id: null,
    metadata: { visitor_id: 'visitor-1', routing_outcome: 'manual_queue', queued_at: new Date(NOW - 60_000).toISOString(), ...meta },
    ...fields,
  });
  return id;
}
const queue = (cid: string, extra = '') => call('GET', `/api/widget/queue?workspace_id=${WS}&conversation_id=${cid}${extra}`);

describe('GET /queue', () => {
  it('a queued conversation: chat_queue_status\'s two integers, no-store', async () => {
    const cid = queued();
    state.db.rpc = (fn) => (fn === 'chat_queue_status' ? { data: [{ queue_position: 2, wait_minutes: 3 }], error: null } : { data: null, error: null });
    const res = await queue(cid);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body).toEqual({ position: 2, wait_minutes: 3 });
    expect(state.db.rpcs).toEqual([{ fn: 'chat_queue_status', args: { p_workspace_id: WS, p_conversation_id: cid } }]);
    // No estimate yet (fewer than 3 claims): the place alone.
    state.db.rpc = () => ({ data: [{ queue_position: 1, wait_minutes: null }], error: null });
    expect((await queue(cid)).body).toEqual({ position: 1, wait_minutes: null });
  });

  it('nulls without asking the database when the conversation is not waiting: assigned, closed, never queued', async () => {
    state.db.rpc = () => ({ data: [{ queue_position: 9, wait_minutes: 9 }], error: null });
    for (const cid of [
      queued({ assigned_to: SARA }),
      queued({ status: 'resolved' }),
      queued({ status: 'closed' }),
      queued({}, { routing_outcome: 'assigned_auto' }),
      queued({}, { queued_at: null }),
    ]) {
      expect((await queue(cid)).body).toEqual({ position: null, wait_minutes: null });
    }
    expect(state.db.rpcs).toHaveLength(0);
  });

  it('before 276 (no chat_queue_status) or on any error: nulls, never a 500; no row (spam): nulls', async () => {
    const cid = queued();
    state.db.rpc = () => ({ data: null, error: { code: '42883', message: 'function public.chat_queue_status(uuid, uuid) does not exist' } });
    expect(await queue(cid)).toMatchObject({ status: 200, body: { position: null, wait_minutes: null } });
    state.db.rpc = () => ({ data: [], error: null });
    expect((await queue(cid)).body).toEqual({ position: null, wait_minutes: null });
  });

  it('403 for another visitor\'s conversation, 400 without the ids', async () => {
    const theirs = queued({}, { visitor_id: 'visitor-2' });
    expect(await queue(theirs)).toMatchObject({ status: 403, body: { code: 'CONVERSATION_ACCESS_DENIED' } });
    expect((await call('GET', `/api/widget/queue?workspace_id=${WS}`)).status).toBe(400);
    expect((await call('GET', `/api/widget/queue?workspace_id=${WS}&conversation_id=nope`)).status).toBe(400);
    expect(state.db.rpcs).toHaveLength(0);
  });
});

// ─── GET /availability ─────────────────────────────────────────────────────
describe('GET /availability (V-17: the widget reads the team\'s state again while open)', () => {
  it('the same payload as /config\'s availability, now, no-store; 400 without a workspace', async () => {
    const res = await call('GET', `/api/widget/availability?workspace_id=${WS}&locale=fa`);
    expect(res.status).toBe(200);
    expect(res.headers['cache-control']).toBe('no-store');
    expect(res.body.availability).toMatchObject({ state: 'offline', reason: 'outside_hours', next_open_at: null });
    expect((await call('GET', '/api/widget/availability')).status).toBe(400);
  });
});

// ─── POST /offline-messages ────────────────────────────────────────────────
const leave = (body: Row) => call('POST', '/api/widget/offline-messages', { workspace_id: WS, ...body });
const tick = () => new Promise((r) => setTimeout(r, 20));

describe('POST /offline-messages without client_message_id (the leave-a-message form): exactly as before', () => {
  it('a conversation tagged offline that names its visitor, the message with its two keys, no message_id in the answer', async () => {
    const res = await leave({ message: 'سلام، قیمت؟', locale: 'fa', honeypot: '' });
    expect(res.status).toBe(200);
    expect(Object.keys(res.body).sort()).toEqual(['captured', 'conversation_id', 'ok', 'transitioning']);
    const conv = state.db.inserts.find((i) => i.table === 'conversations')!.row;
    expect(conv.metadata).toEqual({ visitor_id: 'visitor-1' });
    expect(conv).toMatchObject({ tags: ['offline'], subject: 'Offline message', status: 'open' });
    const msg = state.db.inserts.find((i) => i.table === 'conversation_messages')!.row;
    expect(msg.metadata).toEqual({ source: 'offline_capture', visitor_id: 'visitor-1' });
  });

  it('the language the widget spoke stays on the message, for what is written to them later; one nobody knows does not', async () => {
    const kept = async (ui_language: unknown) => {
      state.db.inserts.length = 0;
      expect((await leave({ message: 'سلام', locale: 'de', ui_language })).status).toBe(200);
      return state.db.inserts.find((i) => i.table === 'conversation_messages')!.row.metadata;
    };
    expect(await kept('de')).toMatchObject({ ui_language: 'de' });
    expect(await kept('xx')).not.toHaveProperty('ui_language');
  });

  it('without a visitor id there is none to name', async () => {
    state.visitor = null;
    expect((await leave({ message: 'سلام' })).status).toBe(200);
    expect(state.db.inserts.find((i) => i.table === 'conversations')!.row).not.toHaveProperty('metadata');
  });

  it('a message is what a chat message may be (V-32): one character is taken, a blank one refused (400 invalid_payload)', async () => {
    expect((await leave({ message: 'x' })).status).toBe(200);
    state.db.inserts.length = 0;
    const res = await leave({ message: '   ' });
    expect(res).toMatchObject({ status: 400, body: { error: 'invalid_payload' } });
    expect(state.db.inserts).toHaveLength(0);
  });
});

describe('POST /offline-messages: whatever way to reach the visitor the form collected is kept (V-09)', () => {
  it('a name and a phone alone (Persian digits): a contact with both, the conversation linked, the phone in the timeline and the owners\' mail', async () => {
    const res = await leave({ message: 'لطفاً تماس بگیرید', name: 'علی', phone: '۰۹۱۲ ۳۴۵ ۶۷۸۹', locale: 'fa' });
    expect(res.status).toBe(200);
    const contacts = state.db.inserts.filter((i) => i.table === 'contacts');
    expect(contacts).toHaveLength(1);
    expect(contacts[0].row).toMatchObject({ workspace_id: WS, name: 'علی', email: null, phone: '09123456789' });
    expect((contacts[0].row.metadata as Row).visitor_id).toBe('visitor-1');
    const conv = state.db.inserts.find((i) => i.table === 'conversations')!.row;
    expect(conv.contact_id).toBe(state.db.tables.contacts![0].id);
    const captured = state.events.find((e) => e.eventType === 'captured_offline')!;
    expect(captured.payload).toMatchObject({ contact_email: null, contact_phone: '09123456789' });
    await tick();
    const mail = state.sent[0] as { templateData: Record<string, string>; htmlData: Record<string, string>; html: string; text: string };
    expect(mail.htmlData).toMatchObject({ contact_name: 'علی', contact_email: '', contact_phone: '09123456789' });
    // Nothing the visitor typed is offered to the subject or the template's text part.
    expect(mail.templateData).toMatchObject({ contact_name: '', contact_email: '', contact_phone: '' });
    expect(mail.html).toContain('09123456789');
    expect(mail.text).toContain('Phone: 09123456789');
  });

  it('a visitor already known (their session\'s contact) leaving only a message: the capture is filed under that contact, nothing new made', async () => {
    const own = randomUUID();
    state.db.tables.contacts = [{ id: own, workspace_id: WS, name: 'سارا', email: null, phone: null, metadata: {} }];
    state.db.tables.visitor_sessions = [{ id: randomUUID(), workspace_id: WS, visitor_id: 'visitor-1', contact_id: own, last_seen_at: new Date(NOW).toISOString() }];
    const res = await leave({ message: 'سلام، هنوز منتظرم' });
    expect(res.status).toBe(200);
    expect(state.db.inserts.filter((i) => i.table === 'contacts')).toHaveLength(0);
    expect(state.db.inserts.find((i) => i.table === 'conversations')!.row.contact_id).toBe(own);
  });

  it('their own contact gets the phone it lacked, never another contact\'s', async () => {
    const own = randomUUID();
    state.db.tables.contacts = [{ id: own, workspace_id: WS, name: null, email: null, phone: null, metadata: { visitor_id: 'visitor-1' } }];
    expect((await leave({ message: 'سلام', name: 'سارا', phone: '+98 912 000 1111' })).status).toBe(200);
    expect(state.db.inserts.filter((i) => i.table === 'contacts')).toHaveLength(0);
    expect(state.db.tables.contacts![0]).toMatchObject({ id: own, name: 'سارا', phone: '+989120001111' });
  });
});

describe('POST /offline-messages with client_message_id (the away thread)', () => {
  const CMID = 'local_1760778000000_ab12cd';

  it('stores the client id on the conversation and the message, answers message_id; one push, one mail', async () => {
    const res = await leave({ message: 'x', client_message_id: CMID, locale: 'fa' });
    expect(res.status).toBe(200);
    const conv = state.db.inserts.find((i) => i.table === 'conversations')!.row;
    const msg = state.db.inserts.find((i) => i.table === 'conversation_messages')!.row;
    expect(conv.metadata).toEqual({ source: 'offline_capture', visitor_id: 'visitor-1', channel_thread_key: `widget_cmid:${CMID}` });
    expect(msg.metadata).toEqual({ source: 'offline_capture', visitor_id: 'visitor-1', client_message_id: CMID });
    expect(res.body).toEqual({ ok: true, captured: true, conversation_id: conv.id, transitioning: false, message_id: msg.id });
    await tick();
    expect(state.pushes).toHaveLength(1);
    expect(state.sent).toHaveLength(1);
    expect(state.events.filter((e) => e.eventType === 'captured_offline')).toHaveLength(1);
    // A person has to answer it: routing hears of it once.
    expect(state.routed).toEqual([{ workspaceId: WS, conversationId: conv.id }]);
  });

  it('the same id again (a retry) answers the same ids: no second conversation, message, push, event or mail', async () => {
    const first = await leave({ message: 'سلام', client_message_id: CMID });
    await tick();
    const inserts = state.db.inserts.length;
    const second = await leave({ message: 'سلام', client_message_id: CMID });
    expect(second.status).toBe(200);
    expect(second.body).toEqual({
      ok: true, captured: true, conversation_id: first.body.conversation_id, transitioning: false, message_id: first.body.message_id,
    });
    await tick();
    expect(state.db.inserts).toHaveLength(inserts);
    expect(state.pushes).toHaveLength(1);
    expect(state.sent).toHaveLength(1);
    expect(state.events.filter((e) => e.eventType === 'captured_offline')).toHaveLength(1);
  });

  it('a different id, another visitor\'s retry, or one older than 24 h is a new capture', async () => {
    const first = await leave({ message: 'one', client_message_id: CMID });
    const other = await leave({ message: 'two', client_message_id: 'local_1760778000000_zz99yy' });
    expect(other.body.conversation_id).not.toBe(first.body.conversation_id);
    state.visitor = 'visitor-2';
    const foreign = await leave({ message: 'three', client_message_id: CMID });
    expect(foreign.body.conversation_id).not.toBe(first.body.conversation_id);
    state.visitor = 'visitor-1';
    vi.setSystemTime(NOW + 25 * HOUR);
    const late = await leave({ message: 'four', client_message_id: CMID });
    expect(late.body.conversation_id).not.toBe(first.body.conversation_id);
    // Within the 24 hours the first is found again.
    vi.setSystemTime(NOW + 23 * HOUR);
    expect((await leave({ message: 'one', client_message_id: CMID })).body.conversation_id).toBe(first.body.conversation_id);
  });

  it('a client id finds only the same visitor\'s capture: with the cookie or without it, never across', async () => {
    const withCookie = await leave({ message: 'one', client_message_id: CMID });
    state.visitor = null;
    const without = await leave({ message: 'one', client_message_id: CMID });
    expect(without.body.conversation_id).not.toBe(withCookie.body.conversation_id);
    // A retry without the cookie finds its own capture again …
    expect((await leave({ message: 'one', client_message_id: CMID })).body.conversation_id).toBe(without.body.conversation_id);
    // … and the cookie's visitor still finds theirs.
    state.visitor = 'visitor-1';
    expect((await leave({ message: 'one', client_message_id: CMID })).body).toMatchObject({
      conversation_id: withCookie.body.conversation_id, message_id: withCookie.body.message_id,
    });
    expect(state.db.inserts.filter((i) => i.table === 'conversations')).toHaveLength(2);
  });

  it('the contact\'s stored details never cost the away message: a long name is cut, an address or number the form refuses is left out', async () => {
    const res = await leave({ message: 'hi', client_message_id: CMID, name: 'ن'.repeat(200), email: 'not-an-address', phone: '9'.repeat(60) });
    expect(res.status).toBe(200);
    // The name alone still makes the contact (V-09); the refused address and number are left out.
    const contacts = state.db.inserts.filter((i) => i.table === 'contacts');
    expect(contacts).toHaveLength(1);
    expect(contacts[0].row).toMatchObject({ name: 'ن'.repeat(120), email: null, phone: null });
    await tick();
    expect((state.sent[0] as { htmlData: Record<string, string> }).htmlData).toMatchObject({ contact_name: 'ن'.repeat(120), contact_email: '' });
    // The leave-a-message form keeps its checks.
    state.db.inserts.length = 0;
    expect((await leave({ message: 'hi there', name: 'ن'.repeat(200) })).status).toBe(400);
    expect((await leave({ message: 'hi there', email: 'not-an-address' })).status).toBe(400);
    expect(state.db.inserts).toHaveLength(0);
  });

  it('the away message and the leave-a-message form are as long as POST /message takes (5,000)', async () => {
    expect((await leave({ message: 'س'.repeat(5000), client_message_id: CMID })).status).toBe(200);
    expect((await leave({ message: 'س'.repeat(5001), client_message_id: 'local_1760778000000_zz99yy' })).status).toBe(400);
    expect((await leave({ message: 'س'.repeat(5000) })).status).toBe(200);
    expect((await leave({ message: 'س'.repeat(5001) })).status).toBe(400);
    expect(state.db.inserts.filter((i) => i.table === 'conversations')).toHaveLength(2);
  });

  it('an empty message or a malformed client id is 400 invalid_payload', async () => {
    expect((await leave({ message: '   ', client_message_id: CMID })).status).toBe(400);
    expect((await leave({ message: 'hi', client_message_id: 'short' })).status).toBe(400);
    expect((await leave({ message: 'hi', client_message_id: 'x'.repeat(65) })).status).toBe(400);
    expect(state.db.inserts).toHaveLength(0);
  });
});

describe('POST /offline-messages: the department the visitor chose', () => {
  const BILLING = '33333333-3333-4333-8333-333333333333';
  const NO_CHAT = '44444444-4444-4444-8444-444444444444';
  const CMID = 'local_1760778000000_ab12cd';
  beforeEach(() => {
    invalidateDepartmentCache(WS);
    state.db.tables.workspace_departments = [
      { id: BILLING, workspace_id: WS, name: 'Billing', enabled: true, chat_enabled: true, audio_enabled: false, video_enabled: false, sort_order: 0 },
      { id: NO_CHAT, workspace_id: WS, name: 'Phones', enabled: true, chat_enabled: false, audio_enabled: true, video_enabled: false, sort_order: 1 },
    ];
  });
  afterEach(() => { invalidateDepartmentCache(WS); });
  const stored = () => state.db.inserts.filter((i) => i.table === 'conversation_messages').map((i) => (i.row.metadata as Row).department_id);

  it('is on the message, where routing reads it, for the away thread and for the form', async () => {
    expect((await leave({ message: 'سلام', client_message_id: CMID, department_id: BILLING })).status).toBe(200);
    expect((await leave({ message: 'سلام', email: 'ali@example.com', department_id: BILLING })).status).toBe(200);
    expect(stored()).toEqual([BILLING, BILLING]);
    expect(state.routed).toHaveLength(2);
  });

  it('one the workspace has no chat for, an unknown one or none is left out, and never costs the message', async () => {
    for (const department_id of [NO_CHAT, '55555555-5555-4555-8555-555555555555', 'sales', null, undefined]) {
      expect((await leave({ message: 'سلام', email: 'ali@example.com', department_id })).status).toBe(200);
    }
    expect(stored()).toEqual([undefined, undefined, undefined, undefined, undefined]);
  });

  it('the departments could not be read: the choice is kept, and routing checks it', async () => {
    state.db.failing.add('workspace_departments');
    expect((await leave({ message: 'سلام', email: 'ali@example.com', department_id: BILLING })).status).toBe(200);
    expect(stored()).toEqual([BILLING]);
  });
});

describe('POST /offline-messages: the field only a script fills', () => {
  it.each([
    ['the leave-a-message form', {}],
    ['the away thread', { client_message_id: 'local_1760778000000_ab12cd' }],
  ])('%s: a quiet success, nothing stored, pushed or mailed, whatever is in it', async (_name, extra) => {
    for (const honeypot of ['http://spam.example', 'x'.repeat(20_000)]) {
      const res = await leave({ message: 'buy now', honeypot, ...extra });
      expect(res).toMatchObject({ status: 200, body: { ok: true, captured: false, conversation_id: null } });
    }
    await tick();
    expect(state.db.inserts).toHaveLength(0);
    expect(state.pushes).toHaveLength(0);
    expect(state.sent).toHaveLength(0);
  });
});

describe('POST /offline-messages: a message that could not be stored', () => {
  const CMID = 'local_1760778000000_ab12cd';
  const failed = { code: '57014', message: 'canceling statement due to statement timeout' };

  it.each([
    ['the leave-a-message form', {}],
    ['the away thread', { client_message_id: CMID }],
  ])('%s: refused so it can be sent again, no empty conversation, nobody told', async (_name, extra) => {
    state.db.failInserts = { conversation_messages: failed };
    const res = await leave({ message: 'سلام', ...extra });
    expect(res).toMatchObject({ status: 500, body: { error: 'capture_failed' } });
    await tick();
    expect(state.db.tables.conversations).toEqual([]);
    expect(state.pushes).toHaveLength(0);
    expect(state.routed).toHaveLength(0);
    expect(state.events).toHaveLength(0);
    expect(state.sent).toHaveLength(0);

    // Sent again, it is captured as any other.
    state.db.failInserts = undefined;
    const again = await leave({ message: 'سلام', ...extra });
    expect(again).toMatchObject({ status: 200, body: { ok: true, captured: true } });
    expect(state.db.tables.conversations).toHaveLength(1);
    expect(state.db.tables.conversation_messages).toEqual([expect.objectContaining({ conversation_id: again.body.conversation_id, body: 'سلام' })]);
  });

  it('an insert that stored the message and lost its answer: the conversation stays, and the retry finds it', async () => {
    const conversationId = randomUUID();
    state.db.failInserts = { conversation_messages: failed };
    state.db.beforeInsert = (table, row) => {
      if (table !== 'conversations') return;
      row.id = conversationId;
      state.db.tables.conversation_messages = [{
        id: randomUUID(), conversation_id: conversationId, sender_type: 'contact', body: 'سلام', created_at: new Date(NOW).toISOString(),
        metadata: { source: 'offline_capture', visitor_id: 'visitor-1', client_message_id: CMID },
      }];
    };
    const res = await leave({ message: 'سلام', client_message_id: CMID });
    expect(res).toMatchObject({ status: 500, body: { error: 'capture_failed' } });
    expect(state.db.tables.conversations).toHaveLength(1);

    state.db.failInserts = undefined;
    const again = await leave({ message: 'سلام', client_message_id: CMID });
    expect(again).toMatchObject({ status: 200, body: { ok: true, captured: true, conversation_id: conversationId } });
    expect(state.db.tables.conversation_messages).toHaveLength(1);
  });

  it('a retry never takes an empty conversation for its message: the message goes in', async () => {
    // Left by an earlier try whose conversation could not be taken back.
    const empty = randomUUID();
    state.db.tables.conversations = [{
      id: empty, workspace_id: WS, status: 'open', contact_id: null, visitor_session_id: null, created_at: new Date(NOW - 1000).toISOString(),
      metadata: { source: 'offline_capture', visitor_id: 'visitor-1', channel_thread_key: `widget_cmid:${CMID}` },
    }];
    const res = await leave({ message: 'سلام', client_message_id: CMID });
    expect(res).toMatchObject({ status: 200, body: { ok: true, captured: true } });
    const stored = state.db.tables.conversation_messages!;
    expect(stored).toEqual([expect.objectContaining({ conversation_id: res.body.conversation_id, body: 'سلام' })]);
    expect(res.body.message_id).toBe(stored[0].id);
    // And the retry after that finds it.
    expect((await leave({ message: 'سلام', client_message_id: CMID })).body).toMatchObject({ conversation_id: res.body.conversation_id, message_id: stored[0].id });
    expect(state.db.tables.conversation_messages).toHaveLength(1);
  });
});

describe('the away thread of a visitor who is not tracked (no session, no contact): theirs like any other', () => {
  const VISITOR = '77777777-7777-4777-8777-777777777777';
  const OTHER = '88888888-8888-4888-8888-888888888888';
  const list = () => call('GET', `/api/widget/conversations?workspace_id=${WS}`);
  const poll = () => call('GET', `/api/widget/poll?workspace_id=${WS}`);

  /** The message left away, answered by an operator since. */
  async function answered(): Promise<string> {
    const res = await leave({ message: 'سلام، قیمت؟', client_message_id: 'local_1760778000000_ab12cd' });
    const id = res.body.conversation_id as string;
    expect(state.db.tables.conversations![0]).toMatchObject({ id, contact_id: null, visitor_session_id: null });
    state.db.tables.conversations![0].updated_at = new Date(NOW).toISOString();
    state.db.tables.conversation_messages!.push({
      id: randomUUID(), conversation_id: id, sender_type: 'agent', sender_id: SARA, body: 'بفرمایید', metadata: {}, created_at: new Date(NOW + 1000).toISOString(),
    });
    return id;
  }

  beforeEach(() => {
    state.visitor = VISITOR;
    state.db.honourOr = true;
  });

  it('their list and the poll without an id find it, with the reply', async () => {
    const id = await answered();
    const listed = await list();
    expect((listed.body.conversations as Row[]).map((c) => c.id)).toEqual([id]);
    const polled = await poll();
    expect(polled.body.conversation_id).toBe(id);
    expect((polled.body.messages as Row[]).map((m) => m.text)).toEqual(['سلام، قیمت؟', 'بفرمایید']);
  });

  it('one left with the form too', async () => {
    const id = (await leave({ message: 'سلام، قیمت؟' })).body.conversation_id as string;
    state.db.tables.conversations![0].updated_at = new Date(NOW).toISOString();
    expect(((await list()).body.conversations as Row[]).map((c) => c.id)).toEqual([id]);
    expect((await poll()).body.conversation_id).toBe(id);
  });

  it('messages of one instant keep one order, in the poll and in the history', async () => {
    const id = await answered();
    const at = new Date(NOW + 2000).toISOString();
    const reply = (n: number) => ({
      id: `00000000-0000-4000-8000-00000000000${n}`, conversation_id: id, sender_type: 'agent', sender_id: SARA, body: `m${n}`, metadata: {}, created_at: at,
    });
    state.db.tables.conversation_messages!.push(reply(2), reply(3), reply(1));
    const texts = (res: { body: Body }) => (res.body.messages as Row[]).map((m) => m.text).slice(-3);
    expect(texts(await poll())).toEqual(['m1', 'm2', 'm3']);
    expect(texts(await call('GET', `/api/widget/history?workspace_id=${WS}&conversation_id=${id}`))).toEqual(['m1', 'm2', 'm3']);
  });

  it('reading it is recorded', async () => {
    const id = await answered();
    const res = await call('POST', `/api/widget/conversations/${id}/read`, { workspace_id: WS });
    expect(res.status).toBe(200);
    expect(state.db.tables.widget_conversation_reads).toEqual([expect.objectContaining({ conversation_id: id, visitor_id: VISITOR })]);
  });

  it('what they write next while still away goes on in it', async () => {
    const id = await answered();
    const res = await leave({ message: 'هنوز منتظرم', client_message_id: 'local_1760778000001_zz99yy' });
    expect(res.body).toMatchObject({ conversation_id: id, continued: true });
    expect(state.db.tables.conversations).toHaveLength(1);
  });

  it('makes no contact: the pre-chat form is still asked where the workspace asks it', async () => {
    await answered();
    expect(state.db.tables.contacts || []).toHaveLength(0);
  });

  it('it is nobody else\'s', async () => {
    const id = await answered();
    state.visitor = OTHER;
    expect((await list()).body.conversations).toEqual([]);
    expect((await poll()).body.conversation_id).toBeNull();
    expect((await call('POST', `/api/widget/conversations/${id}/read`, { workspace_id: WS })).status).toBe(404);
    expect(state.db.tables.widget_conversation_reads || []).toHaveLength(0);
  });
});

describe('the offline-message mail to the owners', () => {
  it('the visitor\'s name, address and message: never in the subject or the template\'s text part, escaped for the HTML and the fallback HTML', async () => {
    const evil = '<img src=x onerror="alert(1)"> & "co"';
    await leave({ message: `${evil}\nسلام`, name: '<b>Ali</b> & "co"', email: 'ali@example.com' });
    await tick();
    expect(state.sent).toHaveLength(1);
    const mail = state.sent[0] as { html: string; text: string; subject: string; templateSlug: string; templateData: Record<string, string>; htmlData: Record<string, string> };
    expect(mail.templateSlug).toBe('offline_message_received');
    // The subject and the template's text part get nothing the visitor typed:
    // its keys are there, empty (migration 289d makes the platform's text part
    // from the HTML); the fallback subject is fixed.
    expect(mail.templateData).toMatchObject({ contact_name: '', contact_email: '', contact_phone: '', message_body: '' });
    expect(JSON.stringify(mail.templateData)).not.toMatch(/Ali|alert|ali@example/);
    expect(mail.subject).toBe('New offline message');
    // The fallback text part has it as typed, no entities.
    expect(mail.text).toContain('<b>Ali</b> & "co"');
    // The template's HTML part: text, never markup.
    expect(mail.htmlData.contact_name).toBe('&lt;b&gt;Ali&lt;/b&gt; &amp; &quot;co&quot;');
    // Its lines kept as <br> (HTML folds a bare line break, in both parts).
    expect(mail.htmlData.message_body).toBe('&lt;img src=x onerror=&quot;alert(1)&quot;&gt; &amp; &quot;co&quot;<br>سلام');
    expect(mail.htmlData.contact_email).toBe('ali@example.com');
    expect(mail.htmlData.action_url).toMatch(/^https:\/\/app\.test\/inbox\?c=/);
    expect(mail.html).not.toMatch(/<img|<b>/);
    expect(mail.html).toContain('&lt;b&gt;Ali&lt;/b&gt;');
    expect(mail.html).toContain('&lt;img src=x');
    // The inbox link is still a link.
    expect(mail.html).toContain(`<a href="https://app.test/inbox?c=`);
  });

  it('escapeMailText: & < > " as entities, apostrophes and Persian as they are', () => {
    expect(escapeMailText(`<a href="x">O'Brien & co</a>`)).toBe('&lt;a href=&quot;x&quot;&gt;O\'Brien &amp; co&lt;/a&gt;');
    expect(escapeMailText('سلام')).toBe('سلام');
  });
});
