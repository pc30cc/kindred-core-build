/**
 * What the analytics, bot and Brand Radar pages say when an action was
 * refused or ended early: its own cause, by name, and what was done shows.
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

const SETTINGS = { settings: { brandName: 'Acme', competitorNames: ['Globex'], siteId: null } };

Element.prototype.scrollIntoView = () => {};
vi.stubGlobal('ResizeObserver', class { observe() {} unobserve() {} disconnect() {} });
beforeEach(() => { answers.by = {}; answers.calls = []; vi.clearAllMocks(); });
afterEach(cleanup);

/** An action refused with this body, as the API module throws it. */
const refused = (api: 'BrandRadarApiError' | 'BotAnalyticsApiError', status: number, body: object) => async () => {
  const module = (api === 'BrandRadarApiError' ? await import('@/lib/brandRadar-api') : await import('@/lib/botAnalytics-api')) as unknown as Record<string, new (s: number, b: object) => Error>;
  throw new module[api](status, body);
};
const reads = (name: string) => answers.calls.filter(([called]) => called === name).length;

describe('Brand Radar checks', () => {
  const check = { id: 'c-1', topicId: 't-1', topicLabel: 'Shoes', prompt: 'p', provider: 'x', model: 'm', responseText: 'r', brandMentioned: true, brandMentionPosition: 1, competitorsMentioned: [], createdAt: '2026-12-20T10:00:00.000Z' };
  beforeEach(() => {
    answers.by = {
      getSettings: SETTINGS, listTopics: { topics: [{ id: 't-1', label: 'Shoes', prompt: 'p' }, { id: 't-2', label: 'Bags', prompt: 'p' }] }, getAiVisibility: { rows: [] },
      getWebVisibility: { available: true, rows: [] },
    };
  });
  const run = async () => fireEvent.click(await screen.findByRole('button', { name: texts.brandRadar.runChecksNow }));

  it('a run the AI credit ended names the credit, and the checks it finished show', async () => {
    answers.by.runAiVisibility = refused('BrandRadarApiError', 403, { error: 'ai_allowance_exhausted', upgrade_required: true });
    brand('aiVisibility');
    await screen.findByText(texts.brandRadar.aiVisibility.empty);
    answers.by.getAiVisibility = { rows: [check] };
    await run();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(texts.brandRadar.errors.ai_allowance_exhausted));
    expect(await screen.findByText('Shoes')).toBeInTheDocument();
  });

  it('a web run that broke off reads its list again too', async () => {
    answers.by.runWebVisibility = refused('BrandRadarApiError', 500, { error: 'brand_radar_web_run_failed' });
    brand('webVisibility');
    await run();
    await waitFor(() => expect(reads('getWebVisibility')).toBe(2));
  });

  it('checks that failed are named', async () => {
    answers.by.runAiVisibility = { results: [check], errors: [{ topicId: 't-2', message: 'timeout' }] };
    brand('aiVisibility');
    await run();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith('1 topic(s) failed: Bags'));
  });

  it('a plan limit without a text of its own is still told as one', async () => {
    answers.by.getSettings = SETTINGS;
    answers.by.runAiVisibility = refused('BrandRadarApiError', 403, { error: 'module_not_in_plan', upgrade_required: true });
    brand('aiVisibility');
    await run();
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(texts.brandRadar.errors.limit_reached));
  });
});

it('a log refused because the plan has no upload is told so, whatever its size', async () => {
  answers.by = {
    getBotCategories: { rows: [], truncated: false }, getBotOverview: { hasImports: true, topBots: [], topCategories: [], trend: [] }, listBotImports: { imports: [] },
    getBotAnalyticsLimits: { limits: { bot_analytics_max_log_lines: 0 } }, uploadBotLog: refused('BotAnalyticsApiError', 403, { error: 'bot_import_not_in_plan', upgrade_required: true }),
  };
  bots('categories');
  fireEvent.click((await screen.findAllByRole('button', { name: texts.botAnalytics.import.button }))[0]);
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(dialog.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'access.log')] } });
  fireEvent.click(within(dialog).getByRole('button', { name: /Upload & Process/ }));
  await waitFor(() => expect(toast.error).toHaveBeenCalledWith(texts.botAnalytics.errors.bot_import_not_in_plan));
});

it('a funnel is saved once every step names a page or an event', async () => {
  answers.by = { listFunnels: { funnels: [] }, getWebAnalyticsLimits: { limits: { web_analytics_max_funnels: 5 } } };
  web('funnels');
  await waitFor(() => expect(screen.getAllByRole('button', { name: texts.webAnalytics.funnels.create })[0]).toBeEnabled());
  fireEvent.click(screen.getAllByRole('button', { name: texts.webAnalytics.funnels.create })[0]);
  const dialog = await screen.findByRole('dialog');
  const save = within(dialog).getByRole('button', { name: texts.webAnalytics.funnels.save });
  fireEvent.change(within(dialog).getByPlaceholderText(texts.webAnalytics.funnels.namePlaceholder), { target: { value: 'Checkout' } });
  expect(save).toBeDisabled();
  const [first, second] = within(dialog).getAllByPlaceholderText('/checkout');
  fireEvent.change(first, { target: { value: '/cart' } });
  fireEvent.change(second, { target: { value: '  ' } });
  expect(save).toBeDisabled();
  fireEvent.change(second, { target: { value: '/thanks' } });
  expect(save).toBeEnabled();
});
