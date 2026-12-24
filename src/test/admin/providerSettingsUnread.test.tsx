/**
 * A provider screen whose saved settings could not be read says so and offers
 * to read them again. It never says "not configured" and never shows an empty
 * form, which a save would put in the place of what is stored.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'iran', allowsProvider: () => true }) }));
vi.mock('@/providers', async (orig) => ({
  ...(await orig<typeof import('@/providers')>()),
  useProviderSummary: () => ({}),
  useRegisteredProviders: () => [],
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));

import { getGlobalDefaultProvider } from '@/providers';
import { AdminProviderWorkspace } from '@/features/providers/AdminProviderWorkspace';
import { AdminStorageProvidersPanel } from '@/features/providers/AdminStorageProvidersPanel';
import { AdminSmsProviderCard } from '@/features/providers/AdminSmsProviderCard';
import { AdminBacklinksProviderCard } from '@/features/providers/AdminBacklinksProviderCard';
import { AdminKeywordsProviderCard } from '@/features/providers/AdminKeywordsProviderCard';
import { AdminRankTrackingProviderCard } from '@/features/providers/AdminRankTrackingProviderCard';
import { AdminPerformanceProviderCard } from '@/features/providers/AdminPerformanceProviderCard';
import { VisitorIntelligenceSection } from '@/features/providers/VisitorIntelligenceSection';

const p = en.adminProviders.panel;
type Answer = { status: number; body: unknown };
let answer: (url: string) => Answer;
const down: Answer = { status: 500, body: { error: 'internal_error' } };
const ok = (body: unknown): Answer => ({ status: 200, body });

beforeEach(() => {
  vi.stubGlobal('fetch', vi.fn(async (url: string) => {
    const { status, body } = answer(String(url));
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function show(ui: React.ReactElement) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale="en" initialTranslations={en}>{ui}</I18nProvider>
    </QueryClientProvider>,
  );
}
const page = () => document.body.textContent ?? '';
const retry = () => fireEvent.click(screen.getByRole('button', { name: p.retry }));

describe('the platform default of a provider type', () => {
  it('is null when none is set, and a failed read is not that', async () => {
    answer = () => ok({ value: null });
    expect(await getGlobalDefaultProvider('search')).toBeNull();
    answer = () => down;
    await expect(getGlobalDefaultProvider('search')).rejects.toMatchObject({ status: 500 });
  });

  it('a gateway whose settings could not be read is not one without settings', async () => {
    let gateway: Answer = down;
    answer = (url) => (url.includes('/runtime-config/') ? ok({ value: { provider_name: 'zarinpal' } }) : gateway);
    await expect(getGlobalDefaultProvider('billing')).rejects.toMatchObject({ status: 500 });
    // A default left over from the other edition does not lock the screen.
    gateway = { status: 400, body: { error: 'PROVIDER_NOT_AVAILABLE_IN_EDITION' } };
    expect(await getGlobalDefaultProvider('billing')).toEqual({ provider_name: 'zarinpal', config: {}, secretKeysSet: [] });
  });
});

describe('a provider screen that could not read its settings', () => {
  it('the workspace of a provider type: no form, no "using the fallback", and a retry', async () => {
    answer = () => down;
    show(<MemoryRouter><AdminProviderWorkspace type="ai" /></MemoryRouter>);
    await screen.findByText(p.settingsLoadFailed);
    expect(page()).not.toContain(p.usingFallback);
    expect(screen.queryByRole('button', { name: p.saveActivate })).toBeNull();
    answer = () => ok({ value: { provider_name: 'anthropic', config: { model: 'claude-x' } }, secretKeysSet: ['config.api_key'] });
    retry();
    await screen.findByText(en.adminProviders.form.savedSecret);
    expect(screen.queryByText(p.settingsLoadFailed)).toBeNull();
  });

  it('the storage pool: no "0 configured", no form', async () => {
    answer = () => down;
    show(<AdminStorageProvidersPanel />);
    await screen.findByText(p.settingsLoadFailed);
    expect(page()).not.toContain(en.adminProviders.storage.noPrimary);
    expect(screen.queryByRole('button', { name: en.adminProviders.storage.saveAndAdd })).toBeNull();
  });

  it('the geo and map section says where both are set, whatever is saved here', async () => {
    answer = () => down;
    show(<VisitorIntelligenceSection />);
    await screen.findByText(en.adminProviders.geoSource.note);
    expect(page()).not.toMatch(/Active:/);
  });

  it.each([
    ['SMS', AdminSmsProviderCard, 'Not Configured', 'Configure'],
    ['backlinks', AdminBacklinksProviderCard, en.adminPages.plugins.seo.notConfigured, en.adminPages.plugins.seo.configure],
    ['keywords', AdminKeywordsProviderCard, en.adminPages.plugins.seo.notConfigured, en.adminPages.plugins.seo.configure],
    ['rank tracking', AdminRankTrackingProviderCard, en.adminPages.plugins.seo.notConfigured, en.adminPages.plugins.seo.configure],
    ['performance', AdminPerformanceProviderCard, en.adminPages.plugins.seo.notConfigured, en.adminPages.plugins.seo.configure],
  ])('the %s card: not "not configured", nothing to configure, and a retry', async (_name, Card, notConfigured, configure) => {
    answer = () => down;
    show(<Card />);
    await screen.findByText(p.settingsLoadFailed);
    expect(page()).not.toContain(notConfigured);
    expect(screen.queryByRole('button', { name: configure })).toBeNull();
    answer = () => ok({ providerName: 'disabled', configured: false, enabled: false, hasApiKey: false, hasCredentials: false, login: null });
    retry();
    await waitFor(() => expect(page()).toContain(notConfigured));
    expect(screen.getByRole('button', { name: configure })).toBeTruthy();
  });
});
