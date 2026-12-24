/**
 * Disconnecting Search Console. Google takes back everything an account gave
 * our app when one of its tokens is revoked, a mailbox connected under Gmail
 * included, so the key is only revoked there when nothing else uses the
 * account. Our own copy of it goes in every case.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeDb, type FakeDb } from '../commerce/support/fakeSupabase';

let db: FakeDb;
const revoked: string[] = [];

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client }));
vi.mock('../../../server/lib/pluginCrypto.js', () => ({
  decryptPluginSecret: (envelope: { ciphertext: string }) => envelope.ciphertext,
  encryptPluginSecret: (ciphertext: string) => ({ ciphertext }),
  isPluginCryptoConfigured: () => true,
}));
vi.mock('../../../server/services/seo/gsc/oauthConfig.js', () => ({ getGoogleOAuthConfig: () => ({}) }));
vi.mock('../../../server/services/seo/gsc/providers/google.js', () => ({
  buildGoogleAuthUrl: () => '',
  createGoogleAdapter: () => ({ revokeToken: async (token: string) => { revoked.push(token); } }),
}));

const { disconnectGsc } = await import('../../../server/services/seo/gsc/index.js');
const CONFIG = {} as Parameters<typeof disconnectGsc>[0];

const WS = 'ws-1';
const ADDRESS = 'owner@example.com';
const connection = (workspace_id: string, google_account_email: string | null) => ({
  id: `gsc-${workspace_id}`, workspace_id, google_account_email, refresh_token_envelope: { ciphertext: `key-of-${workspace_id}` }, status: 'active',
});
const mailbox = { id: 'mail-1', workspace_id: WS, provider: 'gmail', external_account_id: ADDRESS };

beforeEach(() => {
  revoked.length = 0;
  db = createFakeDb({ seo_gsc_connections: [connection(WS, ADDRESS)], channel_integrations: [] });
});

describe('disconnecting Search Console', () => {
  it('gives the key back to Google when nothing else uses the account', async () => {
    await disconnectGsc(CONFIG, WS);
    expect(revoked).toEqual(['key-of-ws-1']);
    expect(db.tables.seo_gsc_connections).toEqual([]);
  });

  it.each<[string, () => void]>([
    ['the same account is connected as a mailbox', () => { db.tables.channel_integrations = [mailbox]; }],
    ['another workspace reads Search Console with it', () => { db.tables.seo_gsc_connections.push(connection('ws-2', ADDRESS)); }],
    ['which account it is was never learned', () => { db.tables.seo_gsc_connections[0].google_account_email = null; db.tables.channel_integrations = [mailbox]; }],
    ['it cannot be told now', () => { db.failing.add('select channel_integrations'); }],
  ])('only forgets the key when %s', async (_why, given) => {
    given();
    await disconnectGsc(CONFIG, WS);
    expect(revoked).toEqual([]);
    expect(db.tables.seo_gsc_connections.filter((row) => row.workspace_id === WS)).toEqual([]);
  });
});
