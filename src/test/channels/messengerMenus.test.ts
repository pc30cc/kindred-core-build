// @vitest-environment node
/**
 * The bot's menu on the messengers that are not Telegram: a button of
 * WhatsApp or Instagram is read for what it says, a department is chosen on
 * the chat it was asked in, X (no buttons at all) is never asked anything by
 * button, and an away text is the plugin's own on every one of them. And the
 * files of an album, which are fetched side by side.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config.js';
import { botProvider } from '../../../shared/channels/botProviders';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb, type Row } from '../conversations/fakeServiceDb';

const holder = vi.hoisted(() => ({ db: null as unknown }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(holder.db as FakeServiceDb) }));
const departments = vi.hoisted(() => ({ visible: [] as Array<{ id: string; name: string }> }));
vi.mock('../../../server/services/calls/departments.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/calls/departments.js')>()),
  resolveWidgetVisibleDepartments: async () => departments.visible,
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['en'],
}));

const { normalizeTelegramUpdate, pressedButtonAsMessage } = await import('../../../server/services/channels/telegram/normalize.js');
const { whatsappToBotUpdates } = await import('../../../server/services/channels/whatsapp/toBotUpdate.js');
const { instagramToBotUpdates } = await import('../../../server/services/channels/instagram/toBotUpdate.js');
const { handleTelegramCallbackQuery, isTelegramMenuInput } = await import('../../../server/services/channels/telegram/runtime.js');
const { resolveDepartmentPickerScreen } = await import('../../../server/services/channels/telegram/departmentPicker.js');
const { locksWritingWhenAway, parseTelegramSettings, resolveCommandLabel, resolveLocalizedMessage } =
  await import('../../../server/services/channels/telegram/settings.js');
const { resolveHandoffAckMessage } = await import('../../../server/services/ai-agent/engine/helpers.js');
const { getOperation, requestProviderOperation } = await import('../../../server/services/channels/operations.js');
const { clearPluginPauseCache } = await import('../../../server/services/plugins/pause.js');

const WS = 'ws-1';
const config = { selfHostBillingUnlimited: true, pluginSecretsMasterKey: 'a'.repeat(64) } as ServerConfig;
const settings = parseTelegramSettings({});

let db: FakeServiceDb;
const rows = (table: string): Row[] => (db.tables[table] ??= []);

function connected(provider: string, stored: Row = {}): void {
  rows('workspace_plugin_installations').push({ id: 'inst', workspace_id: WS, plugin_id: provider, instance_key: 'default', status: 'installed', settings: stored });
  rows('channel_integrations').push({ id: 'int-1', provider, workspace_id: WS, installation_id: 'inst', status: 'connected', created_at: '2026-01-01T00:00:00Z' });
  rows('plugin_secrets').push({ installation_id: 'inst', secret_key: `${provider}_credential` });
  rows('conversations').push({
    id: 'c-1', workspace_id: WS, status: 'open', updated_at: '2026-01-01T00:00:00Z',
    metadata: { channel: provider, channel_chat_id: '55', channel_thread_key: `${provider}:int-1:55` },
  });
}

beforeEach(() => {
  db = createFakeServiceDb();
  holder.db = db;
  departments.visible = [{ id: 'sales', name: 'Sales' }, { id: 'help', name: 'Support' }];
  clearPluginPauseCache();
});

describe('a pressed button of WhatsApp or Instagram', () => {
  const whatsapp = (interactive: Row) => whatsappToBotUpdates({
    entry: [{ changes: [{ value: { messages: [{ from: '55', id: 'wamid.1', timestamp: '1700000000', type: 'interactive', interactive }] } }] }],
  })[0];
  const said = (update: Record<string, unknown>, provider: string) => {
    const message = normalizeTelegramUpdate(pressedButtonAsMessage(update, provider) as never, { workspaceId: WS, integrationId: 'int-1', provider });
    return message && 'text' in message ? message.text : null;
  };

  it('is what its label says', () => {
    expect(said(whatsapp({ type: 'button_reply', button_reply: { id: 'payload-7', title: 'Track my order' } }), 'whatsapp')).toBe('Track my order');
    expect(said(instagramToBotUpdates({
      entry: [{ messaging: [{ sender: { id: '55' }, recipient: { id: '1' }, timestamp: 1700000000000, postback: { mid: 'm-1', title: 'Opening hours', payload: 'HOURS' } }] }],
    })[0], 'instagram')).toBe('Opening hours');
  });

  it('of the menu keyboard keeps its whole label, which WhatsApp cut to 20 characters, so its screen opens', async () => {
    connected('whatsapp', { commands: { start: 'Start again from the main menu' } });
    const label = 'Start again from the main menu';
    const text = said(whatsapp({ button_reply: { id: label, title: label.slice(0, 20) } }), 'whatsapp');
    expect(text).toBe(label);
    expect(await isTelegramMenuInput(config, { provider: 'whatsapp', workspaceId: WS, text })).toBe(true);
    expect(await isTelegramMenuInput(config, { provider: 'whatsapp', workspaceId: WS, text: label.slice(0, 20) })).toBe(false);
  });

  it('of one of our screens stays a press, and so does every press of Telegram and Bale', () => {
    const ours = whatsapp({ button_reply: { id: 'tg:dept:sales', title: 'Sales' } });
    expect(pressedButtonAsMessage(ours, 'whatsapp')).toBe(ours);
    const press = { update_id: 1, callback_query: { id: 'q', data: 'old-button', message: {} } };
    expect(pressedButtonAsMessage(press, 'telegram')).toBe(press);
    expect(pressedButtonAsMessage(press, 'bale')).toBe(press);
    const written = { update_id: 2, message: { text: 'Hello' } };
    expect(pressedButtonAsMessage(written, 'whatsapp')).toBe(written);
  });
});

describe('the department question', () => {
  const ask = (provider: string) => resolveDepartmentPickerScreen(config, { provider, settings, workspaceId: WS, conversationId: 'c-1', locale: 'en' });
  const changes = () => db.rpcs.filter((call) => call.fn === 'patch_conversation_metadata');

  it.each(['bale', 'whatsapp', 'instagram'])('is stored on the very chat it was answered in (%s)', async (provider) => {
    connected(provider);
    rows('plugin_secrets')[0].secret_key = botProvider(provider).secretKeys.live;
    // The same chat id on another account is another conversation.
    rows('conversations').push({ ...rows('conversations')[0], id: 'c-2', updated_at: '2026-02-01T00:00:00Z', metadata: { channel_thread_key: 'telegram:int-1:55' } });
    await handleTelegramCallbackQuery(config, {
      workspaceId: WS, provider,
      update: { callback_query: { id: 'q', data: 'tg:dept:sales', from: { language_code: 'en' }, message: { message_id: 9, chat: { id: '55' } } } },
    });
    expect(changes()).toHaveLength(1);
    expect(JSON.stringify(changes()[0].args)).toContain('c-1');
    expect(JSON.stringify(changes()[0].args)).toContain('"department_id":"sales"');
  });

  it('is asked once where there are buttons', async () => {
    connected('whatsapp');
    expect((await ask('whatsapp'))?.replyMarkup).toBeTruthy();
    expect(JSON.stringify(changes())).toContain('department_pending');
  });

  it('is never asked on X, and the chat does not wait for an answer', async () => {
    connected('x');
    expect(await ask('x')).toBeNull();
    expect(changes()).toEqual([]);
    // One department needs no question, on X either.
    departments.visible = [{ id: 'sales', name: 'Sales' }];
    expect(await ask('x')).toBeNull();
    expect(JSON.stringify(changes())).toContain('"department_id":"sales"');
  });
});

describe('X has no menu', () => {
  it('a command or a label written there is a message like any other', async () => {
    connected('x');
    connected('telegram');
    for (const text of ['/start', resolveCommandLabel(settings, 'en', 'start', 'en')]) {
      expect(await isTelegramMenuInput(config, { provider: 'x', workspaceId: WS, text })).toBe(false);
    }
    expect(await isTelegramMenuInput(config, { provider: 'telegram', workspaceId: WS, text: '/start' })).toBe(true);
  });

  it('and so its away message never says that writing is closed', () => {
    const locked = parseTelegramSettings({ menu: { lockWhenOffline: true } });
    expect(locksWritingWhenAway(locked, 'telegram')).toBe(true);
    expect(locksWritingWhenAway(locked, 'x')).toBe(false);
    expect(locksWritingWhenAway(settings, 'telegram')).toBe(false);
  });
});

describe('the AI hands over while nobody is there', () => {
  it.each(['telegram', 'bale', 'whatsapp', 'instagram', 'x'])('with the plugin’s own away text (%s)', async (provider) => {
    connected(provider, { locales: { en: { offlineNotice: 'We are away until nine.' } } });
    const text = await resolveHandoffAckMessage(config, WS, 'en', true, 'Connecting you to a colleague', 'c-1');
    expect(text).toBe(resolveLocalizedMessage(
      parseTelegramSettings({ locales: { en: { offlineNotice: 'We are away until nine.' } } }), 'en', 'offlineNotice', 'en',
    ));
    expect(text).toContain('We are away until nine.');
  });
});

describe('the pictures of an album', () => {
  it('are all fetched, each for its own message', async () => {
    const fetchFor = (messageId: string) => requestProviderOperation(config, {
      provider: 'telegram', operation: 'media_fetch', workspaceId: WS, integrationId: 'int-1', installationId: 'inst', request: { message_id: messageId },
    });
    const operations = [await fetchFor('m-1'), await fetchFor('m-2')];
    expect(rows('channel_jobs').filter((job) => job.job_type === 'provider_operation')).toHaveLength(2);
    // The database allows one open operation of a kind per integration_id, so
    // these leave it empty, and whoever reads one still learns the account.
    expect(rows('channel_provider_operations').map((row) => row.integration_id)).toEqual([null, null]);
    for (const { id } of operations) expect((await getOperation(config, id))?.integration_id).toBe('int-1');
  });
});
