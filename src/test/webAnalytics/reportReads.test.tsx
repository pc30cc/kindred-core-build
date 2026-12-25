/**
 * What the analytics sections say of a read: a skeleton while it is on the
 * way, a retry when it failed (never "no data", "set it up" or an empty
 * form), and a notice when the answer is of a part of the range. The funnel
 * and the event on screen are ones that exist, and a delete that failed says so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const answers = vi.hoisted(() => ({ by: {} as Record<string, unknown>, calls: [] as Array<[string, unknown[]]> }));
const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => path }));
vi.mock('@/hooks/useSeo', async (original) => ({ ...(await original<object>()), useSeoSites: () => ({ data: { sites: [] } }) }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
/** Every request of a module answers `answers.by[its name]` (a function is called), and fails without one. */
const answered = (actual: object) => Object.fromEntries(Object.entries(actual).map(([name, value]) => [
  name,
  typeof value !== 'function' || /Error$/.test(name) ? value : async (...args: unknown[]) => {
    answers.calls.push([name, args]);
    const answer = answers.by[name];
    if (answer === undefined) throw new Error('500');
    return typeof answer === 'function' ? (answer as (...a: unknown[]) => unknown)(...args) : answer;
  },
]));
vi.mock('@/lib/webAnalytics-api', async (original) => answered(await original<object>()));
vi.mock('@/lib/botAnalytics-api', async (original) => answered(await original<object>()));
vi.mock('@/lib/brandRadar-api', async (original) => answered(await original<object>()));

const { WebAnalyticsSection } = await import('@/pages/app/seo/WebAnalyticsSection');
const { BotAnalyticsSection } = await import('@/pages/app/seo/BotAnalyticsSection');
const { BrandRadarSection } = await import('@/pages/app/seo/BrandRadarSection');

const open = (page: React.ReactNode) => render(
  <I18nProvider initialLocale="en" initialTranslations={en as never}>
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <MemoryRouter>{page}</MemoryRouter>
    </QueryClientProvider>
  </I18nProvider>,
);
const web = (leaf: string) => open(<WebAnalyticsSection workspaceId="ws-1" subsectionKey={leaf} />);
const bots = (leaf: string) => open(<BotAnalyticsSection workspaceId="ws-1" subsectionKey={leaf} />);
const brand = (leaf: string) => open(<BrandRadarSection workspaceId="ws-1" subsectionKey={leaf} />);
const texts = en.seo;
const failed = texts.webAnalytics.errors.generic;
const notice = texts.webAnalytics.truncatedLatest;

const OVERVIEW = { sessions: 5000, uniqueVisitors: 12, pageviews: 20000, avgPagesPerSession: 4, avgVisitDurationSeconds: 184, bounceRate: 0, trend: [], topChannels: [], topPages: [], truncated: true };
const SETTINGS = { settings: { brandName: 'Acme', competitorNames: ['Globex'], siteId: null } };

Element.prototype.scrollIntoView = () => {};
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
beforeEach(() => { answers.by = {}; answers.calls = []; vi.clearAllMocks(); });
afterEach(cleanup);

describe('a read that failed', () => {
  it.each(['overview', 'channels', 'countries', 'browsers', 'topPages', 'clonedPages', 'possible404', 'siteStructure', 'trackedEvents', 'eventProperties', 'funnels'])('web, %s: says so, and nothing about the traffic', async (leaf) => {
    const view = web(leaf);
    expect(await screen.findByRole('alert')).toHaveTextContent(failed);
    expect(view.container.querySelector('[data-report-empty]')).toBeNull();
    expect(screen.queryByText(texts.webAnalytics.possible404.needsCrawlTitle)).toBeNull();
    expect(screen.queryByText(texts.webAnalytics.funnels.emptyTitle)).toBeNull();
    expect(view.container.querySelector('[data-live-visitors]')).toBeNull();
  });

  it.each(['overview', 'categories', 'crawledPages', 'aiBots'])('bots, %s: the same', async (leaf) => {
    bots(leaf);
    expect(await screen.findByRole('alert')).toHaveTextContent(failed);
    expect(screen.queryByText(texts.webAnalytics.empty.noData)).toBeNull();
    expect(screen.queryByText(texts.botAnalytics.aiBots.empty)).toBeNull();
  });

  it('is asked again on request', async () => {
    web('clonedPages');
    await screen.findByRole('alert');
    answers.by.getClonedPages = { rows: [], truncated: false };
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText(texts.webAnalytics.clonedPages.empty)).toBeInTheDocument();
  });
});

describe('Brand Radar', () => {
  it('asks to be set up only when it is read that it is not', async () => {
    brand('overview');
    expect(screen.queryByText(texts.brandRadar.empty.setupTitle)).toBeNull();
    await screen.findByRole('alert');
    expect(screen.queryByText(texts.brandRadar.empty.setupTitle)).toBeNull();
    answers.by.getSettings = { settings: null };
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText(texts.brandRadar.empty.setupTitle)).toBeInTheDocument();
  });

  it('shows its settings form once the saved ones are read, and with them', async () => {
    brand('settings');
    await screen.findByRole('alert');
    expect(screen.queryByPlaceholderText(texts.brandRadar.settings.brandNamePlaceholder)).toBeNull();
    answers.by.getSettings = SETTINGS;
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByDisplayValue('Acme')).toBeInTheDocument();
    expect(screen.getByText('Globex')).toBeInTheDocument();
  });

  it('limits that could not be read are no limit of zero: it says so, and reads them again', async () => {
    answers.by = { getSettings: SETTINGS, listTopics: { topics: [] } };
    brand('settings');
    expect(await screen.findByRole('alert')).toHaveTextContent(texts.brandRadar.settings.limitsUnread);
    const competitor = screen.getByPlaceholderText(texts.brandRadar.settings.competitorPlaceholder);
    const topic = screen.getByRole('button', { name: texts.brandRadar.settings.addTopic });
    expect(competitor).toBeEnabled();
    await waitFor(() => expect(topic).toBeEnabled());
    expect(screen.getByText('Tracked competitors (1/—)')).toBeInTheDocument();

    answers.by.getBrandRadarLimits = { limits: { brand_radar_max_competitors: 1, brand_radar_max_topics: 0 } };
    fireEvent.click(screen.getByRole('button', { name: en.common.retry }));
    expect(await screen.findByText('Tracked competitors (1/1)')).toBeInTheDocument();
    expect(screen.queryByRole('alert')).toBeNull();
    expect(competitor).toBeDisabled();
    expect(topic).toBeDisabled();
  });

  it.each(['overview', 'aiVisibility', 'webVisibility', 'searchDemand', 'competitors'])('%s: a failed read is not an empty one', async (leaf) => {
    answers.by.getSettings = SETTINGS;
    brand(leaf);
    expect(await screen.findByRole('alert')).toBeInTheDocument();
    expect(screen.queryByText(texts.brandRadar.aiVisibility.noTopicsTitle)).toBeNull();
    expect(screen.queryByText(texts.brandRadar.competitors.empty)).toBeNull();
    expect(screen.queryByText(texts.brandRadar.webVisibility.empty)).toBeNull();
  });
});

describe('an answer of a part of the range says so', () => {
  it.each([
    ['overview', { getOverview: OVERVIEW }],
    ['clonedPages', { getClonedPages: { rows: [], truncated: true } }],
    ['possible404', { getPossible404s: { available: true, rows: [], truncated: true } }],
    ['trackedEvents', { getTrackedEvents: { rows: [], truncated: true } }],
    ['eventProperties', {
      getTrackedEvents: { rows: [{ eventName: 'signup', count: 1, uniqueSessions: 1, conversionRate: 1 }], truncated: true },
      getEventPropertyKeys: { keys: ['plan'] }, getEventPropertyBreakdown: { rows: [{ value: 'pro', count: 1 }], truncated: true },
    }],
    ['funnels', { listFunnels: { funnels: [{ id: 'a', name: 'AAA' }] }, getFunnelResults: { funnel: { id: 'a', name: 'AAA' }, results: [], truncated: true } }],
  ])('%s', async (leaf, by) => {
    answers.by = by;
    web(leaf);
    expect(await screen.findByText(notice)).toBeInTheDocument();
  });

  it('and so does each card of the overview', async () => {
    answers.by = { getOverview: { ...OVERVIEW, truncated: false }, getTrafficSources: { rows: [], truncated: true } };
    const view = web('overview');
    expect(await screen.findByText(notice)).toBeInTheDocument();
    expect(view.container.querySelectorAll('[data-report-truncated]')).toHaveLength(1);
  });
});

/** The bin, then "delete" in its question. */
async function deleteIt() {
  fireEvent.click(await screen.findByRole('button', { name: en.common.delete }));
  fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: en.common.delete }));
}

describe('what is picked exists', () => {
  const funnel = (id: string) => ({ id, name: id.toUpperCase().repeat(3) });

  it('a deleted funnel gives its place to one that is left', async () => {
    let funnels = [funnel('a'), funnel('b')];
    answers.by = {
      listFunnels: () => ({ funnels }),
      getFunnelResults: (_ws: unknown, id: string) => ({ funnel: funnel(id), results: [], truncated: false }),
      deleteFunnel: (_ws: unknown, id: string) => { funnels = funnels.filter((f) => f.id !== id); return { ok: true }; },
    };
    web('funnels');
    fireEvent.click(await screen.findByRole('button', { name: 'BBB' }));
    await waitFor(() => expect(screen.getAllByText('BBB')).toHaveLength(2));
    await deleteIt();
    await waitFor(() => expect(screen.queryByText('BBB')).toBeNull());
    await waitFor(() => expect(screen.getAllByText('AAA')).toHaveLength(2));
  });

  it('an event the range does not have is not the one shown', async () => {
    const events = (...names: string[]) => ({ rows: names.map((eventName) => ({ eventName, count: 1, uniqueSessions: 1, conversionRate: 1 })), truncated: false });
    answers.by = { getTrackedEvents: events('order', 'signup'), getEventPropertyKeys: { keys: ['plan'] }, getEventPropertyBreakdown: { rows: [], truncated: false } };
    const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const page = (ws: string) => (
      <I18nProvider initialLocale="en" initialTranslations={en as never}>
        <QueryClientProvider client={client}><MemoryRouter><WebAnalyticsSection workspaceId={ws} subsectionKey="eventProperties" /></MemoryRouter></QueryClientProvider>
      </I18nProvider>
    );
    const view = render(page('ws-1'));
    await waitFor(() => expect(answers.calls.some(([name, args]) => name === 'getEventPropertyBreakdown' && args[1] === 'order')).toBe(true));
    const picker = screen.getAllByRole('combobox')[1];
    fireEvent.keyDown(picker, { key: 'ArrowDown' });
    fireEvent.keyDown(await screen.findByRole('option', { name: 'signup' }), { key: 'Enter' });
    await waitFor(() => expect(answers.calls.some(([name, args]) => name === 'getEventPropertyBreakdown' && args[1] === 'signup')).toBe(true));
    answers.by.getTrackedEvents = events('order');
    view.rerender(page('ws-2'));
    await waitFor(() => expect(answers.calls.some(([name, args]) => name === 'getEventPropertyBreakdown' && args[0] === 'ws-2')).toBe(true));
    expect(answers.calls.filter(([, args]) => args[0] === 'ws-2').some(([, args]) => args[1] === 'signup')).toBe(false);
  });
});

describe('a delete that failed says so', () => {
  it('a funnel', async () => {
    answers.by = { listFunnels: { funnels: [{ id: 'a', name: 'AAA' }] }, getFunnelResults: { funnel: { id: 'a', name: 'AAA' }, results: [], truncated: false } };
    web('funnels');
    await deleteIt();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.common.deleteFailed));
  });

  it('a topic', async () => {
    answers.by = { getSettings: SETTINGS, listTopics: { topics: [{ id: 't1', label: 'Chat', prompt: 'Which?' }] } };
    brand('settings');
    await deleteIt();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.common.deleteFailed));
  });

  it('a log import', async () => {
    answers.by = { listBotImports: { imports: [{ id: 'i1', filename: 'access.log', matchedBotLines: 3, unparsedLines: 0, totalLines: 3, truncated: false }] } };
    bots('overview');
    fireEvent.click(await screen.findByRole('button', { name: texts.botAnalytics.import.button }));
    await screen.findByText('access.log');
    await deleteIt();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(en.common.deleteFailed));
  });
});

it('funnels whose limit could not be read can be created: the server has the last word', async () => {
  answers.by = { listFunnels: { funnels: [] } };
  web('funnels');
  expect((await screen.findAllByRole('button', { name: new RegExp(texts.webAnalytics.funnels.create, 'i') }))[0]).toBeEnabled();
});
