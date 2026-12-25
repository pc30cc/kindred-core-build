/**
 * Super Admin → Providers → Billing: several gateways are active at once and
 * each keeps its own saved settings, so the form of the one being opened
 * shows ITS settings, default or not. A save replaces every setting that is
 * not a credential, so nothing can be saved before they have been read.
 */
import { describe, it, expect, vi, afterEach, beforeEach } from 'vitest';
import { render, screen, fireEvent, cleanup, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/providers', async () => {
  const sync = await import('@/providers/sync');
  return {
    ...sync,
    useProviderSummary: () => ({}),
    useRegisteredProviders: () => [],
    providerRegistry: { getResolutionChain: () => [], checkAllHealth: async () => ({}) },
  };
});

import { AdminProviderWorkspace } from '@/features/providers/AdminProviderWorkspace';

let stored: Record<string, { config: Record<string, unknown>; secretKeysSet: string[] }>;
let failReads: boolean | string;
let puts: { url: string; body: { config?: Record<string, unknown> } }[];

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  failReads = false;
  puts = [];
  stored = {
    paddle_sandbox: { config: { client_token: 'test_x' }, secretKeysSet: ['api_key', 'webhook_secret'] },
    paddle: {
      config: { client_token: 'live_x', card_auto_renew: 'true', product_id: 'pro_live' },
      secretKeysSet: ['api_key', 'webhook_secret'],
    },
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (init?.method === 'PUT') {
      puts.push({ url, body: JSON.parse(String(init.body)) });
      return answer(200, {});
    }
    if (url.includes('/runtime-config/')) return answer(200, { value: { provider_name: 'paddle_sandbox' }, secretKeysSet: [] });
    const name = decodeURIComponent(url.split('/providers/')[1] ?? '');
    if (failReads === true || failReads === name) return answer(503, { error: 'unavailable' });
    return answer(200, { provider_name: name, ...stored[name] });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const open = (vendor: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <MemoryRouter><AdminProviderWorkspace type="billing" initialVendor={vendor} /></MemoryRouter>
    </I18nProvider>
  </QueryClientProvider>,
);

describe('a billing gateway opens on its own saved settings', () => {
  it('shows a gateway that is not the default as saved, and a save keeps what was not touched', async () => {
    open('paddle');
    expect(await screen.findByDisplayValue('live_x')).toBeTruthy();
    expect(screen.getByDisplayValue('pro_live')).toBeTruthy();
    expect(screen.getAllByText(en.adminProviders.form.savedSecret)).toHaveLength(2);
    fireEvent.click(screen.getByRole('button', { name: en.adminProviders.panel.saveChanges }));
    await waitFor(() => expect(puts.length).toBe(2));
    expect(puts[0].url).toContain('/api/admin/billing/providers/paddle');
    expect(puts[0].body.config).toMatchObject({ client_token: 'live_x', card_auto_renew: 'true', product_id: 'pro_live' });
  });

  it.each([
    ['all but its settings', 'paddle'],
    ['no gateway', true],
  ])('offers no form while %s could be read, and reads again on request', async (_what, failing) => {
    failReads = failing;
    open('paddle');
    expect(await screen.findByText(en.adminProviders.panel.settingsLoadFailed)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.adminProviders.panel.saveChanges })).toBeNull();
    failReads = false;
    fireEvent.click(screen.getByRole('button', { name: en.adminProviders.panel.retry }));
    expect(await screen.findByDisplayValue('live_x')).toBeTruthy();
  });

  it('treats the default gateway the same way', async () => {
    failReads = true;
    open('paddle_sandbox');
    expect(await screen.findByText(en.adminProviders.panel.settingsLoadFailed)).toBeTruthy();
    expect(screen.queryByRole('button', { name: en.adminProviders.panel.saveChanges })).toBeNull();
  });
});
