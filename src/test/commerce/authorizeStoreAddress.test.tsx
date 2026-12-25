/**
 * The consent screen names the store that is being connected by its address:
 * the folder it is installed in too, when the plugin sent one, and its origin
 * otherwise (a WooCommerce plugin older than 1.2.7, WHMCS).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/useWorkspace', () => ({ useWorkspaces: () => ({ data: [{ id: 'ws-1', name: 'Shop' }] }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'me' } }) }));

import CommerceAuthorizePage from '@/pages/CommerceAuthorizePage';

const ORIGIN = 'https://example.com';
let pairing: Record<string, unknown>;

beforeEach(() => {
  vi.spyOn(global, 'fetch').mockImplementation(async () => new Response(JSON.stringify({ redirectUri: `${ORIGIN}/cb`, requestedOrigin: ORIGIN, expired: false, used: false, ...pairing })));
});
afterEach(() => vi.restoreAllMocks());

async function described(over: Record<string, unknown>): Promise<string> {
  pairing = over;
  render(
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={['/commerce/authorize?state=state-0123456789']}><CommerceAuthorizePage /></MemoryRouter>
      </QueryClientProvider>
    </I18nProvider>,
  );
  // The page names a store without the protocol.
  return (await screen.findByText(/^example\.com/)).textContent ?? '';
}

describe('the store on the consent screen', () => {
  it.each([
    ['a WooCommerce shop in a folder', { providerType: 'woocommerce', storeUrl: `${ORIGIN}/shop` }, 'example.com/shop'],
    ['a WooCommerce shop that named no address', { providerType: 'woocommerce', storeUrl: null }, 'example.com'],
    ['an OpenCart store', { providerType: 'opencart', storeUrl: `${ORIGIN}/oc/` }, 'example.com/oc'],
  ])('%s', async (_name, over, address) => {
    expect(await described(over)).toBe(address);
  });
});
