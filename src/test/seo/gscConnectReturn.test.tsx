/**
 * Back from Google, the Search Console page finishes the connect with the
 * member's own session, or says why it failed; either is told once and leaves
 * the address, the code first of all.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, useLocation } from 'react-router-dom';
import { StrictMode, type ReactNode } from 'react';
import en from '@/i18n/locales/en';

const text = (key: string): string =>
  key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en) as string ?? key;
const { toast, api } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  api: { complete: vi.fn(), connected: false, status: null as string | null, lastError: null as string | null },
}));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: text, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => p }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/pages/app/seo/SeoPage', () => ({ GradientStatCard: () => null }));
vi.mock('@/lib/seo-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/seo-api')>()),
  completeGscOAuth: api.complete,
  getGscConnection: async () => ({ connection: { connected: api.connected, status: api.status, lastError: api.lastError, googleAccountEmail: null }, platformConfigured: true }),
  listGscProperties: async () => ({ properties: [] }),
  listGscAvailableSites: async () => ({ sites: [] }),
}));

const { SeoApiError } = await import('@/lib/seo-api');
const { GscInsightsSection } = await import('@/pages/app/seo/GscInsightsSection');

function Address() {
  const { pathname, search } = useLocation();
  return <output>{pathname + search}</output>;
}
function open(search: string) {
  render(
    <StrictMode>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter initialEntries={[`/shop/seo/gsc-insights/overview${search}`]}>
          <GscInsightsSection workspaceId="ws-1" subsectionKey="overview" />
          <Address />
        </MemoryRouter>
      </QueryClientProvider>
    </StrictMode>,
  );
}
const address = () => screen.getByRole('status').textContent;
const connectCard = () => screen.findByText(en.seo.gsc.connect.title);

beforeEach(() => {
  toast.success.mockReset();
  toast.error.mockReset();
  api.complete.mockReset();
  Object.assign(api, { connected: false, status: null, lastError: null });
});

describe('Search Console, back from Google', () => {
  it('finishes the connect once and shows the connected account', async () => {
    api.complete.mockImplementation(async () => { api.connected = true; return { ok: true }; });
    open('?gsc_oauth=1&state=s1&code=c1');
    expect(await screen.findByText(en.seo.gsc.pickProperty.title)).toBeInTheDocument();
    expect(api.complete.mock.calls).toEqual([['ws-1', 's1', 'c1']]);
    expect(toast.success.mock.calls).toEqual([[en.seo.gsc.connect.connected]]);
    expect(address()).toBe('/shop/seo/gsc-insights/overview');
  });

  it('says why the connect was refused', async () => {
    api.complete.mockRejectedValue(new SeoApiError(401, { error: 'gsc_insufficient_scope', detail: 'Granted scopes: openid' }));
    open('?gsc_oauth=1&state=s1&code=c1');
    await connectCard();
    await waitFor(() => expect(toast.error.mock.calls).toEqual([[en.seo.gsc.errors.gsc_insufficient_scope]]));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('says why the consent did not come through, and keeps the rest of the address', async () => {
    open('?gsc=error&reason=gsc_access_denied&tab=x');
    await connectCard();
    expect(toast.error.mock.calls).toEqual([[en.seo.gsc.errors.gsc_access_denied]]);
    expect(address()).toBe('/shop/seo/gsc-insights/overview?tab=x');
    expect(api.complete).not.toHaveBeenCalled();
  });

  it('a reason it does not know is the general text, never the address\'s own words', async () => {
    open('?gsc=error&reason=Call%20this%20number');
    await connectCard();
    expect(toast.error.mock.calls).toEqual([[en.seo.gsc.errors.generic]]);
  });

  it.each([
    ['gsc_auth_failed', en.seo.gsc.errors.gsc_auth_failed],
    ['unknown_error', en.seo.gsc.errors.generic],
  ])('a connection that stopped working (%s) says so in words', async (lastError, words) => {
    Object.assign(api, { status: 'error', lastError });
    open('');
    expect(await screen.findByText(words)).toBeInTheDocument();
    expect(screen.queryByText(lastError)).toBeNull();
  });
});
