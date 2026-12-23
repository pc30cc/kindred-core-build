// @vitest-environment node
/**
 * The writers that merge a key or two into a contact's metadata (the pre-chat
 * form's stamp and the visitor's consent, services/widget/prechatEffective.ts;
 * the avatar check, services/channels/telegram/avatarSync.ts) keep every key
 * they did not write: the column is written only from a row that was read, so
 * a failed read writes nothing. Both are best-effort and never throw.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const WS = '77777777-7777-4777-8777-777777777772';
const CONTACT = '99999999-9999-4999-8999-999999999999';
const STORED = { visitor_id: 'visitor-1', whmcs_user_id: '7', city: 'Ankara', channel_identity: 'telegram:1:2' };

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, readFails: false }));

/** The fake client; while `readFails`, reads of contacts answer an error (writes still work). */
function client() {
  const real = fakeServiceClient(state.db);
  return {
    ...real,
    from: (table: string) => {
      const builder = real.from(table) as Record<string, unknown> & { select: (...a: unknown[]) => unknown };
      if (table !== 'contacts' || !state.readFails) return builder;
      const refused = { data: null, error: { code: '57014', message: 'canceling statement due to statement timeout' } };
      const read: Record<string, unknown> = { eq: () => read, maybeSingle: async () => refused };
      return { ...builder, select: () => read };
    },
  };
}
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client() }));

const { recordPrechatSubmitted, recordPrivacyConsent } = await import('../../../server/services/widget/prechatEffective.js');
const { markAvatarChecked } = await import('../../../server/services/channels/telegram/avatarSync.js');

const writers: Array<[string, string, () => Promise<void>]> = [
  ['the consent', 'privacy_consent', () => recordPrivacyConsent(client() as never, WS, CONTACT, 'offline_form', 'https://shop.example/privacy')],
  ['the pre-chat stamp', 'prechat_submitted_at', () => recordPrechatSubmitted(client() as never, WS, CONTACT, { policyUrl: null })],
  ['the avatar check', 'avatar_synced_at', () => markAvatarChecked({} as never, CONTACT)],
];
const metadata = () => (state.db.tables.contacts![0] as { metadata: Row | null }).metadata;

beforeEach(() => {
  state.readFails = false;
  state.db = createFakeServiceDb();
  state.db.tables.contacts = [{ id: CONTACT, workspace_id: WS, metadata: { ...STORED } }];
});

describe.each(writers)('%s', (_name, key, write) => {
  it('is added to what the contact has', async () => {
    await write();
    expect(metadata()).toMatchObject(STORED);
    expect(metadata()).toHaveProperty(key);
  });

  it('is the first key of a contact without metadata', async () => {
    state.db.tables.contacts![0].metadata = null;
    await write();
    expect(metadata()).toHaveProperty(key);
  });

  it('a failed read leaves the contact as it is', async () => {
    state.readFails = true;
    await write();
    expect(metadata()).toEqual(STORED);
  });
});
