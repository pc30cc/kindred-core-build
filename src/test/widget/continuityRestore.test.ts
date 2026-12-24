/**
 * The identity endpoints that restore or prove a visitor say "success" only
 * when it happened.
 *
 *  - POST /identity/continuity/use links this device to the contact the token
 *    was issued for: /me and /history answer that contact at once, and no
 *    other contact is made on the way.
 *  - POST /identity/verify/request answers 501 while no channel delivers its
 *    code, and stores nothing.
 *
 * The real router, merge, continuity and verification services over an
 * in-memory database; the visitor is whoever the test names.
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryWidgetDb, type Row } from '../security/helpers/inMemoryWidgetDb';

const WS = '22222222-2222-4222-8222-222222222222';
const db = createInMemoryWidgetDb();
let mergeFails = false;
let sessionsFail = false;
const client = {
  from: (table: string) => {
    if (table === 'visitor_sessions' && sessionsFail) throw new Error('connection terminated');
    return db.client.from(table);
  },
  rpc: async (fn: string, args: Row) => (mergeFails && fn === 'merge_visitor_into_contact'
    ? { data: null, error: { message: 'canceling statement due to statement timeout' } }
    : db.client.rpc(fn, args)),
};

process.env.WIDGET_CONTINUITY_SECRET = 'test-continuity-secret';
process.env.WIDGET_VERIFICATION_SECRET = 'test-verification-secret';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/widget/security.js', () => ({
  enforceWidgetToken: (_req: Request, _res: Response, next: NextFunction) => next(),
  enforceOrigin: (_req: Request, _res: Response, next: NextFunction) => next(),
  widgetRateLimit: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  resolveWorkspaceId: () => WS,
  getClientIp: () => '127.0.0.1',
}));
vi.mock('../../../server/services/widget/visitorIdentity.js', () => {
  const visitorOf = (req: Request) => String(req.headers['x-test-visitor']);
  return {
    isSecureRequest: () => false,
    readVisitorCookie: (req: Request) => ({ v: visitorOf(req), w: WS, exp: Math.floor(Date.now() / 1000) + 3600 }),
    resolveVisitorIdentity: (req: Request) => ({ visitorId: visitorOf(req), isNew: false }),
    clearVisitorCookie: () => {},
  };
});
vi.mock('../../../server/services/geo/index.js', () => ({
  resolveVisitorGeo: async () => ({
    country: null, country_code: null, region: null, city: null,
    latitude: null, longitude: null, timezone: null, source: 'none',
  }),
  enrichVisitorSessionGeo: async () => {},
}));
vi.mock('../../../server/services/conversationEvents.js', () => ({ recordConversationEvent: async () => {} }));
vi.mock('../../../server/services/storage/urlResolver.js', () => ({
  createStorageUrlResolver: () => ({}),
  resolveContactAvatarUrl: async () => null,
}));
vi.mock('../../../server/services/widget/senderIdentity.js', () => ({
  enrichMessagesWithSender: async (_c: unknown, _sb: unknown, msgs: unknown[]) => msgs,
}));

const { widgetIdentityRouter } = await import('../../../server/routes/widgetIdentity.js');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: Row }).serverConfig = {
    supabaseUrl: 'https://example.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY',
  };
  next();
});
app.use(express.json());
app.use('/api/widget/identity', widgetIdentityRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

async function call(method: 'GET' | 'POST', path: string, visitor: string, body?: Row): Promise<{ status: number; body: Row }> {
  const res = await fetch(`http://127.0.0.1:${(server.address() as AddressInfo).port}/api/widget/identity${path}`, {
    method,
    headers: { 'Content-Type': 'application/json', 'x-test-visitor': visitor },
    ...(body ? { body: JSON.stringify(body) } : {}),
  });
  return { status: res.status, body: await res.json() as Row };
}

const sessionsOf = (visitor: string) => db.rows('visitor_sessions').filter((s) => s.visitor_id === visitor);

/** A conversation with one message, started from this visitor's session. */
function seedConversation(id: string, visitor: string, contactId: unknown): void {
  const now = new Date().toISOString();
  db.rows('conversations').push({
    id, workspace_id: WS, contact_id: contactId, visitor_session_id: sessionsOf(visitor)[0].id,
    status: 'open', metadata: {}, updated_at: now,
  });
  db.rows('conversation_messages').push({
    id: `${id}-1`, conversation_id: id, sender_type: 'contact', body: 'salam', metadata: {}, created_at: now,
  });
}

/** The phone Reza wrote from, and the token it hands to his next device. */
async function rezaWithToken(): Promise<{ contactId: string; token: string }> {
  const pre = await call('POST', '/prechat', 'phone', { name: 'Reza', email: 'reza@example.com' });
  expect(pre).toMatchObject({ status: 200 });
  const contactId = pre.body.contact_id as string;
  seedConversation('reza-thread', 'phone', contactId);
  const attached = await call('POST', '/continuity/attach', 'phone', {});
  expect(attached.status).toBe(200);
  return { contactId, token: attached.body.token as string };
}

beforeEach(() => { db.reset(); mergeFails = false; sessionsFail = false; });

describe('POST /identity/continuity/use', () => {
  it('a new device goes on as the token\'s contact, and no other contact is made', async () => {
    const { contactId, token } = await rezaWithToken();

    const used = await call('POST', '/continuity/use', 'laptop', { token });
    expect(used).toMatchObject({ status: 200, body: { success: true, contact_id: contactId, visitor_id: 'laptop' } });

    expect(db.rows('contacts')).toHaveLength(1);
    expect((await call('GET', '/me', 'laptop')).body.contact).toMatchObject({ id: contactId, name: 'Reza' });
    expect((await call('GET', '/history', 'laptop')).body.conversation_id).toBe('reza-thread');
  });

  it('a device that wrote as a guest first brings its own thread along', async () => {
    const { contactId, token } = await rezaWithToken();
    const now = new Date().toISOString();
    db.rows('contacts').push({ id: 'guest', workspace_id: WS, name: null, email: null, phone: null, visitor_code: 'GST2', metadata: { visitor_id: 'tablet', anonymous: true }, updated_at: now });
    db.rows('visitor_sessions').push({ id: 'tablet-session', workspace_id: WS, visitor_id: 'tablet', contact_id: 'guest', last_seen_at: now });
    seedConversation('guest-thread', 'tablet', 'guest');

    expect((await call('POST', '/continuity/use', 'tablet', { token })).status).toBe(200);
    expect(sessionsOf('tablet').map((s) => s.contact_id)).toEqual([contactId]);
    expect(db.rows('conversations').find((c) => c.id === 'guest-thread')?.contact_id).toBe(contactId);
    expect((await call('GET', '/me', 'tablet')).body.contact).toMatchObject({ id: contactId });
  });

  it('answers an error when the link could not be written', async () => {
    const { token } = await rezaWithToken();
    const failed = { status: 500, body: { error: 'continuity_attach_failed' } };
    mergeFails = true;
    expect(await call('POST', '/continuity/use', 'laptop', { token })).toEqual(failed);
    mergeFails = false;
    sessionsFail = true;
    expect(await call('POST', '/continuity/use', 'laptop', { token })).toEqual(failed);
  });

  it('a revoked token links nothing and makes nothing', async () => {
    const { token } = await rezaWithToken();
    await call('POST', '/continuity/revoke', 'phone', { token });
    const used = await call('POST', '/continuity/use', 'laptop', { token });
    expect(used.status).toBe(403);
    expect(sessionsOf('laptop')).toHaveLength(0);
    expect(db.rows('contacts')).toHaveLength(1);
  });
});

describe('POST /identity/verify/request', () => {
  afterEach(() => { vi.unstubAllEnvs(); });

  it('answers 501 while nothing delivers the code, and stores none', async () => {
    const res = await call('POST', '/verify/request', 'laptop', { channel: 'email', identifier: 'sara@example.com' });
    expect(res).toEqual({ status: 501, body: { error: 'verification_delivery_unavailable' } });
    expect(db.rows('contact_verifications')).toHaveLength(0);
  });

  it('the local test switch still walks the whole way', async () => {
    vi.stubEnv('WIDGET_IDENTITY_DEV_TOKEN', '1');
    const asked = await call('POST', '/verify/request', 'laptop', { channel: 'email', identifier: 'sara@example.com' });
    expect(asked.status).toBe(200);
    const confirmed = await call('POST', '/verify/confirm', 'laptop', {
      channel: 'email', identifier: 'sara@example.com', token: asked.body.dev_token,
    });
    expect(confirmed.status).toBe(200);
    expect(db.rows('contacts')[0].email).toBe('sara@example.com');
  });
});
