/**
 * The contact details a site passes with identify() (docs/WIDGET_PUBLIC_API.md)
 * ride on every message as visitor_name / visitor_email / visitor_phone. They
 * fill what the visitor's own contact is missing, whether that contact was
 * made by this message or long before it (an anonymous guest who signed in,
 * a visitor writing on after a closed conversation). Typed values stay
 * claims: a filled field is never overwritten, and an address another
 * contact holds is only noted. Mounts the REAL widgetRouter with the REAL
 * contact services over an in-memory database.
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { createInMemoryWidgetDb, type Row } from '../security/helpers/inMemoryWidgetDb';

const WS = '11111111-1111-4111-8111-111111111111';
const CUSTOMER_CONTACT = '55555555-5555-4555-8555-555555555555';
const CUSTOMER_EMAIL = 'nora@example.com';
const VISITOR = 'visitor-1';
const SESSION = '77777777-7777-4777-8777-777777777777';
const CONTACT = '88888888-8888-4888-8888-888888888888';
const CONV = '99999999-9999-4999-8999-999999999999';

const db = createInMemoryWidgetDb();

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));

vi.mock('../../../server/services/widget/security.js', () => ({
  createSessionToken: () => 'wss_test',
  verifySessionToken: () => ({ valid: true, workspaceId: WS }),
  verifyTokenForRefresh: () => ({ valid: true, workspaceId: WS }),
  enforceWidgetToken: (req: Request, _res: Response, next: NextFunction) => {
    // The signed visitor, as the credential header gives it (none: unsigned).
    const visitor = req.headers['x-test-visitor'];
    if (visitor) (req as unknown as { visitorId: string }).visitorId = String(visitor);
    next();
  },
  enforceOrigin: (_req: Request, _res: Response, next: NextFunction) => next(),
  widgetRateLimit: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  resolveWorkspaceId: (_req: Request, _res: Response, bodyWsId?: string) => bodyWsId || WS,
  verifyConversationOwnership: async (_config: unknown, id: string, _ws: string, _v: unknown, _s: unknown, req: { visitorId?: string }) => {
    const conversation = db.rows('conversations').find((c) => c.id === id);
    const own = db.rows('visitor_sessions').some((s) => s.visitor_id === req.visitorId && s.id === conversation?.visitor_session_id);
    return own ? { valid: true, conversation } : { valid: false, conversation: null };
  },
  getClientIp: () => '127.0.0.1',
  getRequestOrigin: () => 'https://example.com',
}));

vi.mock('../../../server/services/widget/visitorIdentity.js', () => ({
  readVisitorCookie: (req: Request) => ({ v: String(req.headers['x-test-visitor'] || 'anon'), w: WS, exp: Math.floor(Date.now() / 1000) + 3600 }),
  resolveVisitorIdentity: (req: Request) => ({ visitorId: String(req.headers['x-test-visitor'] || 'anon'), isNew: false }),
  clearVisitorCookie: () => {},
}));

vi.mock('../../../server/services/widget/continuity.js', () => ({
  createSignedContactContinuityToken: (_ws: string, contactId: string) => contactId,
  setContinuityCookie: () => {},
  readContinuityCookie: () => null,
  persistContinuityToken: async () => null,
  resolveContinuityToken: async () => ({ valid: false }),
  revokeContinuityToken: async () => true,
}));

vi.mock('../../../server/services/geo/index.js', () => ({
  resolveVisitorGeo: async () => ({ country: null, country_code: null, region: null, city: null, source: 'none' }),
  enrichVisitorSessionGeo: async () => {},
}));
vi.mock('../../../server/services/billing/conversationLimit.js', () => ({ enforceMaxConversationsLimit: async () => true }));
vi.mock('../../../server/services/ai-agent/platformGuards.js', () => ({ isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }) }));
vi.mock('../../../server/services/ai-agent/engine.js', () => ({
  maybeRunAiAssistantAfterVisitorMessage: async () => ({ action: 'skipped', reason: 'test_stub' }),
}));
vi.mock('../../../server/services/ai-agent/logs.js', () => ({ logRun: async () => {} }));
vi.mock('../../../server/services/ai-agent/handoffState.js', () => ({
  clearAiManagementForPlatformOff: async () => ({ previousAiState: null, changed: false }),
  markNeedsHuman: async () => {},
}));
vi.mock('../../../server/services/realtime/publish.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/services/realtime/publish.js')>();
  return { ...actual, publishConversationEvent: async () => ({ ok: true }) };
});
vi.mock('../../../server/services/push/index.js', () => ({ notifyInboundMessage: async () => {} }));
vi.mock('../../../server/routes/widgetAttachments.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/routes/widgetAttachments.js')>();
  return { ...actual, widgetAttachmentsRouter: express.Router(), attachUploadedFileToMessage: async () => true };
});
vi.mock('../../../server/routes/widgetIdentity.js', () => ({ widgetIdentityRouter: express.Router() }));
vi.mock('../../../server/routes/widgetCallbacks.js', () => ({ widgetCallbacksRouter: express.Router() }));
vi.mock('../../../server/routes/widgetDepartments.js', () => ({ widgetDepartmentsRouter: express.Router() }));
vi.mock('../../../server/routes/widgetCallInvitations.js', () => ({ widgetCallInvitationsRouter: express.Router() }));
vi.mock('../../../server/services/widget/availability.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/services/widget/availability.js')>();
  return { ...actual, resolveAvailability: async () => ({ state: 'offline', reason: 'outside_hours', next_open_at: null }) };
});
const events = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('../../../server/services/conversationEvents.js', () => ({
  recordConversationEvent: async (_c: unknown, input: Record<string, unknown>) => { events.push(input); },
}));
vi.mock('../../../server/services/conversationLifecycle.js', () => ({
  applyInboundConversationLifecycle: async () => {},
  INBOUND_REUSABLE_STATUSES: ['open', 'pending', 'resolved'],
}));

const { widgetRouter } = await import('../../../server/routes/widget.js');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: Row }).serverConfig = {
    supabaseUrl: 'https://example.supabase.co',
    supabaseAnonKey: 'ANON_KEY',
    supabaseServiceRoleKey: 'SERVICE_KEY',
  };
  next();
});
app.use(express.json());
app.use('/api/widget', widgetRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

function postMessage(visitor: string | null, body: Row): Promise<{ status: number; body: Row }> {
  return new Promise((resolve, reject) => {
    const payload = JSON.stringify({ workspace_id: WS, ...body });
    const req = http.request({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      path: '/api/widget/message',
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'X-Widget-Token': 'wss_test',
        ...(visitor ? { 'x-test-visitor': visitor } : {}),
      },
    }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode || 0, body: d ? JSON.parse(d) as Row : {} }); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    req.write(payload);
    req.end();
  });
}

beforeEach(() => {
  db.reset();
  events.length = 0;
  const now = new Date().toISOString();
  db.rows('widget_settings').push({ workspace_id: WS, enabled: true, chat_enabled: true });
  db.rows('contacts').push(
    {
      id: CUSTOMER_CONTACT, workspace_id: WS, name: 'Nora', email: CUSTOMER_EMAIL, phone: '+15550001111',
      visitor_code: 'CUST', metadata: { visitor_id: 'visitor-nora' },
    },
    {
      id: CONTACT, workspace_id: WS, name: null, email: null, phone: null, visitor_code: 'ANON',
      metadata: { visitor_id: VISITOR, source: 'widget', anonymous: true, anon_code: 'ABCD' },
    },
  );
  db.rows('visitor_sessions').push({ id: SESSION, workspace_id: WS, visitor_id: VISITOR, contact_id: CONTACT, last_seen_at: now });
  db.rows('conversations').push({
    id: CONV, workspace_id: WS, contact_id: CONTACT, visitor_session_id: SESSION,
    status: 'open', metadata: {}, created_at: now, updated_at: now,
  });
});

const contact = (id = CONTACT) => db.rows('contacts').find((c) => c.id === id) as Row;
const meta = (id = CONTACT) => contact(id).metadata as Row;
const DETAILS = { visitor_name: 'Sam', visitor_email: 'Sam@Example.com', visitor_phone: '+1 555 000 2222' };

describe('POST /message: the details a site passes with identify()', () => {
  it('fill the contact the visitor already has, in the conversation they already have', async () => {
    const res = await postMessage(VISITOR, { conversation_id: CONV, message: 'hello again', ...DETAILS });
    expect(res.status).toBe(200);
    expect(res.body.conversation_id).toBe(CONV);
    expect(contact()).toMatchObject({ name: 'Sam', email: 'sam@example.com', phone: '+15550002222' });
    expect(meta()).toMatchObject({
      anonymous: false,
      visitor_id: VISITOR,
      anon_code: 'ABCD',
      // Claims, not proofs.
      unverified_email: 'sam@example.com',
      unverified_phone: '+15550002222',
    });
    expect(db.rows('contacts')).toHaveLength(2);
  });

  it('fill it too when the message opens a new conversation', async () => {
    (db.rows('conversations')[0] as Row).status = 'closed';
    const res = await postMessage(VISITOR, { conversation_id: CONV, message: 'one more thing', ...DETAILS });
    expect(res.status).toBe(200);
    expect(res.body.conversation_id).not.toBe(CONV);
    const conv = db.rows('conversations').find((c) => c.id === res.body.conversation_id) as Row;
    expect(conv.contact_id).toBe(CONTACT);
    expect(contact()).toMatchObject({ name: 'Sam', email: 'sam@example.com', phone: '+15550002222' });
    expect(meta().anonymous).toBe(false);
  });

  it('never overwrite what the contact already has', async () => {
    Object.assign(contact(), { name: 'Samantha', email: 'work@example.com' });
    const res = await postMessage(VISITOR, { conversation_id: CONV, message: 'hi', ...DETAILS });
    expect(res.status).toBe(200);
    expect(contact()).toMatchObject({ name: 'Samantha', email: 'work@example.com', phone: '+15550002222' });
    expect(meta().unverified_email).toBeUndefined();
  });

  it('only note an address another contact holds', async () => {
    const res = await postMessage(VISITOR, { conversation_id: CONV, message: 'hi', visitor_email: CUSTOMER_EMAIL });
    expect(res.status).toBe(200);
    expect(contact().email).toBeNull();
    expect(meta().unverified_email).toBe(CUSTOMER_EMAIL);
    expect(contact(CUSTOMER_CONTACT)).toMatchObject({ name: 'Nora', email: CUSTOMER_EMAIL });
    expect(meta(CUSTOMER_CONTACT)).toEqual({ visitor_id: 'visitor-nora' });
    expect((db.rows('visitor_sessions')[0] as Row).contact_id).toBe(CONTACT);
  });

  it.each([
    ['details already stored', { ...DETAILS }],
    ['an address already noted', { visitor_email: CUSTOMER_EMAIL }],
    ['no details', {}],
  ])('write nothing on the messages after: %s', async (_case, details) => {
    await postMessage(VISITOR, { conversation_id: CONV, message: 'first', ...details });
    const stored = JSON.stringify(contact());
    const merges = db.rows('identity_merges').length;
    const res = await postMessage(VISITOR, { conversation_id: CONV, message: 'second', ...details });
    expect(res.status).toBe(200);
    expect(JSON.stringify(contact())).toBe(stored);
    expect(db.rows('identity_merges')).toHaveLength(merges);
  });

  it('change no existing contact without a signed visitor', async () => {
    const before = JSON.stringify(db.rows('contacts').slice(0, 2));
    const res = await postMessage(null, { visitor_id: VISITOR, session_id: SESSION, conversation_id: CONV, message: 'hi', ...DETAILS });
    expect(res.status).toBe(200);
    expect(JSON.stringify(db.rows('contacts').slice(0, 2))).toBe(before);
  });

  it('never fail the message: a contact that cannot be written is left as it is', async () => {
    const from = db.client.from;
    db.client.from = (table: string) => {
      const q = from(table);
      if (table === 'contacts') q.update = () => { throw new Error('contacts unavailable'); };
      return q;
    };
    try {
      const res = await postMessage(VISITOR, { conversation_id: CONV, message: 'still here', ...DETAILS });
      expect(res.status).toBe(200);
      expect(db.rows('conversation_messages').some((m) => m.conversation_id === CONV && m.body === 'still here')).toBe(true);
    } finally {
      db.client.from = from;
    }
  });
});

describe('POST /message into a conversation with no contact (a message left while the team was away)', () => {
  beforeEach(() => {
    Object.assign(db.rows('conversations')[0], { contact_id: null, tags: ['offline'] });
  });

  it('puts the contact the visitor has by now on it', async () => {
    Object.assign(contact(), { name: 'Sam' });
    const res = await postMessage(VISITOR, { conversation_id: CONV, message: 'here I am' });
    expect(res.status).toBe(200);
    expect(res.body.conversation_id).toBe(CONV);
    expect(db.rows('conversations')[0]).toMatchObject({ id: CONV, contact_id: CONTACT });
  });

  it('makes none when the visitor has none', async () => {
    db.tables.contacts = db.rows('contacts').filter((c) => c.id !== CONTACT);
    (db.rows('visitor_sessions')[0] as Row).contact_id = null;
    const res = await postMessage(VISITOR, { conversation_id: CONV, message: 'here I am' });
    expect(res.status).toBe(200);
    expect(db.rows('conversations')[0]).toMatchObject({ id: CONV, contact_id: null });
    expect(db.rows('contacts')).toHaveLength(1);
  });

  it('never replaces the contact it has', async () => {
    (db.rows('conversations')[0] as Row).contact_id = CUSTOMER_CONTACT;
    await postMessage(VISITOR, { conversation_id: CONV, message: 'here I am' });
    expect(db.rows('conversations')[0]).toMatchObject({ id: CONV, contact_id: CUSTOMER_CONTACT });
  });
});

describe('the timeline of a new conversation says "identified" only of a visitor somebody can name', () => {
  const NEW_VISITOR = 'visitor-new';
  const identified = async () => {
    await new Promise((r) => setTimeout(r, 20));
    expect(events.filter((e) => e.eventType === 'created')).toHaveLength(1);
    return events.filter((e) => e.eventType === 'identified').map((e) => e.payload as Row);
  };

  it('not of a visitor who gave nothing, new or back again', async () => {
    const res = await postMessage(NEW_VISITOR, { message: 'hello' });
    expect(res.status).toBe(200);
    expect(db.rows('contacts')).toHaveLength(3);
    expect(await identified()).toEqual([]);

    events.length = 0;
    (db.rows('conversations')[0] as Row).status = 'closed';
    await postMessage(VISITOR, { conversation_id: CONV, message: 'me again' });
    expect(await identified()).toEqual([]);
  });

  it('of a returning visitor whose contact has a name, or an address only noted', async () => {
    Object.assign(contact(), { name: 'Sam' });
    (db.rows('conversations')[0] as Row).status = 'closed';
    await postMessage(VISITOR, { conversation_id: CONV, message: 'me again' });
    expect(await identified()).toEqual([{ contact_id: CONTACT, method: 'visitor_id', is_new_contact: false }]);

    events.length = 0;
    Object.assign(contact(), { name: null, metadata: { visitor_id: VISITOR, unverified_email: CUSTOMER_EMAIL } });
    db.rows('conversations').forEach((c) => { (c as Row).status = 'closed'; });
    await postMessage(VISITOR, { conversation_id: CONV, message: 'and again' });
    expect(await identified()).toEqual([{ contact_id: CONTACT, method: 'visitor_id', is_new_contact: false }]);
  });

  it('of a first-time visitor whose contact the form just made: new, not returning', async () => {
    Object.assign(contact(), { name: 'Sam' });
    db.tables.conversations = [];
    await postMessage(VISITOR, { message: 'hello' });
    expect(await identified()).toEqual([{ contact_id: CONTACT, method: 'visitor_id', is_new_contact: true }]);
  });

  it('of one whose details came with the message, on a new contact or their own', async () => {
    const res = await postMessage(NEW_VISITOR, { message: 'hello', visitor_email: 'kim@example.com' });
    const conv = db.rows('conversations').find((c) => c.id === res.body.conversation_id) as Row;
    expect(await identified()).toEqual([{ contact_id: conv.contact_id, method: 'email', is_new_contact: true }]);

    events.length = 0;
    (db.rows('conversations')[0] as Row).status = 'closed';
    await postMessage(VISITOR, { conversation_id: CONV, message: 'me again', visitor_phone: '+15550002222' });
    expect(await identified()).toEqual([{ contact_id: CONTACT, method: 'phone', is_new_contact: false }]);
  });
});
