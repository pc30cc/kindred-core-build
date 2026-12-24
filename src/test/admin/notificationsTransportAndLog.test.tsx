/**
 * Super Admin → Notifications: a page that could not be read says so, either
 * push transport counts as a working one, and the log is only cleaned up with
 * the number of records it removes on screen.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

vi.mock('@/lib/apiBase', () => ({ API_BASE: '' }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn(), useToast: () => ({ toast: vi.fn() }) }));

import AdminNotificationsPage from '@/pages/admin/NotificationsPage';
import { NotificationLogCleanup } from '@/components/admin/notifications/NotificationLogCleanup';
import type { PushPlatformSettings } from '@/hooks/useAdminNotifications';

const words = en.admin.notifications;
const settings = { push_enabled: true, default_preview: true, dispatch_log_retention_days: 30, dispatch_log_auto_purge: true, categories: [], templates: {} };
const stats = { total: 12, expired: 7, oldest: null, retentionDays: 30, autoPurge: true, lastPurgedAt: null, lastPurgedCount: null };

let replies: Record<string, { status: number; body: unknown }>;
const fetchMock = vi.fn(async (url: string) => {
  const path = Object.keys(replies).find((p) => String(url).includes(p));
  const r = path ? replies[path] : { status: 200, body: {} };
  return { ok: r.status < 400, status: r.status, json: async () => r.body, text: async () => JSON.stringify(r.body), headers: new Headers() };
});
beforeEach(() => { fetchMock.mockClear(); vi.stubGlobal('fetch', fetchMock); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const show = (ui: JSX.Element) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider initialLocale="en" initialTranslations={en}>{ui}</I18nProvider>
  </QueryClientProvider>,
);
const button = (name: string) => screen.getByRole('button', { name }) as HTMLButtonElement;
const transport = (firebase: boolean, apns?: boolean) => ({
  configured: firebase, projectId: null, clientEmailMasked: null, ...(apns === undefined ? {} : { apns: { configured: apns } }),
});

describe('the page', () => {
  it('says the settings could not be read, and reads them again on Retry', async () => {
    replies = { '/notifications/settings': { status: 500, body: { error: 'down' } } };
    show(<AdminNotificationsPage />);
    expect(await screen.findByText(words.common.loadFailed)).toBeTruthy();
    replies = { '/notifications/settings': { status: 200, body: { settings, transport: transport(true, true), provisioned: true } } };
    fireEvent.click(button(en.common.retry));
    expect(await screen.findByText(words.status.transportReady)).toBeTruthy();
  });

  it.each([
    ['only Apple’s key', transport(false, true), true],
    ['only Firebase', transport(true, false), true],
    ['an older server, Firebase alone', transport(true), true],
    ['neither', transport(false, false), false],
  ])('%s', async (_name, state, ready) => {
    replies = { '/notifications/settings': { status: 200, body: { settings, transport: state, provisioned: true } } };
    show(<AdminNotificationsPage />);
    expect(await screen.findByText(ready ? words.status.transportReady : words.status.transportMissing)).toBeTruthy();
    expect(button(words.status.sendTest).disabled).toBe(!ready);
    expect(screen.queryAllByText(words.status.transportMissingHint)).toHaveLength(ready ? 0 : 1);
  });
});

describe('the test notification', () => {
  it('says for every device that did not get it why, beside the code', async () => {
    replies = {
      '/notifications/settings': { status: 200, body: { settings, transport: transport(true, true), provisioned: true } },
      '/notifications/test': { status: 200, body: { success: true, devices: 3, accepted: 1, failures: [
        { platform: 'ios', status: 410, error: 'Unregistered' },
        { platform: 'android', status: 403, error: 'SENDER_ID_MISMATCH: SenderId mismatch' },
      ] } },
    };
    show(<AdminNotificationsPage />);
    fireEvent.click(await screen.findByRole('button', { name: words.status.sendTest }));
    const list = (await screen.findByText(words.status.testFailures.intro)).parentElement!;
    const rows = [...list.querySelectorAll('li')].map((li) => li.textContent);
    expect(rows).toEqual([
      `iOS: ${words.status.testFailures.gone} 410 · Unregistered`,
      `Android: ${words.status.testFailures.otherApp} 403 · SENDER_ID_MISMATCH: SenderId mismatch`,
    ]);
  });
});

describe('the log cleanup', () => {
  const panel = () => show(<NotificationLogCleanup draft={settings as unknown as PushPlatformSettings} set={() => {}} />);
  const cleanupWords = words.diagnostics.cleanup;

  it('waits for the number of records, and offers a retry when it cannot be read', async () => {
    replies = { '/log/stats': { status: 500, body: { error: 'down' } } };
    panel();
    expect(await screen.findByText(cleanupWords.statsFailed)).toBeTruthy();
    expect(button(cleanupWords.now).disabled).toBe(true);
    replies = { '/log/stats': { status: 200, body: stats } };
    fireEvent.click(button(en.common.retry));
    await waitFor(() => expect(button(cleanupWords.now).disabled).toBe(false));
    fireEvent.click(button(cleanupWords.now));
    expect((await screen.findByRole('alertdialog')).textContent).toContain('7');
  });
});
