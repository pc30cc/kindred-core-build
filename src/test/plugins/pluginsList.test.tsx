/**
 * The Plugins list: each plugin says what it is in this workspace and offers
 * the one thing to do next, in the three languages.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import PluginsPage from '@/pages/app/PluginsPage';
import { usePluginActions } from '@/features/plugins/usePlugins';
import type { Locale } from '@/i18n/config';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import type { PluginState } from '../../../shared/plugins/state';
import { account, api, fakeFetch, fromOldCore, plugin, renderPages, TRANSLATIONS, WS } from './pluginsPages';

const world = vi.hoisted(() => ({ edition: 'iran' as 'iran' | 'international', toasts: [] as string[] }));

vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: world.edition }) }));
vi.mock('@/lib/toast', () => ({
  toast: { success: (text: string) => world.toasts.push(text), error: (text: string) => world.toasts.push(`error: ${text}`) },
}));

beforeEach(() => {
  Object.assign(api, { plugins: [], logs: [], writes: [], refuse: {} });
  Object.assign(world, { edition: 'iran', toasts: [] });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

/** Something elsewhere in the panel that has news about the plugins. */
function News() {
  const { refresh } = usePluginActions(WS, 'telegram');
  return <button type="button" onClick={() => void refresh()}>something changed</button>;
}

const open = (plugins: PluginCatalogItem[], locale?: Locale) => {
  api.plugins = plugins;
  return renderPages('/acme/plugins', { list: <><News /><PluginsPage /></> }, locale);
};
const card = (id: string) => within(document.querySelector<HTMLElement>(`[data-plugin-card="${id}"]`)!);
const cards = () => [...document.querySelectorAll('[data-plugin-card]')].map((node) => node.getAttribute('data-plugin-card'));
const address = () => screen.getByTestId('address').textContent;

describe('the list', () => {
  it('groups the plugins by what they are for, the best known first, and what is only announced last', async () => {
    open([
      plugin('opencart', 'available'), plugin('x', 'coming_soon'), plugin('gmail', 'available'), plugin('instagram', 'available'),
      plugin('telegram', 'available'), plugin('woocommerce', 'available'),
    ]);
    await screen.findByText('Telegram');
    expect(screen.getAllByRole('heading', { level: 2 }).map((heading) => heading.textContent)).toEqual([
      'Messaging apps', 'Email', 'Store and billing', 'Coming soon',
    ]);
    expect(cards()).toEqual(['telegram', 'instagram', 'gmail', 'woocommerce', 'opencart', 'x']);
  });

  it("keeps the Super Admin's own order before ours", async () => {
    open([plugin('telegram', 'available'), plugin('instagram', 'available', { sortOrder: 10 }), plugin('whatsapp', 'available', { featured: true })]);
    await screen.findByText('Telegram');
    expect(cards()).toEqual(['whatsapp', 'instagram', 'telegram']);
  });

  it('never shows Bale outside the Iranian edition, whatever the server sends', async () => {
    world.edition = 'international';
    open([plugin('telegram', 'available'), plugin('bale', 'available')]);
    await screen.findByText('Telegram');
    expect(screen.queryByText('Bale')).toBeNull();
  });

  it('finds a plugin by its name, also with Arabic letters, and shows all again when nothing matches', async () => {
    open([plugin('telegram', 'available'), plugin('gmail', 'available'), plugin('whmcs', 'available')], 'fa');
    const search = await screen.findByRole('searchbox');
    await screen.findByText('تلگرام');
    // «جيميل» typed with the Arabic yeh.
    fireEvent.change(search, { target: { value: 'جيميل' } });
    expect(document.querySelectorAll('[data-plugin-card]')).toHaveLength(1);
    expect(card('gmail').getByText('جیمیل')).toBeTruthy();

    fireEvent.change(search, { target: { value: 'هیچ' } });
    expect(document.querySelectorAll('[data-plugin-card]')).toHaveLength(0);
    fireEvent.click(screen.getByRole('button', { name: TRANSLATIONS.fa.plugins.list.showAll }));
    expect(document.querySelectorAll('[data-plugin-card]')).toHaveLength(3);
  });

  it('narrows to one kind', async () => {
    open([plugin('telegram', 'available'), plugin('gmail', 'available'), plugin('whmcs', 'available')]);
    await screen.findByText('Telegram');
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    expect(cards()).toEqual(['gmail']);
  });

  it('shows all again when nothing of the chosen kind is left, or there is nothing left to choose', async () => {
    open([plugin('telegram', 'available'), plugin('gmail', 'available'), plugin('whmcs', 'available')]);
    await screen.findByText('Telegram');
    fireEvent.click(screen.getByRole('button', { name: 'Email' }));
    api.plugins = [plugin('telegram', 'available'), plugin('whmcs', 'available')];
    fireEvent.click(screen.getByRole('button', { name: 'something changed' }));
    await waitFor(() => expect(cards()).toEqual(['telegram', 'whmcs']));

    fireEvent.click(screen.getByRole('button', { name: 'Messaging apps' }));
    api.plugins = [plugin('telegram', 'available'), plugin('whmcs', 'coming_soon')];
    fireEvent.click(screen.getByRole('button', { name: 'something changed' }));
    await waitFor(() => expect(cards()).toEqual(['telegram', 'whmcs']));
  });

  it('says so when the list cannot be read, and reads it again on request', async () => {
    api.refuse = { '/catalog': { status: 500, body: { error: 'boom' } } };
    open([plugin('telegram', 'available')]);
    const retry = await screen.findByRole('button', { name: TRANSLATIONS.en.plugins.list.retry });
    expect(screen.queryByText(/boom/)).toBeNull();
    api.refuse = {};
    fireEvent.click(retry);
    await screen.findByText('Telegram');
  });

  it('says so while an API from before this panel answers, and comes by itself once the new one does', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    open([plugin('telegram', 'active'), plugin('gmail', 'available')].map(fromOldCore));
    await screen.findByText(TRANSLATIONS.en.plugins.list.loadFailed);
    api.plugins = [plugin('telegram', 'active')];
    await act(() => vi.advanceTimersByTimeAsync(15_000));
    await screen.findByText('Telegram');
  });

  it('keeps a plugin in a state this panel has no word for yet', async () => {
    open([plugin('telegram', 'archived' as PluginState), plugin('gmail', 'available')]);
    await screen.findByText('Gmail');
    expect(card('telegram').getByRole('link', { name: 'Telegram' }).getAttribute('href')).toBe('/acme/plugins/telegram');
  });
});

describe('one plugin in the list', () => {
  it('installs a channel and opens its page', async () => {
    open([plugin('telegram', 'available')]);
    fireEvent.click(await screen.findByRole('button', { name: 'Install: Telegram' }));
    await screen.findByText("the plugin's page");
    expect(api.writes).toEqual(['install telegram']);
    expect(address()).toBe('/acme/plugins/telegram');
  });

  it('stays on the list and says why when it cannot be installed', async () => {
    api.refuse = { '/install': { status: 403, body: { error: 'plan_locked', reason: 'plan_locked' } } };
    open([plugin('telegram', 'available')]);
    fireEvent.click(await screen.findByRole('button', { name: 'Install: Telegram' }));
    await waitFor(() => expect(world.toasts).toHaveLength(1));
    expect(world.toasts[0]).toBe(`error: ${TRANSLATIONS.en.plugins.errors.plan_locked.title.replace('{{provider}}', 'Telegram')}`);
    expect(address()).toBe('/acme/plugins');
  });

  it.each([
    ['whmcs', 'available', 'setUp', '/acme/plugins/whmcs'],
    ['telegram', 'setup', 'continueSetUp', '/acme/plugins/telegram'],
    ['telegram', 'active', 'manage', '/acme/plugins/telegram'],
    ['telegram', 'paused', 'manage', '/acme/plugins/telegram'],
    ['telegram', 'attention', 'fix', '/acme/plugins/telegram'],
    ['whatsapp', 'locked', 'plans', '/acme/billing'],
    ['whatsapp', 'stopped', 'plans', '/acme/billing'],
    // No plan on sale has it.
    ['instagram', 'locked', 'details', '/acme/plugins/instagram'],
    ['instagram', 'stopped', 'details', '/acme/plugins/instagram'],
    ['gmail', 'maintenance', 'details', '/acme/plugins/gmail'],
    ['gmail', 'unavailable', 'details', '/acme/plugins/gmail'],
  ] as const)('%s, %s: one button, %s', async (id, state, label, target) => {
    open([plugin(id, state)]);
    const link = await screen.findByRole('link', { name: new RegExp(`^${TRANSLATIONS.en.plugins.card[label]}: `) });
    expect(link.getAttribute('href')).toBe(target);
    expect(card(id).queryAllByRole('button')).toHaveLength(0);
  });

  it('is only announced while coming soon: no page, no button', async () => {
    open([plugin('x', 'coming_soon')]);
    await waitFor(() => expect(document.querySelector('[data-plugin-card="x"]')).toBeTruthy());
    expect(card('x').queryByRole('link')).toBeNull();
    expect(card('x').queryByRole('button')).toBeNull();
  });

  it('names the plans that have it, every one of them, in the panel’s language', async () => {
    open([plugin('whatsapp', 'locked')], 'fa');
    await waitFor(() => expect(document.body.textContent).toContain('حرفه‌ای، تجاری'));
  });

  it('counts a plan for a mailbox only when it has the email inbox too, and points to support when no plan has it', async () => {
    open([plugin('gmail', 'locked'), plugin('instagram', 'locked')]);
    await waitFor(() => expect(card('gmail').getByText('Included in: Pro, Business')).toBeTruthy());
    expect(card('instagram').getByText(TRANSLATIONS.en.plugins.card.askSupport)).toBeTruthy();
  });

  it('asks before switching off, and keeps it on when the answer is no', async () => {
    open([plugin('telegram', 'active')]);
    fireEvent.click(await screen.findByRole('switch'));
    const words = TRANSLATIONS.en.plugins.switch;
    screen.getByText(`${words.confirmBody} ${words.again}`);
    fireEvent.click(await screen.findByRole('button', { name: words.cancel }));
    expect(api.writes).toEqual([]);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('true');

    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(await screen.findByRole('button', { name: words.confirm }));
    await card('telegram').findByText(TRANSLATIONS.en.plugins.state.paused);
    expect(api.writes).toEqual(['disable telegram']);

    // Back on: nothing to ask.
    fireEvent.click(screen.getByRole('switch'));
    await card('telegram').findByText(TRANSLATIONS.en.plugins.state.active);
    expect(api.writes).toEqual(['disable telegram', 'enable telegram']);
  });

  it('can be switched off while the platform takes nothing new, but not on again: a press says why', async () => {
    const { switch: words, errors } = TRANSLATIONS.en.plugins;
    open([plugin('telegram', 'active', { blockedReason: 'maintenance_mode' }), plugin('gmail', 'paused', { blockedReason: 'maintenance_mode' })]);
    await screen.findByText('Telegram');

    // Not `disabled`: the keyboard and a screen reader reach it too.
    const off = card('gmail').getByRole<HTMLButtonElement>('switch');
    expect([off.disabled, off.getAttribute('aria-disabled')]).toEqual([false, 'true']);
    fireEvent.click(off);
    expect(world.toasts).toEqual([`error: ${errors.maintenance_mode.title.replace('{{provider}}', 'Gmail')}`]);
    expect(off.getAttribute('aria-checked')).toBe('false');

    const on = card('telegram').getByRole<HTMLButtonElement>('switch');
    expect([on.disabled, on.getAttribute('aria-disabled')]).toEqual([false, null]);
    fireEvent.click(on);
    // Whoever switches it off now is told first that there is no way back yet.
    screen.getByText(`${words.confirmBody} ${words.notAgain}`);
    expect(api.writes).toEqual([]);
  });

  it('leaves a plugin with several stores to its page', async () => {
    open([plugin('woocommerce', 'active', { accounts: [account({ connectionId: 'a' }), account({ connectionId: 'b' })] })]);
    await screen.findByText('2 stores connected');
    expect(screen.queryByRole('switch')).toBeNull();
  });

  it('leads to what needs someone from the top of the page', async () => {
    open([plugin('telegram', 'active'), plugin('instagram', 'attention')]);
    const link = await screen.findByRole('link', { name: 'Check Instagram' });
    expect(link.getAttribute('href')).toBe('/acme/plugins/instagram');
    expect(link.closest('[data-plugin-notice]').textContent).toContain('Instagram needs your attention');
  });

  it('speaks of several only when there are', async () => {
    open([plugin('telegram', 'attention'), plugin('instagram', 'attention')]);
    const link = await screen.findByRole('link', { name: 'Check Instagram' });
    expect(link.closest('[data-plugin-notice]').textContent).toContain(TRANSLATIONS.en.plugins.attentionBanner.title);
  });
});

describe('the words', () => {
  const all = [
    plugin('telegram', 'active'), plugin('bale', 'setup'), plugin('whatsapp', 'locked'), plugin('instagram', 'attention'), plugin('x', 'coming_soon'),
    plugin('gmail', 'paused'), plugin('yahoomail', 'maintenance'), plugin('whmcs', 'available'), plugin('woocommerce', 'stopped'), plugin('opencart', 'unavailable'),
  ];

  it.each(['en', 'fa', 'tr'] as const)('every plugin has its own name and description in %s, and no raw key shows', async (locale) => {
    open(all, locale);
    await waitFor(() => expect(document.querySelectorAll('[data-plugin-card]')).toHaveLength(all.length));
    for (const { id } of all) {
      const texts = (TRANSLATIONS[locale].plugins as unknown as Record<string, { name?: string; description?: string }>)[id];
      expect(texts?.name, `${id}.name`).toBeTruthy();
      expect(texts?.description, `${id}.description`).toBeTruthy();
      expect(card(id).getByText(texts.name!)).toBeTruthy();
    }
    expect(document.body.textContent).not.toMatch(/plugins\.[a-z]|\{\{/i);
  });

  it('answers for this workspace only', async () => {
    open([plugin('telegram', 'available')]);
    await screen.findByText('Telegram');
    const reads = vi.mocked(fetch).mock.calls.map(([url]) => String(url)).filter((url) => url.includes('/api/plugins/'));
    expect(reads.length).toBeGreaterThan(0);
    for (const url of reads) expect(url).toContain(`workspace_id=${WS}`);
  });
});
