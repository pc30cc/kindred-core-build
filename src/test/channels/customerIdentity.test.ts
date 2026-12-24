// @vitest-environment node
/**
 * WHO WROTE: the contact and the conversation a messenger's customer has.
 *
 *  - the name comes from the messenger until somebody of the team writes one;
 *  - a WhatsApp customer who hides their number, shows it later or takes
 *    another one stays one contact in one conversation;
 *  - on Instagram, where a message carries an id and no name, the name comes
 *    with the photo, once, and the next message does not take it away.
 *
 * Core's real inbound processing and the Channels Worker's real operation,
 * against the shared in-memory database; the provider answers as documented.
 */
import { randomUUID } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  operatorEvents: [] as Array<Record<string, unknown>>,
  asked: [] as Array<Record<string, unknown>>,
}));

// A test asks no name server: every host is a public address.
vi.mock('node:dns/promises', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  lookup: async () => [{ address: '93.184.216.34', family: 4 }],
}));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/plugins/state.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getInstallation: async () => null,
}));
vi.mock('../../../server/services/channels/telegram/runtime.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  handleTelegramInboundFlow: async () => ({ aiAllowed: false, handled: false, locale: 'en', command: null }),
  isTelegramMenuInput: async () => false,
}));
vi.mock('../../../server/services/channels/operations.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  requestProviderOperation: async (_config: unknown, input: Record<string, unknown>) => { state.asked.push(input); return { id: 'op-1' }; },
}));
vi.mock('../../../server/services/conversationEvents.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  recordConversationEvent: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/conversationLifecycle.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  applyInboundConversationLifecycle: async () => ({ transition: 'none', reason: 'test' }),
}));
vi.mock('../../../server/services/realtime/publish.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  publishConversationEvent: async () => ({ ok: true }),
  publishOperatorEvent: async (_config: unknown, event: Record<string, unknown>) => { state.operatorEvents.push(event); },
}));
vi.mock('../../../server/services/push/index.js', () => ({ notifyInboundMessage: async () => undefined }));
vi.mock('../../../server/services/ai-agent/engine.js', () => ({ maybeRunAiAssistantAfterVisitorMessage: async () => ({ action: 'skipped' }) }));
vi.mock('../../../server/services/chatRouting.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  routeHumanBoundConversation: async () => null,
}));

const { processInboundMessage } = await import('../../../server/services/channels/inboundProcessing.js');
const { applyAddressChange } = await import('../../../server/services/channels/customerAddress.js');
const { applyMessengerProfile, markAvatarChecked, postponeProfileFetch, syncTelegramContactAvatar } = await import('../../../server/services/channels/telegram/avatarSync.js');
const { executeProviderOperation } = await import('../../../worker/channels/providerOperations.js');

type Inbound = Parameters<typeof processInboundMessage>[1];

const config = {} as Parameters<typeof processInboundMessage>[0];
const WS = '11111111-1111-4111-8111-111111111111';
const NUMBER = '15550001111';
const HIDDEN = 'US.13491208655302741918';

let seq = 0;
/** A message as `normalizeTelegramUpdate` hands it over. */
function from(provider: string, who: { id: string; ref?: string; first?: string; last?: string; username?: string }, text = 'hello'): Inbound {
  return {
    provider, workspaceId: WS, integrationId: 'int-1', providerEventId: `event-${++seq}`,
    externalChatId: who.id, externalUserId: who.id, externalUserRef: who.ref ?? null,
    senderName: [who.first, who.last].filter(Boolean).join(' ') || null, senderUsername: who.username ?? null, senderLanguage: null,
    senderProfile: { firstName: who.first ?? null, lastName: who.last ?? null, isPremium: false, isBot: false, chatType: 'private' },
    text, attachments: [], sentAt: null,
  };
}

const contacts = () => state.db.tables.contacts ?? [];
const conversations = () => state.db.tables.conversations ?? [];
const about = (contact: Row) => contact.metadata as Row;

/** ensure_active_conversation (072): a live one by its thread key, else a new one. */
function ensureActiveConversation(args: Row) {
  const live = conversations().find((row) => ['open', 'pending', 'resolved'].includes(String(row.status))
    && (row.metadata as Row).channel_thread_key === args.p_match_thread_key);
  if (live) return { data: [{ id: live.id, created: false }], error: null };
  const row: Row = {
    id: randomUUID(), workspace_id: args.p_workspace_id, contact_id: args.p_contact_id, status: 'open', assigned_to: null,
    metadata: args.p_metadata, updated_at: new Date().toISOString(),
  };
  (state.db.tables.conversations ??= []).push(row);
  return { data: [{ id: row.id, created: true }], error: null };
}

/** patch_conversation_metadata (135): merges, and answers with the new metadata; nothing where there is no such row. */
function patchMetadata(args: Row) {
  const row = conversations().find((one) => one.id === args.p_conversation_id);
  if (!row) return { data: null, error: null };
  row.metadata = { ...(row.metadata as Row), ...(args.p_patch as Row) };
  return { data: row.metadata, error: null };
}

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.rpc = (fn, args) => {
    if (fn === 'ensure_active_conversation') return ensureActiveConversation(args);
    return fn === 'patch_conversation_metadata' ? patchMetadata(args) : { data: null, error: null };
  };
  state.operatorEvents = [];
  state.asked = [];
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

describe('the name', () => {
  it('is what the messenger says, and follows it when the customer changes it there', async () => {
    await processInboundMessage(config, from('telegram', { id: '5', first: 'Sara', last: 'K', username: 'sara_k' }));
    expect(contacts()).toHaveLength(1);
    expect(contacts()[0].name).toBe('Sara K');

    await processInboundMessage(config, from('telegram', { id: '5', first: 'Sara', last: 'Karimi', username: 'sara_k' }));
    expect(contacts()[0].name).toBe('Sara Karimi');
  });

  it('that somebody of the team wrote stays, whatever the messenger says next', async () => {
    await processInboundMessage(config, from('telegram', { id: '5', first: 'Sara' }));
    contacts()[0].name = 'Sara Karimi (wholesale)';

    await processInboundMessage(config, from('telegram', { id: '5', first: 'Sara 🌸', username: 'sara' }));
    expect(contacts()[0].name).toBe('Sara Karimi (wholesale)');
    // What the messenger says is still kept beside it.
    expect(about(contacts()[0])).toMatchObject({ channel_first_name: 'Sara 🌸', channel_username: 'sara' });

    await processInboundMessage(config, from('telegram', { id: '5', first: 'Sara' }));
    expect(contacts()[0].name).toBe('Sara Karimi (wholesale)');
  });

  it('takes the place of an empty one, and of a bare number', async () => {
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, first: NUMBER }));
    expect(contacts()[0].name).toBe(NUMBER);
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, first: 'Sara' }));
    expect(contacts()[0].name).toBe('Sara');

    contacts()[0].name = null;
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, first: 'Sara' }));
    expect(contacts()[0].name).toBe('Sara');
  });

  it('is not lost to a message that came without one, and follows the messenger again after it', async () => {
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, first: 'Sara' }));
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, first: NUMBER }));
    expect(contacts()[0].name).toBe('Sara');
    expect(about(contacts()[0])).toMatchObject({ channel_first_name: 'Sara' });
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, first: 'Sara Karimi' }));
    expect(contacts()[0].name).toBe('Sara Karimi');
  });

  it('does not give way to a username that came alone', async () => {
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, first: 'Sara' }));
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, username: 'sara.k' }));
    expect(contacts()[0].name).toBe('Sara');
    expect(about(contacts()[0])).toMatchObject({ channel_first_name: 'Sara', channel_username: 'sara.k' });
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, first: 'Sara Karimi', username: 'sara.k' }));
    expect(contacts()[0].name).toBe('Sara Karimi');
  });

  it('that is only a username follows the customer to the next one', async () => {
    await processInboundMessage(config, from('whatsapp', { id: 'US.1', ref: 'US.1', username: 'sara.k' }));
    await processInboundMessage(config, from('whatsapp', { id: 'US.1', ref: 'US.1', username: 'sara.karimi' }));
    expect(contacts()[0].name).toBe('@sara.karimi');
  });
});

describe('a WhatsApp number that is hidden, or shown', () => {
  it('hidden later: the same contact, which keeps the number, and the same conversation', async () => {
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, ref: HIDDEN, first: 'Sara' }));
    await processInboundMessage(config, from('whatsapp', { id: HIDDEN, ref: HIDDEN, first: 'Sara', username: 'sara.k' }));

    expect(contacts()).toHaveLength(1);
    expect(about(contacts()[0])).toMatchObject({
      channel_identity: `whatsapp:${NUMBER}`, channel_user_id: NUMBER, channel_chat_id: NUMBER, channel_user_ref: HIDDEN, channel_username: 'sara.k',
    });
    expect(conversations().map((row) => (row.metadata as Row).channel_chat_id)).toEqual([NUMBER]);
  });

  it('shown later: the contact learns it, and the conversation goes on, message after message', async () => {
    await processInboundMessage(config, from('whatsapp', { id: HIDDEN, ref: HIDDEN, username: 'sara.k' }));
    expect(contacts()[0].name).toBe('@sara.k');
    for (const text of ['my number', 'and one more']) {
      await processInboundMessage(config, from('whatsapp', { id: NUMBER, ref: HIDDEN, first: 'Sara' }, text));
    }

    expect(contacts()).toHaveLength(1);
    expect(contacts()[0].name).toBe('Sara');
    expect(about(contacts()[0])).toMatchObject({ channel_identity: `whatsapp:${NUMBER}`, channel_user_id: NUMBER });
    expect(conversations()).toHaveLength(1);
    expect((state.db.tables.conversation_messages ?? []).map((row) => row.body)).toEqual(['hello', 'my number', 'and one more']);
  });

  it('after the conversation was closed, a new one goes under the id they write from now', async () => {
    await processInboundMessage(config, from('whatsapp', { id: HIDDEN, ref: HIDDEN, first: 'Sara' }));
    Object.assign(conversations()[0], { status: 'closed' });
    await processInboundMessage(config, from('whatsapp', { id: NUMBER, ref: HIDDEN, first: 'Sara' }));
    expect(conversations().map((row) => [row.status, (row.metadata as Row).channel_chat_id])).toEqual([['closed', HIDDEN], ['open', NUMBER]]);
  });

  it('two customers stay two', async () => {
    await processInboundMessage(config, from('whatsapp', { id: 'US.1', ref: 'US.1', first: 'Sara' }));
    await processInboundMessage(config, from('whatsapp', { id: 'US.2', ref: 'US.2', first: 'Omid' }));
    expect(contacts().map((row) => row.name)).toEqual(['Sara', 'Omid']);
    expect(conversations()).toHaveLength(2);
  });
});

describe('a WhatsApp number that was changed', () => {
  const NEW = '15550002222';
  const NEW_REF = 'US.2';
  const moved = (change: Partial<Parameters<typeof applyAddressChange>[1]['change']>) => applyAddressChange(config, {
    provider: 'whatsapp', workspaceId: WS, integrationId: 'int-1',
    change: { from: NUMBER, fromRef: HIDDEN, to: NEW, toRef: NEW_REF, ...change },
  });
  const wrote = (id: string, ref: string, text: string) => processInboundMessage(config, from('whatsapp', { id, ref, first: 'Sara' }, text));

  it('goes on in the same chat, with the same contact, and a reply goes to the new number', async () => {
    await wrote(NUMBER, HIDDEN, 'before');
    expect(await moved({})).toBe('moved');
    expect(conversations()[0].metadata).toMatchObject({ channel_chat_id: NEW, channel_thread_key: `whatsapp:int-1:${NEW}` });
    await wrote(NEW, NEW_REF, 'after');

    expect(contacts()).toHaveLength(1);
    expect(about(contacts()[0])).toMatchObject({ channel_identity: `whatsapp:${NEW}`, channel_user_id: NEW, channel_chat_id: NEW, channel_user_ref: NEW_REF });
    expect(conversations()).toHaveLength(1);
    expect((state.db.tables.conversation_messages ?? []).map((row) => row.body)).toEqual(['before', 'after']);
  });

  it('that they keep to themselves: the id reaches them, the old number no longer does', async () => {
    await wrote(NUMBER, HIDDEN, 'before');
    expect(await moved({ to: null })).toBe('moved');
    expect(conversations()[0].metadata).toMatchObject({ channel_chat_id: NEW_REF });
    await wrote(NEW_REF, NEW_REF, 'after');
    expect([contacts().length, conversations().length]).toEqual([1, 1]);
  });

  it('finds a customer who was known only by their id', async () => {
    await wrote(HIDDEN, HIDDEN, 'before');
    expect(await moved({ from: NUMBER, to: null })).toBe('moved');
    await wrote(NEW_REF, NEW_REF, 'after');
    expect([contacts().length, conversations().length]).toEqual([1, 1]);
  });

  it('leaves a closed chat where it was', async () => {
    await wrote(NUMBER, HIDDEN, 'before');
    conversations()[0].status = 'closed';
    expect(await moved({})).toBe('moved');
    expect(conversations()[0].metadata).toMatchObject({ channel_chat_id: NUMBER });
    await wrote(NEW, NEW_REF, 'after');
    expect(contacts()).toHaveLength(1);
    expect(conversations().map((row) => row.status)).toEqual(['closed', 'open']);
  });

  it('merges nobody who has written from the new number already, and knows nobody it has not seen', async () => {
    expect(await moved({})).toBe('unknown_customer');
    await wrote(NUMBER, HIDDEN, 'before');
    await wrote(NEW, NEW_REF, 'already there');
    expect(await moved({})).toBe('taken');
    expect(contacts().map((row) => about(row).channel_user_id)).toEqual([NUMBER, NEW]);
  });

  it('is told once more when the database did not answer half-way, and then finished', async () => {
    await wrote(NUMBER, HIDDEN, 'before');
    const update = state.db.beforeUpdate;
    state.db.beforeUpdate = (table) => { if (table === 'contacts') throw new Error('connection terminated'); };
    await expect(moved({})).rejects.toThrow('connection terminated');
    state.db.beforeUpdate = update;
    expect(await moved({})).toBe('moved');
    // Told a third time (Meta repeats itself), nothing is left to do.
    expect(await moved({})).toBe('unknown_customer');
    await wrote(NEW, NEW_REF, 'after');
    expect([contacts().length, conversations().length]).toEqual([1, 1]);
  });
});

describe('a name that comes with the photo (Instagram)', () => {
  const USER = '900100200';
  const wrote = () => processInboundMessage(config, from('instagram', { id: USER }));
  const settled = () => new Promise((resolve) => setTimeout(resolve, 20));

  it('the contact waits for it, asked once, and shows it in the open Inbox when it comes', async () => {
    await wrote();
    await settled();
    const [contact] = contacts();
    expect(contact.name).toBeNull();
    expect(about(contact).anonymous).toBe(false);
    expect(state.asked).toEqual([expect.objectContaining({
      provider: 'instagram', operation: 'avatar_fetch', integrationId: 'int-1',
      request: expect.objectContaining({ contact_id: contact.id, telegram_user_id: USER }),
    })]);

    state.operatorEvents = [];
    await applyMessengerProfile(config, { workspaceId: WS, contactId: String(contact.id), name: ' Sara K ', username: 'sara.k' });
    expect(contact.name).toBe('Sara K');
    expect(about(contact)).toMatchObject({ channel_first_name: 'Sara K', channel_username: 'sara.k' });
    expect(state.operatorEvents.map((event) => [event.kind, event.conversation_id, event.reason ?? null])).toEqual([
      ['contact_updated', '', null],
      ['conversation_updated', conversations()[0].id, 'contact_updated'],
    ]);
  });

  it('is not taken away by the next message, nor asked for again that week', async () => {
    await wrote();
    await settled();
    const [contact] = contacts();
    await markAvatarChecked(config, String(contact.id));
    await applyMessengerProfile(config, { workspaceId: WS, contactId: String(contact.id), name: 'Sara', username: 'sara.k' });
    state.asked = [];

    await wrote();
    await settled();
    expect(contact.name).toBe('Sara');
    expect(about(contact)).toMatchObject({ channel_username: 'sara.k', channel_first_name: 'Sara' });
    expect(state.asked).toEqual([]);

    vi.useFakeTimers({ now: Date.now() + 8 * 24 * 3600_000, toFake: ['Date'] });
    await wrote();
    vi.useRealTimers();
    await settled();
    expect(state.asked).toHaveLength(1);
  });

  it('follows the customer, though Instagram told only the username once', async () => {
    await wrote();
    const [contact] = contacts();
    const told = (name: string | null) => applyMessengerProfile(config, { workspaceId: WS, contactId: String(contact.id), name, username: 'sara.k' });
    for (const [name, shown] of [['Sara', 'Sara'], [null, 'Sara'], ['Sara Karimi', 'Sara Karimi']] as const) {
      await told(name);
      expect(contact.name).toBe(shown);
    }
  });

  it('leaves the name somebody of the team wrote', async () => {
    await wrote();
    const [contact] = contacts();
    contact.name = 'Sara (wholesale)';
    state.operatorEvents = [];
    await applyMessengerProfile(config, { workspaceId: WS, contactId: String(contact.id), name: 'Sara', username: null });
    expect(contact.name).toBe('Sara (wholesale)');
    expect(state.operatorEvents).toEqual([]);
  });

  it('Instagram that does not tell is not asked with every message, and what it said before stays', async () => {
    await wrote();
    const [contact] = contacts();
    await applyMessengerProfile(config, { workspaceId: WS, contactId: String(contact.id), name: 'Sara', username: 'sara.k' });
    await applyMessengerProfile(config, { workspaceId: WS, contactId: String(contact.id), name: undefined, username: undefined });
    expect(contact.name).toBe('Sara');
    expect(about(contact)).toMatchObject({ channel_username: 'sara.k', channel_profile_at: expect.any(String) });
  });

  it('is written to a contact of that workspace only', async () => {
    await wrote();
    const [contact] = contacts();
    await applyMessengerProfile(config, { workspaceId: '99999999-9999-4999-8999-999999999999', contactId: String(contact.id), name: 'Mallory', username: null });
    expect(contact.name).toBeNull();
  });

  it('is asked for once, however many messages come while it is on its way', async () => {
    await wrote();
    await settled();
    const [contact] = contacts();
    state.db.tables.channel_provider_operations = [{
      id: 'op-1', operation: 'avatar_fetch', status: 'running', created_at: new Date().toISOString(),
      request: { contact_id: contact.id, telegram_user_id: USER },
    }];
    state.asked = [];
    await wrote();
    await settled();
    expect(state.asked).toEqual([]);
  });
});

describe('a customer without a photo', () => {
  it('is not asked for one with every message', async () => {
    state.db.tables.contacts = [{ id: 'c-1', workspace_id: WS, name: 'Sara', avatar_url: null, avatar_storage_key: null, metadata: {} }];
    const ask = () => syncTelegramContactAvatar(config, { provider: 'telegram', workspaceId: WS, integrationId: 'int-1', contactId: 'c-1', telegramUserId: '5' });
    await ask();
    expect(state.asked).toHaveLength(1);
    await markAvatarChecked(config, 'c-1');
    await ask();
    expect(state.asked).toHaveLength(1);
  });

  it('whose photo could not be fetched or kept is asked for it again in an hour', async () => {
    state.db.tables.contacts = [{ id: 'c-1', workspace_id: WS, name: null, avatar_url: null, avatar_storage_key: null, metadata: { note: 'kept' } }];
    const about1 = { workspaceId: WS, contactId: 'c-1' };
    const ask = async (provider: string) => {
      state.asked = [];
      await syncTelegramContactAvatar(config, { ...about1, provider, integrationId: 'int-1', telegramUserId: '5' });
      return state.asked.length;
    };
    // Instagram owes the name as well.
    for (const provider of ['telegram', 'instagram']) {
      expect(await ask(provider)).toBe(1);
      await postponeProfileFetch(config, { ...about1, provider });
      expect(await ask(provider)).toBe(0);
    }
    vi.useFakeTimers({ now: Date.now() + 61 * 60_000, toFake: ['Date'] });
    expect(await ask('instagram')).toBe(1);
    // A photo that was kept in the meantime is not put off.
    await markAvatarChecked(config, 'c-1');
    await postponeProfileFetch(config, { ...about1, provider: 'telegram' });
    expect(await ask('telegram')).toBe(0);
    vi.setSystemTime(Date.now() + 2 * 3600_000);
    expect(await ask('telegram')).toBe(0);
    expect(contacts()[0].metadata).toMatchObject({ note: 'kept' });
  });

  it('WhatsApp, which has no photos to give and says the name itself, is never asked', async () => {
    state.db.tables.contacts = [{ id: 'c-1', workspace_id: WS, name: 'Sara', metadata: {} }];
    await syncTelegramContactAvatar(config, { provider: 'whatsapp', workspaceId: WS, integrationId: 'int-1', contactId: 'c-1', telegramUserId: NUMBER });
    expect(state.asked).toEqual([]);
  });
});

describe('the Channels Worker asks Instagram', () => {
  const PICTURE = 'https://scontent.cdninstagram.com/sara.jpg';

  function worker(userId: string) {
    const reports: Array<Record<string, unknown>> = [];
    const uploads: Buffer[] = [];
    const run = () => executeProviderOperation({
      coreGet: async () => ({
        operation: {
          id: 'op-1', provider: 'instagram', operation: 'avatar_fetch', workspace_id: WS, integration_id: 'int-1', installation_id: null,
          request: { contact_id: 'c-1', telegram_user_id: userId, max_bytes: 1000 },
        },
      }),
      corePost: async (_path: string, body: Record<string, unknown>) => { reports.push(body); return { ok: true }; },
      coreUpload: async (_path: string, bytes: Buffer) => { uploads.push(bytes); return { ok: true }; },
      resolveToken: async () => JSON.stringify({ ig_account_id: '17841400000000001', access_token: 'EAAG-a-token-of-the-page' }),
    } as unknown as Parameters<typeof executeProviderOperation>[0], 'op-1');
    return { run, reports, uploads };
  }

  /** Meta: the profile as given, the picture as given. */
  function meta(profile: [number, unknown], picture: number) {
    const asked: URL[] = [];
    vi.stubGlobal('fetch', async (input: string | URL) => {
      const url = new URL(String(input));
      asked.push(url);
      if (url.hostname === 'scontent.cdninstagram.com') return new Response(new Uint8Array([0xff, 0xd8, 0xff]), { status: picture });
      return new Response(JSON.stringify(profile[1]), { status: profile[0], headers: { 'content-type': 'application/json' } });
    });
    return asked;
  }

  it('once for the name, the username and the picture', async () => {
    const asked = meta([200, { name: 'Sara', username: 'sara.k', profile_pic: PICTURE, id: '900' }], 200);
    const { run, reports, uploads } = worker('900');
    await run();
    expect(asked.filter((url) => url.hostname === 'graph.facebook.com')).toHaveLength(1);
    expect(uploads).toHaveLength(1);
    expect(reports).toEqual([{ operation_id: 'op-1', status: 'succeeded', result: { name: 'Sara', username: 'sara.k', stored: true } }]);
  });

  it('the name is reported though the picture is missing or does not open', async () => {
    meta([200, { name: 'Sara', username: 'sara.k' }], 200);
    const without = worker('900');
    await without.run();
    expect(without.reports).toEqual([{ operation_id: 'op-1', status: 'succeeded', result: { name: 'Sara', username: 'sara.k', no_photo: true } }]);

    meta([200, { name: 'Sara', username: 'sara.k', profile_pic: PICTURE }], 403);
    const broken = worker('900');
    await broken.run();
    expect(broken.reports).toEqual([{ operation_id: 'op-1', status: 'succeeded', result: { name: 'Sara', username: 'sara.k' } }]);
  });

  it('a refusal costs nothing: the message is in, the customer has no name yet', async () => {
    meta([400, { error: { code: 230, message: 'User consent is required to access user profile' } }], 200);
    const { run, reports } = worker('900');
    await run();
    // Nor is it news of the picture: "none" would not be asked about again for a week.
    expect(reports).toEqual([{ operation_id: 'op-1', status: 'succeeded', result: { name: null, username: null } }]);
  });

  it('an id that is no id is never put into an address called with the token', async () => {
    const asked = meta([200, {}], 200);
    await worker('../me/accounts').run();
    expect(asked).toEqual([]);
  });
});
