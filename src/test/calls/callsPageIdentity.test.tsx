/**
 * A call's row shows who called once the visitor's profile is known. While
 * another batch of profiles is on its way the rows already known stay, and
 * only a new one waits: a row never changes its name after it was drawn.
 */
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({ batch: {} as Record<string, unknown> }));
const call = (id: string) => ({
  id, workspace_id: 'ws-1', state: 'ended', call_type: 'audio', visitor_session_id: `s-${id}`, visitor_name: null, visitor_email: null,
  visitor_phone: null, page_url: null, page_title: null, origin: null, created_at: '2026-12-01T10:00:00Z', metadata: {},
});

vi.mock('@/hooks/useWorkspace', () => ({ useActiveWorkspace: () => ({ workspace: { id: 'ws-1' }, notFound: false }) }));
vi.mock('@/hooks/useCallCenter', () => ({
  useCallCenterCallLog: () => ({ calls: [call('known'), call('new')], isLoading: false }),
  useCallCenterCall: () => ({ data: undefined }),
  useCallCenterCapabilities: () => ({ data: undefined }),
}));
vi.mock('@/hooks/useVisitorNetwork', () => ({ useVisitorNetworkBatchBySession: () => h.batch }));
vi.mock('@/hooks/useGeoEnrichmentRealtime', () => ({ useGeoEnrichmentRealtime: () => undefined }));
vi.mock('@/features/visitors/VisitorNetworkCard', () => ({ VisitorNetworkCard: () => null, VisitorNetworkInline: () => null }));
vi.mock('@/components/common/IdentitySkeleton', () => ({ IdentityRowSkeleton: () => <i data-testid="waits" /> }));

const CallsPage = (await import('@/pages/app/call-center/CallsPage')).default;

const waiting = (batch: Record<string, unknown>) => {
  h.batch = batch;
  const view = render(
    <QueryClientProvider client={new QueryClient()}><MemoryRouter><CallsPage /></MemoryRouter></QueryClientProvider>,
  );
  return Array.from(view.container.querySelectorAll('tbody tr')).map((row) => !!row.querySelector('[data-testid="waits"]'));
};

afterEach(cleanup);

it('only the rows whose profile is not known yet wait', () => {
  const known = { 's-known': { geo: { city: 'Tehran', country_code: null } } };
  expect(waiting({ data: undefined, isPending: true, isPlaceholderData: false })).toEqual([true, true]);
  cleanup();
  expect(waiting({ data: known, isPending: false, isPlaceholderData: true })).toEqual([false, true]);
  cleanup();
  expect(waiting({ data: known, isPending: false, isPlaceholderData: false })).toEqual([false, false]);
});
