/**
 * The visitors list in the Persian panel: a page's address reads left to
 * right, a visitor is found by the country's name the row shows, and the
 * platform's own upkeep button is not a customer's.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ platformAdmin: false }));
vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'fa', dir: 'rtl' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner' }) }));
vi.mock('@/hooks/useAdmin', () => ({ useIsGlobalAdmin: () => ({ data: h.platformAdmin }) }));
vi.mock('@/hooks/useVisitorsRealtime', () => ({ useVisitorsRealtime: () => undefined }));
vi.mock('@/components/visitors/VisitorMap', () => ({ VisitorMap: () => null }));
vi.mock('@/components/visitors/VisitorDetailPanel', () => ({ VisitorDetailPanel: () => null }));
const visitor = (id: string, name: string, country: string, country_code: string) => ({
  id, visitor_id: id, status: 'online', current_page: `/chat/${id}`, last_activity_at: new Date().toISOString(), browser: 'Chrome', device: null, os: null,
  geo: { country, country_code, region: null, city: null, source: 'cache' }, contact: { id: `c-${id}`, name, email: null, avatar_url: null }, conversation: null,
});
vi.mock('@/hooks/useVisitors', () => ({
  useLiveVisitors: () => ({ data: { items: [visitor('a', 'Anna', 'Germany', 'DE'), visitor('b', 'Bruno', 'France', 'FR')] }, refetch: vi.fn() }),
  useVisitorMap: () => ({ data: { markers: [] }, refetch: vi.fn() }),
  useVisitorMapConfig: () => ({ data: undefined, isLoading: true }),
}));

import VisitorsPage from '@/pages/app/VisitorsPage';

beforeEach(() => { vi.stubGlobal('matchMedia', () => ({ matches: false, addEventListener: () => undefined, removeEventListener: () => undefined })); });
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });
const open = () => render(<QueryClientProvider client={new QueryClient()}><VisitorsPage /></QueryClientProvider>);

it('the address of a page starts with its slash', () => {
  open();
  expect(screen.getByText('/chat/a').getAttribute('dir')).toBe('ltr');
});

it.each(['\u0622\u0644\u0645\u0627\u0646', 'germany', '/chat/a'])('%s finds the German visitor alone', (query) => {
  open();
  fireEvent.change(screen.getByPlaceholderText('visitors.searchPlaceholder'), { target: { value: query } });
  expect(screen.getByText('Anna')).toBeTruthy();
  expect(screen.queryByText('Bruno')).toBeNull();
});

it('the geo cache button is for the platform team, not for the owner of a workspace', () => {
  h.platformAdmin = false;
  open();
  expect(screen.queryByText('visitors.warmGeoCta')).toBeNull();
  cleanup();
  h.platformAdmin = true;
  open();
  expect(screen.getByText('visitors.warmGeoCta')).toBeTruthy();
});
