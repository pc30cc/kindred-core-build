/**
 * The panel of the five messengers: connecting each with what its own
 * dashboard shows, what is said when that is refused or slow, looking after
 * the connection, and the messages, menu and profile a member edits.
 *
 * @vitest-environment jsdom
 */
import { useCallback, useState } from 'react';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { onlineManager, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { GUIDE_LOADERS } from '@/features/plugins/guides';
import { hasUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { UnsavedGuard } from '@/features/plugins/messaging/LeaveGuard';
import { MessagingPanel } from '@/features/plugins/messaging/MessagingPanel';
import { canSetUp, pluginSectionsOf, type PluginPanelSection } from '@/features/plugins/panel';
import type { Locale } from '@/i18n/config';
import type { BotProviderId, PluginCatalogItem, TelegramSettings, TelegramStatus } from '@/lib/plugins-api';
import { defaultTelegramSettings } from '../../../server/services/channels/telegram/settings';
import { BOT_PROVIDER_IDS } from '../../../shared/channels/botProviders';
import { isPluginConnected, type PluginState } from '../../../shared/plugins/state';
import { statusOf } from './messengerStatus';
import { account, plugin, renderPages, TRANSLATIONS, WS } from './pluginsPages';

const world = vi.hoisted(() => ({ toasts: [] as string[], details: [] as (string | undefined)[] }));

vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en', 'fa', 'tr'] }) }));
vi.mock('@/lib/toast', () => {
  const say = (kind: string) => (text: string, options?: { description?: string }) => {
    world.toasts.push(`${kind}${text}`);
    world.details.push(options?.description);
  };
  return { toast: { success: say(''), error: say('error: '), info: say('info: ') } };
});

const text = TRANSLATIONS.en.plugins;
const m = text.messenger;
const fill = (sentence: string, params: Record<string, string | number>) =>
  Object.entries(params).reduce((all, [key, value]) => all.split(`{{${key}}}`).join(String(value)), sentence);

type Id = BotProviderId | 'x';
interface Answer { status?: number; body: unknown }

/** The server: one messenger's status, and what the calls that change something answer (status 0: nothing at all). */
const server = {
  status: {} as TelegramStatus,
  answers: {} as Record<string, Answer | Promise<Answer>>,
  sent: [] as [method: string, path: string, body: Record<string, unknown>][],
  read: [] as string[],
};
const NO_ANSWER: Answer = { status: 0, body: null };
/** An answer that breaks off on its way. */
const cutOff = () => new ReadableStream({ start: (answer) => answer.error(new TypeError('network error')) });
/** How often something was asked for. */
const asked = (end: string) => server.read.filter((path) => path.endsWith(end)).length;
const assign = vi.fn();
const changed = vi.fn();

const SECTIONS: readonly PluginPanelSection[] = ['setup', 'messages', 'menu', 'profile'];

/** A messenger's panel as its page holds it: one section at a time, and news from it means everything is read again. */
function Page({ item, section: first, finishing }: { item: PluginCatalogItem; section: PluginPanelSection; finishing: boolean }) {
  const client = useQueryClient();
  const [section, open] = useState(first);
  const onChanged = useCallback(async () => {
    changed();
    await client.invalidateQueries({ queryKey: ['plugins'] });
  }, [client]);
  return (
    <>
      <Link to="/acme/inbox">elsewhere</Link>
      <nav>{SECTIONS.map((key) => <button key={key} type="button" onClick={() => open(key)}>{`open ${key}`}</button>)}</nav>
      <MessagingPanel key={section} workspaceId={WS} plugin={item} section={section} canSetUp={canSetUp(item)} finishing={finishing} onChanged={onChanged} />
      <UnsavedGuard workspaceId={WS} provider={item.id} />
    </>
  );
}

function show(id: Id, state: PluginState, { section = 'setup', status, locale, over, finishing = false }: {
  section?: PluginPanelSection; status?: TelegramStatus; locale?: Locale; over?: Partial<PluginCatalogItem>; finishing?: boolean;
} = {}) {
  server.status = status ?? statusOf(id, isPluginConnected(state));
  const item = plugin(id, state, {
    ...(state === 'attention' && { accounts: [account({ problem: server.status.integration?.problem ?? null })] }),
    ...over,
  });
  return renderPages(`/acme/plugins/${id}`, { detail: <Page item={item} section={section} finishing={finishing} /> }, locale);
}

beforeEach(() => {
  Object.assign(server, { answers: {}, sent: [], read: [] });
  Object.assign(world, { toasts: [], details: [] });
  assign.mockClear();
  changed.mockClear();
  vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const { pathname } = new URL(String(input), 'http://localhost');
    const method = init?.method ?? 'GET';
    if (method === 'GET') server.read.push(pathname);
    else server.sent.push([method, pathname, JSON.parse(String(init?.body))]);
    const found = Object.entries(server.answers).find(([end]) => pathname.endsWith(end))?.[1];
    const { body, status = 200 } = found ? await found : { body: pathname.endsWith('/status') ? server.status : { ok: true } };
    if (status === 0) throw new TypeError('Failed to fetch');
    if (method === 'PUT' && status === 200) {
      // The API before this panel's takes every part of the settings as a whole.
      const { settings } = JSON.parse(String(init?.body)) as { settings: Partial<TelegramSettings> };
      server.status = { ...server.status, settings: { ...server.status.settings!, ...settings } };
    }
    return new Response(body instanceof ReadableStream ? body : JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  onlineManager.setOnline(true);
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

  it('brings its answer into view, and leaves the page alone when it opens on an old one', async () => {
    const shown: string[] = [];
    Element.prototype.scrollIntoView = function (this: Element) { shown.push(this.textContent ?? ''); };
    try {
      server.answers['/connect'] = { status: 400, body: { error: 'invalid_token' } };
      const page = show('telegram', 'setup');
      await enter('telegram');
      expect(shown).toEqual([]);
      press(m.connect.submit);
      await screen.findByText(text.errors.invalid_token.title);
      expect(shown).toHaveLength(2);
      expect(shown[0]).toContain(fill(m.connect.checking.title, { provider: text.telegram.name }));
      expect(shown[1]).toContain(text.errors.invalid_token.title);
      page.unmount();
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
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

  it('waits as long as it takes, and then says how it ended', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    server.answers['/operations/op1'] = { body: { id: 'op1', status: 'running', errorCode: null } };
    show('telegram', 'setup', { status: { ...statusOf('telegram', false), connecting: { operationId: 'op1' } } });
    await screen.findByText(fill(m.connect.finishing.title, { provider: text.telegram.name }));
    await waitFor(() => expect(asked('/operations/op1')).toBe(1));

    vi.setSystemTime(Date.now() + 10 * 60_000);
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() => expect(asked('/operations/op1')).toBe(2));
    server.status = statusOf('telegram', true);
    server.answers['/operations/op1'] = { body: { id: 'op1', status: 'succeeded', errorCode: null } };
    await act(() => vi.advanceTimersByTimeAsync(2_000));
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name: text.telegram.name })]));
  });

  it('has the whole page read again, once, when it was connected while nobody was here', async () => {
    show('telegram', 'setup', { status: statusOf('telegram', true) });
    await waitFor(() => expect(changed).toHaveBeenCalled());
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 50)); });
    expect(changed).toHaveBeenCalledTimes(1);
  });

  it('looks at Meta’s side again by itself while the address is being entered there', async () => {
    const every = vi.spyOn(window, 'setInterval');
    show('whatsapp', 'setup', { status: statusOf('whatsapp', false, { status: 'pending' }) });
    await screen.findByText(m.webhook.waiting);
    expect(every.mock.calls.map(([, ms]) => ms)).toContain(10_000);
  });
});

describe('a connect whose answer is lost', () => {
  it.each([
    ['on the way', NO_ANSWER],
    ['half-way', { body: cutOff() }],
    ['behind the page of a proxy', { status: 504, body: '<html>Gateway timeout</html>' }],
  ])('%s is a success when it went through', async (_where, answer) => {
    server.answers['/connect'] = answer;
    show('telegram', 'setup');
    await enter('telegram');
    server.status = statusOf('telegram', true);
    press(m.connect.submit);
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name: text.telegram.name })]));
    expect(world.details).toEqual([fill(m.connect.connectedAs, { account: '\u2068@example_shop\u2069' })]);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('is waited for while the channels service is still at it', async () => {
    let finish = (_: Answer) => {};
    server.answers['/connect'] = { status: 502, body: 'Bad gateway' };
    server.answers['/operations/op1'] = new Promise<Answer>((resolve) => { finish = resolve; });
    show('telegram', 'active');
    await screen.findByText(m.care.title);
    press(m.replace.token);
    const dialog = within(await screen.findByRole('dialog'));
    type(dialog.getByLabelText(text.telegram.field.bot_token.label), TOKEN);
    server.status = { ...statusOf('telegram', true), connecting: { operationId: 'op1' } };
    fireEvent.click(dialog.getByRole('button', { name: m.replace.submit }));
    await dialog.findByText(fill(m.connect.finishing.title, { provider: text.telegram.name }));

    server.status = statusOf('telegram', true);
    await act(async () => finish({ body: { id: 'op1', status: 'succeeded', errorCode: null } }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(world.toasts).toEqual([fill(text.page.connected, { name: text.telegram.name })]);
  });

  it('says that nobody answered when nothing came of it', async () => {
    server.answers['/connect'] = { status: 502, body: 'Bad gateway' };
    show('telegram', 'setup');
    await enter('telegram');
    press(m.connect.submit);
    await screen.findByText(text.errors.generic.title);
    expect(world.toasts).toEqual([]);
    expect((await field(text.telegram.field.bot_token.label)).value).toBe(TOKEN);
  });

  it('is not taken for a success when the account was connected before', async () => {
    server.answers['/connect'] = NO_ANSWER;
    show('telegram', 'active');
    await screen.findByText(m.care.title);
    press(m.replace.token);
    const dialog = within(await screen.findByRole('dialog'));
    type(dialog.getByLabelText(text.telegram.field.bot_token.label), TOKEN);
    fireEvent.click(dialog.getByRole('button', { name: m.replace.submit }));
    await dialog.findByText(text.errors.network.title);
    expect(world.toasts).toEqual([]);
  });
});

describe('while the written guide is still loading', () => {
  it('can be filled in after a moment, and the field stays under the hands typing in it when the steps arrive', async () => {
    const guide = await GUIDE_LOADERS.en.instagram();
    let arrive = (_: typeof guide) => {};
    vi.spyOn(GUIDE_LOADERS.en, 'instagram').mockReturnValue(new Promise((resolve) => { arrive = resolve; }));
    vi.useFakeTimers({ shouldAdvanceTime: true });
    show('instagram', 'setup');
    await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).not.toBeNull());
    await act(() => vi.advanceTimersByTimeAsync(4_000));
    const pageId = await field(text.instagram.field.page_id.label);
    pageId.focus();
    type(pageId, '102290129340398');
    expect(screen.queryByText(text.guide.steps)).toBeNull();
    arrive(guide);
    await screen.findByText(text.guide.steps);
    expect(document.activeElement).toBe(pageId);
    expect(pageId.value).toBe('102290129340398');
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

  it('says why it was not connected while nobody was here', async () => {
    show('x', 'setup', { status: statusOf('x', false, { status: 'error', lastErrorCode: 'x_dm_permission_missing' }) });
    await screen.findByText(text.errors.x_dm_permission_missing.title);
  });

  it('is not sent there again while the page finishes the sign-in it came back from', async () => {
    const before = { ...statusOf('x', false, { status: 'error', lastErrorCode: 'x_dm_permission_missing' }), connecting: { operationId: 'op1' } };
    show('x', 'setup', { finishing: true, status: before });
    await field(text.x.field.clientId.label);
    expect(screen.getByRole<HTMLButtonElement>('button', { name: text.x.continue }).disabled).toBe(true);
    // The page says what is going on, and waits for the answer: here it is neither said nor asked again.
    expect(screen.queryByText(text.errors.x_dm_permission_missing.title)).toBeNull();
    expect(screen.queryByText(fill(m.connect.finishing.title, { provider: text.x.name }))).toBeNull();
    expect(asked('/operations/op1')).toBe(0);
  });

  it('has a way back to the app that is stored', async () => {
    show('x', 'setup', { status: { ...statusOf('x', false), signIn: { callbackUrl: 'https://api.example.com/x/callback', clientId: 'stored-client' } } });
    await screen.findByText('stored-client');
    const toggle = screen.getByRole('button', { name: text.x.anotherApp });
    toggle.focus();
    fireEvent.click(toggle);
    await field(text.x.field.clientId.label);
    press(text.x.savedApp);
    expect(screen.queryByLabelText(text.x.field.clientId.label)).toBeNull();
    // The one button for both ways, so the keyboard stays on it.
    expect(document.activeElement).toBe(screen.getByRole('button', { name: text.x.anotherApp }));
    press(text.x.continue);
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0][2]).toEqual({ workspace_id: WS });
  });

  it('calls nothing missing in another app before that was tried', async () => {
    server.answers['/x/oauth/start'] = { status: 502, body: { error: 'provider_unreachable' } };
    show('x', 'setup', { status: { ...statusOf('x', false), signIn: { callbackUrl: 'https://api.example.com/x/callback', clientId: 'stored-client' } } });
    await screen.findByText('stored-client');
    press(text.x.continue);
    await screen.findByText(fill(text.errors.provider_unreachable.title, { provider: text.x.name }));
    press(text.x.anotherApp);
    await field(text.x.field.clientId.label);
    expect(screen.queryByText(text.field.required)).toBeNull();
    press(text.x.continue);
    expect(screen.getAllByText(text.field.required)).toHaveLength(2);
  });

  it('puts the keyboard where something is missing', async () => {
    show('x', 'setup');
    type(await field(text.x.field.clientId.label), 'my-client-id');
    press(text.x.continue);
    screen.getByText(text.field.required);
    await waitFor(async () => expect(document.activeElement).toBe(await field(text.x.field.clientSecret.label)));
    expect(server.sent).toEqual([]);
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

  it('keeps the last steps until a first message has come: Meta confirms the address before "messages" is switched on', async () => {
    const steps = () => [...document.querySelectorAll('[data-setup-step]')];
    const confirmed = { webhookVerifiedAt: '2026-12-02T10:00:00Z', problem: null };
    const page = show('whatsapp', 'active', { status: statusOf('whatsapp', true, { ...confirmed, lastInboundAt: null }) });
    await screen.findByText(m.webhook.testTitle);
    await waitFor(() => expect(steps().map((step) => step.getAttribute('data-setup-step'))).toEqual(['webhook', '2']));
    // The address is behind the owner: a tick instead of its number.
    expect(steps()[0].querySelector('svg')).not.toBeNull();
    expect(steps()[0].firstElementChild!.nextElementSibling!.textContent).toBe('');
    expect(screen.queryByText(m.webhook.title)).toBeNull();
    page.unmount();

    show('whatsapp', 'active', { status: statusOf('whatsapp', true, { ...confirmed, lastInboundAt: '2026-12-02T10:05:00Z' }) });
    await screen.findByText(m.webhook.title);
    expect(screen.queryByText(m.webhook.testTitle)).toBeNull();
    expect(steps()).toEqual([]);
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

  it('forgets what a check said about the token that was replaced', async () => {
    server.answers['/diagnostics'] = { body: { connected: true, probeStatus: 'failed', probeError: 'token_invalid' } };
    show('telegram', 'active');
    await screen.findByText(m.care.title);
    press(m.care.check);
    await waitFor(() => expect(document.querySelector('[data-check="credential"][data-mark="bad"]')).not.toBeNull());

    press(m.replace.token);
    const dialog = within(await screen.findByRole('dialog'));
    type(dialog.getByLabelText(text.telegram.field.bot_token.label), TOKEN);
    fireEvent.click(dialog.getByRole('button', { name: m.replace.submit }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(document.querySelector('[data-check-result]')).toBeNull();
  });

  it('gives the keyboard back to the button that opened the dialog', async () => {
    show('telegram', 'active');
    await screen.findByText(m.care.title);
    const button = screen.getByRole('button', { name: m.replace.token });
    button.focus();
    fireEvent.click(button);
    await screen.findByRole('dialog');
    await waitFor(() => expect(document.activeElement).not.toBe(button));
    fireEvent.keyDown(document.activeElement!, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    await waitFor(() => expect(document.activeElement).toBe(button));
  });

  it.each(['telegram', 'x'] as const)('says of %s that a new sign-in switches it on again', async (id) => {
    const again = fill(m.replace.switchesOn, { provider: text[id].name });
    const open = async (state: PluginState) => {
      const page = show(id, state);
      await screen.findByText(m.care.title);
      press(id === 'x' ? m.replace.signIn : m.replace.token);
      return { page, dialog: within(await screen.findByRole('dialog')) };
    };
    const on = await open('active');
    expect(on.dialog.queryByText(again)).toBeNull();
    on.page.unmount();
    (await open('paused')).dialog.getByText(again);
  });

  it('is looked after also while nothing new can be connected', async () => {
    show('telegram', 'active', { over: { blockedReason: 'maintenance_mode', maintenanceMode: true } });
    await screen.findByText(m.care.title);
    expect(screen.queryByRole('button', { name: m.replace.token })).toBeNull();
    press(m.care.repair);
    await waitFor(() => expect(world.toasts).toEqual([fill(m.care.repaired, { provider: text.telegram.name })]));
    screen.getByRole('button', { name: m.disconnect.action });
  });

  it('is offered no new token while nothing can be connected, and still a check or a repair', async () => {
    const over = { blockedReason: 'maintenance_mode', maintenanceMode: true } as const;
    const remedy = (title: string) => within(screen.getByText(title).closest<HTMLElement>('[data-plugin-notice]')!).queryAllByRole('button').map((button) => button.textContent);

    const withdrawn = show('telegram', 'attention', { over, status: statusOf('telegram', true, { problem: 'credential_rejected' }) });
    const title = fill(text.errors.credential_rejected.title, { provider: text.telegram.name });
    await screen.findByText(title);
    expect(remedy(title)).toEqual([]);
    withdrawn.unmount();

    show('instagram', 'attention', { over, status: statusOf('instagram', true, { problem: 'account_not_subscribed' }) });
    await screen.findByText(text.errors.account_not_subscribed.title);
    expect(remedy(text.errors.account_not_subscribed.title)).toEqual([m.care.repair]);
  });

  describe('disconnecting', () => {
    const disconnect = async (before = () => {}) => {
      show('telegram', 'active');
      await screen.findByText(m.care.title);
      before();
      press(m.disconnect.action);
      fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: m.disconnect.action }));
    };

    it.each([
      ['it can be', 'active', {}, true],
      ['the platform takes nothing new', 'active', { blockedReason: 'maintenance_mode', maintenanceMode: true }, false],
      ['the plan has stopped it', 'stopped', {}, false],
    ] as const)('promises that it can be connected again only while that is so: %s', async (_what, state, over, again) => {
      show('telegram', state, { over });
      await screen.findByText(m.care.title);
      expect(!!screen.queryByText(fill(m.disconnect.hint, { provider: text.telegram.name }))).toBe(again);
      press(m.disconnect.action);
      const dialog = within(await screen.findByRole('alertdialog'));
      expect(!!dialog.queryByText(m.disconnect.hintBlocked)).toBe(!again);
    });

    it('is done when only the answer was lost', async () => {
      server.answers['/disconnect'] = { status: 504, body: 'Gateway timeout' };
      await disconnect();
      server.status = statusOf('telegram', false, { status: 'disconnected' });
      await waitFor(() => expect(world.toasts).toEqual([fill(m.disconnect.done, { provider: text.telegram.name })]));
    });

    it('says why it was refused, and has the state read again', async () => {
      server.answers['/disconnect'] = { status: 409, body: { error: 'operation_in_flight' } };
      await disconnect();
      await waitFor(() => expect(world.toasts).toEqual([`error: ${fill(text.errors.operation_in_flight.title, { provider: text.telegram.name })}`]));
      expect(changed).toHaveBeenCalled();
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    });

    it('fails at once without a connection, and is not done later by itself', async () => {
      server.answers['/disconnect'] = NO_ANSWER;
      await disconnect(() => onlineManager.setOnline(false));
      await waitFor(() => expect(world.toasts).toEqual([`error: ${text.errors.network.title}`]));
      await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    });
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

/** What a colleague saved in another browser after this page was opened. */
function savedElsewhere(change: (settings: TelegramSettings) => void) {
  const settings = structuredClone(server.status.settings!);
  change(settings);
  server.status = { ...server.status, settings };
}

/** The answer to a call, given when the test says so. */
function answerLater(end: string) {
  let give = (_: Answer) => {};
  server.answers[end] = new Promise<Answer>((resolve) => { give = resolve; });
  return (answer: Answer) => act(async () => give(answer));
}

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

  it('names the code of a refusal without words, for our support', async () => {
    server.answers['/settings'] = { status: 500, body: { error: 'something_new' } };
    show('telegram', 'active', { section: 'messages' });
    type(await welcome(), 'Hello from the shop');
    fireEvent.click(save());
    const { title, body } = text.errors.generic;
    expect((await screen.findByRole('alert')).textContent).toBe(`${title}. ${body}${fill(text.page.errorCode, { code: 'something_new' })}`);
  });

  it('offers to sign in again, beside what was typed, when the session has ended', async () => {
    server.answers['/settings'] = { status: 401, body: { error: 'Unauthorized' } };
    show('telegram', 'active', { section: 'messages' });
    type(await welcome(), 'Hello from the shop');
    fireEvent.click(save());
    const link = await screen.findByRole('link', { name: TRANSLATIONS.en.auth.login });
    // In a tab of its own: this one still holds the text.
    expect(link.getAttribute('target')).toBe('_blank');
    expect(link.getAttribute('href')).toContain('/auth/login');
  });

  it('takes nothing back that a colleague saved meanwhile', async () => {
    show('telegram', 'active', { section: 'messages' });
    type(await field(m.text.offlineNotice), 'We are back at nine');
    savedElsewhere(({ locales, menu }) => {
      locales.en.welcome = 'Hello from a colleague';
      locales.fa.welcome = 'سلام از همکار';
      menu.faqEnabled = false;
    });
    fireEvent.click(save());
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    const { locales, menu } = server.status.settings!;
    expect([locales.en.welcome, locales.fa.welcome, locales.en.offlineNotice]).toEqual(['Hello from a colleague', 'سلام از همکار', 'We are back at nine']);
    expect(menu.faqEnabled).toBe(false);
    expect((await welcome()).value).toBe('Hello from a colleague');
  });

  it('keeps what is typed while a save is running, for the next one', async () => {
    show('telegram', 'active', { section: 'messages' });
    const before = (await field(m.text.offlineNotice)).value;
    const answer = answerLater('/settings');
    type(await welcome(), 'Hello');
    type(await field(m.text.offlineNotice), 'We are away');
    fireEvent.click(save());
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(save().disabled).toBe(true);
    type(await welcome(), 'Hello there');
    // Back to the text of before, which this save is about to replace.
    type(await field(m.text.offlineNotice), before);
    press('open menu');
    type(await field(m.text.menuTitle), 'Our menu');

    await answer({ body: { ok: true } });
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    expect((await field(m.text.menuTitle)).value).toBe('Our menu');
    expect(save().disabled).toBe(false);
    press('open messages');
    expect((await welcome()).value).toBe('Hello there');
    expect((await field(m.text.offlineNotice)).value).toBe(before);

    delete server.answers['/settings'];
    fireEvent.click(save());
    await waitFor(() => expect(world.toasts).toHaveLength(2));
    const { en } = server.status.settings!.locales;
    expect([en.welcome, en.offlineNotice, en.menuTitle]).toEqual(['Hello there', before, 'Our menu']);
    expect(save().disabled).toBe(true);
  });

  it('never shows the old text between the save and what is saved', async () => {
    show('telegram', 'active', { section: 'messages' });
    const input = await welcome();
    type(input, 'Hello from the shop');
    const written = vi.spyOn(input, 'value', 'set');
    fireEvent.click(save());
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    await waitFor(() => expect(asked('/status')).toBe(3));
    expect(written.mock.calls.flat().filter((value) => value !== 'Hello from the shop')).toEqual([]);
  });

  it.each(['menu', 'setup'] as const)('tells why a save was refused also when "%s" is open by then', async (section) => {
    show('telegram', 'active', { section: 'messages' });
    const answer = answerLater('/settings');
    type(await welcome(), 'Hello from the shop');
    fireEvent.click(save());
    await waitFor(() => expect(server.sent).toHaveLength(1));
    press(`open ${section}`);
    await answer({ status: 503, body: { error: 'service_not_ready' } });
    await waitFor(() => expect(world.toasts).toEqual([`error: ${text.errors.service_not_ready.title}`]));

    press('open messages');
    expect((await screen.findByRole('alert')).textContent).toContain(text.errors.service_not_ready.title);
    expect((await welcome()).value).toBe('Hello from the shop');
  });

  it('is changed and saved also while nothing new can be connected', async () => {
    show('telegram', 'active', { section: 'messages', over: { blockedReason: 'maintenance_mode', maintenanceMode: true } });
    expect((await welcome()).disabled).toBe(false);
    type(await welcome(), 'Hello from the shop');
    fireEvent.click(save());
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    press('open profile');
    expect((await field(text.telegram.profile.name.label)).disabled).toBe(false);
  });

  it('asks before unsaved changes are left behind', async () => {
    show('telegram', 'active', { section: 'messages' });
    const before = (await welcome()).value;
    expect(save().disabled).toBe(true);
    type(await welcome(), 'Hello from the shop');
    // The panel's own gate asks at Back and at a sign-out.
    expect(hasUnsavedChanges()).toBe(true);
    fireEvent.click(screen.getByRole('link', { name: 'elsewhere' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: m.leave.stay }));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
    expect((await welcome()).value).toBe('Hello from the shop');
    expect(screen.getByTestId('address').textContent).toBe('/acme/plugins/telegram');

    // Nothing is left to ask about once they are taken back.
    press(m.save.discard);
    expect((await welcome()).value).toBe(before);
    expect(hasUnsavedChanges()).toBe(false);
    fireEvent.click(screen.getByRole('link', { name: 'elsewhere' }));
    expect(screen.getByTestId('address').textContent).toBe('/acme/inbox');
  });

  it('asks once: left for the link, nothing holds the next page back', async () => {
    show('telegram', 'active', { section: 'messages' });
    type(await welcome(), 'Hello from the shop');
    fireEvent.click(screen.getByRole('link', { name: 'elsewhere' }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: m.leave.leave }));
    expect(screen.getByTestId('address').textContent).toBe('/acme/inbox');
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('switches an entry of the menu off, and shows the menu without it', async () => {
    show('whatsapp', 'active', { section: 'menu' });
    fireEvent.click(await screen.findByRole('switch', { name: m.menu.faq }));
    expect(screen.queryByText(m.menu.faqPage)).toBeNull();
    fireEvent.click(save());
    await waitFor(() => expect(server.sent).toHaveLength(1));
    expect(server.sent[0][2].settings).toEqual({ menu: { ...defaultTelegramSettings().menu, faqEnabled: false } });
  });

  it('shows a name as it stands on the customer’s button, and says where a long one is cut', async () => {
    const saysCut = (id: BotProviderId) => screen.queryByText(fill(m.menu.buttonsHint, { provider: text[id].name })) !== null;
    const named = (id: BotProviderId) => {
      const status = statusOf(id, true);
      status.settings!.commandLocales.en.faq = 'Frequently asked questions';
      return show(id, 'active', { section: 'menu', status });
    };
    const { unmount } = named('whatsapp');
    await screen.findByText('❓ Frequently asked…');
    expect(saysCut('whatsapp')).toBe(true);
    unmount();
    named('telegram');
    await screen.findByText('❓ Frequently asked questions');
    expect(saysCut('telegram')).toBe(false);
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

  it('takes nothing back that a colleague saved meanwhile', async () => {
    show('telegram', 'active', { section: 'profile' });
    type(await field(text.telegram.profile.name.label), 'Example support');
    savedElsewhere(({ profile }) => { profile.description = 'Written by a colleague'; });
    press(fill(m.profile.save, { provider: text.telegram.name }));
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    expect(server.sent[0][2]).toEqual({ workspace_id: WS, name: 'Example support' });
    expect(server.status.settings!.profile).toMatchObject({ name: 'Example support', description: 'Written by a colleague' });
  });

  it('keeps what is typed while Telegram is being told', async () => {
    const answer = answerLater('/profile');
    show('telegram', 'active', { section: 'profile' });
    type(await field(text.telegram.profile.name.label), 'Example');
    press(fill(m.profile.save, { provider: text.telegram.name }));
    await waitFor(() => expect(server.sent).toHaveLength(1));
    type(await field(text.telegram.profile.description.label), 'We answer from nine to five.');
    await answer({ body: { ok: true } });
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    expect((await field(text.telegram.profile.name.label)).value).toBe('Example');
    expect((await field(text.telegram.profile.description.label)).value).toBe('We answer from nine to five.');
    expect(screen.getByRole<HTMLButtonElement>('button', { name: fill(m.profile.save, { provider: text.telegram.name }) }).disabled).toBe(false);
  });

  /** The page of an account whose three texts are saved. */
  const showSaved = (id: BotProviderId) => {
    const status = statusOf(id, true);
    Object.assign(status.settings!.profile, { name: 'Example', shortDescription: 'Shoes and more', description: 'We answer from nine to five.' });
    show(id, 'active', { section: 'profile', status });
    return () => press(fill(m.profile.save, { provider: text[id].name }));
  };

  it('has an emptied description taken away at Telegram too', async () => {
    const save = showSaved('telegram');
    type(await field(text.telegram.profile.description.label), ' ');
    save();
    await waitFor(() => expect(world.toasts).toEqual([m.save.done]));
    expect(server.sent.map(([method, , body]) => [method, body.description ?? (body.settings as TelegramSettings).profile.description])).toEqual([['POST', ''], ['PUT', '']]);
    expect(world.details).toEqual([fill(m.profile.delay, { provider: text.telegram.name })]);
  });

  it.each([
    ['telegram', text.telegram.profile.name.label],
    ['whatsapp', text.whatsapp.profile.description.label],
  ] as const)('%s: puts back "%s", which cannot be empty there, and promises nothing', async (id, label) => {
    const save = showSaved(id);
    const before = (await field(label)).value;
    type(await field(label), '');
    save();
    await waitFor(() => expect(world.toasts).toEqual([`info: ${fill(m.profile.putBack, { field: label })}`]));
    expect((await field(label)).value).toBe(before);
    expect(server.sent).toEqual([]);
    expect(world.details).toEqual([undefined]);
  });

  it('has no name for WhatsApp, which Meta gives', async () => {
    show('whatsapp', 'active', { section: 'profile' });
    await field(text.whatsapp.profile.shortDescription.label);
    expect(document.getElementById('bot-profile-name')).toBeNull();
  });

  it('says where the rest is changed, with the command or the page for it', async () => {
    const { unmount } = show('telegram', 'active', { section: 'profile' });
    expect((await screen.findByText('/setuserpic')).tagName).toBe('CODE');
    unmount();
    show('whatsapp', 'active', { section: 'profile' });
    expect((await screen.findByRole<HTMLAnchorElement>('link', { name: 'WhatsApp Manager' })).href).toBe('https://business.facebook.com/wa/manage/home/');
  });
});

describe('every page, in every language', () => {
  const PAGES: [PluginState, PluginPanelSection][] = [['setup', 'setup'], ['attention', 'setup'], ['active', 'messages'], ['active', 'menu'], ['active', 'profile']];

  it.each((['en', 'fa', 'tr'] as const).flatMap((locale) => BOT_PROVIDER_IDS.map((id) => [locale, id] as const)))(
    '%s %s shows no key, placeholder, mark or code',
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
        expect(shown).not.toMatch(/\{\{|\}\}|\*\*|`|\]\(|undefined|credential_rejected/);
        // A heading is read to its end, also on a small phone.
        expect(container.querySelector('[data-cc-heading-title].truncate')).toBeNull();
        unmount();
      }
    },
  );
});
