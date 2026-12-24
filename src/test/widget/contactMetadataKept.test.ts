/**
 * A contact's metadata is one JSON column, written whole. A writer that adds
 * to it reads it first, and when that read fails it writes nothing: what the
 * contact already holds (its claim markers, the store account it belongs to,
 * its location and custom fields) is never replaced by the new keys alone.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createInMemoryWidgetDb, type FakeClient, type Row } from '../security/helpers/inMemoryWidgetDb';

const db = createInMemoryWidgetDb();
let client: FakeClient = db.client;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/geo/index.js', () => ({
  resolveVisitorGeo: async () => ({
    country: null, country_code: null, region: null, city: null,
    latitude: null, longitude: null, timezone: null, source: 'none',
  }),
}));

const { mergeVisitorIdentity } = await import('../../../server/services/widget/identityMerge.js');
const { recordPrechatSubmitted } = await import('../../../server/services/widget/prechatEffective.js');
const { markAvatarChecked } = await import('../../../server/services/channels/telegram/avatarSync.js');

const WS = '22222222-2222-4222-8222-222222222222';
const CONTACT = '55555555-5555-4555-8555-555555555555';
const STORED = {
  visitor_id: 'visitor-1',
  whmcs_installation_id: 'abcdef0123456789',
  whmcs_user_id: '7',
  unverified_phone: '09123456789',
  city: 'Tehran',
  loyalty: { tier: 'gold' },
};

/** The database, but every read of `contacts` for exactly these columns fails. */
function failingRead(columns: string): FakeClient {
  return {
    rpc: db.client.rpc,
    from: (table) => {
      const query = db.client.from(table);
      const { select } = query;
      query.select = (cols) => {
        select(cols);
        if (table === 'contacts' && cols === columns) {
          query.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } });
        }
        return query;
      };
      return query;
    },
  };
}

const contact = () => db.rows('contacts').find((c) => c.id === CONTACT) as Row;

beforeEach(() => {
  db.reset();
  client = db.client;
  const now = new Date().toISOString();
  db.rows('contacts').push({
    id: CONTACT, workspace_id: WS, name: null, email: null, phone: '09123456789', visitor_code: 'ABCD',
    metadata: structuredClone(STORED), updated_at: now,
  });
  db.rows('visitor_sessions').push({ id: 'session-1', workspace_id: WS, visitor_id: 'visitor-1', contact_id: CONTACT, last_seen_at: now });
});

const prechat = () => mergeVisitorIdentity({} as never, client as never, {
  workspaceId: WS, visitorId: 'visitor-1', identity: { name: 'Sara' }, method: 'prechat',
});

describe('a contact keeps its metadata when it could not be read', () => {
  it('pre-chat, a store sign-in, a code: the merge fails and changes nothing', async () => {
    client = failingRead('name, email, phone, metadata, visitor_code');
    await expect(prechat()).rejects.toThrow(/contact_read_failed/);
    expect(contact().metadata).toEqual(STORED);
    expect(contact().name).toBeNull();

    // The next try, with the database back, adds to what is there.
    client = db.client;
    await prechat();
    expect(contact().name).toBe('Sara');
    expect(contact().metadata).toMatchObject(STORED);
  });

  it('the pre-chat marker and consent', async () => {
    client = failingRead('metadata');
    await recordPrechatSubmitted(client as never, WS, CONTACT, { policyUrl: null });
    expect(contact().metadata).toEqual(STORED);

    client = db.client;
    await recordPrechatSubmitted(client as never, WS, CONTACT, { policyUrl: null });
    expect(contact().metadata).toMatchObject({ ...STORED, prechat_submitted_at: expect.any(String), privacy_consent: expect.any(Object) });
  });

  it('a messenger contact whose photo was looked for', async () => {
    client = failingRead('metadata');
    await markAvatarChecked({} as never, CONTACT);
    expect(contact().metadata).toEqual(STORED);

    client = db.client;
    await markAvatarChecked({} as never, CONTACT);
    expect(contact().metadata).toMatchObject({ ...STORED, avatar_synced_at: expect.any(String) });
  });
});
