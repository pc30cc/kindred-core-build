/**
 * A plugin's page, whichever plugin it is: what it is here, the way from
 * installing to ready, switching off, removing, the guide and the activity.
 * The plugins' own panels have their own tests; here each is a stand-in that
 * says which section it was asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { onlineManager, useQuery } from '@tanstack/react-query';
import PluginDetailPage from '@/pages/app/PluginDetailPage';
import PluginsPage from '@/pages/app/PluginsPage';
import type { PluginPanelProps } from '@/features/plugins/panel';
import { clearEffectiveEntitlementsCache } from '@/hooks/useEntitlements';
import { useI18n } from '@/i18n';
import type { Locale } from '@/i18n/config';
import type { PluginCatalogItem, PluginLogEntry } from '@/lib/plugins-api';
import type { PluginState } from '../../../shared/plugins/state';
import { account, api, browser, fakeFetch, fromOldCore, plugin, renderPages, TRANSLATIONS } from './pluginsPages';

interface ToastOptions { description?: string; action?: { label: string } }
const world = vi.hoisted(() => ({ toasts: [] as string[], refusals: [] as ToastOptions[], mailForgotten: [] as string[] }));

vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }) }));
vi.mock('@/lib/emailCache', () => ({ clearWorkspaceEmailCache: async (workspaceId: string) => { world.mailForgotten.push(workspaceId); } }));
vi.mock('@/lib/toast', () => ({
  toast: {
    success: (text: string) => world.toasts.push(text),
    error: (text: string, options: ToastOptions) => {
      world.toasts.push(`error: ${text}`);
      world.refusals.push(options);
    },
  },
}));

const panel = vi.hoisted(() => (name: string) => ({ section, canSetUp, finishing, onChanged }: PluginPanelProps) => (
  <>
    <div data-testid="panel">{`${name} ${section}${canSetUp ? '' : ' (closed)'}${finishing ? ' (wait)' : ''}`}</div>
    <input aria-label="the token" />
    <button type="button" onClick={() => void onChanged()}>something changed</button>
  </>
));
vi.mock('@/features/plugins/messaging/MessagingPanel', () => ({ MessagingPanel: panel('messaging') }));
vi.mock('@/features/plugins/mail/MailboxPanel', () => ({ MailboxPanel: panel('mail') }));
vi.mock('@/components/plugins/WooCommerceConfigPanel', () => ({ WooCommerceConfigPanel: panel('woocommerce') }));
vi.mock('@/components/plugins/WhmcsConfigPanel', () => ({ WhmcsConfigPanel: panel('whmcs') }));
vi.mock('@/components/plugins/OpenCartConfigPanel', () => ({ OpenCartConfigPanel: panel('opencart') }));

const text = TRANSLATIONS.en.plugins;
const fill = (sentence: string, params: Record<string, string>) =>
  Object.entries(params).reduce((all, [key, value]) => all.split(`{{${key}}}`).join(value), sentence);

beforeEach(() => {
  Object.assign(api, { plugins: [], logs: [], writes: [], refuse: {} });
  Object.assign(world, { toasts: [], refusals: [], mailForgotten: [] });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  onlineManager.setOnline(true);
});

/** What the panel has around the page: its menu, read again with every change but more slowly than the plugins, and its languages. */
function Around() {
  useQuery({ queryKey: ['sidebar-plugin-channels', 'ws-1'], queryFn: () => new Promise((resolve) => { setTimeout(() => resolve([]), 300); }) });
  const { setLocale } = useI18n();
  return <button type="button" onClick={() => setLocale('en', { remember: false })}>in English</button>;
}

function open(id: string, state: PluginState, { search = '', locale, over }: { search?: string; locale?: Locale; over?: Partial<PluginCatalogItem> } = {}) {
  api.plugins = [plugin(id, state, over)];
  return renderPages(`/acme/plugins/${id}${search}`, { detail: <><Around /><PluginDetailPage /></> }, locale);
}
const address = () => screen.getByTestId('address').textContent;
const sections = () => screen.queryAllByRole('tab').map((tab) => tab.textContent);
const tab = (name: string) => fireEvent.mouseDown(screen.getByRole('tab', { name }));
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));
/** A press by keyboard: the button has the focus. */
async function pressFocused(role: 'button' | 'switch', name?: string) {
  const button = await screen.findByRole(role, { name });
  button.focus();
  fireEvent.click(button);
  return button;
}
async function remove() {
  fireEvent.click(await screen.findByRole('button', { name: text.remove.action }));
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: text.remove.confirm }));
}

describe('getting there', () => {
  it('says plainly that a plugin is not there', async () => {
    renderPages('/acme/plugins/nothing', { detail: <PluginDetailPage /> });
    await screen.findByText(text.page.notFound);
  });

  it('offers to read it again when it could not be read', async () => {
    api.refuse = { '/catalog': { status: 500, body: { error: 'boom' } } };
    open('telegram', 'active');
    const retry = await screen.findByRole('button', { name: text.list.retry });
    api.refuse = {};
    fireEvent.click(retry);
    await screen.findByRole('heading', { level: 1, name: 'Telegram' });
  });

  it('says so while an API from before this panel answers, and comes by itself once the new one does', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.plugins = [fromOldCore(plugin('telegram', 'active'))];
    renderPages('/acme/plugins/telegram', { detail: <PluginDetailPage /> });
    await screen.findByText(text.list.loadFailed);
    api.plugins = [plugin('telegram', 'active')];
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await screen.findByRole('heading', { level: 1, name: 'Telegram' });
  });

  it('is drawn also in a state this panel has no word for yet', async () => {
    open('telegram', 'archived' as PluginState);
    await screen.findByRole('heading', { level: 1, name: 'Telegram' });
  });

  it('leads back to the list', async () => {
    open('telegram', 'active');
    expect((await screen.findByRole('link', { name: text.page.back })).getAttribute('href')).toBe('/acme/plugins');
  });
});

describe('installing', () => {
  it('goes from Install to the set-up on the same page', async () => {
    open('telegram', 'available');
    const steps = within(await screen.findByRole('list', { name: text.flow.label }));
    expect(steps.getAllByRole('listitem')[0].getAttribute('aria-current')).toBe('step');
    expect(screen.queryByTestId('panel')).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: text.install.action }));
    expect((await screen.findByTestId('panel')).textContent).toBe('messaging setup');
    expect(api.writes).toEqual(['install telegram']);
    expect(world.toasts).toEqual([fill(text.install.done, { name: 'Telegram' })]);
    expect(screen.getAllByRole('listitem').find((step) => step.getAttribute('aria-current') === 'step')?.textContent).toContain(text.flow.connect);
    expect(sections()).toEqual([text.section.setup, text.section.guide]);
  });

  it('keeps what was typed while the guide is looked at', async () => {
    open('whatsapp', 'setup');
    const field = await screen.findByLabelText<HTMLInputElement>('the token');
    fireEvent.change(field, { target: { value: 'EAAG-pasted' } });
    tab(text.section.guide);
    await screen.findByText(text.guide.benefits);
    // Out of sight for everyone, also for the guide that waits for an open dialog.
    expect(field.closest<HTMLElement>('[role="tabpanel"]').hidden).toBe(true);
    tab(text.section.setup);
    expect(screen.getByLabelText<HTMLInputElement>('the token').value).toBe('EAAG-pasted');
    expect(field.closest<HTMLElement>('[role="tabpanel"]').hidden).toBe(false);
  });

  it('says why when it cannot be installed', async () => {
    api.refuse = { '/install': { status: 409, body: { error: 'maintenance_mode' } } };
    open('telegram', 'available');
    fireEvent.click(await screen.findByRole('button', { name: text.install.action }));
    await waitFor(() => expect(world.toasts).toEqual([`error: ${fill(text.errors.maintenance_mode.title, { provider: 'Telegram' })}`]));
  });

  it("opens a store's set-up at once: it is installed on the shop's own site", async () => {
    open('whmcs', 'available');
    expect((await screen.findByTestId('panel')).textContent).toBe('whmcs setup');
    expect(screen.queryByRole('button', { name: text.install.action })).toBeNull();
    expect(screen.queryByText(text.remove.title)).toBeNull();
    expect(screen.getByText(text.flow.installOnSite)).toBeTruthy();
    // The version of the package the shop installs, to compare with its own.
    expect(document.querySelector('[data-plugin-version]')?.textContent).toContain('1.2.3');
  });

  it.each([
    ['telegram', 'messaging'], ['gmail', 'mail'], ['yahoomail', 'mail'], ['woocommerce', 'woocommerce'], ['whmcs', 'whmcs'], ['opencart', 'opencart'],
  ])('%s has its own panel', async (id, name) => {
    open(id, 'active');
    expect((await screen.findByTestId('panel')).textContent).toBe(`${name} setup`);
  });
});

describe('connected', () => {
  it.each([
    ['telegram', ['connection', 'messages', 'menu', 'profile', 'activity', 'guide']],
    ['bale', ['connection', 'messages', 'menu', 'activity', 'guide']],
    ['x', ['connection', 'messages', 'activity', 'guide']],
    // Gmail is read and answered at Google itself: there is no activity of it to list.
    ['gmail', ['connection', 'guide']],
    ['yahoomail', ['connection', 'activity', 'guide']],
    ['whmcs', ['connection', 'guide']],
  ] as const)('%s has the sections it needs', async (id, keys) => {
    open(id, 'active');
    await screen.findByTestId('panel');
    expect(sections()).toEqual(keys.map((key) => text.section[key]));
  });

  it.each([
    ['this workspace’s plan has a part of it', { widget_coupons: { value: true } }, {}, true],
    ['a plan on sale has a part of it', {}, { widget_product_cards: true }, true],
    ['no plan has any of it', {}, { widget_product_cards: false, commerce: true }, false],
  ] as const)('a store’s guide tells of shopping in the chat only where it can be had: %s', async (_where, features, entitlements, told) => {
    clearEffectiveEntitlementsCache();
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { 'Content-Type': 'application/json' } });
    const asked = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/effective')) return answer({ modules: {}, channels: {}, limits: {}, features });
      if (String(input).endsWith('/api/plans')) return answer({ plans: [{ id: 'p1', name: 'Pro', slug: 'pro', entitlements }] });
      return fakeFetch(input, init);
    });
    vi.stubGlobal('fetch', asked);
    for (const store of ['woocommerce', 'opencart']) {
      open(store, 'active', { search: '?tab=guide' });
      await screen.findByText(text.guide.limits);
      await waitFor(() => expect(asked.mock.calls.filter(([url]) => /\/api\/plans$|\/effective$/.test(String(url))).length).toBeGreaterThan(1));
      await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
      expect(!!screen.queryByText(text.guide.shopInChat)).toBe(told);
      cleanup();
    }
    clearEffectiveEntitlementsCache();
  });

  it('keeps the section in the address, the first one without a parameter', async () => {
    open('telegram', 'active', { search: '?tab=messages' });
    expect((await screen.findByTestId('panel')).textContent).toBe('messaging messages');
    fireEvent.mouseDown(screen.getByRole('tab', { name: text.section.menu }));
    expect((await screen.findByTestId('panel')).textContent).toBe('messaging menu');
    expect(address()).toBe('/acme/plugins/telegram?tab=menu');
    fireEvent.mouseDown(screen.getByRole('tab', { name: text.section.connection }));
    expect(address()).toBe('/acme/plugins/telegram');
  });

  it('opens the first section for an address nobody knows', async () => {
    open('telegram', 'active', { search: '?tab=whatever' });
    expect((await screen.findByTestId('panel')).textContent).toBe('messaging setup');
  });

  /** A phone: every section takes 100 px, in a list of 300 px. */
  const onPhone = () =>
    vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
      const list = this.closest('[role="tablist"]');
      const left = this === list ? 0 : [...(list?.children ?? [])].indexOf(this) * 100 - (list?.scrollLeft ?? 0);
      return { left, right: left + (this === list ? 300 : 100) } as DOMRect;
    });

  it('brings the open section into view in their list, and moves nothing else', async () => {
    const scrolled = vi.fn();
    Element.prototype.scrollIntoView = scrolled;
    onPhone();
    try {
      open('bale', 'active', { search: '?tab=guide' });
      const list = await screen.findByRole('tablist');
      expect(list.scrollLeft).toBe(200);
      tab(text.section.connection);
      await waitFor(() => expect(list.scrollLeft).toBe(0));
      expect(scrolled).not.toHaveBeenCalled();
    } finally {
      delete (Element.prototype as Partial<Element>).scrollIntoView;
    }
  });

  it('keeps the open section in view when connecting puts more of them before it', async () => {
    onPhone();
    open('bale', 'setup', { search: '?tab=guide' });
    const list = await screen.findByRole('tablist');
    expect(list.scrollLeft).toBe(0);
    api.plugins = [plugin('bale', 'active')];
    // The set-up section is still there behind the guide, and tells the page.
    fireEvent.click(screen.getByText('something changed'));
    await waitFor(() => expect(sections()).toHaveLength(5));
    expect(list.scrollLeft).toBe(200);
  });

  it('asks before switching off, then says it is off and offers to switch it on', async () => {
    open('telegram', 'active');
    fireEvent.click(await screen.findByRole('switch'));
    expect(api.writes).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: text.switch.confirm }));
    await screen.findByText(fill(text.notice.paused.title, { name: 'Telegram' }));
    expect(api.writes).toEqual(['disable telegram']);

    fireEvent.click(await screen.findByRole('button', { name: text.switch.turnOn }));
    await waitFor(() => expect(screen.queryByText(fill(text.notice.paused.title, { name: 'Telegram' }))).toBeNull());
    expect(api.writes).toEqual(['disable telegram', 'enable telegram']);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
    expect(world.toasts).toEqual([text.switch.turnedOff, text.switch.turnedOn].map((said) => fill(said, { name: 'Telegram' })));
  });

  it('says what a store that is off means: the assistant no longer reads it', async () => {
    open('whmcs', 'active');
    fireEvent.click(await screen.findByRole('switch'));
    const dialog = within(await screen.findByRole('alertdialog'));
    dialog.getByText(`${text.switch.confirmBodyStore} ${text.switch.again}`);
    fireEvent.click(dialog.getByRole('button', { name: text.switch.confirm }));
    await screen.findByText(text.notice.paused.bodyStore);
  });

  it('leads a problem to the connection, and does not say it twice there', async () => {
    open('telegram', 'attention', { search: '?tab=activity' });
    const title = fill(text.errors.webhook_not_confirmed.title, { provider: 'Telegram' });
    await screen.findByText(title);
    fireEvent.click(screen.getByRole('button', { name: text.notice.openConnection }));
    expect((await screen.findByTestId('panel')).textContent).toBe('messaging setup');
    expect(screen.queryByText(title)).toBeNull();
  });

  it('says beside a problem that nothing can be connected now, on its own section too', async () => {
    open('telegram', 'attention', { search: '?tab=activity', over: { blockedReason: 'maintenance_mode' } });
    const held = fill(text.errors.maintenance_mode.title, { provider: 'Telegram' });
    await screen.findByText(held);
    press(text.notice.openConnection);
    await screen.findByTestId('panel');
    screen.getByText(held);
  });

  it('gives the keyboard back to the button a question came from', async () => {
    open('telegram', 'active');
    for (const [role, name] of [['switch', undefined], ['button', text.remove.action]] as const) {
      const button = await pressFocused(role, name);
      fireEvent.keyDown(await screen.findByRole('alertdialog'), { key: 'Escape' });
      await waitFor(() => expect(document.activeElement).toBe(button));
    }
  });

  it('is removed only after a yes, and leads back to the list', async () => {
    open('telegram', 'active');
    fireEvent.click(await screen.findByRole('button', { name: text.remove.action }));
    const dialog = within(await screen.findByRole('alertdialog'));
    dialog.getByText(fill(text.remove.confirmTitle, { name: 'Telegram' }));
    // What ends, what stays and what is left to do on the other side: the guide's own words.
    await waitFor(() => expect(dialog.getAllByRole('listitem').length).toBeGreaterThan(1));
    fireEvent.click(dialog.getByRole('button', { name: text.remove.cancel }));
    expect(api.writes).toEqual([]);

    fireEvent.click(screen.getByRole('button', { name: text.remove.action }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: text.remove.confirm }));
    await screen.findByText('the list');
    expect(api.writes).toEqual(['uninstall telegram']);
    expect(world.toasts).toEqual([fill(text.remove.done, { name: 'Telegram' })]);
  });

  it('hands the keyboard to the heading of the list it was removed from', async () => {
    api.plugins = [plugin('telegram', 'active')];
    renderPages('/acme/plugins/telegram', { list: <PluginsPage />, detail: <PluginDetailPage /> });
    await remove();
    const heading = await screen.findByRole('heading', { level: 1, name: text.title });
    await waitFor(() => expect(document.activeElement).toBe(heading));
  });

  it('stays, and says why, when it could not be removed', async () => {
    api.refuse = { '/uninstall': { status: 500, body: { error: 'something_new' } } };
    open('telegram', 'active');
    await remove();
    await waitFor(() => expect(world.toasts).toEqual([`error: ${fill(text.errors.generic.title, { provider: 'Telegram' })}`]));
    expect(address()).toBe('/acme/plugins/telegram');
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('is removed also for whoever has left meanwhile, who stays where they are', async () => {
    let answer = () => {};
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input).endsWith('/uninstall')) await answered;
      return fakeFetch(input, init);
    }));
    open('telegram', 'active');
    await remove();
    act(() => browser.go('/acme/billing'));
    answer();
    await waitFor(() => expect(world.toasts).toEqual([fill(text.remove.done, { name: 'Telegram' })]));
    expect(address()).toBe('/acme/billing');
  });

  it('is not removed later by itself when there is no connection now', async () => {
    open('telegram', 'active');
    await screen.findByRole('button', { name: text.remove.action });
    onlineManager.setOnline(false);
    vi.stubGlobal('fetch', vi.fn(async () => { throw new TypeError('Failed to fetch'); }));
    await remove();
    await waitFor(() => expect(world.toasts).toEqual([`error: ${text.errors.network.title}`]));
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());

    const online = vi.fn(fakeFetch);
    vi.stubGlobal('fetch', online);
    act(() => onlineManager.setOnline(true));
    await waitFor(() => expect(online).toHaveBeenCalled());
    expect(api.writes).toEqual([]);
  });

  it.each([['gmail', ['ws-1']], ['yahoomail', ['ws-1']], ['telegram', []]])('%s: what this browser kept of a mailbox goes with it', async (id, forgotten) => {
    open(id, 'active');
    await remove();
    await screen.findByText('the list');
    expect(world.mailForgotten).toEqual(forgotten);
  });

  it.each([['active', true], ['attention', true], ['paused', false], ['stopped', false]] as const)('%s: "switch it off instead" is said only of one that runs: %s', async (state, said) => {
    open('gmail', state);
    const card = (await screen.findByRole('heading', { name: text.remove.title })).parentElement;
    expect(card.textContent).toContain(fill(text.remove.body, { name: 'Gmail' }));
    expect(card.textContent.includes(text.remove.switchOffInstead)).toBe(said);
  });

  it.each([
    ['telegram', 'Telegram', 'messaging', false, text.notice.connectedBlocked.title, text.notice.connectedBlocked.body],
    // The assistant reads no WHMCS meanwhile: nothing is said to keep working.
    ['whmcs', 'WHMCS', 'whmcs', true, text.notice.readsHeld.title, text.notice.readsHeld.bodyBlocked],
  ] as const)('%s: keeps what is connected manageable while the platform takes no new connection', async (id, provider, name, readsHeld, title, body) => {
    open(id, 'active', { over: { blockedReason: 'maintenance_mode', readsHeld } });
    await screen.findByText(fill(title, { name: provider }));
    screen.getByText(`${fill(text.errors.maintenance_mode.title, { provider })}. ${body}`);
    expect(screen.getByTestId('panel').textContent).toBe(`${name} setup (closed)`);
    expect(screen.getByRole('switch').getAttribute('aria-disabled')).toBeNull();
    expect(screen.getByRole('button', { name: text.remove.action })).toBeTruthy();
  });

  it('says that the assistant is kept from a connected store, also when nothing else is held back', async () => {
    open('opencart', 'active', { over: { readsHeld: true } });
    await screen.findByText(fill(text.notice.readsHeld.title, { name: 'OpenCart' }));
    screen.getByText(text.notice.readsHeld.body);
    screen.getByRole('link', { name: text.notice.contactSupport });
  });

  it('says why it cannot be switched on again, instead of offering what would be refused', async () => {
    open('telegram', 'paused', { over: { blockedReason: 'maintenance_mode' } });
    const { body } = text.errors.maintenance_mode;
    const title = fill(text.errors.maintenance_mode.title, { provider: 'Telegram' });
    await screen.findByText(`${title}. ${body}`);
    expect(screen.queryByRole('button', { name: text.switch.turnOn })).toBeNull();
    expect(screen.queryByRole('link', { name: text.notice.plans })).toBeNull();
    // The switch says it too, to whoever presses it.
    const button = await pressFocused('switch');
    expect(button.getAttribute('aria-disabled')).toBe('true');
    expect(world.toasts).toEqual([`error: ${title}`]);
    expect(world.refusals[0].description).toBe(body);
    expect(api.writes).toEqual([]);
  });

  it.each(['active', 'attention', 'paused'] as const)('%s: leads to the plans when they are what helps', async (state) => {
    open('telegram', state, { over: { blockedReason: 'plan_locked' } });
    expect((await screen.findByRole('link', { name: text.notice.plans })).getAttribute('href')).toBe('/acme/billing');
  });

  it('counts several stores instead of naming one', async () => {
    open('opencart', 'active', { over: { accounts: [account({ connectionId: 'a', label: 'one.example' }), account({ connectionId: 'b', label: 'two.example' })] } });
    await screen.findByText(fill(text.card.connectedStores, { count: '2' }));
  });
});

describe('out of reach', () => {
  it('names the plans that have it, with the guide to read before deciding', async () => {
    open('whatsapp', 'locked');
    await screen.findByText(fill(text.notice.locked.title, { name: 'WhatsApp' }));
    await screen.findByText(fill(text.notice.locked.body, { plans: 'Pro, Business' }));
    expect(screen.getByRole('link', { name: text.notice.plans }).getAttribute('href')).toBe('/acme/billing');
    expect(screen.queryByTestId('panel')).toBeNull();
    expect(sections()).toEqual([]);
    await screen.findByText(text.guide.benefits);
  });

  it.each([
    ['locked', {}, text.notice.locked.bodyNoPlan],
    ['stopped', {}, text.notice.stopped.body],
    ['setup', { blockedReason: 'plan_locked' }, text.notice.locked.bodyNoPlan],
    ['paused', { blockedReason: 'plan_locked' }, `${fill(text.errors.plan_locked.title, { provider: 'Instagram' })}. ${text.notice.locked.bodyNoPlan}`],
  ] as const)('%s: points to support when no plan on sale has it', async (state, over, body) => {
    open('instagram', state, { over });
    await screen.findByRole('link', { name: text.notice.contactSupport });
    expect(screen.getByText(body)).toBeTruthy();
    expect(screen.queryByRole('link', { name: text.notice.plans })).toBeNull();
  });

  it('keeps a plugin the plan no longer has, stopped, and lets it be removed', async () => {
    open('telegram', 'stopped');
    await screen.findByText(fill(text.notice.stopped.title, { name: 'Telegram' }));
    expect(screen.queryByRole('switch')).toBeNull();
    expect(screen.getByRole('link', { name: text.notice.plans })).toBeTruthy();
    expect(screen.getByRole('button', { name: text.remove.action })).toBeTruthy();
  });

  it.each([
    ['maintenance', 'maintenance_mode', false], ['coming_soon', 'coming_soon', false],
    // Only our side can put these right.
    ['unavailable', 'not_configured', true], ['unavailable', 'disabled_by_platform', true], ['unavailable', 'not_installable', true],
    ['paused', 'disabled_by_platform', true],
  ] as const)('%s, %s: says why, with a way to our support: %s', async (state, reason, support) => {
    open('gmail', state, { over: { blockedReason: reason } });
    await screen.findByText(new RegExp(fill(text.errors[reason].title, { provider: 'Gmail' })));
    expect(screen.queryByRole('button', { name: text.install.action })).toBeNull();
    const link = screen.queryByRole('link', { name: text.notice.contactSupport });
    expect(link?.getAttribute('href').startsWith('mailto:') ?? false).toBe(support);
  });
});

describe("coming back from the provider's own sign-in", () => {
  it('finishes the connection once and says so', async () => {
    open('gmail', 'setup', { search: '?mail_oauth=gmail&state=abc&code=xyz' });
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name: 'Gmail' })]));
    expect(api.writes.filter((write) => write.startsWith('complete'))).toHaveLength(1);
    expect(address()).toBe('/acme/plugins/gmail');
  });

  it('keeps a refusal on the page, in the language the panel has by then', async () => {
    open('gmail', 'setup', { search: '?gmail=error&reason=gmail_access_denied', locale: 'fa' });
    const { errors, gmail } = TRANSLATIONS.fa.plugins;
    await screen.findByText(fill(errors.mail_access_denied.title, { provider: gmail.name }));
    expect(address()).toBe('/acme/plugins/gmail');
    await waitFor(() => {
      // Pressed in here, where nothing is flushed by hand: as in a browser, English is there at once and the page stays.
      screen.getByRole('button', { name: 'in English' }).click();
      screen.getByText(fill(text.errors.mail_access_denied.title, { provider: 'Gmail' }));
    });
  });

  it('takes the refusal back once the plugin is connected after all', async () => {
    api.refuse = { '/oauth/complete': { status: 502, body: { error: 'provider_unreachable' } } };
    open('gmail', 'setup', { search: '?mail_oauth=gmail&state=abc&code=xyz' });
    const title = fill(text.errors.provider_unreachable.title, { provider: 'Gmail' });
    await screen.findByText(title);
    api.plugins = [plugin('gmail', 'active')];
    press('something changed');
    await waitFor(() => expect(screen.queryByText(title)).toBeNull());
  });

  it('leaves a connect that takes longer to the section that follows it: no "connected", no error', async () => {
    let answer = () => {};
    const answered = new Promise<void>((resolve) => { answer = resolve; });
    vi.stubGlobal('fetch', vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (!String(input).endsWith('/oauth/complete')) return fakeFetch(input, init);
      await answered;
      return new Response(JSON.stringify({ ok: false, pending: true, operationId: 'op1', workspace_id: 'ws-1' }), { status: 202 });
    }));
    open('x', 'setup', { search: '?mail_oauth=x&state=abc&code=xyz' });
    // From the moment it is there, its panel waits with what would start another sign-in.
    expect((await screen.findByTestId('panel')).textContent).toBe('messaging setup (wait)');
    screen.getByText(fill(text.page.connecting, { name: 'X (Twitter)' }));
    answer();
    await waitFor(() => expect(screen.getByTestId('panel').textContent).toBe('messaging setup'));
    expect(screen.queryByText(fill(text.page.connecting, { name: 'X (Twitter)' }))).toBeNull();
    expect(document.querySelector('[data-plugin-notice="danger"]')).toBeNull();
    expect(world.toasts).toEqual([]);
  });
});

describe('a session that has ended', () => {
  const ended = { status: 401, body: { error: 'Not authenticated' } };

  it('is said, with the way to sign in again', async () => {
    api.refuse = { '/install': ended };
    open('telegram', 'available');
    fireEvent.click(await screen.findByRole('button', { name: text.install.action }));
    await waitFor(() => expect(world.toasts).toEqual([`error: ${text.errors.session_ended.title}`]));
    expect(world.refusals[0].description).toBe(text.errors.session_ended.body);
    expect(world.refusals[0].action.label).toBe(TRANSLATIONS.en.auth.login);
  });

  it('is said on the page after a sign-in at the provider', async () => {
    api.refuse = { '/oauth/complete': ended };
    open('gmail', 'setup', { search: '?mail_oauth=gmail&state=abc&code=xyz' });
    await screen.findByText(text.errors.session_ended.title);
    const link = screen.getByRole('link', { name: TRANSLATIONS.en.auth.login });
    // The way back is the page's own address, which in this window is "/".
    expect(link.getAttribute('href')).toBe('/auth/login?redirect=%2F');
    // In a tab of its own: a form of this page keeps what was typed into it.
    expect(link.getAttribute('target')).toBe('_blank');
  });
});

describe('a refusal without a code of ours', () => {
  it.each([
    [429, 'Too many requests, slow down', 'rate_limited', ''],
    [403, 'Forbidden for you', 'not_allowed', ''],
    [500, 'Something broke badly', 'generic', ' (http_500)'],
    [500, 'something_new', 'generic', ' (something_new)'],
  ] as const)('%s "%s" reads as %s', async (status, error, key, note) => {
    api.refuse = { '/install': { status, body: { error } } };
    open('telegram', 'available');
    fireEvent.click(await screen.findByRole('button', { name: text.install.action }));
    await waitFor(() => expect(world.toasts).toEqual([`error: ${fill(text.errors[key].title, { provider: 'Telegram' })}`]));
    expect(world.refusals[0].description).toBe(fill(text.errors[key].body, { provider: 'Telegram' }) + note);
    expect(world.refusals[0].action).toBeUndefined();
  });
});

describe('the activity', () => {
  const row = (over: Partial<PluginLogEntry>): PluginLogEntry => ({
    id: Math.random().toString(36), kind: 'job', provider: 'telegram', type: 'telegram_outbound_message', status: 'succeeded',
    attempts: 1, error: null, workspaceId: 'ws-1', at: '2026-12-20T10:00:00Z', ...over,
  });

  it('says each line in words, once per message, and never shows what was stored', async () => {
    api.logs = [
      row({ kind: 'inbound', type: 'message', status: 'processed' }),
      row({ type: 'telegram_inbound_event' }),
      row({ type: 'telegram_outbound_media', status: 'failed', attempts: 3, error: 'bot_blocked: Forbidden: bot was blocked by the user' }),
      row({ type: 'provider_operation' }),
      row({ type: 'telegram_inbound_media' }),
      row({ type: 'something_else' }),
    ];
    open('telegram', 'active', { search: '?tab=activity' });
    await screen.findByText(text.logs.event.outbound);
    // A sentence of its own, before the one that says what to do.
    expect(document.body.textContent).toContain(`${text.errors.generic.title}. ${text.errors.generic.body}`);
    expect(screen.getAllByText(text.logs.event.inbound)).toHaveLength(1);
    for (const event of ['connection', 'file', 'other'] as const) expect(screen.getByText(text.logs.event[event])).toBeTruthy();
    expect(screen.getByText(fill(text.logs.attempts, { count: '3' }))).toBeTruthy();
    expect(document.body.textContent).not.toContain('Forbidden');
    expect(document.body.textContent).not.toContain('telegram_');
  });

  it('calls a customer’s picture a file, and leaves their profile photo out', async () => {
    api.logs = [row({ type: 'provider_operation', operation: 'media_fetch' }), row({ type: 'provider_operation', operation: 'avatar_fetch' })];
    open('telegram', 'active', { search: '?tab=activity' });
    await screen.findByText(text.logs.event.file);
    for (const event of ['connection', 'other'] as const) expect(screen.queryByText(text.logs.event[event])).toBeNull();
  });

  it.each([
    ['telegram', text.logs.hint, text.logs.empty],
    // What a mailbox received is in the Email Inbox: only sent email is listed here.
    ['yahoomail', text.logs.hintSent, text.logs.emptySent],
  ])('%s: says what is listed, and so when there is nothing yet', async (id, hint, empty) => {
    open(id, 'active', { search: '?tab=activity' });
    await screen.findByText(empty);
    screen.getByText(hint);
  });
});

describe('the words', () => {
  const states: PluginState[] = ['available', 'setup', 'active', 'attention', 'paused', 'stopped', 'locked', 'maintenance', 'unavailable'];
  it.each(['en', 'fa', 'tr'] as const)('no raw key and no unfilled token in %s, in any state', async (locale) => {
    for (const state of states) {
      for (const tab of ['', '?tab=guide', '?tab=activity']) {
        const view = open('telegram', state, { locale, search: tab });
        await screen.findByRole('heading', { level: 1 });
        await waitFor(() => expect(document.querySelector('[aria-busy="true"]')).toBeNull());
        expect(document.body.textContent, `${state}${tab}`).not.toMatch(/plugins\.[a-z]|\{\{/i);
        view.unmount();
      }
    }
  });
});
