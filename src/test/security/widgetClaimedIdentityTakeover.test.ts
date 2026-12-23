/**
 * C6 — visitor identity takeover by a typed email / phone.
 *
 * Before the fix, an email or phone number TYPED by a visitor (pre-chat form,
 * call-widget pre-call form, `visitor_email` on POST /message) was looked up
 * with `.eq('email', …)` and the EXISTING contact holding it was merged onto
 * the typing visitor's session. /identity/me then returned the victim's PII,
 * /identity/history returned the victim's conversation, and a continuity
 * cookie for the victim's contact was issued to the attacker.
 *
 * These tests mount the REAL widgetIdentityRouter (identity merge,
 * cross-widget identity resolution and contact verification all run for
 * real) over an in-memory database, and prove:
 *   - pre-chat with another customer's email or phone never links to that
 *     customer's contact, never issues a continuity cookie for it, and never
 *     exposes their PII or conversation;
 *   - the operator still sees what the visitor typed (unverified claim);
 *   - the verification flow (verify/confirm with the delivered code) still
 *     merges the visitor into the existing contact;
 *   - a verified owner is never merged into a contact that merely CLAIMED
 *     their address earlier (pre-claim squatting).
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import { createHmac } from 'node:crypto';
import type { AddressInfo } from 'node:net';
import express from 'express';
import type { NextFunction, Request, Response } from 'express';
import { createInMemoryWidgetDb, type Row } from './helpers/inMemoryWidgetDb';

const WS = '22222222-2222-4222-8222-222222222222';
const VICTIM_CONTACT = '55555555-5555-4555-8555-555555555555';
const VICTIM_CONV = '66666666-6666-4666-8666-666666666666';
const VICTIM_EMAIL = 'victim@example.com';
const VICTIM_PHONE = '+15550001111';
const VICTIM_NAME = 'Victoria Realname';
const VICTIM_SECRET = 'my card ends 4242 and order #98765';

const db = createInMemoryWidgetDb();
const continuityCookies: Array<{ contactId: string }> = [];

process.env.WIDGET_VERIFICATION_SECRET = 'test-verification-secret';

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));

vi.mock('../../../server/services/widget/security.js', () => ({
  enforceWidgetToken: (_req: Request, _res: Response, next: NextFunction) => next(),
  enforceOrigin: (_req: Request, _res: Response, next: NextFunction) => next(),
  widgetRateLimit: () => (_req: Request, _res: Response, next: NextFunction) => next(),
  resolveWorkspaceId: (_req: Request, _res: Response, bodyWsId?: string) => bodyWsId || WS,
  getClientIp: () => '127.0.0.1',
}));

// The visitor is whoever the test says it is (x-test-visitor) — this suite is
// about what a visitor can reach, not about cookie signing.
vi.mock('../../../server/services/widget/visitorIdentity.js', () => {
  const visitorOf = (req: Request) => String(req.headers['x-test-visitor'] || 'anon');
  return {
    readVisitorCookie: (req: Request) => ({ v: visitorOf(req), w: WS, exp: Math.floor(Date.now() / 1000) + 3600 }),
    resolveVisitorIdentity: (req: Request) => ({ visitorId: visitorOf(req), isNew: false }),
    clearVisitorCookie: () => {},
  };
});

// Record every continuity cookie the server tries to hand out.
vi.mock('../../../server/services/widget/continuity.js', () => ({
  createSignedContactContinuityToken: (_ws: string, contactId: string) => `signed:${contactId}`,
  setContinuityCookie: (_res: Response, token: string) => {
    continuityCookies.push({ contactId: token.replace(/^signed:/, '') });
  },
  readContinuityCookie: () => null,
  persistContinuityToken: async (_sb: unknown, opts: { contactId: string }) => {
    continuityCookies.push({ contactId: opts.contactId });
    return { token: 'tok', expiresAt: new Date(Date.now() + 3600_000) };
  },
  resolveContinuityToken: async () => ({ valid: false }),
  revokeContinuityToken: async () => true,
}));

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
vi.mock('../../../server/routes/widgetAttachments.js', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../../server/routes/widgetAttachments.js')>();
  return {
    ...actual,
    enrichMessagesWithAttachments: async (_c: unknown, _ws: string, msgs: unknown[]) => msgs,
    enrichMessagesWithReplyTo: async (_c: unknown, _id: string, msgs: unknown[]) => msgs,
  };
});

const SHOP_SECRET = 'installation-secret-for-tests';
vi.mock('../../../server/services/commerce/credentials.js', () => ({ readInstallationSecret: async () => SHOP_SECRET }));

const { widgetIdentityRouter } = await import('../../../server/routes/widgetIdentity.js');
const { requestContactVerification } = await import('../../../server/services/widget/contactVerification.js');
const { ensureVisitorContact } = await import('../../../server/services/widget/anonymousContact.js');
const { syncStoreContact } = await import('../../../server/services/commerce/storeContact.js');
const { syncWhmcsContact } = await import('../../../server/services/commerce/whmcs/contact.js');
const { verifyAndBindCustomerContext } = await import('../../../server/services/commerce/identityBridge.js');

const { mergeVisitorIdentity } = await import('../../../server/services/widget/identityMerge.js');

/**
 * A verified store sign-in of customer `customerId`. The shop signs who is
 * signed in; the profile's address is proven only with `emailVerified`.
 */
function storeSignIn(visitorId: string, customerId: string, profile: Row, client: unknown = db.client): Promise<void> {
  return syncStoreContact({} as never, client as never, WS, visitorId, profile, {
    connectionId: 'conn', installationId: 'inst', customerId, linkedCustomerId: null, freshVisitorOnSwitch: false,
  });
}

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
app.use('/api/widget/identity', widgetIdentityRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

interface HttpResult { status: number; body: Row }

function call(method: 'GET' | 'POST', path: string, visitor: string, body?: Row): Promise<HttpResult> {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : '';
    const req = http.request({
      host: '127.0.0.1',
      port: (server.address() as AddressInfo).port,
      path,
      method,
      headers: {
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
        'X-Widget-Token': 'wss_test',
        'x-test-visitor': visitor,
      },
    }, (res) => {
      let d = '';
      res.on('data', (c) => { d += c; });
      res.on('end', () => {
        try { resolve({ status: res.statusCode || 0, body: d ? JSON.parse(d) as Row : {} }); } catch (e) { reject(e); }
      });
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

const prechat = (visitor: string, body: Row) => call('POST', '/api/widget/identity/prechat', visitor, { workspace_id: WS, ...body });
const me = (visitor: string) => call('GET', `/api/widget/identity/me?workspace_id=${WS}`, visitor);
const history = (visitor: string) => call('GET', `/api/widget/identity/history?workspace_id=${WS}`, visitor);

function seedVictim(): void {
  const now = new Date().toISOString();
  db.rows('contacts').push({
    id: VICTIM_CONTACT, workspace_id: WS, name: VICTIM_NAME, email: VICTIM_EMAIL, phone: VICTIM_PHONE,
    visitor_code: 'VICT', metadata: { visitor_id: 'victim-visitor', source: 'widget' }, updated_at: now,
  });
  db.rows('visitor_sessions').push({
    id: 'victim-session', workspace_id: WS, visitor_id: 'victim-visitor', contact_id: VICTIM_CONTACT, last_seen_at: now,
  });
  db.rows('conversations').push({
    id: VICTIM_CONV, workspace_id: WS, contact_id: VICTIM_CONTACT, visitor_session_id: 'victim-session',
    status: 'open', metadata: {}, updated_at: now,
  });
  db.rows('conversation_messages').push({
    id: 'victim-msg-1', conversation_id: VICTIM_CONV, sender_type: 'contact', body: VICTIM_SECRET,
    metadata: {}, created_at: now, seen_at: null, reply_to_message_id: null,
  });
}

function victimRow(): Row {
  return db.rows('contacts').find((c) => c.id === VICTIM_CONTACT) as Row;
}

function sessionsOf(visitor: string): Row[] {
  return db.rows('visitor_sessions').filter((s) => s.visitor_id === visitor);
}

function expectNoVictimExposure(res: HttpResult): void {
  const s = JSON.stringify(res.body);
  expect(s).not.toContain(VICTIM_CONTACT);
  expect(s).not.toContain(VICTIM_CONV);
  expect(s).not.toContain(VICTIM_NAME);
  expect(s).not.toContain(VICTIM_PHONE);
  expect(s).not.toContain(VICTIM_SECRET);
}

beforeEach(() => {
  db.reset();
  continuityCookies.length = 0;
  seedVictim();
});

describe('C6 — pre-chat with another customer\'s email/phone does not take over their identity', () => {
  it('email: the attacker gets their own contact, no victim link, no victim continuity cookie', async () => {
    const res = await prechat('attacker-visitor', { name: 'Mallory', email: VICTIM_EMAIL });
    expect(res.status).toBe(200);
    expect(res.body.contact_id).toBeTruthy();
    expect(res.body.contact_id).not.toBe(VICTIM_CONTACT);
    expect(res.body.conversations_merged).toBe(0);

    // No attacker session is pinned to the victim; no continuity cookie for the victim.
    expect(sessionsOf('attacker-visitor').length).toBeGreaterThan(0);
    for (const s of sessionsOf('attacker-visitor')) expect(s.contact_id).not.toBe(VICTIM_CONTACT);
    expect(continuityCookies.map((c) => c.contactId)).not.toContain(VICTIM_CONTACT);
    expect(db.rows('identity_merges').some((m) => m._contact_id === VICTIM_CONTACT)).toBe(false);

    // Victim contact untouched, victim conversation still theirs.
    expect(victimRow()).toMatchObject({ email: VICTIM_EMAIL, phone: VICTIM_PHONE, name: VICTIM_NAME });
    expect((victimRow().metadata as Row).visitor_id).toBe('victim-visitor');
    expect(db.rows('conversations').find((c) => c.id === VICTIM_CONV)?.contact_id).toBe(VICTIM_CONTACT);

    // Operator still sees what was typed — as an unverified claim on the
    // attacker's own contact (the column belongs to the victim).
    const own = db.rows('contacts').find((c) => c.id === res.body.contact_id) as Row;
    expect(own.email).toBeNull();
    expect(own.name).toBe('Mallory');
    expect((own.metadata as Row).unverified_email).toBe(VICTIM_EMAIL);
    expect((own.metadata as Row).visitor_id).toBe('attacker-visitor');
  });

  it('email: /identity/me and /identity/history expose none of the victim\'s PII or messages', async () => {
    await prechat('attacker-visitor', { name: 'Mallory', email: VICTIM_EMAIL });

    const who = await me('attacker-visitor');
    expect(who.status).toBe(200);
    expectNoVictimExposure(who);
    expect((who.body.contact as Row | null)?.email ?? null).not.toBe(VICTIM_EMAIL);

    const hist = await history('attacker-visitor');
    expect(hist.status).toBe(200);
    expect(hist.body.conversation_id).not.toBe(VICTIM_CONV);
    expectNoVictimExposure(hist);
    expect(continuityCookies.map((c) => c.contactId)).not.toContain(VICTIM_CONTACT);
  });

  it('phone: typing the victim\'s phone number does not link either', async () => {
    db.rows('widget_prechat_settings').push({
      workspace_id: WS, ask_name: true, ask_email: false, ask_phone: true,
      require_name: true, require_email: false, require_phone: true, verify_email: false, verify_phone: false,
    });
    const res = await prechat('attacker-visitor', { name: 'Mallory', phone: '+1 555 000 1111' });
    expect(res.status).toBe(200);
    expect(res.body.contact_id).not.toBe(VICTIM_CONTACT);
    for (const s of sessionsOf('attacker-visitor')) expect(s.contact_id).not.toBe(VICTIM_CONTACT);
    const own = db.rows('contacts').find((c) => c.id === res.body.contact_id) as Row;
    expect(own.phone).toBeNull();
    expect((own.metadata as Row).unverified_phone).toBe(VICTIM_PHONE);

    expectNoVictimExposure(await me('attacker-visitor'));
    expectNoVictimExposure(await history('attacker-visitor'));
  });

  it('an attacker who already has an anonymous contact keeps it — the victim\'s address is not merged in', async () => {
    const ownId = await ensureVisitorContact(db.client as never, { workspaceId: WS, visitorId: 'attacker-visitor' });
    const res = await prechat('attacker-visitor', { name: 'Mallory', email: VICTIM_EMAIL });
    expect(res.status).toBe(200);
    expect(res.body.contact_id).toBe(ownId);
    const own = db.rows('contacts').find((c) => c.id === ownId) as Row;
    expect(own.email).toBeNull();
    expect((own.metadata as Row).unverified_email).toBe(VICTIM_EMAIL);
    expectNoVictimExposure(await history('attacker-visitor'));
  });

  it('a genuinely new email is still stored on the visitor\'s new contact (marked as an unverified claim)', async () => {
    const res = await prechat('new-visitor', { name: 'Nora', email: 'nora@example.com' });
    expect(res.status).toBe(200);
    const own = db.rows('contacts').find((c) => c.id === res.body.contact_id) as Row;
    expect(own.email).toBe('nora@example.com');
    expect((own.metadata as Row).unverified_email).toBe('nora@example.com');
    const who = await me('new-visitor');
    expect((who.body.contact as Row).email).toBe('nora@example.com');
  });
});

describe('C6 — ensureVisitorContact (POST /message contact path) with a typed email', () => {
  it('never returns or links the existing contact that holds the email', async () => {
    const id = await ensureVisitorContact(db.client as never, {
      workspaceId: WS, visitorId: 'attacker-visitor', sessionId: 'attacker-session', email: VICTIM_EMAIL,
    });
    expect(id).toBeTruthy();
    expect(id).not.toBe(VICTIM_CONTACT);
    const own = db.rows('contacts').find((c) => c.id === id) as Row;
    expect(own.email).toBeNull();
    expect((own.metadata as Row).unverified_email).toBe(VICTIM_EMAIL);
    expect(victimRow().email).toBe(VICTIM_EMAIL);
  });

  it('a signed store customer is recognised by the store\'s id, and their messages are filed there', async () => {
    (victimRow().metadata as Row)['store_customer:inst'] = '10';
    db.rows('visitor_sessions').push({ id: 'shop-session', workspace_id: WS, visitor_id: 'shop-visitor', contact_id: null, last_seen_at: new Date().toISOString() });
    await storeSignIn('shop-visitor', '10', { email: 'another@example.com' });
    const id = await ensureVisitorContact(db.client as never, { workspaceId: WS, visitorId: 'shop-visitor' });
    expect(id).toBe(VICTIM_CONTACT);
  });
});

describe('a claimed address stays a claim, whatever is typed after it', () => {
  const contactRow = (id: unknown) => db.rows('contacts').find((c) => c.id === id) as Row;
  const metaOf = (id: unknown) => contactRow(id).metadata as Row;
  const address = 'future-customer@example.com';
  const number = '+15557770000';

  /** The real owner opens the shop on their own device, with a session and nothing else. */
  function ownerSession(visitor = 'real-owner'): void {
    db.rows('visitor_sessions').push({ id: `${visitor}-session`, workspace_id: WS, visitor_id: visitor, contact_id: null, last_seen_at: new Date().toISOString() });
  }
  async function ownerWrites(visitor = 'real-owner'): Promise<Row> {
    const contactId = await ensureVisitorContact(db.client as never, { workspaceId: WS, visitorId: visitor });
    const now = new Date().toISOString();
    const conv: Row = { id: '77777777-7777-4777-8777-777777777777', workspace_id: WS, contact_id: contactId, visitor_session_id: `${visitor}-session`, status: 'open', metadata: {}, updated_at: now };
    db.rows('conversations').push(conv);
    db.rows('conversation_messages').push({ id: 'owner-msg', conversation_id: conv.id, sender_type: 'contact', body: VICTIM_SECRET, metadata: {}, created_at: now });
    return conv;
  }
  async function expectSeparate(claimer: string, claimingContact: unknown): Promise<void> {
    const conv = await ownerWrites();
    expect(conv.contact_id).not.toBe(claimingContact);
    expect(sessionsOf('real-owner').every((s) => s.contact_id !== claimingContact)).toBe(true);
    const hist = await history(claimer);
    expect(hist.body.conversation_id).not.toBe(conv.id);
    expect(JSON.stringify(hist.body)).not.toContain(VICTIM_SECRET);
  }

  it('email: a second typed address takes the first one\'s place together with its marker', async () => {
    const first = await prechat('claimer', { name: 'M', email: address });
    await prechat('claimer', { name: 'M', email: 'second@example.com' });
    const row = contactRow(first.body.contact_id);
    expect(row.email).toBe('second@example.com');
    expect(metaOf(row.id)).toMatchObject({ unverified_email: 'second@example.com', other_email: address });

    ownerSession();
    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: address });
    await expectSeparate('claimer', row.id);
  });

  it('email: a second typed address another contact holds leaves the claim and its marker as they were', async () => {
    const first = await prechat('claimer', { name: 'M', email: address });
    await prechat('claimer', { name: 'M', email: VICTIM_EMAIL });
    const row = contactRow(first.body.contact_id);
    expect(row.email).toBe(address);
    expect(metaOf(row.id)).toMatchObject({ unverified_email: address, other_email: VICTIM_EMAIL });

    ownerSession();
    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: address, emailVerified: true });
    expect(contactRow(row.id).email).toBeNull();
    await expectSeparate('claimer', row.id);
  });

  it('phone: the same for a number', async () => {
    db.rows('widget_prechat_settings').push({
      workspace_id: WS, ask_name: true, ask_email: false, ask_phone: true,
      require_name: true, require_email: false, require_phone: true, verify_email: false, verify_phone: false,
    });
    const first = await prechat('claimer', { name: 'M', phone: number });
    await prechat('claimer', { name: 'M', phone: VICTIM_PHONE });
    const row = contactRow(first.body.contact_id);
    expect(row.phone).toBe(number);
    expect(metaOf(row.id)).toMatchObject({ unverified_phone: number, other_phone: VICTIM_PHONE });

    ownerSession();
    // The number of a shop profile is typed too: it releases nobody's, and is noted.
    await storeSignIn('real-owner', '1', { name: 'Real Owner', phone: number });
    expect(contactRow(row.id).phone).toBe(number);
    expect(contactRow(sessionsOf('real-owner')[0].contact_id)).toMatchObject({ phone: null, metadata: { unverified_phone: number } });
    // A code delivered to it is a proof.
    await mergeVisitorIdentity({} as never, db.client as never, { workspaceId: WS, visitorId: 'real-owner', identity: { phone: number }, verifiedIdentifiers: true, method: 'phone' });
    expect(contactRow(row.id).phone).toBeNull();
    expect(contactRow(sessionsOf('real-owner')[0].contact_id)).toMatchObject({ phone: number, metadata: { unverified_phone: null } });
    await expectSeparate('claimer', row.id);
  });

  it('a contact written before that rule, whose marker names another address, is not taken for a proven one', async () => {
    const now = new Date().toISOString();
    db.rows('contacts').push({ id: 'old-claim', workspace_id: WS, name: null, email: address, phone: null, visitor_code: 'OLD1', metadata: { visitor_id: 'claimer', unverified_email: 'second@example.com' }, updated_at: now });
    db.rows('visitor_sessions').push({ id: 'claimer-session', workspace_id: WS, visitor_id: 'claimer', contact_id: 'old-claim', last_seen_at: now });

    ownerSession();
    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: address, emailVerified: true });
    expect(contactRow('old-claim').email).toBeNull();
    // Both addresses are still on it for the operator.
    expect(metaOf('old-claim')).toMatchObject({ unverified_email: address, other_email: 'second@example.com' });
    await expectSeparate('claimer', 'old-claim');
  });

  it('a WHMCS sign-in releases a claim too, and its own contact carries no marker', async () => {
    const first = await prechat('claimer', { name: 'M', email: address });
    ownerSession();
    const whmcs = (visitorId: string) => syncWhmcsContact(db.client as never, { workspaceId: WS, visitorId, installationId: 'abcdef0123456789', userId: '7', name: 'Real Owner', email: address, emailVerified: true });
    const bound = await whmcs('real-owner');
    expect(bound?.contactId).not.toBe(first.body.contact_id);
    expect(contactRow(first.body.contact_id).email).toBeNull();
    expect(contactRow(bound?.contactId)).toMatchObject({ email: address, name: 'Real Owner' });
    await expectSeparate('claimer', first.body.contact_id);
  });

  it('a guest who typed the address before signing in keeps their contact, and the address is proven', async () => {
    const first = await prechat('real-owner', { name: 'Real Owner', email: address });
    await syncWhmcsContact(db.client as never, { workspaceId: WS, visitorId: 'real-owner', installationId: 'abcdef0123456789', userId: '7', name: 'Real Owner', email: address, emailVerified: true });
    expect(contactRow(first.body.contact_id).email).toBe(address);
    expect(metaOf(first.body.contact_id).unverified_email ?? null).toBeNull();

    const second = await prechat('shop-owner', { name: 'S', email: 'shop-owner@example.com' });
    await storeSignIn('shop-owner', '2', { name: 'S', email: 'shop-owner@example.com' });
    expect(metaOf(second.body.contact_id).unverified_email).toBe('shop-owner@example.com');
    await storeSignIn('shop-owner', '2', { name: 'S', email: 'shop-owner@example.com', emailVerified: true });
    expect(sessionsOf('shop-owner')[0].contact_id).toBe(second.body.contact_id);
    expect(metaOf(second.body.contact_id).unverified_email ?? null).toBeNull();
  });

  it('the profile\'s address takes the place of another one the guest had typed, as a claim until the store confirms it', async () => {
    const first = await prechat('real-owner', { name: 'Real Owner', email: 'typo@example.com' });
    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: address });
    expect(contactRow(first.body.contact_id)).toMatchObject({ email: address });
    expect(metaOf(first.body.contact_id)).toMatchObject({ unverified_email: address, other_email: 'typo@example.com' });
    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: address, emailVerified: true });
    expect(metaOf(first.body.contact_id)).toMatchObject({ unverified_email: null, other_email: 'typo@example.com' });
  });

  it('a proven address is not replaced by a typed one, in the chat or in the shop', async () => {
    ownerSession();
    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: address, emailVerified: true });
    const id = sessionsOf('real-owner')[0].contact_id;
    await prechat('real-owner', { name: 'Real Owner', email: 'work@example.com' });
    expect(contactRow(id).email).toBe(address);
    expect(metaOf(id).unverified_email ?? null).toBeNull();
    expect(metaOf(id).other_email).toBe('work@example.com');

    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: address });
    expect(metaOf(id).unverified_email ?? null).toBeNull();
    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: 'shop@example.com' });
    expect(sessionsOf('real-owner')[0].contact_id).toBe(id);
    expect(contactRow(id).email).toBe(address);
    expect(metaOf(id).unverified_email ?? null).toBeNull();
    expect(metaOf(id).other_email).toBe('shop@example.com');
  });

  it('a claimed number does not stop the owner\'s sign-in, and a number somebody else owns is kept beside', async () => {
    const first = await prechat('claimer', { name: 'M', email: 'claimer@example.com', phone: number });
    expect(contactRow(first.body.contact_id).phone).toBe(number);
    ownerSession();
    await storeSignIn('real-owner', '1', { name: 'Real Owner', email: address, phone: number });
    const own = contactRow(sessionsOf('real-owner')[0].contact_id);
    expect(own).toMatchObject({ name: 'Real Owner', email: address, phone: null, metadata: { unverified_phone: number } });

    // The victim's contact owns this number; the store says this customer has it too.
    ownerSession('other-owner');
    db.rows('contacts').push({ id: 'imported', workspace_id: WS, name: 'Imported', email: 'imported@example.com', phone: null, visitor_code: 'IMPO', metadata: {}, updated_at: new Date().toISOString() });
    const signIn = () => storeSignIn('other-owner', '3', { name: 'Imported', email: 'imported@example.com', emailVerified: true, phone: VICTIM_PHONE });
    await signIn();
    expect(sessionsOf('other-owner')[0].contact_id).toBe('imported');
    expect(contactRow('imported').phone).toBeNull();
    expect(metaOf('imported').unverified_phone).toBe(VICTIM_PHONE);
    expect(victimRow().phone).toBe(VICTIM_PHONE);
    const merges = db.rows('identity_merges').length;
    await signIn(); // settled: the next page writes nothing
    expect(db.rows('identity_merges')).toHaveLength(merges);
  });
});

describe('a proven identity and a concurrent request of the same person', () => {
  it.each([
    ['by the confirmed address', { emailVerified: true }, {}],
    ['by the store\'s customer id', {}, { 'store_customer:inst': '4' }],
  ])('resolves the contact the other request made first, %s', async (_how, profile, metadata) => {
    // The other page's insert lands between this one's check and its insert.
    const winner: Row = { id: 'race-winner', workspace_id: WS, name: null, email: 'racer@example.com', phone: null, visitor_code: 'RACE', metadata, updated_at: new Date().toISOString() };
    db.rows('visitor_sessions').push({ id: 'race-session', workspace_id: WS, visitor_id: 'racer', contact_id: null, last_seen_at: new Date().toISOString() });
    const client = db.client as unknown as { from: (t: string) => Record<string, (...a: unknown[]) => unknown>; rpc: unknown };
    let raced = false;
    const racing = {
      rpc: client.rpc,
      from(table: string) {
        const q = client.from(table);
        if (table !== 'contacts') return q;
        const insert = q.insert.bind(q);
        q.insert = (...args: unknown[]) => {
          if (!raced) { raced = true; db.rows('contacts').push(winner); }
          return insert(...args);
        };
        return q;
      },
    };
    await storeSignIn('racer', '4', { name: 'Racer', email: 'racer@example.com', ...profile }, racing);
    expect(raced).toBe(true);
    expect(sessionsOf('racer')[0].contact_id).toBe('race-winner');
    expect(winner.name).toBe('Racer');
    expect(db.rows('contacts').filter((c) => c.email === 'racer@example.com')).toHaveLength(1);
  });
});

describe('a contact saved in another spelling is the same address', () => {
  function imported(over: Row): Row {
    const row: Row = { id: 'imported', workspace_id: WS, name: 'Sara', email: null, phone: null, visitor_code: 'SARA', metadata: {}, updated_at: new Date().toISOString(), ...over };
    db.rows('contacts').push(row);
    return row;
  }
  beforeEach(() => {
    db.rows('visitor_sessions').push({ id: 'shop-session', workspace_id: WS, visitor_id: 'shopper', contact_id: null, last_seen_at: new Date().toISOString() });
  });

  it('store sign-in finds it by an e-mail the store confirmed, never by the profile\'s phone', async () => {
    imported({ email: ' Sara@Example.com', phone: '0912 345-6789' });
    await storeSignIn('shopper', '5', { name: 'Sara', email: 'sara@example.com', emailVerified: true });
    expect(sessionsOf('shopper')[0].contact_id).toBe('imported');
    db.rows('visitor_sessions').push({ id: 'phone-session', workspace_id: WS, visitor_id: 'phone-shopper', contact_id: null, last_seen_at: new Date().toISOString() });
    await storeSignIn('phone-shopper', '6', { name: 'Sara', phone: '۰۹۱۲۳۴۵۶۷۸۹' });
    const own = db.rows('contacts').find((c) => c.id === sessionsOf('phone-shopper')[0].contact_id) as Row;
    expect(own).toMatchObject({ name: 'Sara', phone: null, metadata: { unverified_phone: '09123456789' } });
    expect(own.id).not.toBe('imported');
  });

  it('WHMCS sign-in finds it', async () => {
    imported({ email: 'Sara@Example.com' });
    const bound = await syncWhmcsContact(db.client as never, { workspaceId: WS, visitorId: 'shopper', installationId: 'abcdef0123456789', userId: '7', name: 'Sara', email: 'sara@example.com', emailVerified: true });
    expect(bound?.contactId).toBe('imported');
  });

  it('pre-chat keeps the typed address as a claim on the visitor\'s own contact', async () => {
    imported({ email: 'Sara@Example.com' });
    const res = await prechat('shopper', { name: 'X', email: 'sara@example.com' });
    expect(res.status).toBe(200);
    const own = db.rows('contacts').find((c) => c.id === res.body.contact_id) as Row;
    expect(own.id).not.toBe('imported');
    expect(own.email).toBeNull();
    expect((own.metadata as Row).unverified_email).toBe('sara@example.com');
  });
});

/**
 * A shop signs WHO is signed in (installation + customer id). The e-mail and
 * phone of the profile are what the customer typed in the shop, so they say
 * nothing about whose contact this is.
 */
describe.each(['woocommerce', 'opencart'])('a %s sign-in shows the customer their own contact only', (provider) => {
  const SHOP = 'https://shop.example';
  function signIn(visitor: string, customer: Row): Promise<unknown> {
    const now = Math.floor(Date.now() / 1000);
    const payload = Buffer.from(JSON.stringify({
      installation_id: 'inst', store_id: '0', session_ref: 'ref', issued_at: now, expires_at: now + 120,
      nonce: Math.random().toString(16).slice(2), audience: 'webyar-widget', ...customer,
    })).toString('base64url');
    const signature = createHmac('sha256', SHOP_SECRET).update(payload).digest('hex');
    return verifyAndBindCustomerContext({} as never, WS, null, visitor, `${payload}.${signature}`, { requestOrigin: SHOP });
  }
  function openShop(visitor: string): void {
    db.rows('visitor_sessions').push({ id: `${visitor}-session`, workspace_id: WS, visitor_id: visitor, contact_id: null, last_seen_at: new Date().toISOString() });
  }
  const contactOf = (visitor: string) => db.rows('contacts').find((c) => c.id === sessionsOf(visitor)[0].contact_id) as Row;

  beforeEach(() => {
    db.rows('commerce_connections').push({ id: 'conn', workspace_id: WS, installation_id: 'inst', provider_type: provider, external_store_id: '0', approved_origin: SHOP, revoked_at: null });
  });

  it.each([
    ['phone', { email: 'customer66@example.com', phone: '+1 (555) 000-1111' }],
    ['e-mail', { email: ` ${VICTIM_EMAIL.toUpperCase()}` }],
  ])('a profile %s that another contact holds leads to neither their details nor their conversation', async (_what, profile) => {
    openShop('shopper');
    await signIn('shopper', { external_customer_id: '66', name: 'Customer Sixty-six', ...profile });

    const who = await me('shopper');
    expectNoVictimExposure(who);
    expect(who.body.contact).toMatchObject({ name: 'Customer Sixty-six' });
    expectNoVictimExposure(await history('shopper'));
    expect(victimRow()).toMatchObject({ name: VICTIM_NAME, email: VICTIM_EMAIL, phone: VICTIM_PHONE, metadata: { visitor_id: 'victim-visitor' } });
    // What the shop knows stays on the customer's own contact, as a claim.
    const own = contactOf('shopper');
    if ('phone' in profile) expect(own).toMatchObject({ email: 'customer66@example.com', phone: null, metadata: { unverified_email: 'customer66@example.com', unverified_phone: VICTIM_PHONE } });
    else expect(own).toMatchObject({ email: null, metadata: { unverified_email: VICTIM_EMAIL } });
  });

  it('the same customer on another device goes on in their own conversation', async () => {
    openShop('phone');
    openShop('laptop');
    const customer = { external_customer_id: '10', name: 'Ten', email: 'ten@example.com', phone: '+15553334444' };
    await signIn('phone', customer);
    const now = new Date().toISOString();
    db.rows('conversations').push({ id: '88888888-8888-4888-8888-888888888888', workspace_id: WS, contact_id: contactOf('phone').id, visitor_session_id: 'phone-session', status: 'open', metadata: {}, updated_at: now });
    db.rows('conversation_messages').push({ id: 'ten-msg', conversation_id: '88888888-8888-4888-8888-888888888888', sender_type: 'contact', body: 'where is my parcel', metadata: {}, created_at: now });

    // The profile changed in between: the customer id is what counts.
    await signIn('laptop', { ...customer, email: 'ten-new@example.com' });
    expect(contactOf('laptop').id).toBe(contactOf('phone').id);
    expect(contactOf('laptop')).toMatchObject({ email: 'ten-new@example.com', phone: '+15553334444' });
    expect((await history('laptop')).body.conversation_id).toBe('88888888-8888-4888-8888-888888888888');
  });
});

describe('C6 — the verification flow still merges into the existing contact', () => {
  async function verify(visitor: string, identifier: string, channel: 'email' | 'phone' = 'email', issuedTo = visitor) {
    const issued = await requestContactVerification(db.client as never, {
      workspaceId: WS, visitorId: issuedTo, channel, identifier,
    });
    expect(issued.success).toBe(true);
    return call('POST', '/api/widget/identity/verify/confirm', visitor, {
      workspace_id: WS, channel, identifier, token: issued.rawToken,
    });
  }

  it('the real owner on a new device: pre-chat stays separate, verify/confirm merges and history resumes', async () => {
    const pre = await prechat('owner-new-device', { name: 'Victoria', email: VICTIM_EMAIL });
    expect(pre.body.contact_id).not.toBe(VICTIM_CONTACT);
    expectNoVictimExposure(await history('owner-new-device'));

    const confirmed = await verify('owner-new-device', VICTIM_EMAIL);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.contact_id).toBe(VICTIM_CONTACT);

    // Sessions re-pointed from the placeholder to the verified contact.
    for (const s of sessionsOf('owner-new-device')) expect(s.contact_id).toBe(VICTIM_CONTACT);
    const who = await me('owner-new-device');
    expect((who.body.contact as Row).id).toBe(VICTIM_CONTACT);
    const hist = await history('owner-new-device');
    expect(hist.body.conversation_id).toBe(VICTIM_CONV);
    expect(JSON.stringify(hist.body)).toContain(VICTIM_SECRET);
  });

  it('verified phone merges too', async () => {
    const confirmed = await verify('owner-phone-device', VICTIM_PHONE, 'phone');
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.contact_id).toBe(VICTIM_CONTACT);
  });

  it('a code issued to another visitor cannot be redeemed by this visitor', async () => {
    const confirmed = await verify('attacker-visitor', VICTIM_EMAIL, 'email', 'victim-visitor');
    expect(confirmed.status).toBe(400);
    for (const s of sessionsOf('attacker-visitor')) expect(s.contact_id).not.toBe(VICTIM_CONTACT);
    expectNoVictimExposure(await history('attacker-visitor'));
  });

  it('pre-claim squatting: a verified owner is never merged into the attacker\'s contact that only claimed the address', async () => {
    const address = 'future-customer@example.com';
    const squat = await prechat('attacker-visitor', { name: 'Mallory', email: address });
    const squatter = squat.body.contact_id as string;
    expect((db.rows('contacts').find((c) => c.id === squatter) as Row).email).toBe(address);

    const confirmed = await verify('real-owner', address);
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.contact_id).not.toBe(squatter);

    const squatterRow = db.rows('contacts').find((c) => c.id === squatter) as Row;
    expect(squatterRow.email).toBeNull();
    expect((squatterRow.metadata as Row).unverified_email).toBe(address); // operator still sees the claim
    const ownerRow = db.rows('contacts').find((c) => c.id === confirmed.body.contact_id) as Row;
    expect(ownerRow.email).toBe(address);
    expect((ownerRow.metadata as Row).unverified_email ?? null).toBeNull();
    for (const s of sessionsOf('real-owner')) expect(s.contact_id).toBe(ownerRow.id);
    for (const s of sessionsOf('attacker-visitor')) expect(s.contact_id).toBe(squatter);
  });

  it('verifying your own claimed address clears the claim marker and keeps your contact', async () => {
    const pre = await prechat('nora-visitor', { name: 'Nora', email: 'nora@example.com' });
    const confirmed = await verify('nora-visitor', 'nora@example.com');
    expect(confirmed.status).toBe(200);
    expect(confirmed.body.contact_id).toBe(pre.body.contact_id);
    const row = db.rows('contacts').find((c) => c.id === pre.body.contact_id) as Row;
    expect(row.email).toBe('nora@example.com');
    expect((row.metadata as Row).unverified_email ?? null).toBeNull();
  });
});
