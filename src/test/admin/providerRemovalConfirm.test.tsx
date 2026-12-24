/**
 * Removing a provider deletes its stored credentials, so every card asks
 * first, by name, and sends nothing until the answer.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { render, screen, fireEvent, waitFor, cleanup, configure } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const api = vi.hoisted(() => {
  const names = ['Sms', 'Backlinks', 'Keywords', 'RankTracking', 'Performance'];
  const row = { providerName: 'kavenegar', configured: true, enabled: true, hasApiKey: true, hasCredentials: true, login: 'me', sender: null };
  const mocks: Record<string, ReturnType<typeof vi.fn>> = {};
  for (const n of names) {
    mocks[`adminGet${n}Provider`] = vi.fn(async () => row);
    mocks[`adminDelete${n}Provider`] = vi.fn(async () => ({ ...row, configured: false }));
    mocks[`adminSave${n}Provider`] = vi.fn();
    mocks[`adminTest${n}Provider`] = vi.fn();
  }
  return mocks;
});
vi.mock('@/lib/api', () => api);
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));

import { AdminSmsProviderCard } from '@/features/providers/AdminSmsProviderCard';
import { AdminBacklinksProviderCard } from '@/features/providers/AdminBacklinksProviderCard';
import { AdminKeywordsProviderCard } from '@/features/providers/AdminKeywordsProviderCard';
import { AdminRankTrackingProviderCard } from '@/features/providers/AdminRankTrackingProviderCard';
import { AdminPerformanceProviderCard } from '@/features/providers/AdminPerformanceProviderCard';

const seo = en.adminPages.plugins.seo;
const words = en.adminProviders.confirmRemove;

vi.setConfig({ testTimeout: 30_000 });
configure({ asyncUtilTimeout: 10_000 });

beforeEach(() => { Object.values(api).forEach((m) => m.mockClear()); });
afterEach(cleanup);

describe('removing a provider', () => {
  it.each([
    ['Sms', AdminSmsProviderCard, en.adminProviders.types.sms.label],
    ['Backlinks', AdminBacklinksProviderCard, seo.backlinks.title],
    ['Keywords', AdminKeywordsProviderCard, seo.keywords.title],
    ['RankTracking', AdminRankTrackingProviderCard, seo.rank.title],
    ['Performance', AdminPerformanceProviderCard, seo.performance.title],
  ] as const)('%s asks first', async (key, Card, name) => {
    render(<I18nProvider initialLocale="en" initialTranslations={en}><Card /></I18nProvider>);
    const del = api[`adminDelete${key}Provider`];
    fireEvent.click(await screen.findByRole('button', { name: 'Remove' }));
    expect(await screen.findByText(words.title.replace('{{name}}', name))).toBeTruthy();
    expect(screen.getByText(words.credentials)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: en.adminProviders.form.cancel }));
    await waitFor(() => expect(screen.queryByText(words.credentials)).toBeNull());
    expect(del).not.toHaveBeenCalled();

    fireEvent.click(screen.getByRole('button', { name: 'Remove' }));
    await screen.findByText(words.credentials);
    fireEvent.click(screen.getByRole('button', { name: words.action }));
    await waitFor(() => expect(del).toHaveBeenCalledTimes(1));
  });
});
