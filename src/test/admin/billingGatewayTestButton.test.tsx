/**
 * Super Admin → Providers → Billing: every gateway is tested on its own card,
 * by the server, with the saved settings of that gateway; the answer is said
 * in words in the card. Nothing on the page speaks of the browser registry's
 * 'stub', which handles no payment.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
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
    // What the browser knows of billing: only the stub (bootstrap.ts).
    useProviderSummary: () => ({ billing: { active: null, effective: 'stub' } }),
    useRegisteredProviders: () => [{ name: 'stub', priority: 0, meta: { builtIn: true } }],
    providerRegistry: { getResolutionChain: () => [{ step: 'fallback', providerName: 'stub', isActive: true }], checkAllHealth: async () => ({}) },
  };
});

import { AdminProviderWorkspace } from '@/features/providers/AdminProviderWorkspace';

const P = en.adminProviders.panel;
let testAnswer: { status: number; body: unknown } | 'offline';
let tested: string[];

beforeEach(() => {
  vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
  tested = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });
    if (init?.method === 'POST') {
      tested.push(url);
      if (testAnswer === 'offline') throw new TypeError('Failed to fetch');
      return answer(testAnswer.status, testAnswer.body);
    }
    if (url.includes('/runtime-config/')) return answer(200, { value: null, secretKeysSet: [] });
    return answer(200, { config: {}, secretKeysSet: ['merchant_id'] });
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

const runTest = async () => {
  fireEvent.click(await screen.findByRole('button', { name: P.test }));
  return screen.findByRole('status');
};

describe('testing a billing gateway', () => {
  it.each(['zarinpal', 'zibal', 'apirone'])('%s: the button on its card asks the server about that gateway', async (vendor) => {
    testAnswer = { status: 200, body: { success: true } };
    open(vendor);
    expect((await runTest()).textContent).toBe(P.gatewayTestOk);
    expect(tested).toEqual([expect.stringMatching(new RegExp(`/api/admin/billing/providers/${vendor}/test$`))]);
  });

  it.each<[string, typeof testAnswer, string[]]>([
    ['what the gateway refused', { status: 200, body: { success: false, error: 'ZarinPal -11: terminal is not active' } }, [P.gatewayTestRefused, 'ZarinPal -11: terminal is not active']],
    ['a gateway of the other edition', { status: 409, body: { error: 'PROVIDER_NOT_AVAILABLE_IN_EDITION' } }, [P.gatewayNotInEdition]],
    ['a gateway the server does not know', { status: 404, body: { error: 'Unknown provider' } }, [P.gatewayUnknown]],
    ['a failure of the server', { status: 500, body: { error: 'internal_error' } }, [P.gatewayTestNotRun]],
    ['a server that was not reached', 'offline', [en.settings.errors.network]],
  ])('says %s in words', async (_what, answer, texts) => {
    testAnswer = answer;
    open('zarinpal');
    const status = await runTest();
    expect([...status.querySelectorAll('p')].map((p) => p.textContent)).toEqual(texts);
  });

  it('nothing on the page names the stub, in any section', async () => {
    open('zarinpal');
    await screen.findByRole('button', { name: P.test });
    expect(document.body.textContent).not.toMatch(/stub/i);
    expect(screen.queryByRole('tab', { name: P.tabs.runtime })).toBeNull();
    const overview = screen.getByRole('tab', { name: P.tabs.overview });
    fireEvent.mouseDown(overview, { button: 0 });
    expect(await screen.findByText(P.billingServing)).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/stub/i);
  });
});
