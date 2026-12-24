/**
 * Providers: the types whose platform setting nothing on the server reads
 * (src/features/providers/schemas.ts, `notInUse`). Their vendors are listed
 * and what was saved stays, but none can be activated, and the page says why
 * instead of naming a vendor that serves requests.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const saved = vi.hoisted(() => ({ value: null as Record<string, unknown> | null }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: 'international' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/providers', () => ({
  useProviderSummary: () => ({ captcha: { active: null, effective: 'stub', registered: ['stub'] } }),
  useRegisteredProviders: () => [],
  providerRegistry: { getResolutionChain: () => [], checkAllHealth: async () => ({}) },
  getGlobalDefaultProvider: async () => saved.value,
  setGlobalDefaultProvider: async () => ({ error: null }),
  removeGlobalDefaultProvider: async () => ({ error: null }),
  testProviderConnection: async () => ({ status: 'unknown', message: '', checkedAt: 0 }),
  getFallbackLog: () => [],
}));

import { AdminProviderWorkspace } from '@/features/providers/AdminProviderWorkspace';
import { PROVIDER_SCHEMAS } from '@/features/providers/schemas';

const NOT_IN_USE = Object.values(PROVIDER_SCHEMAS).filter((s) => s.notInUse).map((s) => s.type).sort();
const p = en.adminProviders.panel;

function sources(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    if (e.name === 'node_modules' || e.name === 'dist') return [];
    const path = join(dir, e.name);
    return e.isDirectory() ? sources(path) : path.endsWith('.ts') ? [path] : [];
  });
}

afterEach(cleanup);

describe('the provider types nothing reads', () => {
  it('are these, and no server file reads their setting', () => {
    expect(NOT_IN_USE).toEqual([
      'cache', 'captcha', 'database', 'feature_flag', 'geo_enrichment', 'map_tiles', 'notification', 'search', 'widget',
    ]);
    const server = ['server', 'worker', 'channels', 'shared'].flatMap((d) => sources(join(process.cwd(), d)));
    const reads = server.flatMap((file) => {
      const text = readFileSync(file, 'utf8');
      return NOT_IN_USE.filter((type) => text.includes(`default_${type}_provider`)).map((type) => `${file}: ${type}`);
    });
    expect(server.length).toBeGreaterThan(100);
    expect(reads).toEqual([]);
  });

  it('offer no vendor to activate; the types the server reads still do', () => {
    for (const type of NOT_IN_USE) expect(PROVIDER_SCHEMAS[type].vendors.filter((v) => !v.comingSoon), type).toEqual([]);
    for (const type of ['ai', 'cdn', 'storage', 'email', 'sms', 'billing']) {
      expect(PROVIDER_SCHEMAS[type].vendors.some((v) => !v.comingSoon), type).toBe(true);
    }
  });

  it('say so on the page, a saved vendor included, which can still be removed', async () => {
    saved.value = { provider_name: 'turnstile', config: { site_key: 'k' }, secretKeysSet: ['secret_key'] };
    render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminProviderWorkspace type="captcha" /></MemoryRouter></I18nProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(p.notInUse)).toBeTruthy();
    expect(screen.queryByText(p.vendorActiveNote)).toBeNull();
    expect(screen.queryByRole('button', { name: p.saveActivate })).toBeNull();
    expect(screen.queryByRole('button', { name: p.saveChanges })).toBeNull();
    // The saved vendor is off, not active: beside its name and in the list.
    expect(screen.queryByText(p.vendorActive)).toBeNull();
    expect(screen.getByText(en.adminProviders.storage.offShort)).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: p.tabs.overview }), { button: 0 });
    expect(await screen.findByRole('button', { name: p.removeDefault })).toBeTruthy();
    expect(screen.getByText(p.notInUse)).toBeTruthy();
    expect(document.body.textContent).not.toContain('is handling every request');
  });

  it('the database names the one the server runs on', async () => {
    saved.value = null;
    vi.stubGlobal('fetch', vi.fn(async () => new Response(JSON.stringify({ saved: { database: 'postgres_self_hosted' } }), { status: 200, headers: { 'Content-Type': 'application/json' } })));
    try {
      render(
        <QueryClientProvider client={new QueryClient()}>
          <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminProviderWorkspace type="database" /></MemoryRouter></I18nProvider>
        </QueryClientProvider>,
      );
      const label = await screen.findByText(p.runtimeProvider);
      await vi.waitFor(() => expect(label.closest('div')!.parentElement!.textContent).toContain('PostgreSQL (Self-Hosted)'));
      expect(document.body.textContent).not.toContain('current active instance');
    } finally { vi.unstubAllGlobals(); }
  });

  it('a database that was not read is not said to be unset', async () => {
    saved.value = null;
    vi.stubGlobal('fetch', vi.fn(async () => new Response('{}', { status: 500 })));
    try {
      render(
        <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
          <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminProviderWorkspace type="database" /></MemoryRouter></I18nProvider>
        </QueryClientProvider>,
      );
      const cell = (await screen.findByText(p.runtimeProvider)).closest('div')!.parentElement!;
      expect(cell.textContent).toContain('—');
      expect(cell.textContent).not.toContain(en.adminProviders.status.none);
    } finally { vi.unstubAllGlobals(); }
  });

  it('with nothing saved, ask for no vendor that would become the default', async () => {
    saved.value = null;
    render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminProviderWorkspace type="captcha" /></MemoryRouter></I18nProvider>
      </QueryClientProvider>,
    );
    expect(await screen.findByText(p.notInUse)).toBeTruthy();
    fireEvent.mouseDown(screen.getByRole('tab', { name: p.tabs.overview }), { button: 0 });
    expect(await screen.findByText(p.notInUse)).toBeTruthy();
    expect(screen.queryByText(p.notConfiguredDesc)).toBeNull();
    expect(screen.queryByRole('button', { name: p.chooseVendor })).toBeNull();
  });
});
