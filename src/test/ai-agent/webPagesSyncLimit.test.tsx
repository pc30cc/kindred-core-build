/**
 * The website sources page tells a used-up month of sync jobs the same way for
 * a sync and for the retry of a failed one, and a retry that is no longer
 * needed only brings the list up to date. A sync under way is followed to its
 * end, and its logs are the current ones whenever they are opened.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';

vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1', slug: 'acme' }) }));
vi.mock('@/i18n', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/i18n')>()),
  useTranslation: () => ({ locale: 'en' as const, dir: 'ltr' as const, t: (key: string) => key }),
}));
const { toast, api } = vi.hoisted(() => ({
  toast: vi.fn(),
  api: {
    listDataSources: vi.fn(),
    getWorkspaceDomains: vi.fn(),
    getDataSourceLimits: vi.fn(),
    getDataSourceJobs: vi.fn(),
    getDataSourceLogs: vi.fn(),
    syncDataSource: vi.fn(),
    retryFailedSourceJob: vi.fn(),
    updateDataSource: vi.fn(),
    createWebsiteSource: vi.fn(),
  },
}));
vi.mock('@/hooks/use-toast', () => ({ toast }));
vi.mock('@/lib/ai-agent-api', () => ({ aiAgentApi: api }));

import WebPagesPage from '@/pages/app/ai-agent/WebPagesPage';

const OVER_LIMIT = expect.objectContaining({
  title: 'aiAgent.webPages.planLimitReached',
  description: 'aiAgent.webPages.planLimitReachedDesc',
});

configure({ asyncUtilTimeout: 4000 }); // a busy machine draws slower than the default second

beforeEach(() => {
  vi.clearAllMocks();
  api.listDataSources.mockResolvedValue({
    items: [{
      id: 'src-1', name: 'Main site', base_url: 'https://example.com', status: 'failed', crawl_depth: 2, max_pages: 50,
      refresh_interval: 'manual', last_synced_at: null, last_error: null,
    }],
  });
  api.getWorkspaceDomains.mockResolvedValue({ domains: [{ domain: 'example.com', is_primary: true, verified: true }] });
  api.getDataSourceLimits.mockResolvedValue(null);
  api.getDataSourceJobs.mockResolvedValue({ items: [{ status: 'failed', last_error: 'timeout' }] });
});

describe('website sources: a sync the plan does not allow', () => {
  it('says so for a retry', async () => {
    api.retryFailedSourceJob.mockRejectedValue(new Error('plan_limit_reached'));
    render(<WebPagesPage embedded />);
    fireEvent.click(await screen.findByRole('button', { name: 'aiAgent.webPages.retrySync' }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(OVER_LIMIT));
  });

  it('a retry that is no longer needed reads the sources again, without an error', async () => {
    api.retryFailedSourceJob.mockRejectedValue(new Error('no_failed_job'));
    render(<WebPagesPage embedded />);
    fireEvent.click(await screen.findByRole('button', { name: 'aiAgent.webPages.retrySync' }));
    await waitFor(() => expect(api.listDataSources).toHaveBeenCalledTimes(2));
    expect(toast).not.toHaveBeenCalled();
  });
});

describe('website sources: which process reads the sites', () => {
  const limits = { limits: {}, jobs_used_this_month: 0, worker: { inProcess: false, started: true } };

  it.each([[false, 0], [true, 1]])('platform admin %s: told %i times', async (bypass, times) => {
    api.getDataSourceLimits.mockResolvedValue({ ...limits, bypass });
    render(<WebPagesPage embedded />);
    expect(await screen.findByText('aiAgent.webPages.syncJobsThisMonth')).toBeInTheDocument();
    expect(screen.queryAllByText('aiAgent.webPages.worker')).toHaveLength(times);
  });
});

describe('website sources: the refresh interval', () => {
  beforeAll(() => { Element.prototype.scrollIntoView = () => {}; }); // jsdom has none; the select's list calls it
  const picker = () => screen.findByRole('combobox', { name: 'aiAgent.webPages.dialog.refresh' });
  const pick = async (option: string) => {
    fireEvent.keyDown(await picker(), { key: 'Enter' });
    fireEvent.keyDown(await screen.findByRole('option', { name: option }), { key: 'Enter' });
  };

  it('is changed on the source itself, with what an automatic refresh uses', async () => {
    api.updateDataSource.mockResolvedValue({ item: { refresh_interval: 'weekly' } });
    render(<WebPagesPage embedded />);
    expect(await picker()).toHaveTextContent('aiAgent.webPages.dialog.refreshManual');
    await pick('aiAgent.webPages.dialog.refreshWeekly');
    await waitFor(() => expect(api.updateDataSource).toHaveBeenCalledWith('src-1', { refresh_interval: 'weekly' }));
    await waitFor(async () => expect(await picker()).toHaveTextContent('aiAgent.webPages.dialog.refreshWeekly'));
    expect(toast).toHaveBeenCalledWith({ title: 'aiAgent.webPages.refreshChanged', description: 'aiAgent.webPages.refreshHint' });
  });

  it('stays what it is when the change was not saved', async () => {
    api.updateDataSource.mockRejectedValue(new Error('owner_or_admin_required'));
    render(<WebPagesPage embedded />);
    await pick('aiAgent.webPages.dialog.refreshDaily');
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'aiAgent.webPages.refreshChangeFailed' })));
    expect(await picker()).toHaveTextContent('aiAgent.webPages.dialog.refreshManual');
  });
});

describe('website sources: a sync under way', () => {
  const source = (status: string) => ({
    id: 'src-1', name: 'Main site', base_url: 'https://example.com', status, crawl_depth: 2, max_pages: 50,
    refresh_interval: 'manual', last_synced_at: null, last_error: null,
  });
  const log = (message: string) => ({ id: message, status: 'x', message, created_at: '2026-12-01T00:00:00Z', pages_found: 0, chunks_created: 0, errors: 0 });
  const expander = () => screen.getByText('Main site').closest('.p-4')!.querySelector('button')!;
  afterEach(() => vi.useRealTimers());

  it('is read again until it ends, with its logs, and then no more', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    api.listDataSources.mockResolvedValue({ items: [source('syncing')] });
    api.getDataSourceJobs.mockResolvedValue({ items: [{ status: 'running', last_error: null }] });
    api.getDataSourceLogs.mockResolvedValue({ items: [log('Worker started')] });
    render(<WebPagesPage embedded />);
    expect(await screen.findByText('aiAgent.webPages.status.syncing')).toBeInTheDocument();
    fireEvent.click(expander());
    expect(await screen.findByText('aiAgent.overview.syncMessage.worker_started')).toBeInTheDocument();

    api.listDataSources.mockResolvedValue({ items: [source('active')] });
    api.getDataSourceJobs.mockResolvedValue({ items: [{ status: 'completed', last_error: null }] });
    api.getDataSourceLogs.mockResolvedValue({ items: [log('Crawl finished')] });
    await act(async () => { await vi.advanceTimersByTimeAsync(6000); });
    expect(await screen.findByText('aiAgent.webPages.status.active')).toBeInTheDocument();
    expect(await screen.findByText('Crawl finished')).toBeInTheDocument();
    const reads = api.listDataSources.mock.calls.length;
    await act(async () => { await vi.advanceTimersByTimeAsync(20_000); });
    expect(api.listDataSources).toHaveBeenCalledTimes(reads);
  });

  it('logs that could not be read are told so, and are read again when opened again', async () => {
    api.getDataSourceLogs.mockRejectedValue(new Error('request_failed_500'));
    render(<WebPagesPage embedded />);
    await screen.findByText('Main site');
    fireEvent.click(expander());
    expect(await screen.findByText('aiAgent.webPages.logsFailed')).toBeInTheDocument();
    expect(screen.queryByText('aiAgent.webPages.noLogsYet')).toBeNull();
    fireEvent.click(expander());
    api.getDataSourceLogs.mockResolvedValue({ items: [log('Crawl finished')] });
    fireEvent.click(expander());
    expect(await screen.findByText('Crawl finished')).toBeInTheDocument();
  });
});

describe('website sources: adding one', () => {
  const add = async () => {
    fireEvent.click(await screen.findByRole('button', { name: 'aiAgent.webPages.addSource' }));
    return screen.findByRole('button', { name: 'aiAgent.webPages.dialog.addSource' });
  };

  it('two clicks at once add one, and the page says that reading began', async () => {
    api.createWebsiteSource.mockResolvedValue({ item: {}, registeredDomain: 'example.com', sync: { ok: true } });
    render(<WebPagesPage embedded />);
    const button = await add();
    act(() => { button.click(); button.click(); });
    await waitFor(() => expect(toast).toHaveBeenCalledWith({ title: 'aiAgent.webPages.added', description: 'aiAgent.webPages.addedReading' }));
    expect(api.createWebsiteSource).toHaveBeenCalledTimes(1);
  });

  it('says so when it was added but could not be read this month', async () => {
    api.createWebsiteSource.mockResolvedValue({ item: {}, registeredDomain: 'example.com', sync: { ok: false, error: 'plan_limit_reached' } });
    render(<WebPagesPage embedded />);
    fireEvent.click(await add());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: 'aiAgent.webPages.addedNotRead', description: 'aiAgent.webPages.planLimitReachedDesc',
    })));
  });

  it.each([
    ['domain_not_allowed', 'aiAgent.webPages.addErrors.otherDomain'],
    ['source_exists', 'aiAgent.webPages.addErrors.exists'],
    ['invalid_params', 'aiAgent.webPages.addErrors.invalidUrl'],
  ])('%s has its own words', async (code, words) => {
    api.createWebsiteSource.mockRejectedValue(new Error(code));
    render(<WebPagesPage embedded />);
    fireEvent.click(await add());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: 'aiAgent.webPages.addFailed', description: words })));
  });

  it('every icon button has a name, and a queued sync shows as one', async () => {
    api.getDataSourceJobs.mockResolvedValue({ items: [{ status: 'queued', last_error: null }] });
    render(<WebPagesPage embedded />);
    expect(await screen.findByText('aiAgent.webPages.status.syncing')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'aiAgent.webPages.syncNow' })).toBeDisabled();
    for (const button of screen.getAllByRole('button')) expect(button).toHaveAccessibleName();
  });
});
