/**
 * A website or a file whose last sync failed says so, and why, wherever it is
 * listed: the web pages, the files and Source Health. It may be 'active' (it
 * answers from what earlier syncs learned) or 'failed'. The error is in the
 * panel's language when it is one of ours, else as it came, in its own
 * direction. While a new sync waits or runs there is nothing to say.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render, screen } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const WORKSPACE = { id: 'ws-1', slug: 'acme' };
vi.mock('@/hooks/useWorkspace', () => ({
  useCurrentWorkspace: () => WORKSPACE,
  useActiveWorkspace: () => ({ workspace: WORKSPACE }),
}));
const api = vi.hoisted(() => ({
  getSourceHealth: vi.fn(), listDataSources: vi.fn(), getWorkspaceDomains: vi.fn(), getDataSourceLimits: vi.fn(),
  getDataSourceJobs: vi.fn(), listAiFiles: vi.fn(), getAiFileLimits: vi.fn(),
}));
vi.mock('@/lib/ai-agent-api', () => ({ aiAgentApi: api }));

const { default: SourceHealthPage } = await import('@/pages/app/ai-agent/SourceHealthPage');
const { default: WebPagesPage } = await import('@/pages/app/ai-agent/WebPagesPage');
const { default: KnowledgeFilesTab } = await import('@/components/app/knowledge/KnowledgeFilesTab');

const MESSAGES = { en, fa, tr };
type Locale = keyof typeof MESSAGES;
interface Listed { name: string; status: string; last_error: string | null; metadata?: Record<string, unknown> }

const source = (type: string) => (s: Listed) => ({
  id: s.name, workspace_id: 'ws-1', source_type: type, base_url: null, include_rules: [], exclude_rules: [], crawl_depth: 2, max_pages: 50,
  refresh_interval: 'manual', last_synced_at: '2026-11-01T08:00:00Z', next_sync_at: null, metadata: {}, ...s,
});
const limits = { limits: {}, storageReady: true, bypass: false, planName: 'Pro', planSlug: 'pro', jobs_used_this_month: 0, worker: { started: true } };

const PLACES: Array<[string, () => React.ReactElement, (rows: Listed[]) => void]> = [
  ['the web pages', () => <WebPagesPage />, (rows) => {
    api.listDataSources.mockResolvedValue({ items: rows.map(source('website')) });
    api.getWorkspaceDomains.mockResolvedValue({ domains: [{ domain: 'shop.example', is_primary: true, verified: true }] });
    api.getDataSourceLimits.mockResolvedValue(limits);
    api.getDataSourceJobs.mockResolvedValue({ items: [] });
  }],
  ['the files', () => <KnowledgeFilesTab />, (rows) => {
    api.listAiFiles.mockResolvedValue({ items: rows.map(source('file')) });
    api.getAiFileLimits.mockResolvedValue(limits);
  }],
  ['Source Health', () => <SourceHealthPage />, (rows) => {
    api.getSourceHealth.mockResolvedValue({
      summary: {},
      items: rows.map((s) => ({
        source_type: 'website', source_id: s.name, title: s.name, status: s.status, eligible: true, reason: 'eligible',
        active_chunks_count: 1, embedded_chunks_count: 1, last_indexed_at: null, last_error: s.last_error,
      })),
    });
  }],
];

function show(ui: React.ReactElement, locale: Locale) {
  return render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={MESSAGES[locale]}>
        <MemoryRouter>{ui}</MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>,
  );
}
const line = (locale: Locale, error: string) => MESSAGES[locale].aiAgent.overview.lastSyncFailed.replace('{{error}}', error);
const start = (locale: Locale) => line(locale, '');

afterEach(() => { cleanup(); vi.clearAllMocks(); });

describe.each(PLACES)('%s', (_where, page, serve) => {
  it.each(['en', 'fa', 'tr'] as Locale[])('says that the last sync failed and why (%s)', async (locale) => {
    serve([
      { name: 'one', status: 'active', last_error: 'ai_billing_denied' },
      { name: 'two', status: 'failed', last_error: 'http_503: https://shop.example/' },
    ]);
    show(page(), locale);
    await screen.findByText('one');
    const text = document.body.textContent || '';
    expect(text).toContain(line(locale, MESSAGES[locale].aiAgent.overview.syncCode.ai_billing_denied));
    expect(text).toContain(line(locale,
      `${MESSAGES[locale].aiAgent.overview.syncCode.http_error.replace('{{status}}', locale === 'fa' ? '۵۰۳' : '503')} (\u2068https://shop.example/\u2069)`));
    expect(text).not.toContain('ai_billing_denied');
  });

  it('says nothing after a sync that ended well, nor while a new one runs', async () => {
    serve([
      { name: 'one', status: 'active', last_error: null },
      { name: 'two', status: 'syncing', last_error: 'ai_billing_denied' },
    ]);
    show(page(), 'en');
    await screen.findByText('two');
    expect(document.body.textContent).not.toContain(start('en'));
  });
});

it('a file whose new ingest waits says nothing of the one before', async () => {
  PLACES[1][2]([{ name: 'list.pdf', status: 'active', last_error: 'index_failed', metadata: { job_status: 'queued' } }]);
  show(<KnowledgeFilesTab />, 'en');
  await screen.findByText('list.pdf');
  expect(document.body.textContent).not.toContain(start('en'));
});

it('a file error has its words on Source Health too', async () => {
  PLACES[2][2]([{ name: 'list.pdf', status: 'failed', last_error: 'no_text_extracted' }]);
  show(<SourceHealthPage />, 'fa');
  await screen.findByText('list.pdf');
  expect(document.body.textContent).toContain(line('fa', fa.knowledgeBase.files.error.no_text_extracted));
});
