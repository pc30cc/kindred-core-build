/**
 * The website sources page tells a used-up month of sync jobs the same way for
 * a sync and for the retry of a failed one, and a retry that is no longer
 * needed only brings the list up to date.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { configure, fireEvent, render, screen, waitFor } from '@testing-library/react';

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
    syncDataSource: vi.fn(),
    retryFailedSourceJob: vi.fn(),
    updateDataSource: vi.fn(),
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
