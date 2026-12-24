/**
 * Linking a Search Console site and disconnecting the account each say when
 * they did not happen, from the first link and from the bar above the report.
 * A full plan changes its property in one step; permissions are words.
 * A report refused because the access was withdrawn brings the connect button
 * back, and one that was not read offers to read it again.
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
  api: { link: vi.fn(), disconnect: vi.fn(), properties: [] as unknown[], max: 3, connected: true, report: vi.fn() },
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
  getGscLimits: async () => ({ limits: { seo_gsc_max_properties: api.max } }),
  getGscConnection: async () => ({ connection: { connected: api.connected, status: api.connected ? 'active' : 'revoked', lastError: null, googleAccountEmail: null }, platformConfigured: true }),
  listGscProperties: async () => ({ properties: api.properties }),
  listGscAvailableSites: async () => ({ sites: [{ siteUrl: 'https://one.example/', permissionLevel: 'siteOwner' }, { siteUrl: 'https://two.example/', permissionLevel: 'siteNewLevel' }] }),
  queryGscSearchAnalytics: api.report,
}));
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });

const { SeoApiError } = await import('@/lib/seo-api');
const { GscInsightsSection } = await import('@/pages/app/seo/GscInsightsSection');
const open = (page = 'overview') => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><GscInsightsSection workspaceId="ws-1" subsectionKey={page} /></MemoryRouter>
  </QueryClientProvider>,
);
const linked = [{ id: 'p1', siteUrl: 'https://one.example/', isPrimary: true }];
const errors = en.seo.gsc.errors;

beforeEach(() => {
  for (const spy of [toast.success, toast.error, api.link, api.disconnect, api.report]) spy.mockReset();
  api.report.mockResolvedValue({ rows: [] });
  api.connected = true;
  api.properties = [];
  api.max = 3;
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

  it('a site takes the place of the linked one when the plan has no room for another', async () => {
    api.properties = linked;
    api.max = 1;
    api.link.mockResolvedValue({ property: { id: 'p2' } });
    open();
    fireEvent.click(await screen.findByRole('button', { name: 'pick https://two.example/' }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(en.seo.gsc.property.linked));
    expect(api.link).toHaveBeenCalledWith('ws-1', 'https://two.example/', undefined, 'p1');
  });

  it('names the permission in words, and one it does not know not at all', async () => {
    open();
    expect(await screen.findByText(en.seo.gsc.permission.owner)).toBeInTheDocument();
    expect(document.body.textContent).not.toMatch(/siteOwner|siteNewLevel/);
  });

  it('a refusal is told in the page\'s words only', async () => {
    api.link.mockRejectedValue(new SeoApiError(403, { error: 'gsc_property_forbidden', detail: 'Google 403 @ https://vendor.example' }));
    open();
    fireEvent.click((await screen.findAllByRole('button', { name: en.seo.gsc.pickProperty.link }))[0]);
    await waitFor(() => expect(toast.error.mock.calls).toEqual([[errors.gsc_property_forbidden]]));
  });

  it.each([['the first link', [], false], ['the report', linked, true]])('a disconnect that failed says so, from %s', async (_from, properties, asks) => {
    api.properties = properties;
    api.disconnect.mockRejectedValue(new SeoApiError(502, { error: 'gsc_provider_error' }));
    open();
    if (asks) fireEvent.click(await screen.findByRole('button', { name: en.seo.gsc.disconnect }));
    fireEvent.click(await screen.findByRole('button', { name: en.seo.gsc.disconnect }));
    await waitFor(() => expect(toast.error.mock.calls).toEqual([[errors.gsc_provider_error]]));
  });

  it('a report refused for a withdrawn access brings the connect button back', async () => {
    api.properties = linked;
    api.report.mockImplementation(async () => { api.connected = false; throw new SeoApiError(502, { error: 'gsc_token_revoked' }); });
    open();
    expect(await screen.findByRole('button', { name: en.seo.gsc.connect.cta })).toBeInTheDocument();
    expect(screen.getByText(en.seo.gsc.connect.revoked)).toBeInTheDocument();
  });

  it.each(['overview', 'performance', 'queries', 'devices', 'opportunities'])('%s: a report that was not read says why and is read again', async (page) => {
    api.properties = linked;
    api.report.mockRejectedValue(new SeoApiError(502, { error: 'gsc_timeout' }));
    open(page);
    expect(await screen.findByText(errors.gsc_timeout)).toBeInTheDocument();
    api.report.mockResolvedValue({ rows: [] });
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    await waitFor(() => expect(screen.queryByText(errors.gsc_timeout)).toBeNull());
  });

  it('a list of the overview that was not read is no empty one', async () => {
    api.properties = linked;
    api.report.mockImplementation(async (_ws: string, _property: string, { dimensions }: { dimensions: string[] }) => {
      if (dimensions[0] === 'query') throw new SeoApiError(502, { error: 'gsc_timeout' });
      return { rows: [] };
    });
    open();
    expect(await screen.findByText(errors.gsc_timeout)).toBeInTheDocument();
    await waitFor(() => expect(screen.getAllByText(en.seo.gsc.empty.noData)).toHaveLength(1));
  });
});
