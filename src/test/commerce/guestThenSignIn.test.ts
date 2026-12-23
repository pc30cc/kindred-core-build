/**
 * A shopper who writes as a guest and signs in to the shop afterwards: the
 * store signed who they are, so the contact their conversation is filed under
 * takes the name, e-mail and phone, whatever kind of store it is. Runs the
 * real identity bridge and the real contact merge over an in-memory database.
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

it('another WooCommerce account on the same browser is linked, and the first one\'s contact stays theirs', async () => {
  db.rows('commerce_connections').push({ id: 'conn', workspace_id: WS, installation_id: 'inst', provider_type: 'woocommerce', external_store_id: null, approved_origin: ORIGIN, revoked_at: null });
  await signIn();
  const other = { external_customer_id: '8', name: 'Other', email: 'other@example.com', phone: undefined };
  await expect(signIn(other)).resolves.toMatchObject({ outcome: 'switched' });
  await expect(signIn(other)).resolves.toMatchObject({ outcome: 'unchanged' });
  expect(contact()).toMatchObject({ name: 'Nima Real', email: 'nima@example.com' });
});
