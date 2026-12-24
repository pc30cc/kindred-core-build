// @vitest-environment node
/**
 * FROM THE GATEWAY INTO THE CONVERSATION, through Core's own routes
 * (`/ingest`, `/process-inbound`), for what the messenger delivers besides a
 * plain message:
 *
 *  - what customers write to another number, or another account, of the same
 *    Meta app is not queued;
 *  - a message another request has taken but not stored yet is brought again,
 *    and taken over when that request is gone, stored once whatever it had done;
 *  - a customer whom the database could not look up is not taken for a new one;
 *  - a customer's new number moves their contact and their chat, and nothing
 *    is written into it;
 *  - the AI is asked what the customer wrote, never our note to the team, and
 *    a message that is only a note goes to a person.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({
  db: null as unknown, asked: [] as Row[], routed: [] as Row[], notified: 0,
  /** What the bot's own screens made of the message (telegram/runtime.ts). */
  flow: { aiAllowed: true, handled: false, command: null as string | null },
}));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => fakeServiceClient(state.db as FakeServiceDb),
  getAnonClient: () => fakeServiceClient(state.db as FakeServiceDb),
}));
vi.mock('../../../server/services/operatorLocale.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  operatorFallbackLocale: async () => 'en',
}));
vi.mock('../../../server/services/channels/telegram/runtime.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  handleTelegramInboundFlow: async () => ({ locale: 'en', ...state.flow }),
  isTelegramMenuInput: async () => false,
}));
vi.mock('../../../server/services/channels/telegram/avatarSync.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  syncTelegramContactAvatar: async () => undefined,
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
  publishOperatorEvent: async () => undefined,
}));
vi.mock('../../../server/services/push/index.js', () => ({
  notifyInboundMessage: async () => { state.notified += 1; },
  notifyEmailMessage: async () => undefined,
}));
vi.mock('../../../server/services/ai-agent/engine.js', () => ({
  maybeRunAiAssistantAfterVisitorMessage: async (_config: unknown, input: Row) => { state.asked.push(input); return { action: 'skipped' }; },
}));
vi.mock('../../../server/services/chatRouting.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  routeHumanBoundConversation: async (_config: unknown, input: Row) => { state.routed.push(input); return null; },
}));

const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { INBOUND_CLAIM_LEASE_MS } = await import('../../../server/services/channels/inboundProcessing.js');
const { clearPluginPauseCache } = await import('../../../server/services/plugins/pause.js');

const WS = '11111111-1111-4111-8111-111111111111';
const INTEGRATION = '22222222-2222-4222-8222-222222222222';
const SECRET = 'internal-secret-for-this-test-0123456789';
const OUR_NUMBER = '100200300';
const OUR_ACCOUNT = '17841400000000001';
const SARA = '15550001111';
const config = { coreInternalSecret: SECRET, selfHostBillingUnlimited: true, pluginSecretsMasterKey: 'a'.repeat(64) } as ServerConfig;

const app = express();
app.use(express.json());
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: ServerConfig }).serverConfig = config;
  next();
});
app.use('/internal/channels', internalChannelsRouter);
const internal = (path: string, body: object) =>
  request(app).post(`/internal/channels/${path}`).set('x-core-internal-secret', SECRET).send(body);

let db: FakeServiceDb;
const rows = (table: string): Row[] => (db.tables[table] ??= []);

function connected(provider: 'whatsapp' | 'instagram' | 'telegram' | 'bale', account: string): void {
  rows('workspace_plugin_installations').push({ id: 'inst', workspace_id: WS, plugin_id: provider, instance_key: 'default', status: 'installed', settings: {} });
  rows('channel_integrations').push({
    id: INTEGRATION, provider, workspace_id: WS, installation_id: 'inst', public_integration_id: 'public-address', status: 'connected', external_account_id: account, metadata: {},
  });
}
/** The gateway hands a webhook over; the Worker then brings every queued update. */
const ingest = (provider: string, update: object) => internal('ingest', { provider, public_integration_id: 'public-address', update });
const bring = (provider: string, update: unknown) => internal('process-inbound', { provider, integration_id: INTEGRATION, workspace_id: WS, update });
async function arrive(provider: string, update: object) {
  db.tables.channel_jobs = [];
  expect((await ingest(provider, update)).status).toBeLessThan(300);
  const answers = [];
  for (const job of rows('channel_jobs')) answers.push(await bring(provider, (job.payload as { update: unknown }).update));
  return answers;
}
const whatsapp = (message: Row, phone_number_id = OUR_NUMBER) => ({
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp', metadata: { phone_number_id },
    contacts: [{ wa_id: message.from, profile: { name: 'Sara' } }],
    messages: [{ timestamp: '1797000000', ...message }],
  } }] }],
});
const instagram = (message: Row, account = OUR_ACCOUNT) => ({
  object: 'instagram',
  entry: [{ id: account, messaging: [{ sender: { id: '900' }, recipient: { id: account }, timestamp: 1_797_000_000_000, message: { mid: `mid.${randomUUID()}`, ...message } }] }],
});

/** The two database functions the inbound path leans on (072 and 135). */
function rpc(fn: string, args: Row) {
  if (fn === 'ensure_active_conversation') {
    const live = rows('conversations').find((row) => (row.metadata as Row).channel_thread_key === args.p_match_thread_key);
    if (live) return { data: [{ id: live.id, created: false }], error: null };
    const row: Row = { id: randomUUID(), workspace_id: args.p_workspace_id, contact_id: args.p_contact_id, status: 'open', assigned_to: null, metadata: args.p_metadata, updated_at: new Date().toISOString() };
    rows('conversations').push(row);
    return { data: [{ id: row.id, created: true }], error: null };
  }
  if (fn === 'patch_conversation_metadata') {
    const row = rows('conversations').find((one) => one.id === args.p_conversation_id);
    if (row) row.metadata = { ...(row.metadata as Row), ...(args.p_patch as Row) };
    return { data: row?.metadata ?? null, error: null };
  }
  return { data: null, error: null };
}

beforeEach(() => {
  db = createFakeServiceDb();
  db.rpc = rpc;
  Object.assign(state, { db, asked: [], routed: [], notified: 0, flow: { aiAllowed: true, handled: false, command: null } });
  clearPluginPauseCache();
});

const said = () => rows('conversation_messages').map((row) => row.body);

describe('one Meta app, several numbers', () => {
  it('what is written to another number, or another Instagram account, is not queued here', async () => {
    connected('whatsapp', OUR_NUMBER);
    await arrive('whatsapp', whatsapp({ id: 'wamid.1', from: SARA, type: 'text', text: { body: 'to the other shop' } }, '999888777'));
    expect(said()).toEqual([]);
    await arrive('whatsapp', whatsapp({ id: 'wamid.2', from: SARA, type: 'text', text: { body: 'to this one' } }));
    expect(said()).toEqual(['to this one']);

    db.tables = {};
    connected('instagram', OUR_ACCOUNT);
    await arrive('instagram', instagram({ text: 'to the other shop' }, '17841400000000002'));
    expect(said()).toEqual([]);
    await arrive('instagram', instagram({ text: 'to this one' }));
    expect(said()).toEqual(['to this one']);
  });
});

describe('a bot connected in the place of another counts its messages from one again (Bale)', () => {
  const first = (date: number, text: string) => ({ update_id: 1, message: { message_id: 1, date, chat: { id: 5, type: 'private' }, from: { id: 5, first_name: 'Sara' }, text } });

  it('none is taken for one of the former', async () => {
    connected('bale', '700');
    expect((await arrive('bale', first(1_797_000_000, 'to the bot we tried')))[0].body.status).toBe('processed');
    rows('channel_integrations')[0].external_account_id = '701';
    for (const status of ['processed', 'duplicate']) {
      expect((await arrive('bale', first(1_797_100_000, 'to our real one')))[0].body.status).toBe(status);
    }
    expect(said()).toEqual(['to the bot we tried', 'to our real one']);
  });

  // Until 2026-12 a receipt kept nothing about its message; while a new version goes out, both write them.
  it('nor of one whose receipt does not say when it was sent, and a message handed over twice is still known by its number', async () => {
    connected('bale', '700');
    const now = Math.floor(Date.now() / 1000);
    const receipt = { integration_id: rows('channel_integrations')[0].id, provider: 'bale', external_event_id: '1', status: 'processed', message_id: 'm', payload: {} };
    rows('channel_inbound_events').push({ ...receipt, id: 'r', created_at: new Date((now + 2) * 1000).toISOString() });
    expect((await arrive('bale', first(now, 'stored a moment ago')))[0].body.status).toBe('duplicate');

    rows('channel_inbound_events')[0].created_at = new Date((now - 3600) * 1000).toISOString();
    expect((await arrive('bale', first(now, 'to our real one')))[0].body.status).toBe('processed');
    expect(said()).toEqual(['to our real one']);
    // The version before this one asks for the number alone.
    expect((await arrive('bale', { ...first(now, 'the next one'), update_id: 2 }))[0].body.status).toBe('processed');
    expect(rows('channel_inbound_events').map((row) => row.external_event_id)).toEqual(['1', `1:${now}`, '2']);
  });
});

it('a name cut through an emoji, or a NUL, does not have the whole delivery refused', async () => {
  connected('whatsapp', OUR_NUMBER);
  const update = whatsapp({ id: 'wamid.1', from: SARA, type: 'text', text: { body: 'one\u0000 two 🌸' } });
  update.entry[0].changes[0].value.contacts[0].profile.name = 'Sara 🌸'.slice(0, -1);
  await arrive('whatsapp', update);
  // PostgreSQL takes neither in a jsonb value.
  expect(JSON.stringify(rows('channel_jobs'))).not.toMatch(/\\u(0000|d[89a-f])/);
  expect(said()).toEqual(['one two 🌸']);
  expect(rows('contacts')[0].name).toBe('Sara');
});

describe('a message that another request has taken', () => {
  const update = { update_id: 7, message: { message_id: 1, date: 1_797_000_000, chat: { id: 5, type: 'private' }, from: { id: 5, first_name: 'Sara' }, text: 'hello' } };
  const receipt = () => rows('channel_inbound_events')[0];

  it('is brought again until it is stored, and taken over when whoever had it is gone', async () => {
    connected('telegram', '700');
    // What a Core that died on it left behind: the claim, and nothing else.
    expect((await bring('telegram', update)).body.status).toBe('processed');
    db.tables.conversation_messages = [];
    Object.assign(receipt(), { status: 'processing', message_id: null, payload: { claimed_at: new Date().toISOString() } });

    const early = await bring('telegram', update);
    expect([early.status, early.body]).toEqual([500, { error: 'inbound_in_progress' }]);
    expect(said()).toEqual([]);

    (receipt().payload as Row).claimed_at = new Date(Date.now() - INBOUND_CLAIM_LEASE_MS - 1000).toISOString();
    expect((await bring('telegram', update)).body.status).toBe('processed');
    expect((await bring('telegram', update)).body.status).toBe('duplicate');
    expect(said()).toEqual(['hello']);
  });

  it.each([
    ['died right after it', { status: 'processing', payload: { claimed_at: new Date(Date.now() - INBOUND_CLAIM_LEASE_MS - 1000).toISOString() } }],
    ['never heard that it was', { status: 'failed' }],
  ])('and was stored by it is not stored again, but answered: whoever had it %s', async (_what, left) => {
    connected('telegram', '700');
    expect((await bring('telegram', update)).body.status).toBe('processed');
    const [message] = rows('conversation_messages');
    Object.assign(receipt(), { message_id: null, ...left });
    Object.assign(state, { asked: [], routed: [], notified: 0 });

    expect((await bring('telegram', update)).body).toMatchObject({ status: 'processed', messageId: message.id });
    expect(said()).toEqual(['hello']);
    expect(receipt()).toMatchObject({ status: 'processed', message_id: message.id });
    expect([state.asked.length, state.routed.length, state.notified]).toEqual([1, 1, 1]);
  });
});

describe('a customer whom the database could not look up', () => {
  it.each(['contacts', 'conversations'])('is not taken for a new one: the message is brought again (%s)', async (table) => {
    connected('whatsapp', OUR_NUMBER);
    await arrive('whatsapp', whatsapp({ id: 'wamid.1', from: SARA, from_user_id: 'US.1', type: 'text', text: { body: 'before' } }));
    // One connection that broke; the next one works. The number is hidden by now.
    let looks = 0;
    db.failing.has = (asked) => asked === table && ++looks === 1;
    const next = { id: 'wamid.2', from: 'US.1', from_user_id: 'US.1', type: 'text', text: { body: 'after' } };
    expect((await arrive('whatsapp', whatsapp(next)))[0].status).toBe(500);
    expect((await arrive('whatsapp', whatsapp(next)))[0].body.status).toBe('processed');
    expect([rows('contacts').length, rows('conversations').length]).toEqual([1, 1]);
    expect(said()).toEqual(['before', 'after']);
  });
});

describe('WhatsApp’s note that a customer changed their number', () => {
  it('moves the contact and the chat; nobody is notified, and nothing is written', async () => {
    connected('whatsapp', OUR_NUMBER);
    await arrive('whatsapp', whatsapp({ id: 'wamid.1', from: SARA, from_user_id: 'US.1', type: 'text', text: { body: 'before' } }));
    state.notified = 0;
    const [note] = await arrive('whatsapp', whatsapp({
      id: 'wamid.2', from: SARA, type: 'system',
      system: { type: 'user_changed_number', body: 'Sara changed from … to …', wa_id: '15550002222', user_id: 'US.2', previous_user_id: 'US.1' },
    }));
    expect([note.status, note.body]).toEqual([200, { status: 'address_changed', change: 'moved' }]);
    expect(said()).toEqual(['before']);
    expect(state.notified).toBe(0);

    await arrive('whatsapp', whatsapp({ id: 'wamid.3', from: '15550002222', from_user_id: 'US.2', type: 'text', text: { body: 'after' } }));
    expect(rows('contacts')).toHaveLength(1);
    expect(rows('conversations')).toHaveLength(1);
    expect(said()).toEqual(['before', 'after']);
  });

  it('is tried again when it could not be written', async () => {
    connected('whatsapp', OUR_NUMBER);
    await arrive('whatsapp', whatsapp({ id: 'wamid.1', from: SARA, type: 'text', text: { body: 'before' } }));
    db.failing.add('contacts');
    const [note] = await arrive('whatsapp', whatsapp({ id: 'wamid.2', from: SARA, type: 'system', system: { type: 'user_changed_number', wa_id: '15550002222' } }));
    expect(note.status).toBe(500);
  });
});

describe('what the AI is asked', () => {
  const STORY = 'https://scontent.cdninstagram.com/story';

  it('the customer’s own words, not our note about the story they answer', async () => {
    connected('instagram', OUR_ACCOUNT);
    await arrive('instagram', instagram({ text: 'How much is it?', reply_to: { story: { url: STORY, id: '1' } } }));
    expect(said()).toEqual([`How much is it?\n\n↩️ In reply to your story:\n${STORY}`]);
    expect(state.asked.map((input) => input.question)).toEqual(['How much is it?']);
    expect(state.routed.map((input) => input.platformAiOff)).toEqual([undefined]);
  });

  it('nothing about a message that is only our note: a person sees to it', async () => {
    connected('instagram', OUR_ACCOUNT);
    await arrive('instagram', instagram({ attachments: [{ type: 'story_mention', payload: { url: STORY } }] }));
    expect(said()).toEqual([`📸 The customer mentioned you in their story:\n${STORY}`]);
    expect(state.asked).toEqual([]);
    expect(state.routed.map((input) => input.platformAiOff)).toEqual([true]);
  });

  it('a message of 30,000 characters is stored whole and asked in part', async () => {
    connected('telegram', '700');
    await bring('telegram', { update_id: 8, message: { message_id: 2, date: 1_797_000_000, chat: { id: 5, type: 'private' }, from: { id: 5, first_name: 'Sara' }, text: 'a'.repeat(30_000) } });
    expect(String(said()[0])).toHaveLength(30_000);
    expect(String(state.asked[0].question)).toHaveLength(8000);
  });
});

describe('while the team is away', () => {
  it('a message that got the away screen still waits for a person; an opened menu does not', async () => {
    connected('telegram', '700');
    const write = (update_id: number, text: string) => bring('telegram', {
      update_id, message: { message_id: update_id, date: 1_797_000_000, chat: { id: 5, type: 'private' }, from: { id: 5, first_name: 'Sara' }, text },
    });
    state.flow = { aiAllowed: false, handled: true, command: null };
    await write(8, 'Is anybody there?');
    expect(state.routed).toEqual([expect.objectContaining({ workspaceId: WS, platformAiOff: true })]);
    state.flow = { aiAllowed: false, handled: true, command: 'faq' };
    await write(9, 'FAQ');
    expect(state.routed).toHaveLength(1);
    expect(state.asked).toEqual([]);
  });
});
