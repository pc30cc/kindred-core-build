/**
 * Uploading a log that was read only in part says so, when it is uploaded and
 * in the list of recent imports; a log read whole is told as processed, and
 * one uploaded before names that day.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';

const spies = vi.hoisted(() => ({ upload: vi.fn(), list: vi.fn(), toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() } }));
vi.mock('@/lib/toast', () => ({ toast: spies.toast }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => path }));
vi.mock('@/components/plan/PlanLockedOverlay', () => ({ PlanLockedOverlay: ({ children }: { children: React.ReactNode }) => <>{children}</> }));
vi.mock('@/lib/botAnalytics-api', async (original) => ({
  ...(await original<object>()),
  getBotOverview: async () => ({ hasImports: true, totalVisits: 0, uniqueBots: 0, uniquePaths: 0, topBots: [], topCategories: [], trend: [], truncated: false }),
  getBotCategories: async () => ({ rows: [], truncated: false }),
  getBotAnalyticsLimits: async () => ({ limits: { bot_analytics_max_log_lines: 2000 } }),
  listBotImports: spies.list,
  uploadBotLog: spies.upload,
}));

const { BotAnalyticsApiError } = await import('@/lib/botAnalytics-api');
const { BotAnalyticsSection } = await import('@/pages/app/seo/BotAnalyticsSection');

const summary = (over: object = {}) => ({
  id: 'i-1', filename: 'access.log', format: 'auto', totalLines: 2000, matchedBotLines: 12, unparsedLines: 0, truncated: false,
  dateRangeStart: null, dateRangeEnd: null, createdAt: '2026-12-20T10:00:00.000Z', ...over,
});

const openDialog = async () => {
  render(
    <I18nProvider initialLocale="en" initialTranslations={en}>
      <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
        <MemoryRouter><BotAnalyticsSection workspaceId="ws-1" subsectionKey="categories" /></MemoryRouter>
      </QueryClientProvider>
    </I18nProvider>,
  );
  fireEvent.click((await screen.findAllByRole('button', { name: 'Upload Log' }))[0]);
  return screen.findByRole('dialog');
};
const upload = async (result: object) => {
  if (result instanceof Error) spies.upload.mockRejectedValue(result);
  else spies.upload.mockResolvedValue({ import: result });
  const dialog = await openDialog();
  fireEvent.change(dialog.querySelector('input[type=file]')!, { target: { files: [new File(['x'], 'access.log')] } });
  fireEvent.click(within(dialog).getByRole('button', { name: /Upload & Process/ }));
};

const CUT = 'Only the first 2,000 lines of the file were read: it is longer than one import can hold.';

beforeEach(() => {
  vi.clearAllMocks();
  spies.list.mockResolvedValue({ imports: [] });
});
afterEach(cleanup);

describe('an uploaded log that was read only in part', () => {
  it('is a warning that names what was left out', async () => {
    await upload(summary({ truncated: true, unparsedLines: 3 }));
    await waitFor(() => expect(spies.toast.warning).toHaveBeenCalledWith(
      'Log processed — 12 bot request(s) found.', { description: `${CUT} Lines that could not be read: 3.` },
    ));
    expect(spies.toast.success).not.toHaveBeenCalled();
  });

  it('a whole one is told as processed', async () => {
    await upload(summary());
    await waitFor(() => expect(spies.toast.success).toHaveBeenCalledWith('Log processed — 12 bot request(s) found.'));
    expect(spies.toast.warning).not.toHaveBeenCalled();
  });

  it('one uploaded before names the day', async () => {
    const at = '2026-12-20T10:00:00.000Z';
    await upload(new BotAnalyticsApiError(409, { error: 'bot_import_duplicate', uploadedAt: at }));
    await waitFor(() => expect(spies.toast.error).toHaveBeenCalledWith(
      `This log was already uploaded on ${new Date(at).toLocaleDateString()}. To upload it again, delete that one first.`,
    ));
  });

  it('keeps its note in the recent imports', async () => {
    spies.list.mockResolvedValue({ imports: [summary({ truncated: true }), summary({ id: 'i-2', filename: 'whole.log' })] });
    const dialog = await openDialog();
    expect(await within(dialog).findAllByText(CUT)).toHaveLength(1);
    expect(within(dialog).getByText('whole.log')).toBeInTheDocument();
    expect(within(dialog).queryByText(/could not be read/)).toBeNull();
  });
});
