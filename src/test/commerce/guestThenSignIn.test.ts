/**
 * A shopper who writes as a guest and signs in to the shop afterwards: the
 * store signed which of its customers they are, so the contact their
 * conversation is filed under takes that customer id with the name, e-mail and
 * phone of the profile (both claims), whatever kind of store it is. The id is
 * what finds them again; an address or a number never does. Runs the real
 * identity bridge and the real contact merge over an in-memory database.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createHmac } from 'node:crypto';
import { createInMemoryWidgetDb, type Row } from '../security/helpers/inMemoryWidgetDb';
import type { ServerConfig } from '../../../server/config.js';

const WS = '22222222-2222-4222-8222-222222222222';
const VISITOR = 'guest-visitor';
const ORIGIN = 'https://shop.example';
const SECRET = 'installation-secret-for-tests';

const db = createInMemoryWidgetDb();

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/services/commerce/credentials.js', () => ({ readInstallationSecret: async () => SECRET }));
vi.mock('../../../server/services/geo/index.js', () => ({
  resolveVisitorGeo: async () => ({ country: null, country_code: null, region: null, city: null, source: 'none' }),
}));

const { verifyAndBindCustomerContext } = await import('../../../server/services/commerce/identityBridge.js');
const { ensureVisitorContact } = await import('../../../server/services/widget/anonymousContact.js');

function assertion(over: Row = {}): string {
  const now = Math.floor(Date.now() / 1000);
  const payload = Buffer.from(JSON.stringify({
    installation_id: 'inst', external_customer_id: '7', name: 'Nima Real', email: 'nima@example.com', phone: '0912 000 0000',
    store_id: '0', session_ref: 'ref', issued_at: now, expires_at: now + 120, nonce: Math.random().toString(16).slice(2), audience: 'webyar-widget',
    ...over,
  })).toString('base64url');
  return `${payload}.${createHmac('sha256', SECRET).update(payload).digest('hex')}`;
}
const signIn = (over?: Row) => verifyAndBindCustomerContext({} as ServerConfig, WS, null, VISITOR, assertion(over), { requestOrigin: ORIGIN });
const contact = () => db.rows('contacts')[0];
const byId = (id: unknown) => db.rows('contacts').find((c) => c.id === id) as Row;
const contactOf = (visitor: string) => byId(db.rows('visitor_sessions').find((s) => s.visitor_id === visitor)?.contact_id);
const KEY = 'store_customer:inst';

/** A contact filed by the shop's sign-in before contacts carried the customer id. */
function filedBefore(id: string, over: Row): void {
  db.rows('contacts').push({ id, workspace_id: WS, name: 'Known', email: null, phone: null, visitor_code: id, created_at: '2026-01-01', updated_at: '2026-01-01', ...over });
}
function linkedBefore(visitor: string, customerId: string, verifiedAt = '2026-01-01T00:00:00Z'): void {
  db.rows('commerce_customer_links').push({
    id: `link-${visitor}-${customerId}`, workspace_id: WS, connection_id: 'conn', visitor_id: visitor, external_customer_id: customerId,
    session_ref: null, private_cutoff_at: null, verified_at: verifiedAt, expires_at: verifiedAt,
  });
}

beforeEach(async () => {
  db.reset();
  db.rows('visitor_sessions').push({ id: 'guest-session', workspace_id: WS, visitor_id: VISITOR, contact_id: null, last_seen_at: new Date().toISOString() });
  await ensureVisitorContact(db.client as never, { workspaceId: WS, visitorId: VISITOR, sessionId: 'guest-session' });
  expect(contact()).toMatchObject({ name: null, email: null, metadata: { anonymous: true } });
});

describe.each(['woocommerce', 'opencart'])('%s', (provider) => {
  beforeEach(() => {
    db.rows('commerce_connections').push({ id: 'conn', workspace_id: WS, installation_id: 'inst', provider_type: provider, external_store_id: '0', approved_origin: ORIGIN, revoked_at: null });
  });

  it('the guest contact takes the signed name, e-mail and phone', async () => {
    await expect(signIn()).resolves.toMatchObject({ outcome: 'created' });
    expect(db.rows('contacts')).toHaveLength(1);
    expect(contact()).toMatchObject({ name: 'Nima Real', email: 'nima@example.com', phone: '09120000000', metadata: { anonymous: false } });
    expect(contact().metadata).toMatchObject({ [KEY]: '7', unverified_email: 'nima@example.com', unverified_phone: '09120000000' });
  });

  it('an e-mail the store has confirmed is no claim', async () => {
    await signIn({ email_verified: true });
    expect(contact()).toMatchObject({ email: 'nima@example.com' });
    expect((contact().metadata as Row).unverified_email).toBeUndefined();
  });

  it('a customer known before contacts carried the id is found through their earlier link, and their guest thread comes along', async () => {
    filedBefore('known', { email: 'nima@example.com', metadata: { visitor_id: 'old-visitor' } });
    linkedBefore('old-visitor', '7');
    db.rows('conversations').push({ id: 'guest-thread', workspace_id: WS, contact_id: contact().id, visitor_session_id: 'guest-session', status: 'open', metadata: {} });
    await signIn();
    expect(contactOf(VISITOR)).toMatchObject({ id: 'known', email: 'nima@example.com', metadata: { [KEY]: '7' } });
    expect(db.rows('conversations')[0].contact_id).toBe('known');
    // An address the contact had already is not marked as a claim now.
    expect((byId('known').metadata as Row).unverified_email).toBeUndefined();
  });

  /**
   * The customer's contact is `known`, made on 'old-visitor'. On a second
   * browser they wrote as a guest first; the sign-in there moved the browser
   * to `known` and left the guest's contact behind, still naming it.
   */
  function knownWithSecondBrowser(): void {
    filedBefore('known', { email: 'nima@example.com', metadata: { visitor_id: 'old-visitor' } });
    filedBefore('left-behind', { name: null, metadata: { visitor_id: 'second-browser', anonymous: true } });
    for (const v of ['old-visitor', 'second-browser']) {
      db.rows('visitor_sessions').push({ id: `${v}-session`, workspace_id: WS, visitor_id: v, contact_id: 'known', last_seen_at: '2026-01-01T00:00:00Z' });
    }
    linkedBefore('old-visitor', '7', '2026-01-01T00:00:00Z');
    linkedBefore('second-browser', '7', '2026-02-01T00:00:00Z');
  }

  it('through an earlier link it is the contact that browser was moved to, not the guest one left behind there', async () => {
    knownWithSecondBrowser();
    await signIn();
    expect(contactOf(VISITOR).id).toBe('known');
  });

  it('a browser the customer signed in on before keeps the contact it has', async () => {
    knownWithSecondBrowser();
    await verifyAndBindCustomerContext({} as ServerConfig, WS, null, 'old-visitor', assertion(), { requestOrigin: ORIGIN });
    expect(contactOf('old-visitor')).toMatchObject({ id: 'known', email: 'nima@example.com', metadata: { [KEY]: '7' } });
    expect(byId('left-behind')).toMatchObject({ name: null, metadata: { anonymous: true } });
  });

  it('an e-mail that was only noted is the contact\'s own once the store confirms it', async () => {
    filedBefore('typist', { email: 'nima@example.com', metadata: { visitor_id: 'typist', unverified_email: 'nima@example.com' } });
    await signIn();
    expect(contact()).toMatchObject({ email: null, metadata: { unverified_email: 'nima@example.com' } });
    await signIn({ email_verified: true });
    expect(contact()).toMatchObject({ email: 'nima@example.com', metadata: { unverified_email: null } });
    expect(byId('typist')).toMatchObject({ email: null, metadata: { unverified_email: 'nima@example.com' } });
  });

  it.each([
    ['another customer uses that browser now', { metadata: { visitor_id: 'old-visitor' } }, () => linkedBefore('old-visitor', '10', '2026-02-01T00:00:00Z')],
    ['the contact carries another customer', { metadata: { visitor_id: 'old-visitor', [KEY]: '10' } }, () => {}],
    ['the contact holds another person\'s address', { email: 'ten@example.com', metadata: { visitor_id: 'old-visitor' } }, () => {}],
  ])('not when %s', async (_why, row, more) => {
    filedBefore('known', row);
    linkedBefore('old-visitor', '7');
    more();
    const before = JSON.stringify(byId('known'));
    await signIn();
    expect(contactOf(VISITOR).id).not.toBe('known');
    expect(contactOf(VISITOR)).toMatchObject({ name: 'Nima Real', metadata: { [KEY]: '7' } });
    expect(JSON.stringify(byId('known'))).toBe(before);
  });

  it.each([
    ['names another customer\'s visitor', { metadata: { visitor_id: 'ten-visitor' } }, '10'],
    ['holds another person\'s address', { email: 'ten@example.com', metadata: { visitor_id: VISITOR } }, undefined],
  ])('a visitor joined before to a contact that %s gets their own, and that one keeps its conversations', async (_what, row, owner) => {
    linkedBefore('ten-visitor', '10');
    linkedBefore(VISITOR, '7');
    db.tables.contacts = [];
    filedBefore('of-ten', row);
    db.rows('visitor_sessions')[0].contact_id = 'of-ten';
    db.rows('conversations').push({ id: 'thread-of-ten', workspace_id: WS, contact_id: 'of-ten', visitor_session_id: null, status: 'open', metadata: {} });
    await signIn();
    const own = contactOf(VISITOR);
    expect(own.id).not.toBe('of-ten');
    expect(own).toMatchObject({ name: 'Nima Real', metadata: { visitor_id: VISITOR, [KEY]: '7' } });
    expect(db.rows('conversations')[0].contact_id).toBe('of-ten');
    expect((byId('of-ten').metadata as Row)[KEY]).toBe(owner);
    expect((byId('of-ten').metadata as Row).visitor_id).not.toBe(VISITOR);
  });

  it('refuses an assertion that names no customer', async () => {
    for (const id of [undefined, null, '', '0', 0]) {
      await expect(signIn({ external_customer_id: id })).rejects.toMatchObject({ code: 'identity_expired' });
    }
    expect(db.rows('commerce_customer_links')).toEqual([]);
  });

  it('a link made before that is repaired on the next page, and the page after it writes nothing', async () => {
    db.rows('commerce_customer_links').push({
      id: 'link', workspace_id: WS, connection_id: 'conn', visitor_id: VISITOR, external_customer_id: '7', customer_group_id: null,
      session_ref: provider === 'opencart' ? 'ref' : null, private_cutoff_at: null, expires_at: new Date(Date.now() + 23 * 3_600_000).toISOString(),
    });
    await expect(signIn()).resolves.toMatchObject({ outcome: 'unchanged' });
    expect(contact()).toMatchObject({ name: 'Nima Real', email: 'nima@example.com' });
    const before = JSON.stringify([db.rows('contacts'), db.rows('identity_merges')]);
    await signIn();
    expect(JSON.stringify([db.rows('contacts'), db.rows('identity_merges')])).toBe(before);
  });

  it('a store that shares no profile leaves the contact as it is', async () => {
    await expect(signIn({ name: undefined, email: undefined, phone: undefined })).resolves.toMatchObject({ outcome: 'created' });
    expect(contact()).toMatchObject({ name: null, email: null, metadata: { anonymous: true } });
  });
});

describe('another account on the same browser', () => {
  const connect = (provider: string) => db.rows('commerce_connections').push({ id: 'conn', workspace_id: WS, installation_id: 'inst', provider_type: provider, external_store_id: '0', approved_origin: ORIGIN, revoked_at: null });
  const other = { external_customer_id: '8', name: 'Other', email: 'other@example.com', phone: undefined };

  it.each([['with', true], ['without', false]])('WooCommerce: is linked and gets its own contact, and the first one keeps theirs (%s the customer id on it)', async (_how, marked) => {
    connect('woocommerce');
    await signIn();
    const first = contact();
    if (!marked) delete (first.metadata as Row)[KEY];
    db.rows('conversations').push({ id: 'first-thread', workspace_id: WS, contact_id: first.id, visitor_session_id: 'guest-session', status: 'open', metadata: {} });
    await expect(signIn(other)).resolves.toMatchObject({ outcome: 'switched' });
    expect(contactOf(VISITOR)).toMatchObject({ name: 'Other', email: 'other@example.com', metadata: { visitor_id: VISITOR, [KEY]: '8' } });
    expect(first).toMatchObject({ name: 'Nima Real', email: 'nima@example.com', metadata: { visitor_id: null, [KEY]: '7' } });
    expect(db.rows('conversations')[0].contact_id).toBe(first.id);

    const settled = JSON.stringify([db.rows('contacts'), db.rows('identity_merges')]);
    await expect(signIn(other)).resolves.toMatchObject({ outcome: 'unchanged' });
    expect(JSON.stringify([db.rows('contacts'), db.rows('identity_merges')])).toBe(settled);

    // The first customer, back on it, is on their own contact again.
    await signIn();
    expect(contactOf(VISITOR).id).toBe(first.id);
    expect(db.rows('contacts')).toHaveLength(2);
  });

  it('OpenCart: a contact of another customer needs a fresh visitor', async () => {
    connect('opencart');
    (contact().metadata as Row)[KEY] = '8';
    const before = JSON.stringify([db.rows('contacts'), db.rows('visitor_sessions')]);
    await expect(signIn()).rejects.toMatchObject({ code: 'identity_expired' });
    expect(JSON.stringify([db.rows('contacts'), db.rows('visitor_sessions')])).toBe(before);
    expect(db.rows('commerce_customer_links')).toEqual([]);
  });
});
