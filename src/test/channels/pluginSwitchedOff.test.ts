// @vitest-environment node
/**
 * A messenger the workspace has switched off (Panel → Plugins): nothing comes
 * in and nothing goes out, whoever would send it, and nothing that happened
 * before the switch is lost. The queue being cancelled at the switch itself is
 * in src/test/plugins/pluginLifecycle.test.ts, the worker's last look in
 * chatOutboundAtMostOnce.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import type { ServerConfig } from '../../../server/config.js';
import { botProvider } from '../../../shared/channels/botProviders';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => fakeServiceClient(holder.db as FakeServiceDb),
  getAnonClient: () => fakeServiceClient(holder.db as FakeServiceDb),
}));
const publishOperatorEvent = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock('../../../server/services/realtime/publish.js', () => ({
  publishOperatorEvent, publishConversationEvent: vi.fn(async () => undefined), buildMessageEnvelope: (m: unknown) => m,
}));
const processInboundMessage = vi.hoisted(() => vi.fn(async (_config: unknown, _message: { text: string }) => ({ status: 'processed' })));
vi.mock('../../../server/services/channels/inboundProcessing.js', () => ({ processInboundMessage }));

const { internalChannelsRouter } = await import('../../../server/routes/internalChannels.js');
const { clearPluginPauseCache } = await import('../../../server/services/plugins/pause.js');
const { enqueueProviderActions } = await import('../../../server/services/channels/providerActions.js');
const { maybeQueueTelegramOfflineScreen } = await import('../../../server/services/channels/telegram/offlineDelivery.js');
const { channelOutboundStop, dispatchOutboundIfChannelConversation } = await import('../../../server/services/channels/outbound.js');
const { dispatchOutboundFileIfChannelConversation } = await import('../../../server/services/channels/mediaOutbound.js');
const { insertAiMessage } = await import('../../../server/services/ai-agent/responder.js');

const WS = '11111111-1111-4111-8111-111111111111';
const INTEGRATION = '22222222-2222-4222-8222-222222222222';
const CONVERSATION = '33333333-3333-4333-8333-333333333333';
const MESSAGE = '44444444-4444-4444-8444-444444444444';
const SECRET = 'internal-secret-for-this-test-0123456789';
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
const message = () => rows('conversation_messages')[0];

function world(provider: string, status: 'installed' | 'disabled'): void {
  rows('workspace_plugin_installations').push({ id: 'inst', workspace_id: WS, plugin_id: provider, instance_key: 'default', status, settings: {} });
  rows('channel_integrations').push({
    id: INTEGRATION, provider, workspace_id: WS, installation_id: 'inst', public_integration_id: 'public-address', status: 'connected', external_account_id: '1', metadata: {},
  });
  rows('conversations').push({
    id: CONVERSATION, workspace_id: WS, status: 'open', metadata: { channel: provider, channel_integration_id: INTEGRATION, channel_chat_id: '55' },
  });
}
/** The switch, as another process would hear of it. */
function turn(status: 'installed' | 'disabled'): void {
  rows('workspace_plugin_installations')[0].status = status;
  clearPluginPauseCache();
}

beforeEach(() => {
  db = createFakeServiceDb();
  holder.db = db;
  clearPluginPauseCache();
  publishOperatorEvent.mockClear();
  processInboundMessage.mockClear();
});

const WHATSAPP_BODY = {
  object: 'whatsapp_business_account',
  entry: [{ id: '1', changes: [{ field: 'messages', value: {
    messaging_product: 'whatsapp',
    statuses: [{ id: 'wamid.OUT', status: 'delivered', timestamp: '1700000000', recipient_id: '55' }],
    messages: [{ from: '55', id: 'wamid.IN', timestamp: '1700000001', type: 'text', text: { body: 'Hello' } }],
  } }] }],
};

describe('what comes in', () => {
  const ingest = () => internal('ingest', { provider: 'whatsapp', public_integration_id: 'public-address', update: WHATSAPP_BODY });

  it('off: a new message is acknowledged and dropped, and what was sent before still gets its status', async () => {
    world('whatsapp', 'disabled');
    rows('conversation_messages').push({
      id: MESSAGE, conversation_id: CONVERSATION, 'conversations.workspace_id': WS,
      metadata: { channel_message_id: 'wamid.OUT', channel_delivery: 'sent' },
    });
    const res = await ingest();
    expect([res.status, res.body]).toEqual([200, { accepted: false, reason: 'plugin_paused' }]);
    expect(rows('channel_jobs')).toEqual([]);
    expect(message().metadata).toMatchObject({ channel_delivery: 'delivered' });
  });

  it('on: the same message is queued', async () => {
    world('whatsapp', 'installed');
    expect((await ingest()).status).toBe(202);
    expect(rows('channel_jobs')).toMatchObject([{ job_type: 'whatsapp_inbound_event', integration_id: INTEGRATION }]);
  });

  const update = (text: string) => ({ update_id: 5, message: { message_id: 5, date: 1, chat: { id: 55, type: 'private' }, from: { id: 55, first_name: 'A' }, text } });
  const process = (provider: string, body: object) =>
    internal('process-inbound', { provider, integration_id: INTEGRATION, workspace_id: WS, update: body });

  it('off: an update a worker already holds is dropped as well, unread', async () => {
    world('telegram', 'disabled');
    expect((await process('telegram', update('Hello'))).body).toEqual({ status: 'plugin_paused', accepted: false });
    expect(processInboundMessage).not.toHaveBeenCalled();
    turn('installed');
    await process('telegram', update('Hello again'));
    expect(processInboundMessage).toHaveBeenCalledTimes(1);
  });

  it.each([
    ['x', { self_user_id: '1' }],
    ['yahoo', { email_address: 'team@test.local' }],
  ])('off: the %s poll loop ends at its next tick', async (provider, extra) => {
    const pluginId = provider === 'yahoo' ? 'yahoomail' : provider;
    world(pluginId, 'disabled');
    if (provider === 'yahoo') rows('channel_integrations')[0].external_account_id = 'team@test.local';
    const body = { integration_id: INTEGRATION, workspace_id: WS, ...extra };
    expect((await internal(`${provider}/reschedule-poll`, body)).body.ok).toBe(true);
    expect(rows('channel_jobs')).toEqual([]);
    turn('installed');
    expect((await internal(`${provider}/reschedule-poll`, body)).body.ok).toBe(true);
    expect(rows('channel_jobs')).toHaveLength(1);
  });

  it('a button of WhatsApp that is not one of our screens is what the customer said', async () => {
    world('whatsapp', 'installed');
    await process('whatsapp', { update_id: 7, callback_query: { id: 'q', data: 'TRACK', title: 'Track my order', from: { id: '55' }, message: { message_id: 7, date: 1, chat: { id: '55', type: 'private' } } } });
    expect(processInboundMessage.mock.calls[0][1]).toMatchObject({ provider: 'whatsapp', text: 'Track my order', externalChatId: '55' });
  });
});

describe('what goes out', () => {
  const actions = [{ kind: 'send_message' as const, chatId: '55', text: 'Menu' }];
  const screen = () => enqueueProviderActions(config, { provider: 'telegram', workspaceId: WS, integrationId: INTEGRATION, actions });
  const intent = { workspaceId: WS, conversationId: CONVERSATION, messageId: MESSAGE };

  it('off: no menu, button or screen is queued', async () => {
    world('telegram', 'disabled');
    expect(await screen()).toBe(false);
    turn('installed');
    expect(await screen()).toBe(true);
    expect(rows('channel_jobs')).toMatchObject([{ job_type: 'provider_outbound_action' }]);
  });

  it('off: the away screen is not sent, and does not count as sent once it is on again', async () => {
    world('telegram', 'disabled');
    expect(await maybeQueueTelegramOfflineScreen(config, { workspaceId: WS, conversationId: CONVERSATION })).toBe(false);
    expect(rows('conversations')[0].metadata).not.toHaveProperty('telegram_offline_notice_at');
  });

  it('on: the away screen reaches the customer, once, and leaves the rest of what the chat knows alone', async () => {
    world('telegram', 'installed');
    rows('plugin_secrets').push({ id: 'secret', installation_id: 'inst', secret_key: botProvider('telegram').secretKeys.live });
    const away = () => maybeQueueTelegramOfflineScreen(config, { workspaceId: WS, conversationId: CONVERSATION, locale: 'en', requireUnreachable: false });
    expect(await away()).toBe(true);
    expect(rows('channel_jobs')).toMatchObject([{
      job_type: 'provider_outbound_action',
      payload: { actions: [{ kind: 'send_message', chat_id: '55', text: expect.stringContaining('Our team is away right now') }] },
    }]);
    expect(rows('conversations')[0].metadata).toMatchObject({ channel: 'telegram', channel_chat_id: '55', telegram_offline_notice_at: expect.any(String) });
    // Whoever asks next (routing, the AI's hand-over) hears that it is said, and says nothing of its own.
    expect(await away()).toBe(true);
    expect(rows('channel_jobs')).toHaveLength(1);
  });

  it('off: whoever is about to write a reply is told first; a chat of the website is not concerned', async () => {
    world('telegram', 'disabled');
    expect(await channelOutboundStop(config, { workspaceId: WS, conversationId: CONVERSATION })).toBe('plugin_paused');
    expect(await channelOutboundStop(config, { workspaceId: WS, conversationId: CONVERSATION, provider: 'widget' })).toBeNull();
  });

  it('a reply written in the very moment of the switch is taken back, and says so', async () => {
    world('telegram', 'disabled');
    rows('conversation_messages').push({ id: MESSAGE, conversation_id: CONVERSATION, metadata: {} });
    rows('channel_jobs').push({ id: 'queued by the trigger', job_type: 'telegram_outbound_message', status: 'pending', payload: { message_id: MESSAGE } });
    expect(await dispatchOutboundIfChannelConversation(config, { ...intent, body: 'Hello' })).toEqual({ accepted: false, result: 'plugin_paused' });
    expect(rows('channel_jobs')).toMatchObject([{ status: 'cancelled', last_error: 'plugin_paused' }]);
    expect(message().metadata).toMatchObject({ channel_delivery: 'failed', channel_delivery_error: 'plugin_paused' });
    expect(publishOperatorEvent).toHaveBeenCalledWith(config, expect.objectContaining({ reason: 'outbound_delivery_failed', message_id: MESSAGE }));
  });

  it('off: the AI’s answer is kept for the team as not delivered, and not queued', async () => {
    world('telegram', 'disabled');
    const answer = () => insertAiMessage(config, {
      workspaceId: WS, conversationId: CONVERSATION, body: 'We open at nine.', source: 'ai_agent',
    } as Parameters<typeof insertAiMessage>[1]);
    await answer();
    expect(message().metadata).toMatchObject({
      channel_delivery_skip: 'true', channel_delivery: 'failed', channel_delivery_error: 'plugin_paused',
    });
    expect(rows('channel_jobs')).toEqual([]);

    turn('installed');
    await answer();
    expect(rows('conversation_messages')[1].metadata).not.toHaveProperty('channel_delivery_skip');
    expect(rows('channel_jobs')).toMatchObject([{ job_type: 'telegram_outbound_message', payload: { text: 'We open at nine.' } }]);
  });
});

describe('a reply with a file', () => {
  const input = { workspaceId: WS, conversationId: CONVERSATION, messageId: MESSAGE, attachmentId: 'file', caption: 'Your invoice' };
  const send = () => dispatchOutboundFileIfChannelConversation(config, {
    ...input, req: { headers: { host: 'api.test.local', 'x-forwarded-proto': 'https' }, protocol: 'https' },
  });
  const file = (patch: Row = {}) => rows('conversation_attachments').push({
    id: 'file', workspace_id: WS, message_id: MESSAGE, mime_type: 'application/pdf', file_name: 'invoice.pdf', status: 'attached', ...patch,
  });

  beforeEach(() => vi.stubEnv('PLATFORM_SIGNING_SECRET', 'signing-secret-for-this-test-only-0123456789'));

  it('leaves as one delivery, the text as the file’s caption', async () => {
    world('telegram', 'installed');
    file();
    expect(await send()).toEqual({ accepted: true, result: 'enqueued' });
    expect(rows('channel_jobs')).toMatchObject([{
      job_type: 'telegram_outbound_media', payload: { text: 'Your invoice', message_id: MESSAGE, attachments: [{ file_name: 'invoice.pdf' }] },
    }]);
    // Asked again (a retry), it is still one.
    expect(await send()).toEqual({ accepted: true, result: 'already_enqueued' });
    expect(rows('channel_jobs')).toHaveLength(1);
  });

  it.each([
    ['of another workspace', { workspace_id: 'ws-2' }],
    ['of another message', { message_id: 'another' }],
    ['of the team chat', { message_id: null }],
    ['that never finished uploading', { message_id: null, status: 'uploading' }],
  ])(
    'a file %s stays behind, its words with it, and the reply says that it was not delivered', async (_case, patch) => {
      world('telegram', 'installed');
      rows('conversation_messages').push({ id: MESSAGE, conversation_id: CONVERSATION, metadata: { attachment_id: 'file' } });
      file(patch);
      expect(await send()).toEqual({ accepted: false, result: 'attachment_unavailable' });
      expect(rows('channel_jobs')).toEqual([]);
      expect(message().metadata).toMatchObject({ attachment_id: 'file', channel_delivery: 'failed', channel_delivery_error: 'attachment_fetch_failed' });
      expect(publishOperatorEvent).toHaveBeenCalledWith(config, expect.objectContaining({ reason: 'outbound_delivery_failed', message_id: MESSAGE }));
    });

  it.each(['conversations', 'conversation_attachments', 'channel_jobs'])('is neither sent nor lost where the database does not answer (%s): the next try sends it', async (table) => {
    world('telegram', 'installed');
    rows('conversation_messages').push({ id: MESSAGE, conversation_id: CONVERSATION, metadata: { attachment_id: 'file' } });
    file();
    db.failing.add(table);
    await expect(send()).rejects.toThrow();
    expect(message().metadata).toEqual({ attachment_id: 'file' });
    db.failing.clear();
    expect(await send()).toEqual({ accepted: true, result: 'enqueued' });
  });

  it('opens for 30 days where the customer gets it as a link (X), for six hours where the messenger fetches it', async () => {
    for (const [provider, seconds] of [['x', 30 * 24 * 3600], ['whatsapp', 6 * 3600]] as const) {
      db = createFakeServiceDb();
      holder.db = db;
      world(provider, 'installed');
      file();
      const before = Math.floor(Date.now() / 1000);
      expect((await send()).result).toBe('enqueued');
      const [{ url }] = (rows('channel_jobs')[0].payload as { attachments: Array<{ url: string }> }).attachments;
      const lasts = Number(new URL(url).searchParams.get('exp')) - before;
      expect(lasts, provider).toBeGreaterThanOrEqual(seconds);
      expect(lasts, provider).toBeLessThan(seconds + 60);
    }
  });
});
