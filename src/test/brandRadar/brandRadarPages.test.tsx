/**
 * Brand Radar's pages: a run says what was checked only when something was,
 * a model's name and a search term keep the digits they are written with,
 * and a competitor already in the list is said to be there.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import en from '@/i18n/locales/en';

const h = vi.hoisted(() => ({ results: [] as object[], sitesFail: false }));
vi.mock('@/i18n', async (original) => ({
  ...(await original<object>()),
  useTranslation: () => ({
    t: (key: string, opts: Record<string, unknown> = {}) => String(key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], en) ?? key)
      .replace(/\{\{(\w+)\}\}/g, (_m, name: string) => String(opts[name])),
    dir: 'ltr', locale: 'en',
  }),
}));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => path }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('sonner', () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/seo-api', async (original) => ({
  ...(await original<object>()),
  listSeoSites: async () => { if (h.sitesFail) throw new Error('unread'); return { sites: [] }; },
}));
vi.mock('@/lib/brandRadar-api', async (original) => ({
  ...(await original<object>()),
  getSettings: async () => ({ settings: { workspaceId: 'ws-1', brandName: 'Shop', competitorNames: ['Rival Co'], siteId: 'site-1' } }),
  getBrandRadarLimits: async () => ({ limits: { brand_radar_max_competitors: 5, brand_radar_max_topics: 5 } }),
  listTopics: async () => ({ topics: [{ id: 't1', label: 'Topic', prompt: '?' }] }),
  getAiVisibility: async () => ({
    rows: [{ id: 'r', topicId: 't1', topicLabel: 'Topic', prompt: '?', provider: 'openai', model: 'model 15', responseText: '', brandMentioned: false, competitorsMentioned: [], createdAt: '2026-12-10T08:00:00.000Z' }],
  }),
  getWebVisibility: async () => ({
    available: true, rows: [{ id: 'w1', term: 'iphone 15', isOwnBrand: false, device: 'desktop', position: 34, rankingUrl: null, createdAt: '2026-12-10T08:00:00.000Z' }],
  }),
  runAiVisibility: async () => ({ results: h.results, errors: [{ topicId: 't1' }] }),
  runWebVisibility: async () => ({ results: h.results, errors: [{ term: 'iphone 15' }] }),
}));

const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
const { toast } = await import('sonner');
const { BrandRadarSection } = await import('@/pages/app/seo/BrandRadarSection');
const text = en.seo.brandRadar;

const open = (subsectionKey: string) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <MemoryRouter><BrandRadarSection workspaceId="ws-1" subsectionKey={subsectionKey} /></MemoryRouter>
  </QueryClientProvider>,
);

afterEach(() => { cleanup(); vi.clearAllMocks(); h.results = []; h.sitesFail = false; });

describe.each([['aiVisibility', 'openai · model 15'], ['webVisibility', 'iphone 15']])('%s', (page, name) => {
  it('says what was checked only when something was', async () => {
    open(page);
    const run = await screen.findByRole('button', { name: text.runChecksNow });
    await waitFor(() => expect(run).toBeEnabled());
    fireEvent.click(run);
    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.success).not.toHaveBeenCalled();
    h.results = [{}];
    await waitFor(() => expect(screen.getByRole('button', { name: text.runChecksNow })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: text.runChecksNow }));
    await waitFor(() => expect(toast.success).toHaveBeenCalledTimes(1));
  });

  it('keeps the digits of a name', async () => {
    open(page);
    expect((await screen.findByText(name)).closest('[data-latin-digits]')).not.toBeNull();
  });
});

describe('settings', () => {
  it('a competitor already in the list is not added again', async () => {
    open('settings');
    const input = await screen.findByPlaceholderText(text.settings.competitorPlaceholder);
    fireEvent.change(input, { target: { value: 'rival  co' } });
    fireEvent.click(screen.getByRole('button', { name: text.settings.addCompetitor }));
    expect(vi.mocked(toast.error).mock.calls.map(([said]) => said)).toEqual([text.errors.duplicate_competitor]);
    expect(screen.queryByText('rival co')).toBeNull();
  });

  it('websites that were not read are tried again', async () => {
    h.sitesFail = true;
    open('settings');
    expect(await screen.findByRole('button', { name: en.common.retry })).toBeInTheDocument();
  });
});
