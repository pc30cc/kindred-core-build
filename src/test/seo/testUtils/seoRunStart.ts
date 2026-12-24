/**
 * `seo_run_start` (migration 390c) for the tests that run on in-memory
 * tables. The database function itself, its lock included, is tested on a
 * real database in src/test/integration/seoRunStart.pg.test.ts.
 */
type Row = Record<string, unknown>;

export const RUN_TABLES: Record<string, string> = {
  seo_crawl: 'seo_crawls',
  seo_backlink_scan: 'seo_backlink_scans',
  seo_keyword_research: 'seo_keyword_research_runs',
  seo_performance_audit: 'seo_performance_audits',
  seo_explorer_backlink_scan: 'seo_explorer_backlink_scans',
  seo_explorer_keyword_scan: 'seo_explorer_keyword_scans',
  seo_explorer_competitor_scan: 'seo_explorer_competitor_scans',
};

export function fakeSeoRunStart(
  tables: Record<string, Row[]>,
  args: Row,
  insert: (table: string, row: Row) => Row,
): Row {
  const kind = String(args.p_kind);
  const run = args.p_run as Row;
  const rows = tables[RUN_TABLES[kind]] ?? [];
  const isOpen = (r: Row) => ['queued', 'running', 'processing'].includes(String(r.status));
  const room = (max: unknown, column: string) =>
    max === null || Number(max) < 0 || rows.filter((r) => r[column] === run[column] && isOpen(r)).length < Number(max);
  if (!room(args.p_max_workspace, 'workspace_id')) return { verdict: 'workspace_concurrency_limit' };
  if (!room(args.p_max_site, 'website_id')) return { verdict: 'site_concurrency_limit' };

  const subject = kind.startsWith('seo_explorer_') ? 'target_domain' : kind === 'seo_performance_audit' ? 'crawl_id' : 'website_id';
  const last = Math.max(0, ...rows.filter((r) => r[subject] === run[subject]).map((r) => Date.parse(String(r.created_at))));
  const wait = Math.ceil((last - Date.now()) / 1000 + Number(args.p_cooldown_hours) * 3600);
  if (Number(args.p_cooldown_hours) > 0 && wait > 0) return { verdict: 'frequency_limit', retry_after_seconds: wait };

  const job = insert('background_jobs', {
    workspace_id: run.workspace_id, job_type: kind, subject_type: 'seo_site', subject_id: run.website_id ?? null,
    created_by: run.created_by, payload: { siteId: run.website_id, host: args.p_host },
  });
  return { verdict: 'started', run: insert(RUN_TABLES[kind], { ...run, job_id: job.id }) };
}
