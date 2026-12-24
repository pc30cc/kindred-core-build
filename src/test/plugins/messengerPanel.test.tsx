/**
 * The panel of the five messengers: connecting each with what its own
 * dashboard shows, what is said when that is refused or slow, looking after
 * the connection, and the messages, menu and profile a member edits.
 *
 * @vitest-environment jsdom
 */
import { useCallback } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { GUIDE_LOADERS } from '@/features/plugins/guides';
import { MessagingPanel } from '@/features/plugins/messaging/MessagingPanel';
import { canSetUp, pluginSectionsOf, type PluginPanelSection } from '@/features/plugins/panel';
import type { Locale } from '@/i18n/config';
import type { BotProviderId, PluginCatalogItem, TelegramStatus } from '@/lib/plugins-api';
import { defaultTelegramSettings } from '../../../server/services/channels/telegram/settings';
import { BOT_PROVIDER_IDS, hasManualWebhook } from '../../../shared/channels/botProviders';
import { isPluginConnected, type PluginState } from '../../../shared/plugins/state';
import { account, plugin, renderPages, TRANSLATIONS, WS } from './pluginsPages';

const world = vi.hoisted(() => ({ toasts: [] as string[] }));

vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en', 'fa', 'tr'] }) }));
vi.mock('@/lib/toast', () => ({
  toast: { success: (text: string) => world.toasts.push(text), error: (text: string) => world.toasts.push(`error: ${text}`) },
}));

const text = TRANSLATIONS.en.plugins;
const m = text.messenger;
const fill = (sentence: string, params: Record<string, string | number>) =>
  Object.entries(params).reduce((all, [key, value]) => all.split(`{{${key}}}`).join(String(value)), sentence);

type Id = BotProviderId | 'x';
interface Answer { status?: number; body: unknown }

/** The server: one messenger's status, and what the calls that change something answer. */
const server = {
  status: {} as TelegramStatus,
  answers: {} as Record<string, Answer | Promise<Answer>>,
  sent: [] as [method: string, path: string, body: Record<string, unknown>][],
};
const assign = vi.fn();
const changed = vi.fn();

/** A messenger's panel as its page holds it: news from it means everything is read again. */
function Page({ item, section }: { item: PluginCatalogItem; section: PluginPanelSection }) {
  const client = useQueryClient();
  const onChanged = useCallback(async () => {
    changed();
    await client.invalidateQueries({ queryKey: ['plugins'] });
  }, [client]);
  return (
    <>
      <Link to="/acme/inbox">elsewhere</Link>
      <MessagingPanel workspaceId={WS} plugin={item} section={section} canSetUp={canSetUp(item)} onChanged={onChanged} />
    </>
  );
}

function statusOf(id: Id, connected: boolean, integration: Partial<NonNullable<TelegramStatus['integration']>> = {}): TelegramStatus {
  const manual = hasManualWebhook(id);
  return {
    installed: true,
    status: 'installed',
    settings: defaultTelegramSettings(),
    defaults: defaultTelegramSettings(),
    aiAvailable: true,
    aiAgent: { platformAllowed: true, platformReason: null, agentEnabled: true, agentMode: 'auto_reply_always' },
    hasToken: connected,
    connecting: null,
    signIn: id === 'x' ? { callbackUrl: 'https://api.example.com/x/callback', clientId: connected ? 'stored-client' : null } : null,
    integration: connected
      ? {
          status: 'connected', botUsername: id === 'whatsapp' ? '+1 631-555-0100' : 'example_shop', botName: 'Example Shop',
          webhookRegisteredAt: null, webhookVerifiedAt: '2026-12-02T10:00:00Z', lastInboundAt: '2026-12-03T10:00:00Z', lastOutboundAt: null,
          lastErrorCode: null, lastErrorAt: null, problem: null, managesWebhookExternally: manual,
          webhookUrl: manual ? 'https://channels.example.com/hook' : null, verifyToken: manual ? 'verify-me' : null,
          ...(manual ? { signatureChecked: true } : {}),
          ...integration,
        }
      : null,
  } as TelegramStatus;
}

function show(id: Id, state: PluginState, { section = 'setup', status, locale }: { section?: PluginPanelSection; status?: TelegramStatus; locale?: Locale } = {}) {
  server.status = status ?? statusOf(id, isPluginConnected(state));
  const item = plugin(id, state, state === 'attention' ? { accounts: [account({ problem: server.status.integration?.problem ?? null })] } : {});
  return renderPages(`/acme/plugins/${id}`, { detail: <Page item={item} section={section} /> }, locale);
}

beforeEach(() => {
  Object.assign(server, { answers: {}, sent: [] });
  world.toasts = [];
  assign.mockClear();
  changed.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    if (method !== 'GET') server.sent.push([method, pathname, JSON.parse(String(init?.body))]);
    const found = Object.entries(server.answers).find(([end]) => pathname.endsWith(end))?.[1];
    const { body, status = 200 } = found ? await found : { body: pathname.endsWith('/status') ? server.status : { ok: true } };
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const type = (field: HTMLElement, value: string) => fireEvent.change(field, { target: { value } });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
const field = (label: string) => screen.findByLabelText<HTMLInputElement>((name) => name === label || name.startsWith(`${label} (`) || name.startsWith(`${label}(`));

const TOKEN = '123456789:AAEabcdefghijklmnopqrstuvwxyz01234';
const LONG_TOKEN = 'EAAG-example-access-token-0123456789';

/** What each dashboard shows, by the field it goes into. */
const CREDENTIALS: Record<BotProviderId, Record<string, string>> = {
  telegram: { bot_token: TOKEN },
  bale: { bot_token: TOKEN },
  whatsapp: { phone_number_id: '106540352242922', business_account_id: '102290129340398', access_token: LONG_TOKEN, app_secret: 'abcdef0123456789abcdef0123456789', pin: '123456' },
  instagram: { ig_account_id: '17841405822304914', access_token: LONG_TOKEN, page_id: '102290129340398', app_secret: 'abcdef0123456789abcdef0123456789' },
};
const labelOf = (id: BotProviderId, key: string) => (text[id].field as Record<string, { label: string }>)[key].label;

async function enter(id: BotProviderId, values = CREDENTIALS[id]) {
  for (const [key, value] of Object.entries(values)) type(await field(labelOf(id, key)), value);
}

describe('connecting', () => {
  it.each(Object.keys(CREDENTIALS) as BotProviderId[])('%s sends exactly what its own dashboard shows', async (id) => {
    show(id, 'setup');
    await enter(id);
    press(m.connect.submit);
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name: text[id].name })]));
    expect(server.sent).toEqual([['POST', `/api/plugins/bot/${id}/connect`, { workspace_id: WS, ...CREDENTIALS[id] }]]);
    expect(changed).toHaveBeenCalled();
  });

  it('leaves out what is optional and empty, and cleans what a copy brings along', async () => {
    show('whatsapp', 'setup');
    await enter('whatsapp', { phone_number_id: ' ۱۰۶۵۴۰۳۵۲۲۴۲۹۲۲\u200f', business_account_id: '102290129340398', access_token: `${LONG_TOKEN}\n` });
    press(m.connect.submit);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0][2]).toEqual({
      workspace_id: WS, phone_number_id: '106540352242922', business_account_id: '102290129340398', access_token: LONG_TOKEN,
    });
  });

  it('says at the field what is wrong, and asks nobody', async () => {
    show('whatsapp', 'setup');
    // The number itself in place of its id, and the App ID in place of the secret beside it.
    await enter('whatsapp', { phone_number_id: '+1 631', access_token: LONG_TOKEN, app_secret: '1234567890123456' });
    press(m.connect.submit);
    await screen.findByText(text.whatsapp.field.phone_number_id.wrong);
    screen.getByText(text.whatsapp.field.app_secret.wrong);
    screen.getByText(text.field.required);
    await waitFor(async () => expect(document.activeElement).toBe(await field(text.whatsapp.field.phone_number_id.label)));
    expect(server.sent).toEqual([]);
  });

  it('says in words why it was refused, and keeps what was typed', async () => {
    server.answers['/connect'] = { status: 400, body: { error: 'invalid_token' } };
    show('telegram', 'setup');
    await enter('telegram');
    press(m.connect.submit);
    await screen.findByText(text.errors.invalid_token.title);
    expect((await field(text.telegram.field.bot_token.label)).value).toBe(TOKEN);
    expect(world.toasts).toEqual([]);

    // The next attempt takes the refusal away.
    server.answers = {};
    press(m.connect.submit);
    await waitFor(() => expect(world.toasts).toHaveLength(1));
    expect(screen.queryByText(text.errors.invalid_token.title)).toBeNull();
  });

  it('cannot be sent twice, and waits for the channels service when that takes longer', async () => {
    let finish = (_: Answer) => {};
    server.answers['/connect'] = { status: 202, body: { ok: false, pending: true, operationId: 'op1' } };
    server.answers['/operations/op1'] = new Promise<Answer>((resolve) => { finish = resolve; });
    show('bale', 'setup');
    await enter('bale');
    press(m.connect.submit);
    await screen.findByText(fill(m.connect.finishing.title, { provider: text.bale.name }));
    expect(screen.getByRole<HTMLButtonElement>('button', { name: m.connect.submit }).disabled).toBe(true);
    expect(world.toasts).toEqual([]);

    await act(async () => finish({ body: { id: 'op1', status: 'succeeded', errorCode: null } }));
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name: text.bale.name })]));
    expect(server.sent).toHaveLength(1);
  });

  it('goes on waiting for a connect that was running when the page was opened, and says why it failed', async () => {
    let finish = (_: Answer) => {};
    server.answers['/operations/op9'] = new Promise<Answer>((resolve) => { finish = resolve; });
    show('telegram', 'setup', { status: { ...statusOf('telegram', false), connecting: { operationId: 'op9' } } });
    await screen.findByText(fill(m.connect.finishing.title, { provider: text.telegram.name }));

    server.status = statusOf('telegram', false);
    await act(async () => finish({ body: { id: 'op9', status: 'failed', errorCode: 'duplicate_account' } }));
    await screen.findByText(text.errors.duplicate_account.title);
    expect(server.sent).toEqual([]);
  });
});

describe('while the written guide is still loading', () => {
  it('can be filled in, and nothing is lost when the steps arrive', async () => {
    const guide = await GUIDE_LOADERS.en.instagram();
    let arrive = (_: typeof guide) => {};
    vi.spyOn(GUIDE_LOADERS.en, 'instagram').mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    show('instagram', 'setup');
    type(await field(text.instagram.field.page_id.label), '102290129340398');
    expect(screen.queryByText(text.guide.steps)).toBeNull();
    arrive(guide);
    await screen.findByText(text.guide.steps);
    expect((await field(text.instagram.field.page_id.label)).value).toBe('102290129340398');
  });
});

describe('X', () => {
  beforeEach(() => vi.stubGlobal('location', { ...window.location, assign }));

  it('is connected on its own page, with the owner’s own app there', async () => {
    server.answers['/x/oauth/start'] = { body: { url: 'https://x.example/authorize' } };
    show('x', 'setup');
    type(await field(text.x.field.clientId.label), 'my-client-id');
    type(await field(text.x.field.clientSecret.label), 'my-client-secret');
    press(text.x.continue);
    await waitFor(() => expect(assign).toHaveBeenCalledWith('https://x.example/authorize'));
    expect(server.sent).toEqual([['POST', '/api/plugins/x/oauth/start', { workspace_id: WS, client_id: 'my-client-id', client_secret: 'my-client-secret' }]]);
  });

  it('signs in again with the app that is stored, without its secret', async () => {
    server.answers['/x/oauth/start'] = { body: { url: 'https://x.example/authorize' } };
    show('x', 'attention', { status: statusOf('x', true, { problem: 'x_keys_retiring' }) });
    await screen.findByText(text.errors.x_keys_retiring.title);
    fireEvent.click(screen.getAllByRole('button', { name: m.replace.signIn })[0]);
    const dialog = within(await screen.findByRole('dialog'));
    dialog.getByText('stored-client');
    fireEvent.click(dialog.getByRole('button', { name: text.x.continue }));
    await waitFor(() => expect(assign).toHaveBeenCalled());
    expect(server.sent[0][2]).toEqual({ workspace_id: WS });
  });

  it('stays, and says why, when signing in cannot start', async () => {
    server.answers['/x/oauth/start'] = { status: 502, body: { error: 'provider_unreachable' } };
    show('x', 'setup');
    type(await field(text.x.field.clientId.label), 'my-client-id');
    type(await field(text.x.field.clientSecret.label), 'my-client-secret');
    press(text.x.continue);
    await screen.findByText(fill(text.errors.provider_unreachable.title, { provider: text.x.name }));
    expect(assign).not.toHaveBeenCalled();
    expect((await field(text.x.field.clientSecret.label)).value).toBe('my-client-secret');
  });
});

describe('a connected account', () => {
  it('has its address for customers', async () => {
    show('whatsapp', 'active');
    expect((await field(m.account.link)).value).toBe('https://wa.me/16315550100');
  });

  it('shows what is still open at Meta until Meta has called the address', async () => {
    const waiting = { webhookVerifiedAt: null, lastInboundAt: null, problem: 'webhook_not_confirmed' };
    show('instagram', 'attention', { status: statusOf('instagram', true, waiting) });
    await screen.findByText(m.webhook.openTitle);
    await waitFor(async () => expect((await field(m.webhook.callbackUrl)).value).toBe('https://channels.example.com/hook'));
    expect((await field(m.webhook.verifyToken)).value).toBe('verify-me');
    screen.getByText(m.webhook.waiting);
  });

  it('is checked point by point, in words', async () => {
    server.answers['/diagnostics'] = {
      body: { connected: true, probeStatus: 'succeeded', probeError: null, webhookVerifiedAt: '2026-12-02T10:00:00Z', numberRegistered: true, accountSubscribed: false, pendingUpdateCount: 2, lastInboundAt: null },
    };
    show('whatsapp', 'active');
    await screen.findByText(m.care.title);
    press(m.care.check);
    await waitFor(() => expect(document.querySelector('[data-check-result]')).not.toBeNull());
    const marks = [...document.querySelectorAll('[data-check]')].map((row) => `${row.getAttribute('data-check')} ${row.getAttribute('data-mark')}`);
    expect(marks).toEqual(['credential good', 'webhook good', 'number good', 'account bad', 'waiting unknown', 'message unknown']);
    screen.getByText(text.errors.account_not_subscribed.title);
  });

  it('has the remedy beside the problem', async () => {
    show('instagram', 'attention', { status: statusOf('instagram', true, { problem: 'account_not_subscribed' }) });
    await screen.findByText(text.errors.account_not_subscribed.title);
    fireEvent.click(screen.getAllByRole('button', { name: m.care.repair })[0]);
    await waitFor(() => expect(world.toasts).toEqual([fill(m.care.repaired, { provider: text.instagram.name })]));
    expect(server.sent).toEqual([['POST', '/api/plugins/bot/instagram/reconnect', { workspace_id: WS }]]);
  });

  it('gets a new token in a dialog that closes once it is accepted', async () => {
    show('telegram', 'active');
    await screen.findByText(m.care.title);
    press(m.replace.token);
    const dialog = within(await screen.findByRole('dialog'));
    type(dialog.getByLabelText(text.telegram.field.bot_token.label), TOKEN);
    fireEvent.click(dialog.getByRole('button', { name: m.replace.submit }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(server.sent[0]).toEqual(['POST', '/api/plugins/bot/telegram/connect', { workspace_id: WS, bot_token: TOKEN }]);
  });

  it('can still be disconnected, and nothing else, when the plan has stopped it', async () => {
    show('telegram', 'stopped');
    await screen.findByText(m.care.title);
    for (const name of [m.care.check, m.care.repair, m.replace.token]) expect(screen.queryByRole('button', { name })).toBeNull();
    press(m.disconnect.action);
    const dialog = within(await screen.findByRole('alertdialog'));
    dialog.getByText(text.telegram.afterDisconnect);
    fireEvent.click(dialog.getByRole('button', { name: m.disconnect.action }));
    await waitFor(() => expect(world.toasts).toEqual([fill(m.disconnect.done, { provider: text.telegram.name })]));
    expect(server.sent).toEqual([['POST', '/api/plugins/bot/telegram/disconnect', { workspace_id: WS }]]);
  });
});

describe('the messages and the menu', () => {
  const save = () => screen.getByRole<HTMLButtonElement>('button', { name: m.save.save });
  const welcome = () => field(m.text.welcome);

  it('saves only the part that changed, and an emptied text as the one it started with', async () => {
    show('telegram', 'active', { section: 'messages' });
    type(await welcome(), 'Hello from the shop');
    type(await field(m.text.offlineNotice), '  ');
    fireEvent.click(save());
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    const starting = defaultTelegramSettings();
    expect(server.sent).toEqual([['PUT', '/api/plugins/settings', {
      workspace_id: WS, plugin_id: 'telegram',
      settings: { locales: { ...starting.locales, en: { ...starting.locales.en, welcome: 'Hello from the shop' } } },
    }]]);
  });

  it('shows what is typed at once, so the caret stays where it is', async () => {
    show('telegram', 'active', { section: 'messages' });
    const input = await welcome();
    type(input, 'Hello');
    expect(input.value).toBe('Hello');
    expect(save().disabled).toBe(false);
  });

  it('keeps what was typed when saving fails, and says why', async () => {
    server.answers['/settings'] = { status: 503, body: { error: 'service_not_ready' } };
    show('telegram', 'active', { section: 'messages' });
    type(await welcome(), 'Hello from the shop');
    fireEvent.click(save());
    expect((await screen.findByRole('alert')).textContent).toContain(text.errors.service_not_ready.title);
    expect((await welcome()).value).toBe('Hello from the shop');
    expect(save().disabled).toBe(false);
  });

  it('asks before unsaved changes are left behind', async () => {
    show('telegram', 'active', { section: 'messages' });
    const before = (await welcome()).value;
    expect(save().disabled).toBe(true);
    type(await welcome(), 'Hello from the shop');
    fireEvent.click(screen.getByRole('link', { name: 'elsewhere' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: m.leave.stay }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect((await welcome()).value).toBe('Hello from the shop');
    expect(screen.getByTestId('address').textContent).toBe('/acme/plugins/telegram');

    // Nothing is left to ask about once they are taken back.
    press(m.save.discard);
    expect((await welcome()).value).toBe(before);
    fireEvent.click(screen.getByRole('link', { name: 'elsewhere' }));
    expect(screen.getByTestId('address').textContent).toBe('/acme/inbox');
  });

  it('switches an entry of the menu off, and shows the menu without it', async () => {
    show('whatsapp', 'active', { section: 'menu' });
    fireEvent.click(await screen.findByRole('switch', { name: m.menu.faq }));
    expect(screen.queryByText(m.menu.faqPage)).toBeNull();
    fireEvent.click(save());
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0][2].settings).toEqual({ menu: { ...defaultTelegramSettings().menu, faqEnabled: false } });
  });

  it('says why the AI assistant would not answer', async () => {
    const status = statusOf('telegram', true);
    status.settings!.handlingMode = 'ai_first';
    status.aiAgent!.agentMode = 'suggest_only';
    show('telegram', 'active', { section: 'messages', status });
    await screen.findByText(m.ai.silent.suggests.title);
    screen.getByText(m.text.welcomeHint.ai);
  });

  it('is only read when the plan has stopped it', async () => {
    show('telegram', 'stopped', { section: 'messages' });
    expect((await welcome()).disabled).toBe(true);
    expect(screen.queryByRole('button', { name: m.save.save })).toBeNull();
  });
});

describe('the profile', () => {
  it('sends the provider what changed, then keeps it here', async () => {
    show('telegram', 'active', { section: 'profile' });
    type(await field(text.telegram.profile.name.label), ' Example support ');
    press(fill(m.profile.save, { provider: text.telegram.name }));
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    expect(server.sent.map(([method, path]) => `${method} ${path}`)).toEqual(['POST /api/plugins/bot/telegram/profile', 'PUT /api/plugins/settings']);
    expect(server.sent[0][2]).toEqual({ workspace_id: WS, name: 'Example support' });
  });

  it('keeps nothing here that the provider refused', async () => {
    server.answers['/profile'] = { status: 502, body: { error: 'provider_refused' } };
    show('telegram', 'active', { section: 'profile' });
    type(await field(text.telegram.profile.name.label), 'Example support');
    press(fill(m.profile.save, { provider: text.telegram.name }));
    await screen.findByRole('alert');
    expect(server.sent).toHaveLength(1);
  });

  it('has no name for WhatsApp, which Meta gives', async () => {
    show('whatsapp', 'active', { section: 'profile' });
    await field(text.whatsapp.profile.shortDescription.label);
    expect(document.getElementById('bot-profile-name')).toBeNull();
  });
});

describe('every page, in every language', () => {
  const PAGES: [PluginState, PluginPanelSection][] = [['setup', 'setup'], ['attention', 'setup'], ['active', 'messages'], ['active', 'menu'], ['active', 'profile']];

  it.each((['en', 'fa', 'tr'] as const).flatMap((locale) => BOT_PROVIDER_IDS.map((id) => [locale, id] as const)))(
    '%s %s shows no key, placeholder or code',
    async (locale, id) => {
      for (const [state, section] of PAGES) {
        if (!pluginSectionsOf(plugin(id, state)).includes(section)) continue;
        const { container, unmount } = show(id, state, {
          section, locale, status: statusOf(id, isPluginConnected(state), state === 'attention' ? { problem: 'credential_rejected' } : {}),
        });
        await waitFor(() => expect(container.querySelector('[aria-busy]')).toBeNull());
        await screen.findAllByRole('heading');
        const shown = container.textContent ?? '';
        expect(shown).not.toMatch(/\bplugins\.\w+/);
        expect(shown).not.toMatch(/\{\{|\}\}|undefined|credential_rejected/);
        unmount();
      }
    },
  );
});
