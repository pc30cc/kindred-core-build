/**
 * Every plugin of the catalogue has a name in every language of the panel,
 * the ones still to come included, and every switch says what it switches.
 */
import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { accountHandle, pluginName } from '@/lib/pluginName';
import { PLUGIN_REGISTRY } from '../../../server/plugins/registry';

vi.mock('@/lib/plugins-api', () => ({
  adminPluginsApi: {
    list: vi.fn(async () => ({
      items: PLUGIN_REGISTRY.map((p) => ({ ...p, enabled: true, rolloutStatus: 'public', maintenanceMode: false, installations: 0, policy: {} })),
    })),
    update: vi.fn(),
  },
}));
vi.mock('@/components/plugins/ChannelsRuntimePanel', () => ({ ChannelsRuntimePanel: () => null }));
vi.mock('@/components/plugins/ChannelsWorkerStatus', () => ({ ChannelsWorkerStatus: () => null }));

const { default: AdminPluginsPage } = await import('@/pages/admin/PluginsPage');
afterEach(cleanup);

const lookup = (texts: unknown) => (key: string) =>
  (key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], texts) as string | undefined) ?? key;

describe('the name of a plugin', () => {
  it.each(PLUGIN_REGISTRY.map((p) => [p.id]))('%s: in English, Persian and Turkish', (id) => {
    for (const texts of [en, fa, tr]) expect(lookup(texts)(`plugins.${id}.name`)).not.toBe(`plugins.${id}.name`);
  });

  it('is the one name for the provider of a mailbox too, and the id for a plugin without texts', () => {
    expect(pluginName(lookup(en), 'yahoo')).toBe('Yahoo Mail');
    expect(pluginName(lookup(en), 'brandnew')).toBe('brandnew');
  });

  it('an account is @name, a phone number as it is', () => {
    expect(accountHandle('x', 'shop')).toBe('@shop');
    expect(accountHandle('whatsapp', '+1 555')).toBe('+1 555');
  });

  it('is what Super Admin lists, with a named switch and list on each', async () => {
    render(
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <I18nProvider initialLocale="en" initialTranslations={en}><MemoryRouter><AdminPluginsPage /></MemoryRouter></I18nProvider>
      </QueryClientProvider>,
    );
    for (const name of ['WhatsApp', 'Yahoo Mail', 'OpenCart', 'HubSpot']) expect(await screen.findByText(name)).toBeInTheDocument();
    for (const control of [...screen.getAllByRole('switch'), ...screen.queryAllByRole('combobox')]) expect(control).toHaveAccessibleName();
  });
});

it('the switches of the notification settings take their row\'s name', () => {
  const page = readFileSync('src/pages/app/settings/NotificationsPage.tsx', 'utf8');
  for (const [tag] of page.matchAll(/<Switch\b[^>]*/g)) expect(tag).toMatch(/aria-label|\bid=/);
});
