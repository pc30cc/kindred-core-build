/**
 * The consent page says in the reader's language why a store was not
 * connected: the workspace's plan does not include it, or the plan could not
 * be read just now. Never the API's own word for it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import CommerceAuthorizePage from '@/pages/CommerceAuthorizePage';

vi.mock('@/hooks/useWorkspace', () => ({ useWorkspaces: () => ({ data: [{ id: 'ws-1', name: 'Shop' }] }) }));

afterEach(() => { vi.unstubAllGlobals(); });

const LOCALES = { en, fa, tr };
type Locale = keyof typeof LOCALES;

async function refused(locale: Locale, status: number, error: string) {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => (String(url).endsWith('/approve')
    ? { ok: false, status, json: async () => ({ error }) }
    : { ok: true, status: 200, json: async () => ({ requestedOrigin: 'https://shop.example', redirectUri: '', providerType: 'woocommerce', expired: false }) })));
  const dict = LOCALES[locale];
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={dict}>
        <MemoryRouter initialEntries={['/commerce/authorize?state=s-1']}><CommerceAuthorizePage /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
  fireEvent.click(await screen.findByRole('button', { name: dict.commerceAuthorize.approve }));
}

describe('a store that was not connected', () => {
  it.each(['en', 'fa', 'tr'] as Locale[])('the plan does not include it (%s)', async (locale) => {
    await refused(locale, 403, 'plan_locked');
    expect(await screen.findByText(LOCALES[locale].plugins.error.plan_locked)).toBeTruthy();
    expect(screen.queryByText('plan_locked')).toBeNull();
  });

  it('the plan could not be read', async () => {
    await refused('en', 503, 'entitlement_status_unavailable');
    expect(await screen.findByText(en.commerceAuthorize.genericError)).toBeTruthy();
  });
});
