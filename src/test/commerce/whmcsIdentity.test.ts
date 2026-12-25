/**
 * Binding a signed-in WHMCS user to a widget visitor (server side).
 *
 * Scenario 6 (forged / expired / replayed assertions), scenario 5 (account
 * switch changes the subject), scenario 7 (no cross-workspace / cross-
 * installation mixing) and the cost rule "no repeated contact/link writes
 * per page load" — the latter asserted on the NUMBER of database requests.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest';
import { createFakeDb, type FakeDb } from './support/fakeSupabase';

const WS = '6ee40d07-32a3-4594-8a5f-d439f81afa5b';
const OTHER_WS = '11111111-1111-1111-1111-111111111111';
const INSTALL = '9418e6df-2080-466c-a7e5-66eb563830a8';
const WOO_INSTALL = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const SECRET = 'whmcs-installation-secret-for-tests';
const VISITOR_A = 'aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa';
const VISITOR_B = 'bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb';
const VISITOR_C = 'cccccccc-cccc-cccc-cccc-cccccccccccc';
const GRANT_1 = '0123456789abcdef0123456789abcdef';
const GRANT_2 = 'fedcba9876543210fedcba9876543210';

let db: FakeDb;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
// The real read is one SELECT on plugin_secrets (+ in-process decryption); counted as such.
vi.mock('../../../server/services/commerce/credentials.js', () => ({
  readInstallationSecret: async (_c: unknown, installationId: string) => {
    db.ops.push({ table: 'plugin_secrets', verb: 'select' });
    return installationId === INSTALL ? SECRET : 'woo-secret';
  },
}));
vi.mock('../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: vi.fn(async () => {}) }));

const { verifyAndBindWhmcsIdentity, resolveWhmcsBinding, signWhmcsAssertion } = await import('../../../server/services/commerce/whmcs/identity.js');
const CONFIG = {} as Parameters<typeof verifyAndBindWhmcsIdentity>[0];

let jti = 0;
function assertion(over: Record<string, unknown> = {}, secret = SECRET): string {
  const now = Math.floor(Date.now() / 1000);
  jti += 1;
  const payload = {
    v: 1, typ: 'whmcs.identity', iss: INSTALL, wid: WS, aud: 'webyar-widget', iat: now, exp: now + 300,
    jti: `${String(jti).padStart(4, '0')}aabbccddeeff00112233`, gid: GRANT_1, uid: '1', cid: '10', sub: 'aaaaaaaaaaaaaaaaaaaaaaaa',
    name: 'Alice Example', email: 'alice@example.com', ...over,
  };
  const signed = `whmcs1.${Buffer.from(JSON.stringify(payload)).toString('base64url')}`;
  return `${signed}.${signWhmcsAssertion(secret, signed)}`;
}

beforeEach(() => {
  db = createFakeDb({
    commerce_connections: [
      { id: 'conn-whmcs', workspace_id: WS, installation_id: INSTALL, provider_type: 'whmcs', revoked_at: null },
      { id: 'conn-woo', workspace_id: WS, installation_id: WOO_INSTALL, provider_type: 'woocommerce', revoked_at: null },
    ],
    conversations: [{ id: 'conv-a', workspace_id: WS, visitor_session_id: null, metadata: { visitor_id: VISITOR_A } }],
  });
});

describe('first bind and page reloads', () => {
  it('first bind writes the link, a nonce and the contact once', async () => {
    const out = await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    expect(out).toMatchObject({ linked: true, changed: true, connectionId: 'conn-whmcs' });
    expect(db.tables.commerce_customer_links).toHaveLength(1);
    expect(db.tables.commerce_customer_links[0]).toMatchObject({ grant_ref: GRANT_1, external_user_id: '1', external_customer_id: '10', visitor_id: VISITOR_A });
    expect(db.count('insert', 'commerce_nonce_cache')).toBe(1);
    expect(db.tables.contacts).toEqual([expect.objectContaining({ email: 'alice@example.com', name: 'Alice Example', metadata: expect.objectContaining({ visitor_id: VISITOR_A }) })]);
  });

  it('every later page load with the same grant costs reads only — zero database writes', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    db.reset();
    for (let i = 0; i < 5; i++) {
      const out = await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
      expect(out.changed).toBe(false);
    }
    expect(db.count('insert') + db.count('update') + db.count('upsert') + db.count('delete')).toBe(0);
    expect(db.count('update', 'contacts')).toBe(0);
  });
});

describe('forged, expired, replayed', () => {
  it('rejects a wrong signature, another workspace, and a WooCommerce installation id', async () => {
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({}, 'not-the-secret'))).rejects.toMatchObject({ code: 'identity_expired' });
    await expect(verifyAndBindWhmcsIdentity(CONFIG, OTHER_WS, VISITOR_A, assertion())).rejects.toMatchObject({ code: 'identity_expired' });
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ iss: WOO_INSTALL }))).rejects.toMatchObject({ code: 'commerce_not_connected' });
    expect(db.tables.commerce_customer_links ?? []).toEqual([]);
  });

  it('rejects an expired or over-long assertion before touching the database', async () => {
    const now = Math.floor(Date.now() / 1000);
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ iat: now - 2000, exp: now - 1700 }))).rejects.toMatchObject({ code: 'identity_expired' });
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ exp: now + 7200 }))).rejects.toMatchObject({ code: 'identity_expired' });
    expect(db.ops).toEqual([]);
  });

  it('a lifted assertion replayed by another visitor is refused', async () => {
    const token = assertion();
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, token);
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_B, token)).rejects.toMatchObject({ code: 'identity_expired' });
    const links = db.tables.commerce_customer_links;
    expect(links.filter((l) => l.visitor_id === VISITOR_B)).toEqual([]);
  });

  it('a revoked connection binds nothing', async () => {
    db.tables.commerce_connections[0].revoked_at = '2026-09-01T00:00:00Z';
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion())).rejects.toMatchObject({ code: 'commerce_not_connected' });
  });
});

describe('subject changes', () => {
  it('switching client account moves subject_since and keeps one row per visitor', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    const firstSince = db.tables.commerce_customer_links[0].subject_since;
    await new Promise((r) => setTimeout(r, 5));
    const out = await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ gid: GRANT_2, cid: '30' }));
    expect(out.changed).toBe(true);
    expect(db.tables.commerce_customer_links).toHaveLength(1);
    const link = db.tables.commerce_customer_links[0];
    expect(link).toMatchObject({ grant_ref: GRANT_2, external_customer_id: '30' });
    expect(String(link.subject_since) > String(firstSince)).toBe(true);
  });

  it('a new grant for the same subject (next login) keeps subject_since', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    const since = db.tables.commerce_customer_links[0].subject_since;
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ gid: GRANT_2 }));
    expect(db.tables.commerce_customer_links[0].subject_since).toBe(since);
  });

  it('a second user on the same visitor is never merged into the first user’s contact', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ gid: GRANT_2, uid: '2', cid: '30', email: 'bob@example.com', name: 'Bob' }))).rejects.toMatchObject({ code: 'identity_expired' });
    expect(db.tables.contacts[0].email).toBe('alice@example.com');
  });

  it('one grant, one visitor: binding it elsewhere ends the old visitor’s binding', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_B, assertion());
    const byVisitor = Object.fromEntries(db.tables.commerce_customer_links.map((l) => [l.visitor_id, l]));
    expect(byVisitor[VISITOR_A].revoked_at).not.toBeNull();
    expect(byVisitor[VISITOR_B].revoked_at).toBeNull();
  });
});

describe('reading the binding for a turn', () => {
  it('resolves bound → grant, and revoked → nothing usable', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    const bound = await resolveWhmcsBinding(CONFIG, { workspaceId: WS, connectionId: 'conn-whmcs', conversationId: 'conv-a' });
    expect(bound).toMatchObject({ state: 'bound', grant: { grantId: GRANT_1, userId: '1', clientId: '10' } });

    db.tables.commerce_customer_links[0].revoked_at = new Date().toISOString();
    const revoked = await resolveWhmcsBinding(CONFIG, { workspaceId: WS, connectionId: 'conn-whmcs', conversationId: 'conv-a' });
    expect(revoked.state).toBe('revoked');
  });

  it('never resolves across workspaces', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    expect((await resolveWhmcsBinding(CONFIG, { workspaceId: OTHER_WS, connectionId: 'conn-whmcs', conversationId: 'conv-a' })).state).toBe('none');
  });
});

describe('conversation visitor ownership regression', () => {
  const input = { workspaceId: WS, connectionId: 'conn-whmcs', conversationId: 'conv-a' };
  beforeEach(async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    db.reset();
  });

  it('resolves an intro conversation without a session in two reads and zero writes', async () => {
    expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('bound');
    expect(db.ops).toEqual([
      { table: 'conversations', verb: 'select' },
      { table: 'commerce_customer_links', verb: 'select' },
    ]);
  });

  it('resolves a legacy session through its visitor_id, not its primary key', async () => {
    db.tables.conversations[0].metadata = {};
    db.tables.conversations[0].visitor_session_id = 'session-a';
    db.tables.visitor_sessions = [{ id: 'session-a', workspace_id: WS, visitor_id: VISITOR_A }];
    expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('bound');
    expect(db.ops).toEqual([
      { table: 'conversations', verb: 'select' },
      { table: 'visitor_sessions', verb: 'select' },
      { table: 'commerce_customer_links', verb: 'select' },
    ]);
  });

  it('prefers the canonical conversation visitor over a stale session', async () => {
    db.tables.conversations[0].visitor_session_id = 'session-b';
    db.tables.visitor_sessions = [{ id: 'session-b', workspace_id: WS, visitor_id: VISITOR_B }];
    expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('bound');
    expect(db.count('select', 'visitor_sessions')).toBe(0);
  });

  it('never treats a missing session row as a visitor id', async () => {
    db.tables.conversations[0].metadata = null;
    db.tables.conversations[0].visitor_session_id = VISITOR_A;
    expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('none');
    expect(db.count('select', 'commerce_customer_links')).toBe(0);
  });

  it('does not fall back to another account when the canonical visitor has no binding', async () => {
    db.tables.conversations[0].metadata = { visitor_id: VISITOR_B };
    db.tables.conversations[0].visitor_session_id = 'session-a';
    db.tables.visitor_sessions = [{ id: 'session-a', workspace_id: WS, visitor_id: VISITOR_A }];
    expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('none');
    expect(db.count('select', 'visitor_sessions')).toBe(0);
  });

  it.each([null, {}, { visitor_id: '' }, { visitor_id: 42 }, { visitor_id: [VISITOR_A] }])(
    'fails closed with missing or malformed metadata %j', async (metadata) => {
      db.tables.conversations[0].metadata = metadata;
      expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('none');
      expect(db.count('select', 'commerce_customer_links')).toBe(0);
    },
  );

  it('cannot resolve a session belonging to another workspace', async () => {
    db.tables.conversations[0].metadata = {};
    db.tables.conversations[0].visitor_session_id = 'session-a';
    db.tables.visitor_sessions = [{ id: 'session-a', workspace_id: OTHER_WS, visitor_id: VISITOR_A }];
    expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('none');
  });

  it('cannot use a link from another workspace or connection', async () => {
    expect((await resolveWhmcsBinding(CONFIG, { ...input, connectionId: 'conn-woo' })).state).toBe('none');
    db.tables.commerce_customer_links[0].workspace_id = OTHER_WS;
    expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('none');
  });

  it('does not resolve an expired binding', async () => {
    db.tables.commerce_customer_links[0].expires_at = new Date(Date.now() - 1000).toISOString();
    expect((await resolveWhmcsBinding(CONFIG, input)).state).toBe('revoked');
  });

  it('does no database work without a conversation', async () => {
    expect((await resolveWhmcsBinding(CONFIG, { ...input, conversationId: null })).state).toBe('none');
    expect(db.ops).toEqual([]);
  });
});


describe('persistent contact lifecycle', () => {
  function guest() {
    db.tables.contacts = [{ id: 'guest', workspace_id: WS, name: null, email: null,
      visitor_code: 'ABCD', phone: '+12345', notes: 'Keep this', metadata: { visitor_id: VISITOR_A, anonymous: true, city: 'Tehran' } }];
    db.tables.visitor_sessions = [{ id: 'session-a', workspace_id: WS, visitor_id: VISITOR_A, contact_id: 'guest', identity_state: 'anonymous' }];
    db.tables.conversations[0].contact_id = 'guest';
  }

  it('promotes the existing guest contact immediately and preserves its code, details and history', async () => {
    guest();
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    expect(db.tables.contacts).toHaveLength(1);
    expect(db.tables.contacts[0]).toMatchObject({ id: 'guest', name: 'Alice Example', email: 'alice@example.com',
      visitor_code: 'ABCD', phone: '+12345', notes: 'Keep this', metadata: { anonymous: false, city: 'Tehran', whmcs_user_id: '1' } });
    expect(db.tables.visitor_sessions[0]).toMatchObject({ contact_id: 'guest', identity_state: 'identified' });
    expect(db.tables.conversations[0].contact_id).toBe('guest');
  });

  it('applies signed profile changes with the same grant', async () => {
    guest();
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ name: 'Alice Updated', email: 'new@example.com' }));
    expect(db.tables.contacts[0]).toMatchObject({ id: 'guest', name: 'Alice Updated', email: 'new@example.com' });
    expect(db.tables.contacts).toHaveLength(1);
  });

  it('revokes private access on logout without clearing the contact or guest history', async () => {
    guest();
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    const saved = structuredClone(db.tables.contacts);
    const { markWhmcsLinkRevoked } = await import('../../../server/services/commerce/whmcs/identity.js');
    await markWhmcsLinkRevoked(CONFIG, db.tables.commerce_customer_links[0].id as string, 'conn-whmcs');
    expect((await resolveWhmcsBinding(CONFIG, { workspaceId: WS, connectionId: 'conn-whmcs', conversationId: 'conv-a' })).state).toBe('revoked');
    expect(db.tables.contacts).toEqual(saved);
    expect(db.tables.conversations[0].contact_id).toBe('guest');
  });

  it('retains stored details when contact sharing is disabled', async () => {
    guest();
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    const saved = structuredClone(db.tables.contacts);
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ name: undefined, email: undefined }));
    expect(db.tables.contacts).toEqual(saved);
  });

  it('a confirmed address adopts the existing email contact and moves only this visitor history', async () => {
    guest();
    db.tables.contacts.push({ id: 'known', workspace_id: WS, name: 'Old name', email: 'alice@example.com', metadata: {} });
    db.tables.conversations.push({ id: 'other-conv', workspace_id: WS, contact_id: 'guest', visitor_session_id: 'session-a', metadata: { visitor_id: VISITOR_B } });
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ email_verified: true }));
    expect(db.tables.visitor_sessions[0].contact_id).toBe('known');
    expect(db.tables.conversations[0].contact_id).toBe('known');
    expect(db.tables.conversations[1].contact_id).toBe('guest');
    expect(db.tables.contacts.find(c => c.id === 'known')?.name).toBe('Alice Example');
  });

  it('does not overwrite a contact already verified for another user', async () => {
    guest();
    (db.tables.contacts[0].metadata as Record<string, unknown>).whmcs_user_id = '9';
    (db.tables.contacts[0].metadata as Record<string, unknown>).whmcs_installation_id = INSTALL;
    const saved = structuredClone(db.tables.contacts);
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion())).rejects.toMatchObject({ code: 'identity_expired' });
    expect(db.tables.contacts).toEqual(saved);
  });

  it('retries a failed contact update even after the grant was already bound', async () => {
    guest();
    const from = db.client.from;
    let failOnce = true;
    vi.spyOn(db.client, 'from').mockImplementation(table => {
      const builder = from(table);
      if (table === 'contacts' && failOnce) {
        const update = builder.update.bind(builder);
        builder.update = patch => {
          if (failOnce) { failOnce = false; throw new Error('temporary database outage'); }
          return update(patch);
        };
      }
      return builder;
    });
    const token = assertion();
    await expect(verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, token)).rejects.toThrow('temporary database outage');
    expect(db.tables.commerce_customer_links).toHaveLength(1);
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, token);
    expect(db.tables.contacts[0]).toMatchObject({ name: 'Alice Example', email: 'alice@example.com' });
  });
});

/**
 * A WHMCS login proves the user id. The address in the profile proves
 * something only once WHMCS says its user has confirmed it (`email_verified`);
 * until then it is handled like an address typed in the chat.
 */
describe('an address WHMCS has not confirmed', () => {
  const claimOf = (id: string) => (db.tables.contacts.find((c) => c.id === id)?.metadata as Record<string, unknown>).unverified_email;
  const contactOfVisitor = (visitor: string) => db.tables.visitor_sessions.find((s) => s.visitor_id === visitor)?.contact_id;
  function known(over: Record<string, unknown> = {}) {
    db.tables.contacts = [{ id: 'known', workspace_id: WS, name: 'Known Person', email: 'alice@example.com', phone: '+15550001111', metadata: {}, ...over }];
    db.tables.visitor_sessions = [{ id: 'session-a', workspace_id: WS, visitor_id: VISITOR_A, contact_id: null, identity_state: 'anonymous' }];
    db.tables.conversations.push({ id: 'known-conv', workspace_id: WS, contact_id: 'known', visitor_session_id: null, metadata: { visitor_id: 'someone-else' } });
  }

  it.each([[{}], [{ email_verified: false }], [{ email_verified: 'true' }]])('never selects the contact that holds it (%j)', async (flag) => {
    known();
    const before = structuredClone(db.tables.contacts[0]);
    expect((await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion(flag))).linked).toBe(true);
    expect(db.tables.contacts[0]).toEqual(before);
    expect(db.tables.contacts).toHaveLength(2);
    const own = db.tables.contacts[1];
    expect(own).toMatchObject({ name: 'Alice Example', email: null, metadata: { whmcs_user_id: '1', unverified_email: 'alice@example.com' } });
    expect(contactOfVisitor(VISITOR_A)).toBe(own.id);
    expect(db.tables.conversations.find((c) => c.id === 'conv-a')?.contact_id).toBe(own.id);
  });

  it('is written to the visitor’s own contact, marked as a claim, when nobody holds it', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    expect(db.tables.contacts).toEqual([expect.objectContaining({ email: 'alice@example.com', metadata: expect.objectContaining({ unverified_email: 'alice@example.com' }) })]);
  });

  it('costs no write on the next pages', async () => {
    known();
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    db.reset();
    for (let i = 0; i < 3; i++) expect((await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion())).changed).toBe(false);
    expect(db.count('insert') + db.count('update') + db.count('upsert') + db.count('delete')).toBe(0);
  });

  it('the same WHMCS user is found by user id on another device', async () => {
    known();
    db.tables.visitor_sessions.push({ id: 'session-b', workspace_id: WS, visitor_id: VISITOR_B, contact_id: null, identity_state: 'anonymous' });
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_B, assertion({ gid: GRANT_2 }));
    expect(db.tables.contacts).toHaveLength(2);
    expect(contactOfVisitor(VISITOR_B)).toBe(contactOfVisitor(VISITOR_A));
  });

  it.each([
    ['is found through the user’s earlier link', '1', {}, true],
    ['is not when another user’s link is on that browser', '2', {}, false],
    ['is not when it carries another user', '1', { whmcs_user_id: '2', whmcs_installation_id: INSTALL }, false],
  ])('a contact that does not carry the user id %s', async (_how, linkedUser, metadata, found) => {
    known({ metadata: { visitor_id: VISITOR_B, ...metadata } });
    db.tables.commerce_customer_links = [{
      id: 'earlier', workspace_id: WS, connection_id: 'conn-whmcs', visitor_id: VISITOR_B, external_customer_id: '10', external_user_id: linkedUser,
      grant_ref: GRANT_2, revoked_at: new Date().toISOString(), verified_at: '2026-01-01T00:00:00Z', expires_at: '2026-01-01T00:00:00Z',
    }];
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    expect(contactOfVisitor(VISITOR_A) === 'known').toBe(found);
    const row = db.tables.contacts.find((c) => c.id === contactOfVisitor(VISITOR_A));
    expect(row).toMatchObject({ metadata: { whmcs_user_id: '1', whmcs_installation_id: INSTALL } });
  });

  it('a contact that lost the user id stays the user’s on the browsers it is linked to, whatever a guest left behind there', async () => {
    known({ metadata: { visitor_id: VISITOR_A } });
    db.tables.contacts.push({ id: 'left-behind', workspace_id: WS, name: null, email: null, metadata: { visitor_id: VISITOR_B, anonymous: true } });
    db.tables.visitor_sessions = [VISITOR_A, VISITOR_B, VISITOR_C].map((visitor) => ({
      id: `session-${visitor}`, workspace_id: WS, visitor_id: visitor, contact_id: visitor === VISITOR_C ? null : 'known', identity_state: 'identified',
    }));
    db.tables.commerce_customer_links = [VISITOR_A, VISITOR_B].map((visitor, i) => ({
      id: `earlier-${i}`, workspace_id: WS, connection_id: 'conn-whmcs', visitor_id: visitor, external_customer_id: '10', external_user_id: '1',
      grant_ref: `${i}`.repeat(32), revoked_at: null, verified_at: `2026-01-0${i + 1}T00:00:00Z`, expires_at: '2026-01-03T00:00:00Z',
    }));
    const lost = structuredClone(db.tables.contacts);
    for (const visitor of [VISITOR_A, VISITOR_C]) {
      db.tables.contacts = structuredClone(lost);
      await verifyAndBindWhmcsIdentity(CONFIG, WS, visitor, assertion({ gid: visitor === VISITOR_A ? GRANT_1 : GRANT_2 }));
      expect(contactOfVisitor(visitor)).toBe('known');
      expect(db.tables.contacts[0]).toMatchObject({ id: 'known', metadata: { whmcs_user_id: '1' } });
    }
  });

  it('a user id counts only with its own installation', async () => {
    known({ metadata: { whmcs_user_id: '1', whmcs_installation_id: WOO_INSTALL } });
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    expect(contactOfVisitor(VISITOR_A)).not.toBe('known');
  });

  it('does not replace an address the visitor’s contact has proven', async () => {
    known();
    db.tables.visitor_sessions[0].contact_id = 'known';
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ email: 'other@example.com' }));
    expect(db.tables.contacts).toHaveLength(1);
    expect(db.tables.contacts[0]).toMatchObject({ id: 'known', email: 'alice@example.com', metadata: { other_email: 'other@example.com', whmcs_user_id: '1' } });
    expect(claimOf('known')).toBeUndefined();
  });

  it('keeps an address the visitor’s own contact has proven as proven', async () => {
    known();
    db.tables.visitor_sessions[0].contact_id = 'known';
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    expect(db.tables.contacts[0]).toMatchObject({ id: 'known', email: 'alice@example.com' });
    expect(claimOf('known')).toBeUndefined();
  });

  it('becomes proven once WHMCS confirms it', async () => {
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    const { id } = db.tables.contacts[0];
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ email_verified: true }));
    expect(db.tables.contacts).toHaveLength(1);
    expect(db.tables.contacts[0]).toMatchObject({ id, email: 'alice@example.com' });
    expect(claimOf(id as string) ?? null).toBeNull();
  });

  it('gives way to the user who confirmed the address', async () => {
    db.tables.visitor_sessions = [
      { id: 'session-a', workspace_id: WS, visitor_id: VISITOR_A, contact_id: null, identity_state: 'anonymous' },
      { id: 'session-b', workspace_id: WS, visitor_id: VISITOR_B, contact_id: null, identity_state: 'anonymous' },
    ];
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ uid: '7', cid: '70', name: 'Somebody Else' }));
    const claiming = contactOfVisitor(VISITOR_A);
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_B, assertion({ gid: GRANT_2, email_verified: true }));
    expect(contactOfVisitor(VISITOR_B)).not.toBe(claiming);
    expect(db.tables.contacts.find((c) => c.id === claiming)).toMatchObject({ name: 'Somebody Else', email: null });
    expect(db.tables.contacts.find((c) => c.id === contactOfVisitor(VISITOR_B))).toMatchObject({ name: 'Alice Example', email: 'alice@example.com', metadata: { whmcs_user_id: '1' } });
  });

  it('a confirmed address another WHMCS user’s contact holds stays there, and its user is still recognised', async () => {
    known({ metadata: { whmcs_user_id: '99', whmcs_installation_id: INSTALL } });
    const before = structuredClone(db.tables.contacts[0]);
    expect((await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ email_verified: true }))).linked).toBe(true);
    expect(db.tables.contacts[0]).toEqual(before);
    const own = db.tables.contacts.find((c) => c.id === contactOfVisitor(VISITOR_A));
    expect(own).toMatchObject({ name: 'Alice Example', email: null, metadata: { whmcs_user_id: '1', unverified_email: 'alice@example.com' } });
    expect((await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion({ email_verified: true }))).changed).toBe(false);
  });

  it('a concurrent insert that took the address leaves it as a claim', async () => {
    known();
    db.tables.contacts = [];
    const from = db.client.from;
    let raced = false;
    vi.spyOn(db.client, 'from').mockImplementation((table) => {
      const builder = from(table);
      if (table === 'contacts' && !raced) {
        const insert = builder.insert.bind(builder);
        builder.insert = (rows) => {
          raced = true;
          db.tables.contacts.push({ id: 'racer', workspace_id: WS, name: 'Racer', email: 'alice@example.com', metadata: {} });
          insert(rows);
          builder.single = async () => ({ data: null, error: { code: '23505', message: 'duplicate key value violates unique constraint "contacts_workspace_email_unique_not_blank"' } });
          return builder;
        };
      }
      return builder;
    });
    await verifyAndBindWhmcsIdentity(CONFIG, WS, VISITOR_A, assertion());
    expect(contactOfVisitor(VISITOR_A)).not.toBe('racer');
    expect(db.tables.contacts.find((c) => c.id === 'racer')).toMatchObject({ name: 'Racer' });
    expect(db.tables.contacts.find((c) => c.id === contactOfVisitor(VISITOR_A))).toMatchObject({ email: null, metadata: { unverified_email: 'alice@example.com' } });
  });
});
