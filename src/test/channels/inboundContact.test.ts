// @vitest-environment node
/**
 * A channel message and the contact who sent it: a lookup that fails is not an
 * unknown sender. The message is kept for the queue's next try rather than
 * given to a second, empty contact, and a conversation never loses the contact
 * it has.
 */
import { randomUUID } from 'node:crypto';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, contactRefused: false }));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/widget/visitorCode.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/widget/visitorCode.js')>();
  return {
    ...real,
    insertContactWithVisitorCode: async (...args: Parameters<typeof real.insertContactWithVisitorCode>) => (state.contactRefused
      ? { data: null, error: { code: 'P0001', message: 'contact limit reached' } }
      : real.insertContactWithVisitorCode(...args)),
  };
});
vi.mock('../../../server/services/channels/telegram/runtime.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/channels/telegram/runtime.js')>()),
  handleTelegramInboundFlow: async () => ({ aiAllowed: false, handled: false, locale: 'fa', command: null }),
}));
vi.mock('../../../server/services/channels/telegram/avatarSync.js', () => ({ syncTelegramContactAvatar: async () => undefined }));
vi.mock('../../../server/services/conversationEvents.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/conversationEvents.js')>()),
  recordConversationEvent: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/conversationLifecycle.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/conversationLifecycle.js')>()),
  applyInboundConversationLifecycle: async () => ({ transition: 'none', reason: 'test' }),
}));
vi.mock('../../../server/services/realtime/publish.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/realtime/publish.js')>()),
  publishConversationEvent: async () => ({ ok: true }),
  publishOperatorEvent: async () => undefined,
}));
vi.mock('../../../server/services/push/index.js', () => ({ notifyInboundMessage: async () => undefined }));
vi.mock('../../../server/services/chatRouting.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/chatRouting.js')>()),
  routeHumanBoundConversation: async () => null,
}));

const { processInboundMessage } = await import('../../../server/services/channels/inboundProcessing.js');

const config = { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k' } as never;
const WS = '11111111-1111-4111-8111-111111111111';
const CONTACT = '33333333-3333-4333-8333-333333333333';
const CONVERSATION = '55555555-5555-4555-8555-555555555555';

const inbound = (providerEventId = 'ev-1') => ({
  provider: 'telegram', workspaceId: WS, integrationId: 'int-1', providerEventId,
  externalChatId: 'chat-1', externalUserId: 'u-1', senderName: 'Sara', senderUsername: null, senderLanguage: 'fa',
  text: 'سلام', sentAt: null,
}) as Parameters<typeof processInboundMessage>[1];

const rows = (table: string) => state.db.tables[table] || [];

beforeEach(() => {
  state.contactRefused = false;
  state.db = createFakeServiceDb();
  state.db.honourOr = true;
  state.db.tables.contacts = [{ id: CONTACT, workspace_id: WS, name: 'Sara', metadata: { channel_identity: 'telegram:u-1' } }];
  state.db.tables.conversations = [{
    id: CONVERSATION, workspace_id: WS, contact_id: CONTACT, status: 'open', assigned_to: null, updated_at: new Date().toISOString(),
    metadata: { channel: 'telegram', channel_thread_key: 'telegram:int-1:chat-1', channel_integration_id: 'int-1', channel_chat_id: 'chat-1' },
  }];
  state.db.rpc = (fn, args) => {
    if (fn !== 'ensure_active_conversation') return { data: null, error: null };
    const live = rows('conversations').find((row) => (row.metadata as Record<string, unknown>).channel_thread_key === args.p_match_thread_key);
    if (live) return { data: [{ id: live.id, created: false, matched_by: 'thread_key' }], error: null };
    const id = randomUUID();
    rows('conversations').push({ id, workspace_id: WS, contact_id: args.p_contact_id ?? null, status: 'open', metadata: args.p_metadata });
    return { data: [{ id, created: true, matched_by: 'created' }], error: null };
  };
});

describe('the time of a channel\'s last message', () => {
  it('is written where the message is stored, whichever channel brought it, and never by one seen before', async () => {
    state.db.tables.channel_integrations = [{ id: 'int-1', last_inbound_at: null }, { id: 'int-2', last_inbound_at: null }];
    // X has no webhook: its messages come from the worker's poll, straight to here.
    await processInboundMessage(config, { ...inbound(), provider: 'x' });
    const [ours, other] = rows('channel_integrations');
    expect(Date.now() - Date.parse(String(ours.last_inbound_at))).toBeLessThan(60_000);
    expect(other.last_inbound_at).toBeNull();

    ours.last_inbound_at = null;
    await expect(processInboundMessage(config, { ...inbound(), provider: 'x' })).resolves.toEqual({ status: 'duplicate' });
    expect(ours.last_inbound_at).toBeNull();
  });

  it('does not cost the message when it cannot be written', async () => {
    state.db.failing.add('channel_integrations');
    await expect(processInboundMessage(config, inbound())).resolves.toMatchObject({ status: 'processed' });
    expect(rows('conversation_messages')).toHaveLength(1);
  });
});

describe('the contact of a channel message', () => {
  it('a lookup that fails leaves the message to the next try, and everything as it was', async () => {
    state.db.failing.add('contacts');
    await expect(processInboundMessage(config, inbound())).rejects.toThrow(/contact lookup failed/);
    expect(rows('channel_inbound_events')).toMatchObject([{ status: 'failed' }]);
    expect(rows('conversation_messages')).toEqual([]);
    expect(rows('conversations')).toMatchObject([{ contact_id: CONTACT }]);

    state.db.failing.clear();
    await expect(processInboundMessage(config, inbound())).resolves.toMatchObject({ status: 'processed', conversationId: CONVERSATION });
    expect(rows('contacts')).toHaveLength(1);
    expect(rows('conversation_messages')).toHaveLength(1);
    expect(rows('conversations')).toMatchObject([{ contact_id: CONTACT }]);
  });

  it('a contact that cannot be created does not cost the conversation the one it has', async () => {
    rows('contacts')[0].metadata = { channel_identity: 'telegram:someone-else' };
    state.contactRefused = true;
    await expect(processInboundMessage(config, inbound())).resolves.toMatchObject({ status: 'processed' });
    expect(rows('conversation_messages')).toHaveLength(1);
    expect(rows('conversations')).toMatchObject([{ contact_id: CONTACT }]);
  });

  it('a conversation without a contact gets the sender', async () => {
    rows('conversations')[0].contact_id = null;
    await processInboundMessage(config, inbound());
    expect(rows('conversations')).toMatchObject([{ contact_id: CONTACT }]);
  });
});
