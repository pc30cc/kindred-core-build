/**
 * Settings → Setup & Integrations: what it says about a plugin is the
 * catalogue's own answer, and leads to that plugin's page. It used to call
 * Telegram, WhatsApp and Gmail "coming soon" while they worked.
 *
 * @vitest-environment jsdom
 */
import { cleanup, fireEvent, render, screen, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import IntegrationsPage from '@/pages/app/settings/IntegrationsPage';
import { api, fakeFetch, fromOldCore, plugin, TRANSLATIONS, WS } from './pluginsPages';

const edition = vi.hoisted(() => ({ value: 'iran' }));
/** The platform's addresses, which the snippet needs. */
const platform = vi.hoisted(() => ({ widget: undefined as { widget_api_base_url: string } | undefined }));
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => ({ id: WS, slug: 'shop' }),
  useWorkspacePath: () => (path: string) => `/shop${path}`,
}));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: edition.value, features: {} }) }));
vi.mock('@/hooks/useWidgetPlatformSettings', () => ({ useWidgetPlatformPublicSettings: () => ({ data: platform.widget, isLoading: false, isError: !platform.widget, isFetching: false, refetch: vi.fn() }) }));

function show(locale: Locale = 'en') {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={TRANSLATIONS[locale]}>
        <MemoryRouter><IntegrationsPage /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}

const tile = (name: RegExp) => screen.findByRole('link', { name });

beforeEach(() => {
  edition.value = 'iran';
  platform.widget = { widget_api_base_url: 'https://api.example.com' };
  Object.assign(api, {
    plugins: [plugin('telegram', 'active'), plugin('bale', 'available'), plugin('gmail', 'attention'), plugin('x', 'coming_soon'), plugin('whmcs', 'available')],
    logs: [], writes: [], refuse: {},
  });
  vi.stubGlobal('fetch', vi.fn(fakeFetch));
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('Setup & Integrations', () => {
  it('shows each plugin’s own state and leads to its page', async () => {
    show();
    const telegram = await tile(/Telegram/);
    expect(telegram.getAttribute('href')).toBe('/shop/plugins/telegram');
    expect(telegram.textContent).toContain('Active');
    expect((await tile(/Gmail/)).textContent).toContain('Needs attention');
    // One that is only announced has nothing to open here.
    expect(document.querySelector('[data-plugin-tile="x"]')).toBeNull();
    expect(document.body.textContent).not.toMatch(/coming soon/i);
  });

  it('offers no Bale outside Iran', async () => {
    edition.value = 'international';
    show();
    await tile(/Telegram/);
    expect(document.querySelector('[data-plugin-tile="bale"]')).toBeNull();
  });

  it('names the plugin first on a platform that has one, and only the snippet on one that has not', async () => {
    show();
    await tile(/Telegram/);
    fireEvent.click(screen.getByRole('button', { name: 'WHMCS' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('link', { name: 'Go to the plugin' }).getAttribute('href')).toBe('/shop/plugins/whmcs');
    expect(within(dialog).getByText(new RegExp(WS))).toBeTruthy();
    fireEvent.keyDown(dialog, { key: 'Escape' });
    fireEvent.click(screen.getByRole('button', { name: 'Shopify' }));
    expect(within(await screen.findByRole('dialog')).queryByRole('link', { name: 'Go to the plugin' })).toBeNull();
  });

  it('offers our WordPress plugin before the snippet, with the ID it asks for', async () => {
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'WordPress' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('link', { name: 'Download the plugin' }).getAttribute('href')).toBe('/downloads/webyar-live-chat.zip');
    expect(within(dialog).getByDisplayValue(WS)).toBeTruthy();
  });

  it('offers no snippet that names no address: it says so, and can be asked again', async () => {
    platform.widget = undefined;
    show();
    fireEvent.click(await screen.findByRole('button', { name: 'HTML' }));
    const dialog = await screen.findByRole('dialog');
    expect(within(dialog).getByRole('alert').textContent).toContain(TRANSLATIONS.en.widgetPage.install.loadFailed);
    expect(dialog.textContent).not.toMatch(new RegExp(WS));
  });

  it('says that the plugins cannot be read while an API from before this panel answers', async () => {
    api.plugins = api.plugins.map(fromOldCore);
    show();
    expect(await screen.findByRole('button', { name: TRANSLATIONS.en.plugins.list.retry })).toBeTruthy();
    expect(document.querySelector('[data-plugin-tile]')).toBeNull();
  });

  it.each(['fa', 'tr'] as const)('has no raw key in %s, and says when the plugins cannot be read', async (locale) => {
    api.refuse['/plugins/catalog'] = { status: 500, body: { error: 'boom' } };
    show(locale);
    expect(await screen.findByRole('button', { name: TRANSLATIONS[locale].plugins.list.retry })).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/(integrationsPage|plugins)\.\w|boom/);
  });
});
