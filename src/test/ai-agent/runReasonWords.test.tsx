/**
 * The Activity page says why a run gave no answer: the run's own reason, not
 * one for all ("low confidence"). The Analytics page reads the same words.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import fa from '@/i18n/locales/fa';
import { runReasonKey, runWhyKey } from '@/lib/ai-agent/runReason';

const api = vi.hoisted(() => ({ runs: [] as Array<Record<string, unknown>> }));
vi.mock('@/lib/ai-agent-api', () => ({
  aiAgentApi: {
    getRunsPaged: async () => ({ runs: api.runs, page: 1, pageSize: 20, total: api.runs.length, totalPages: 1 }),
    getRuns: async () => ({ runs: api.runs }),
    getAnalytics: async () => ({ total: 1, replies: 0, handoffs: 1, no_answer: 0 }),
    getOverview: async () => ({ counts: {} }),
  },
}));
vi.mock('@/hooks/useWorkspace', () => ({
  useActiveWorkspace: () => ({ workspace: { id: 'ws-1', slug: 'acme' } }),
  useWorkspacePath: () => (path: string) => `/acme${path}`,
}));

const { default: ActivityPage } = await import('@/pages/app/ai-agent/ActivityPage');
const { default: AnalyticsPage } = await import('@/pages/app/ai-agent/AnalyticsPage');
const words = fa.aiAgent.codes.handoffReason;
const show = (page: React.ReactElement) => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
    <I18nProvider initialLocale="fa" initialTranslations={fa}><MemoryRouter>{page}</MemoryRouter></I18nProvider>
  </QueryClientProvider>,
);
afterEach(cleanup);

describe('the reason of an AI run', () => {
  it.each([
    [{ status: 'failed', error_message: 'timeout' }, words.model_failed],
    [{ status: 'failed', error_message: 'no_ai_provider_configured' }, words.no_ai_provider],
    [{ status: 'skipped', skip_reason: 'stale_human_takeover' }, words.taken_over],
    [{ status: 'skipped', skip_reason: 'stale_superseded_by_newer_visitor_message' }, words.newer_message],
    [{ status: 'skipped', skip_reason: 'disabled_or_off' }, words.disabled_or_off],
    [{ status: 'handoff', skip_reason: 'no_credits' }, words.no_credits],
  ])('Activity: %o', async (run, said) => {
    api.runs = [{ id: 'r1', run_type: 'auto_reply', input_text: 'سلام', created_at: null, ...run }];
    show(<ActivityPage />);
    expect(await screen.findByText(said)).toBeInTheDocument();
  });

  it('Activity names the automations whose message was not sent for its language', async () => {
    const run = { id: 'r1', run_type: 'auto_reply', status: 'replied', input_text: 'Where is it?', created_at: null };
    api.runs = [{ ...run, unsent_for_language: ['Order help', 'Returns'] }];
    const page = show(<ActivityPage />);
    const said = (names: string) => fa.aiAgent.activity.notSentForLanguage.replace('{{names}}', names);
    expect(await screen.findByText(said('Order help، Returns'))).toBeInTheDocument();
    page.unmount();
    api.runs = [run];
    show(<ActivityPage />);
    expect(await screen.findByText('Where is it?')).toBeInTheDocument();
    expect(screen.queryByText(new RegExp(said('.*')))).toBeNull();
  });

  it('Analytics names the same reasons', async () => {
    api.runs = [{ id: 'r1', run_type: 'handoff', status: 'handoff', skip_reason: 'no_ai_provider', input_text: 'سلام', metadata: {} }];
    show(<AnalyticsPage />);
    expect(await screen.findByText(words.no_ai_provider)).toBeInTheDocument();
  });

  it('an answered run and an unknown code have none', () => {
    expect(runWhyKey({ status: 'replied', error_message: null })).toBeUndefined();
    expect(runReasonKey('toString')).toBeUndefined();
  });
});
