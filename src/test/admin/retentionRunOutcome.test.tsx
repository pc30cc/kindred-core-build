/**
 * Super Admin → Data retention: the server answers 200 with what became of a
 * run, so the page says it by the outcome's status. A run that failed, stopped
 * early or never started is not "finished, 0 rows"; a partition preview of a
 * policy that is off says so.
 */
import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => ({
  policy: {
    id: 'p1', policy_key: 'login_attempts', table_name: 'login_attempts', category: 'security', retention_mode: 'rolling',
    hot_retention_days: 90, enabled: true, last_run_at: null, last_error: null, last_rows_deleted: 0,
  } as Record<string, unknown>,
  outcome: {} as Record<string, unknown>,
  preview: vi.fn(async () => ({ candidates: [] })),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));

vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/i18n', () => {
  const t = (key: string, params?: Record<string, unknown>) => (params ? `${key} ${JSON.stringify(params)}` : key);
  return { useTranslation: () => ({ t }), useI18n: () => ({ t }) };
});
vi.mock('@/lib/api', () => ({
  listRetentionPolicies: async () => ({ policies: [api.policy], archiveAdapter: 'unavailable' }),
  listRetentionRuns: async () => ({ runs: [] }),
  runRetentionPolicy: async () => ({ outcome: { rowsMatched: 0, rowsDeleted: 0, error: null, ...api.outcome } }),
  getPartitionDiagnostics: async () => ({ tables: [{ parent_table: 'login_attempts', health: 'ok', issues: [], largest_bytes: 0, total_bytes: 0 }], partitions: [] }),
  previewPartitionRetention: api.preview,
  getSeoStorageMetrics: async () => ({ metrics: {}, parity: {} }),
  runSeoStorageBackfill: async () => ({ result: { crawlsProcessed: 2, crawlsRemaining: 0, observationsCreated: 7 } }),
}));

const RetentionPage = (await import('@/pages/admin/RetentionPage')).default;
const PartitionsPanel = (await import('@/pages/admin/PartitionsPanel')).default;

beforeEach(() => {
  api.policy.enabled = true;
  Object.values(toast).forEach((f) => f.mockClear());
});

async function dryRun(outcome: Record<string, unknown>) {
  api.outcome = outcome;
  render(<RetentionPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'adminPages.dataStorage.dryRun' }));
  await waitFor(() => expect(toast.success.mock.calls.length + toast.error.mock.calls.length + toast.warning.mock.calls.length).toBe(1));
}
async function realRun(outcome: Record<string, unknown>) {
  api.outcome = outcome;
  render(<RetentionPage />);
  fireEvent.click(await screen.findByRole('button', { name: 'adminPages.dataStorage.runNow' }));
  fireEvent.click(await screen.findByRole('button', { name: 'admin.retention.confirm.confirm' }));
  await waitFor(() => expect(toast.success.mock.calls.length + toast.error.mock.calls.length + toast.warning.mock.calls.length).toBe(1));
}

describe('what a run came to', () => {
  it('a dry run that counted says how many', async () => {
    await dryRun({ status: 'completed', rowsMatched: 2 });
    expect(toast.success).toHaveBeenCalledWith('admin.retention.dryRunDone {"matched":2}');
  });
  it('one that never started is no count of 0', async () => {
    await dryRun({ status: 'skipped' });
    expect(toast.warning).toHaveBeenCalledWith('admin.retention.runSkipped');
  });
  it('a failed run shows its error', async () => {
    await realRun({ status: 'failed', rowsMatched: 1, error: 'delete_batch_failed' });
    expect(toast.error).toHaveBeenCalledWith('admin.retention.runFailed', { description: 'delete_batch_failed' });
  });
  it('one that stopped early says that rows are left', async () => {
    await realRun({ status: 'partial', rowsDeleted: 7 });
    expect(toast.warning).toHaveBeenCalledWith('admin.retention.runPartial {"deleted":7}', { description: undefined });
  });
});

describe('the partitions preview', () => {
  it('of a policy that is off says it is off', async () => {
    render(<PartitionsPanel policies={[{ ...api.policy, enabled: false }] as never} />);
    fireEvent.click(await screen.findByRole('button', { name: 'admin.retention.partitions.dryRun' }));
    expect(toast.warning).toHaveBeenCalledWith('admin.retention.partitions.previewDisabled');
    expect(toast.success).not.toHaveBeenCalled();
    expect(api.preview).not.toHaveBeenCalled();
  });
});

it('a move of older crawls says how many pages it recorded', async () => {
  render(<RetentionPage />);
  fireEvent.mouseDown(await screen.findByRole('tab', { name: 'admin.retention.tabs.seoStorage' }), { button: 0 });
  fireEvent.click(await screen.findByRole('button', { name: 'admin.retention.seo.backfill' }));
  await waitFor(() => expect(toast.success).toHaveBeenCalledWith('admin.retention.seo.backfillDone {"crawls":2,"pages":7}'));
});
