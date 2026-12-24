/**
 * The visitor panel: a visitor that could not be read is said so (with
 * another try), a session that is gone is said to be gone, and addresses are
 * shown as written, with Latin digits, so they can be copied.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'fa', dir: 'rtl' }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn() }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => p }));
vi.mock('@/hooks/useWorkspaceSections', () => ({ useWorkspaceSections: () => ({ visible: () => true }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import { VisitorDetailPanel } from '@/components/visitors/VisitorDetailPanel';
import { shouldRetryQuery } from '@/lib/queryRetry';
import { installPersianDigits, uninstallPersianDigits } from '@/lib/persian-digits';

const PAGE = 'https://shop.test/p/42';
const VISITOR = {
  id: 's1', visitor_id: 'v1', workspace_id: 'ws-1', status: 'online', current_page: PAGE, last_activity_at: '2026-12-01T10:00:00Z',
  started_at: '2026-12-01T10:00:00Z', browser: 'Chrome', device: null, os: null, referrer: 'https://r.test/7', ip_display: '-', ip_raw: null,
  can_view_raw_ip: false, conversation: null, contact: { id: 'c1', name: 'Ali', email: 'ali12@x.test', avatar_url: null },
  geo: { country: null, country_code: null, region: null, city: null, latitude: null, longitude: null, source: 'none' },
};

let status = 200;
let reads = 0;
beforeEach(() => {
  status = 200;
  reads = 0;
  vi.stubGlobal('fetch', async (url: string) => {
    if (url.includes('page-history')) {
      return new Response(JSON.stringify({ entry: { landing_url: `${PAGE}?a=1`, landed_at: null, referrer: null }, current: null, items: [] }));
    }
    if (!url.includes('/visitor-intel/s1')) return new Response('{}');
    reads++;
    return new Response(JSON.stringify(status === 200 ? VISITOR : { error: 'x' }), { status });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); uninstallPersianDigits(); });

const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: (n, e) => n < 1 && shouldRetryQuery(n, e), retryDelay: 1 } } })}>
    <VisitorDetailPanel workspaceId="ws-1" sessionId="s1" onBack={() => undefined} />
  </QueryClientProvider>,
);

it('says a session is gone, and asks for it once', async () => {
  status = 404;
  open();
  expect(await screen.findByText('visitors.drawerNotFound')).toBeTruthy();
  expect(screen.queryByText('visitors.drawerLoading')).toBeNull();
  expect(reads).toBe(1);
});

it('offers another try after a failure', async () => {
  status = 500;
  open();
  fireEvent.click(await screen.findByText('visitors.errorRetry', {}, { timeout: 5000 }));
  status = 200;
  expect(await screen.findByText('ali12@x.test')).toBeTruthy();
});

it('keeps the digits of the e-mail and of every page address', async () => {
  const { container } = open();
  installPersianDigits();
  await waitFor(() => expect(container.textContent).toContain(`${PAGE}?a=1`));
  for (const text of ['ali12@x.test', PAGE, 'https://r.test/7']) expect(screen.getByText(text)).toBeTruthy();
});
