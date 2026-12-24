/**
 * How every SEO run starts: the plan's concurrency, its cooldown, the
 * background job and the run's own row are one step in the database
 * (migration 390c, `seo_run_start`), one start at a time per workspace.
 * Counted here and written in later statements, requests sent together all
 * saw room, and most of these runs are paid vendor calls.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';

export type SeoRunKind =
  | 'seo_crawl'
  | 'seo_backlink_scan'
  | 'seo_keyword_research'
  | 'seo_performance_audit'
  | 'seo_explorer_backlink_scan'
  | 'seo_explorer_keyword_scan'
  | 'seo_explorer_competitor_scan';

export interface StartSeoRun {
  kind: SeoRunKind;
  /** The run's row; its job, id and defaults are the database's. */
  run: { workspace_id: string; created_by: string } & Record<string, unknown>;
  /** A website's run: its host, whose clock goes on when the website is removed and added again. */
  host?: string;
  /** The plan's numbers; a missing or negative one is no limit. */
  maxWorkspace?: number;
  maxSite?: number;
  cooldownHours: number;
}

export type StartedSeoRun<Row> =
  | { verdict: 'started'; run: Row }
  | { verdict: 'workspace_concurrency_limit' | 'site_concurrency_limit' }
  | { verdict: 'frequency_limit'; retryAfterSeconds: number };

export async function startSeoRun<Row>(config: ServerConfig, args: StartSeoRun): Promise<StartedSeoRun<Row>> {
  const { data, error } = await getServiceClient(config).rpc('seo_run_start', {
    p_kind: args.kind,
    p_run: args.run,
    p_host: args.host ?? null,
    p_max_workspace: args.maxWorkspace ?? null,
    p_max_site: args.maxSite ?? null,
    p_cooldown_hours: args.cooldownHours,
  });
  const answer = data as { verdict?: string; run?: Row; retry_after_seconds?: number } | null;
  if (error) throw new Error(`${args.kind}_start_failed: ${error.message}`);
  switch (answer?.verdict) {
    case 'started':
      return { verdict: 'started', run: answer.run as Row };
    case 'workspace_concurrency_limit':
    case 'site_concurrency_limit':
      return { verdict: answer.verdict };
    case 'frequency_limit':
      return { verdict: 'frequency_limit', retryAfterSeconds: answer.retry_after_seconds ?? 0 };
    default:
      throw new Error(`${args.kind}_start_failed: no verdict`);
  }
}
