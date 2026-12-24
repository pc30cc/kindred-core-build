// @vitest-environment node
/**
 * A messenger contact's name: the person's name, else their username, else the
 * number the channel knows them by. Instagram's messages carry the number only,
 * so the photo's lookup asks for the name as well. The channel corrects what it
 * gave itself; a name the team wrote stays.
 */
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';
import { CORE_SECRET, INTEGRATION_ID, WORKSPACE_ID, coreConfig as config, startCore, type RunningCore } from './coreWorkerHarness.js';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
const events = vi.hoisted(() => [] as Array<{ kind: string }>);
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db), getAnonClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<object>()),
  publishOperatorEvent: async (_config: unknown, event: { kind: string }) => { events.push(event); },
}));

const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { mayTakeMessengerName } = await import('../../../server/services/channels/customerName.js');
const { syncTelegramContactAvatar } = await import('../../../server/services/channels/telegram/avatarSync.js');
const { executeProviderOperation } = await import('../../../worker/channels/providerOperations.js');

const NUMBER = '17841400000000001';
const CONTACT = '33333333-3333-4333-8333-333333333333';
const OPERATION = '44444444-4444-4444-8444-444444444444';
const realFetch = globalThis.fetch;

describe('the name of a messenger contact', () => {
  let core: RunningCore;
  let profile: Record<string, unknown> | null;
  /** What the provider answers instead of a profile; 'away': nothing at all. */
  let failing: { status: number; code?: number } | 'away' | null;
  let asked: string[];

  beforeAll(async () => { core = await startCore(internalChannelsRouter); });
  afterAll(async () => { vi.unstubAllGlobals(); await core.close(); });
  beforeEach(() => {
    asked = [];
    failing = null;
    events.length = 0;
    state.db = createFakeServiceDb();
    state.db.tables.contacts = [{ id: CONTACT, workspace_id: WORKSPACE_ID, name: NUMBER, metadata: { channel_user_id: NUMBER, channel_first_name: NUMBER } }];
    state.db.tables.conversations = [{ id: 'conv-1', workspace_id: WORKSPACE_ID, contact_id: CONTACT, status: 'open', updated_at: new Date().toISOString() }];
    vi.stubGlobal('fetch', async (url: string | URL, init?: RequestInit) => {
      if (!/graph\.|api\.(?:x|twitter)\.com/.test(String(url))) return realFetch(url, init);
      asked.push(String(url));
      if (failing === 'away') throw new TypeError('fetch failed');
      if (failing) return new Response(JSON.stringify({ error: { message: 'no', code: failing.code ?? 1 } }), { status: failing.status });
      return new Response(JSON.stringify(profile ?? { error: { message: 'no', code: 230 } }), { status: profile ? 200 : 400 });
    });
  });

  const contact = () => state.db.tables.contacts[0] as { name: string; metadata: Record<string, unknown> };
  /** The worker's lookup, against the real Core route. */
  async function lookUp(provider = 'instagram') {
    state.db.tables.channel_provider_operations = [{
      id: OPERATION, provider, operation: 'avatar_fetch', status: 'pending', workspace_id: WORKSPACE_ID,
      integration_id: INTEGRATION_ID, request: { contact_id: CONTACT, telegram_user_id: NUMBER },
    }];
    const call = async (path: string, init?: RequestInit) => {
      const res = await realFetch(`${core.url}${path}`, {
        ...init, headers: { 'content-type': 'application/json', authorization: `Bearer ${CORE_SECRET}` },
      });
      if (!res.ok) throw Object.assign(new Error(`core ${res.status}`), { status: res.status });
      return res.json();
    };
    await executeProviderOperation({
      coreGet: (path: string) => call(path),
      corePost: (path: string, body: unknown) => call(path, { method: 'POST', body: JSON.stringify(body) }),
      coreUpload: async () => { throw new Error('storage is away'); },
      resolveToken: async () => JSON.stringify({ ig_account_id: '17841405822304915', access_token: 'EAAtoken1234567890123456789', api_key: 'k', api_secret: 's', access_token_secret: 'ts' }),
    } as unknown as Parameters<typeof executeProviderOperation>[0], OPERATION);
  }

  it.each([
    ['the name', { name: 'Sara Ahmadi', username: 'sara.a' }, 'Sara Ahmadi'],
    ['the username without one', { username: 'sara.a' }, '@sara.a'],
    ['the number without either', {}, NUMBER],
    ['the number when the profile is not given', null, NUMBER],
  ])('Instagram: %s', async (_case, given, name) => {
    profile = given;
    await lookUp();
    expect(asked[0]).toContain('fields=name,username,profile_pic');
    expect(contact().name).toBe(name);
    // What is still missing is asked for again after a while.
    expect(contact().metadata[name === NUMBER ? 'channel_profile_failed_at' : 'channel_profile_at']).toEqual(expect.any(String));
    expect(events.map((event) => event.kind)).toEqual(name === NUMBER ? [] : ['contact_updated', 'conversation_updated']);
  });

  describe('a lookup that was not answered', () => {
    const writesAgain = async (provider: string) => {
      state.db.tables.channel_provider_operations = [];
      state.db.rpc = () => ({ data: 'job-1', error: null });
      await syncTelegramContactAvatar(config, { provider, workspaceId: WORKSPACE_ID, integrationId: INTEGRATION_ID, contactId: CONTACT, telegramUserId: NUMBER });
      return state.db.tables.channel_provider_operations.length === 1;
    };
    afterEach(() => { vi.useRealTimers(); });

    it.each([
      ['instagram', 'the way there', 'away'], ['instagram', 'its error', { status: 503 }], ['instagram', 'its limit', { status: 400, code: 613 }],
      ['instagram', 'a token that ran out', { status: 400, code: 190 }], ['x', 'its limit', { status: 429 }], ['x', 'the way there', 'away'],
    ] as const)('%s, %s: nothing is noted as looked up, and a later message asks again, not each one', async (provider, _case, answer) => {
      failing = answer;
      await lookUp(provider);
      expect(asked).toHaveLength(1);
      expect(state.db.tables.channel_provider_operations[0].status).toBe('failed');
      expect(contact().metadata).not.toHaveProperty('channel_profile_at');
      expect(contact().metadata).not.toHaveProperty('avatar_synced_at');
      expect(await writesAgain(provider)).toBe(false);
      vi.useFakeTimers({ now: Date.now() + 31 * 60_000, toFake: ['Date'] });
      expect(await writesAgain(provider)).toBe(true);
      if (provider !== 'instagram') return;
      failing = null;
      profile = { name: 'Sara Ahmadi' };
      await lookUp();
      expect(contact().name).toBe('Sara Ahmadi');
    });

    it('X: a profile it does not give is a person without a photo', async () => {
      failing = { status: 404 };
      await lookUp('x');
      expect(contact().metadata.avatar_synced_at).toEqual(expect.any(String));
      expect(await writesAgain('x')).toBe(false);
    });
  });

  it('a photo that fails does not cost the name', async () => {
    profile = { name: 'Sara Ahmadi', profile_pic: 'https://not-a-media-host.example/p.jpg' };
    await lookUp();
    expect(contact().name).toBe('Sara Ahmadi');
    // And is asked for again after a while.
    expect(contact().metadata).not.toHaveProperty('avatar_synced_at');
    expect(contact().metadata.avatar_failed_at).toEqual(expect.any(String));
  });

  it('a name the team wrote is left as it is', async () => {
    contact().name = 'خانم احمدی';
    profile = { name: 'Sara Ahmadi' };
    await lookUp();
    expect(contact().name).toBe('خانم احمدی');
  });

  it('a contact with only the number is looked up when they write again, once a week', async () => {
    const recently = new Date().toISOString();
    const again = async (metadata: Record<string, unknown>, name = NUMBER) => {
      state.db.tables.channel_provider_operations = [];
      state.db.rpc = () => ({ data: 'job-1', error: null });
      Object.assign(contact(), { name, metadata: { channel_user_id: NUMBER, avatar_synced_at: recently, ...metadata } });
      await syncTelegramContactAvatar(config, { provider: 'instagram', workspaceId: WORKSPACE_ID, integrationId: INTEGRATION_ID, contactId: CONTACT, telegramUserId: NUMBER });
      return state.db.tables.channel_provider_operations.length;
    };
    expect(await again({})).toBe(1);
    expect(await again({ channel_profile_at: recently })).toBe(0);
    expect(await again({}, 'Sara Ahmadi')).toBe(0);
  });

  describe('when a known sender writes again', () => {
    const next = (current: string | null, incoming: string | null, metadata: Record<string, unknown> = {}) =>
      mayTakeMessengerName({ name: current, metadata }, incoming, NUMBER) ? incoming : null;

    it('a contact without a name, or with the number, gets the better one', () => {
      expect(next(null, 'Sara')).toBe('Sara');
      expect(next(null, NUMBER)).toBe(NUMBER);
      expect(next(NUMBER, 'Sara')).toBe('Sara');
    });

    it('a new name in the channel replaces the one the channel gave', () => {
      expect(next('Sara Ahmadi', 'Sara A.', { channel_first_name: 'Sara', channel_last_name: 'Ahmadi' })).toBe('Sara A.');
      expect(next('@sara', 'Sara', { channel_username: 'sara' })).toBe('Sara');
    });

    it('never one the team wrote, and never a name by the number', () => {
      expect(next('خانم احمدی', 'Sara', { channel_first_name: 'Sara' })).toBeNull();
      expect(next('Sara Ahmadi', NUMBER, { channel_first_name: NUMBER })).toBeNull();
      expect(next('Sara Ahmadi', NUMBER, { channel_first_name: 'Sara', channel_last_name: 'Ahmadi' })).toBeNull();
    });
  });
});
