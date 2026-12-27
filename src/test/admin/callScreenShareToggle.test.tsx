/**
 * Super Admin → Call Center → Features: showing a screen in a call is the
 * platform's to switch on, off until somebody does, and says what it takes
 * besides (docs/visitor-widget/P7.md §9). What is not built yet still waits.
 * The real page and its client; the server is a fake.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { serve } from '../calls/fakeShareRoom';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));
const { default: AdminCallCenterPage } = await import('@/pages/admin/CallCenterPage');

let settings: Record<string, unknown>;
let server: ReturnType<typeof serve>;
beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
beforeEach(() => {
  settings = { call_center_enabled: true, voice_calls_enabled: true, screen_share_enabled: false, call_transfer_enabled: false, advanced_routing_enabled: false };
  const platform = () => ({ body: { settings, stats: { enabled_workspaces: 0, active_calls: 0, waiting_calls: 0 } } });
  const save = ({ body }: { body: unknown }) => { settings = { ...settings, ...(body as object) }; return { body: { settings } }; };
  server = serve([
    ['GET', /\/admin\/platform$/, platform],
    ['PUT', /\/admin\/platform$/, save],
    ['GET', /\/admin\/workspaces$/, () => ({ body: { workspaces: [] } })],
  ]);
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function features(locale: Locale, words: typeof en) {
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={words}><MemoryRouter><AdminCallCenterPage /></MemoryRouter></I18nProvider>
    </QueryClientProvider>,
  );
  fireEvent.mouseDown(await screen.findByRole('tab', { name: words.callCenter.adminPage.tabs.features }), { button: 0 });
}
const toggle = (name: string) => screen.getByRole('switch', { name }) as HTMLButtonElement;

describe('the platform\'s switch for showing a screen in a call', () => {
  it.each([['en', en], ['fa', fa], ['tr', tr]] as Array<[Locale, typeof en]>)('is off, says what it needs besides, and is saved by itself (%s)', async (locale, words) => {
    await features(locale, words);
    const { screenShare } = words.callCenter.adminPage.featureToggles;
    expect(toggle(screenShare).getAttribute('aria-checked')).toBe('false');
    expect(toggle(screenShare).disabled).toBe(false);
    const row = toggle(screenShare).parentElement!;
    expect(row.textContent).toContain(words.widgetCalls.adminHint);
    expect(within(row).queryByText(words.callCenter.admin.comingSoon)).toBeNull();
    fireEvent.click(toggle(screenShare));
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: words.callCenter.adminPage.buttons.savePlatform })); });
    await waitFor(() => expect(settings.screen_share_enabled).toBe(true));
    expect(server.asked.filter((asked) => asked.method !== 'GET').map((asked) => asked.body)).toEqual([{ screen_share_enabled: true }]);
    expect(toggle(screenShare).getAttribute('aria-checked')).toBe('true');
  });

  it('what is not built yet stays where it was', async () => {
    await features('en', en);
    const { callTransfer, advancedRouting } = en.callCenter.adminPage.featureToggles;
    for (const name of [callTransfer, advancedRouting]) {
      expect(toggle(name).disabled).toBe(true);
      expect(within(toggle(name).parentElement!).getByText(en.callCenter.admin.comingSoon)).toBeTruthy();
    }
  });
});
