/**
 * Call Center → Callbacks: how long ago is said in the panel's own language,
 * and "Updated" only once something was read.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import type en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { setAppDateLocale } from '@/lib/date';

const read = vi.hoisted(() => ({ callbacks: [] as unknown[], at: 0 }));
vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' }, notFound: false }) }));
vi.mock('@/hooks/useCallCenter', () => ({
  useCallCenterCapabilities: () => ({ data: undefined }),
  useCallCenterCallbacks: () => ({ data: { callbacks: read.callbacks }, isFetching: false, refetch: vi.fn(), dataUpdatedAt: read.at }),
}));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => ({ data: undefined }) }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkInline: () => null }));

const CallbacksPage = (await import('@/pages/app/call-center/CallbacksPage')).default;
afterEach(() => { cleanup(); setAppDateLocale('en'); });

function mount(locale: 'fa' | 'tr', words: typeof en) {
  setAppDateLocale(locale); // as the app's start and its language switcher do
  render(
    <QueryClientProvider client={new QueryClient()}>
      <MemoryRouter>
        <I18nProvider initialLocale={locale} initialTranslations={words}><CallbacksPage /></I18nProvider>
      </MemoryRouter>
    </QueryClientProvider>,
  );
  return document.body.textContent ?? '';
}

describe('the callbacks page says how long ago', () => {
  it.each([
    ['fa', fa as unknown as typeof en, /5 دقیقه پیش|۵ دقیقه پیش/],
    ['tr', tr as unknown as typeof en, /5 dakika önce/],
  ] as const)('in %s', (locale, words, five) => {
    read.at = Date.now() - 5 * 60_000;
    read.callbacks = [{
      id: '3fa85f64-5717-4562-b3fc-2c963f66afa6', workspace_id: 'ws-1', status: 'requested', channel: 'voice',
      metadata: { name: 'Sara' }, created_at: new Date(Date.now() - 5 * 60_000).toISOString(),
    }];
    const text = mount(locale, words);
    expect(text.match(new RegExp(five, 'g'))).toHaveLength(2);
    expect(text).not.toMatch(/\bago\b/);
  });

  it('nothing before the first answer', () => {
    read.at = 0;
    read.callbacks = [];
    mount('fa', fa as unknown as typeof en);
    expect(screen.queryByText(new RegExp(fa.callCenter.callbacks.updatedPrefix), { selector: 'span' })).toBeNull();
  });
});
