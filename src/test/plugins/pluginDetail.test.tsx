/**
 * A plugin's page, whichever plugin it is: what it is here, the way from
 * installing to ready, switching off, removing, the guide and the activity.
 * The plugins' own panels have their own tests; here each is a stand-in that
 * says which section it was asked for.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import PluginDetailPage from '@/pages/app/PluginDetailPage';
import type { PluginPanelProps } from '@/features/plugins/panel';
import type { Locale } from '@/i18n/config';
import type { PluginCatalogItem, PluginLogEntry } from '@/lib/plugins-api';
import type { PluginState } from '../../../shared/plugins/state';
import { account, api, fakeFetch, plugin, renderPages, TRANSLATIONS } from './pluginsPages';

const world = vi.hoisted(() => ({ toasts: [] as string[] }));

vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }) }));
vi.mock('@/lib/toast', () => ({
  toast: { success: (text: string) => world.toasts.push(text), error: (text: string) => world.toasts.push(`error: ${text}`) },
}));

const panel = vi.hoisted(() => (name: string) => ({ section, canSetUp }: PluginPanelProps) => (
  <div data-testid="panel">{`${name} ${section}${canSetUp ? '' : ' (closed)'}`}</div>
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
  world.toasts = [];
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

function open(id: string, state: PluginState, { search = '', locale, over }: { search?: string; locale?: Locale; over?: Partial<PluginCatalogItem> } = {}) {
  api.plugins = [plugin(id, state, over)];
  return renderPages(`/acme/plugins/${id}${search}`, { detail: <PluginDetailPage /> }, locale);
}
const address = () => screen.getByTestId('address').textContent;
const sections = () => screen.queryAllByRole('tab').map((tab) => tab.textContent);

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
    ['gmail', ['connection', 'activity', 'guide']],
    ['whmcs', ['connection', 'guide']],
  ] as const)('%s has the sections it needs', async (id, keys) => {
    open(id, 'active');
    await screen.findByTestId('panel');
    expect(sections()).toEqual(keys.map((key) => text.section[key]));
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

  it('asks before switching off, then says it is off and offers to switch it on', async () => {
    open('telegram', 'active');
    fireEvent.click(await screen.findByRole('switch'));
    expect(api.writes).toEqual([]);
    fireEvent.click(await screen.findByRole('button', { name: text.switch.confirm }));
    await screen.findByText(fill(text.notice.paused.title, { name: 'Telegram' }));
    expect(api.writes).toEqual(['disable telegram']);

    fireEvent.click(screen.getByRole('button', { name: text.switch.turnOn }));
    await waitFor(() => expect(screen.queryByText(fill(text.notice.paused.title, { name: 'Telegram' }))).toBeNull());
    expect(api.writes).toEqual(['disable telegram', 'enable telegram']);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');
  });

  it('leads a problem to the connection, and does not say it twice there', async () => {
    open('telegram', 'attention', { search: '?tab=activity' });
    const title = fill(text.errors.webhook_not_confirmed.title, { provider: 'Telegram' });
    await screen.findByText(title);
    fireEvent.click(screen.getByRole('button', { name: text.notice.openConnection }));
    expect((await screen.findByTestId('panel')).textContent).toBe('messaging setup');
    expect(screen.queryByText(title)).toBeNull();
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

  it('stays, and says why, when it could not be removed', async () => {
    api.refuse = { '/uninstall': { status: 500, body: { error: 'something_new' } } };
    open('telegram', 'active');
    fireEvent.click(await screen.findByRole('button', { name: text.remove.action }));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: text.remove.confirm }));
    await waitFor(() => expect(world.toasts).toEqual([`error: ${fill(text.errors.generic.title, { provider: 'Telegram' })}`]));
    expect(address()).toBe('/acme/plugins/telegram');
  });

  it('keeps what is connected manageable while the platform takes no new connection', async () => {
    open('telegram', 'active', { over: { blockedReason: 'maintenance_mode' } });
    await screen.findByText(text.notice.connectedBlocked.title);
    expect(screen.getByTestId('panel').textContent).toBe('messaging setup (closed)');
    expect(screen.getByRole('switch')).toBeTruthy();
    expect(screen.getByRole('button', { name: text.remove.action })).toBeTruthy();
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

  it('points to support when no plan on sale has it', async () => {
    open('instagram', 'locked');
    await screen.findByText(text.notice.locked.bodyNoPlan);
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
    ['maintenance', 'maintenance_mode'], ['unavailable', 'not_configured'], ['coming_soon', 'coming_soon'],
  ] as const)('%s: says why', async (state, reason) => {
    open('gmail', state);
    await screen.findByText(fill(text.errors[reason].title, { provider: 'Gmail' }));
    expect(screen.queryByRole('button', { name: text.install.action })).toBeNull();
  });
});

describe("coming back from the provider's own sign-in", () => {
  it('finishes the connection once and says so', async () => {
    open('gmail', 'setup', { search: '?mail_oauth=gmail&state=abc&code=xyz' });
    await waitFor(() => expect(world.toasts).toEqual([fill(text.page.connected, { name: 'Gmail' })]));
    expect(api.writes.filter((write) => write.startsWith('complete'))).toHaveLength(1);
    expect(address()).toBe('/acme/plugins/gmail');
  });

  it('keeps a refusal on the page', async () => {
    open('gmail', 'setup', { search: '?gmail=error&reason=gmail_access_denied' });
    await screen.findByText(fill(text.errors.mail_access_denied.title, { provider: 'Gmail' }));
    expect(address()).toBe('/acme/plugins/gmail');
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
    expect(screen.getAllByText(text.logs.event.inbound)).toHaveLength(1);
    for (const event of ['connection', 'file', 'other'] as const) expect(screen.getByText(text.logs.event[event])).toBeTruthy();
    expect(screen.getByText(fill(text.logs.attempts, { count: '3' }))).toBeTruthy();
    expect(document.body.textContent).not.toContain('Forbidden');
    expect(document.body.textContent).not.toContain('telegram_');
  });

  it('says so when there is nothing yet', async () => {
    open('telegram', 'active', { search: '?tab=activity' });
    await screen.findByText(text.logs.empty);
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
