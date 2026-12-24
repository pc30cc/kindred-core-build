/**
 * Linking a Search Console site and disconnecting the account each say when
 * they did not happen, from the first link and from the bar above the report.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import type { ReactNode } from 'react';
import en from '@/i18n/locales/en';

const text = (key: string): string =>
  key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], en) as string ?? key;
const { toast, api } = vi.hoisted(() => ({
  toast: { success: vi.fn(), error: vi.fn() },
  api: { link: vi.fn(), disconnect: vi.fn(), properties: [] as unknown[] },
}));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: text, dir: 'ltr', locale: 'en' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (p: string) => p }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: ReactNode }) => <>{children}</> }));
vi.mock('@/pages/app/seo/SeoPage', () => ({ GradientStatCard: () => null }));
vi.mock('@/components/ui/select', async () => {
  const { createContext, useContext } = await import('react');
  const Pick = createContext<(value: string) => void>(() => {});
  const plain = ({ children }: { children?: ReactNode }) => <>{children}</>;
  return {
    Select: ({ onValueChange, children }: { onValueChange: (value: string) => void; children: ReactNode }) => <Pick.Provider value={onValueChange}>{children}</Pick.Provider>,
    SelectTrigger: plain, SelectContent: plain, SelectValue: () => null,
    SelectItem: ({ value }: { value: string }) => { const pick = useContext(Pick); return <button onClick={() => pick(value)}>pick {value}</button>; },
  };
});
vi.mock('@/lib/seo-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/seo-api')>()),
  linkGscProperty: api.link,
  disconnectGsc: api.disconnect,
  getGscLimits: async () => ({ limits: { seo_gsc_max_properties: 3 } }),
  getGscConnection: async () => ({ connection: { connected: true, status: 'active', lastError: null, googleAccountEmail: null }, platformConfigured: true }),
  listGscProperties: async () => ({ properties: api.properties }),
  listGscAvailableSites: async () => ({ sites: [{ siteUrl: 'https://one.example/' }, { siteUrl: 'https://two.example/' }] }),
  queryGscSearchAnalytics: async () => ({ rows: [] }),
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { SeoApiError } = await import('@/lib/seo-api');
const { GscInsightsSection } = await import('@/pages/app/seo/GscInsightsSection');
const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><GscInsightsSection workspaceId="ws-1" subsectionKey="overview" /></MemoryRouter>
  </QueryClientProvider>,
);
const linked = [{ id: 'p1', siteUrl: 'https://one.example/', isPrimary: true }];
const errors = en.seo.gsc.errors;

beforeEach(() => {
  for (const spy of [toast.success, toast.error, api.link, api.disconnect]) spy.mockReset();
  api.properties = [];
});

describe('Search Console actions', () => {
  it('a second site that was not linked says why', async () => {
    api.properties = linked;
    api.link.mockRejectedValue(new SeoApiError(409, { error: 'gsc_limit_reached' }));
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'pick https://two.example/' }));
    await waitFor(() => expect(toast.error.mock.calls).toEqual([[errors.gsc_limit_reached]]));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a second site that was linked is told', async () => {
    api.properties = linked;
    api.link.mockResolvedValue({ property: {} });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'pick https://two.example/' }));
    await waitFor(() => expect(toast.success.mock.calls).toEqual([[en.seo.gsc.property.linked]]));
  });

  it.each([['the first link', [], false], ['the report', linked, true]])('a disconnect that failed says so, from %s', async (_from, properties, asks) => {
    api.properties = properties;
    api.disconnect.mockRejectedValue(new SeoApiError(502, { error: 'gsc_provider_error' }));
    const { container } = open();
    if (asks) {
      await screen.findByRole('button', { name: 'pick https://two.example/' });
      fireEvent.click(container.querySelector('button.hover\\:text-destructive')!);
    }
    fireEvent.click(await screen.findByRole('button', { name: en.seo.gsc.disconnect }));
    await waitFor(() => expect(toast.error.mock.calls).toEqual([[errors.gsc_provider_error]]));
  });
});
