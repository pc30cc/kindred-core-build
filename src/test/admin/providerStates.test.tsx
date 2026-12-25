/**
 * Super Admin → Providers: the state, the header and the counts follow the
 * vendor saved on the server. The browser's registry never holds a real
 * vendor, so it must not name its placeholder in one's place.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import { ProviderContextProvider } from '@/providers';
import AdminProvidersPage from '@/pages/admin/ProvidersPage';

const A = en.adminProviders;
let saved: Record<string, string>;

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
    if (url.includes('/provider-states')) return answer({ saved });
    const type = /runtime-config\/default_(\w+)_provider/.exec(url)?.[1];
    if (type) return answer({ value: saved[type] ? { provider_name: saved[type], config: {} } : null, secretKeysSet: [] });
    return answer({ config: {}, secretKeysSet: [], defaults: saved });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (query = '') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <MemoryRouter initialEntries={[`/admin/providers${query}`]}>
        <ProviderContextProvider><AdminProvidersPage /></ProviderContextProvider>
      </MemoryRouter>
    </I18nProvider>
  </QueryClientProvider>,
);
const card = (type: 'storage' | 'cdn' | 'sms' | 'ai' | 'email' | 'realtime' | 'auth' | 'database') => (
  screen.getAllByText(A.types[type].label).map((el) => el.closest('button')).find((b) => b?.className.includes('rounded-xl'))!
);

describe('the state of a provider type', () => {
  it('is the vendor saved on the server, and "not set" without one', async () => {
    saved = { storage: 'bunny_storage', sms: 'kavenegar', ai: 'openai' };
    open();
    await screen.findByText('bunny_storage');
    for (const [type, name] of [['storage', 'bunny_storage'], ['sms', 'kavenegar'], ['ai', 'openai']] as const) {
      expect(within(card(type)).getByText(name)).toBeTruthy();
      expect(within(card(type)).getByText(A.status.configured)).toBeTruthy();
    }
    expect(within(card('cdn')).getAllByText(A.status.none).length).toBeGreaterThan(0);
    expect(document.body.textContent).not.toMatch(/\bstub\b/);
  });

  it('email and realtime are not set until the server names what serves them', async () => {
    saved = {};
    open();
    await waitFor(() => expect(within(card('email')).getAllByText(A.status.none).length).toBeGreaterThan(0));
    expect(within(card('realtime')).getAllByText(A.status.none).length).toBeGreaterThan(0);
    // The sign-in, the database and the map do run on what is built in.
    expect(within(card('auth')).getByText(A.status.configured)).toBeTruthy();
    expect(within(card('database')).getByText(A.status.configured)).toBeTruthy();
    cleanup();
    saved = { email: 'smtp', realtime: 'centrifugo' };
    open();
    await screen.findByText('centrifugo');
    expect(within(card('email')).getByText(A.status.configured)).toBeTruthy();
  });

  it('the header of a saved CDN names it, and offers no test the browser cannot run', async () => {
    saved = { cdn: 'cloudflare' };
    open('?type=cdn');
    fireEvent.mouseDown(await screen.findByRole('tab', { name: A.panel.tabs.overview }), { button: 0 });
    expect(await screen.findByText(A.panel.servingConfigured.replace('{{provider}}', 'cloudflare'))).toBeTruthy();
    expect(screen.queryByRole('button', { name: A.panel.test })).toBeNull();
    expect(document.body.textContent).not.toMatch(/\bstub\b/);
  });

  it('a gateway says where it is switched on, beside its form and after a save', async () => {
    saved = { billing: 'zarinpal' };
    open('?type=billing&provider=zarinpal');
    expect(await screen.findByText(A.panel.gatewaySwitchNote)).toBeTruthy();
    expect(screen.getByRole('link', { name: A.panel.openGateways }).getAttribute('href')).toBe('/admin/finance?tab=gateways');
    expect(screen.queryByText(A.panel.vendorActive)).toBeNull();
    fireEvent.mouseDown(screen.getByRole('tab', { name: A.panel.tabs.overview }), { button: 0 });
    expect(await screen.findByText(A.panel.billingServing)).toBeTruthy();
    expect(screen.getByRole('link', { name: A.panel.openGateways })).toBeTruthy();
  });
});
