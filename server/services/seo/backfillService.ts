/**
 * Chronological, bounded, resumable, idempotent backfill of the canonical SEO
 * model from legacy `seo_pages` / `seo_links`.
 *
 * Per crawl (oldest first), in this order:
 *   1. canonical URL identity + delta observation + membership  (recordObservation)
 *   2. canonical link edges from the legacy edges of that crawl (persistLinkEdges)
 *   3. issue references          (seo_issue_pages.url_id)
 *   4. performance references    (seo_performance_results.url_id)
 *   5. compact crawl summary     (seo_crawl_summaries)
 *
 * Progress lives in `seo_backfill_state` (one row per crawl) with a page
 * cursor, so an interrupted pass resumes where it stopped and a rerun over an
 * already-migrated crawl writes no duplicate rows: identities are upserted on
 * their natural keys, observations are keyed (crawl_id, url_id) and the delta
 * hash keeps unchanged pages from producing a second full observation.
 *
 * Only what the legacy tables hold is converted: an ended crawl with rows
 * there that the canonical tables do not know yet. A crawl run since the
 * change of tables stored itself, its summary included, and is left alone.
 *
 * NOTHING is deleted: legacy rows are read-only inputs here.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { keyPage } from '../../lib/pagedRows.js';
import { mustSucceed, readEveryRow } from './everyRow.js';
import { recordObservation } from './urlRepository.js';
import { persistLinkEdges, persistCrawlSummary, type LinkEdgeInput } from './canonicalRepository.js';

const PAGE_BATCH = 200;

export interface BackfillCrawlResult {
  crawlId: string;
  status: 'completed' | 'failed' | 'partial';
  pagesProcessed: number;
  observationsCreated: number;
  membershipsCreated: number;
  linkEdgesCreated: number;
  issueRefsLinked: number;
  performanceRefsLinked: number;
  duplicatesAvoided: number;
  error?: string;
}

export interface BackfillRunResult {
  crawlsProcessed: number;
  crawlsRemaining: number;
  /** Pages recorded in the crawls of this pass. */
  observationsCreated: number;
  results: BackfillCrawlResult[];
}

interface CrawlRow {
  id: string;
  workspace_id: string;
  website_id: string;
  status: string;
  created_at: string;
  pages_discovered: number | null;
  pages_crawled: number | null;
  pages_failed: number | null;
}

/** The crawls still to convert, oldest first. */
async function pendingCrawls(config: ServerConfig): Promise<CrawlRow[]> {
  const sb = getServiceClient(config);
  const [states, summaries, crawls] = await Promise.all([
    readEveryRow<{ crawl_id: string; status: string }>('backfill state', 'crawl_id', (after, size) =>
      keyPage(sb.from('seo_backfill_state').select('crawl_id, status'), 'crawl_id', after, size)),
    readEveryRow<{ crawl_id: string }>('crawl summaries', 'crawl_id', (after, size) =>
      keyPage(sb.from('seo_crawl_summaries').select('crawl_id'), 'crawl_id', after, size)),
    readEveryRow<CrawlRow>('crawls', 'id', (after, size) =>
      keyPage(sb.from('seo_crawls')
        .select('id, workspace_id, website_id, status, created_at, pages_discovered, pages_crawled, pages_failed')
        .in('status', ['completed', 'failed', 'cancelled']), 'id', after, size)),
  ]);
  const stateOf = new Map(states.map((s) => [s.crawl_id, s.status]));
  const summarised = new Set(summaries.map((s) => s.crawl_id));

  const hasRows = async (table: string, crawlId: string): Promise<boolean> => {
    const { data, error } = await sb.from(table).select('crawl_id').eq('crawl_id', crawlId).limit(1);
    if (error) throw new Error(`seo_read_failed: ${table}: ${error.message}`);
    return !!data?.length;
  };

  const pending: CrawlRow[] = [];
  for (const crawl of crawls) {
    const state = stateOf.get(crawl.id);
    if (state === 'completed' || (!state && summarised.has(crawl.id))) continue;
    if (!(await hasRows('seo_pages', crawl.id))) continue;
    // Canonical rows without a pass of this backfill are the crawl's own.
    if (!state && (await hasRows('seo_crawl_url_membership', crawl.id))) continue;
    pending.push(crawl);
  }
  return pending.sort((a, b) => Date.parse(a.created_at) - Date.parse(b.created_at));
}

async function legacyPageBatch(config: ServerConfig, crawlId: string, offset: number): Promise<Record<string, unknown>[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('seo_pages')
    .select('*')
    .eq('crawl_id', crawlId)
    .order('id', { ascending: true })
    .range(offset, offset + PAGE_BATCH - 1);
  mustSucceed('seo_pages', error);
  return (data || []) as Record<string, unknown>[];
}

async function legacyLinksForPage(config: ServerConfig, pageId: string): Promise<LinkEdgeInput[]> {
  const sb = getServiceClient(config);
  const links = await readEveryRow<Record<string, unknown> & { id: string }>('seo_links', 'id', (after, size) => keyPage(sb
    .from('seo_links')
    .select('id, target_url, target_normalized_url, is_external, anchor_text, rel')
    .eq('source_page_id', pageId), 'id', after, size));
  return links.map((l) => ({
    targetUrl: l.target_url as string,
    targetNormalizedUrl: (l.target_normalized_url as string | null) ?? null,
    isExternal: l.is_external === true,
    anchorText: (l.anchor_text as string | null) ?? null,
    rel: (l.rel as string | null) ?? null,
  }));
}

/** Points legacy-keyed issue/performance rows at the canonical URL identity. */
async function linkLegacyReferences(
  config: ServerConfig,
  table: 'seo_issue_pages' | 'seo_performance_results',
  legacyPageId: string,
  urlId: string,
): Promise<number> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from(table)
    .update({ url_id: urlId })
    .eq('page_id', legacyPageId)
    .is('url_id', null)
    .select('id');
  mustSucceed(table, error);
  return ((data || []) as unknown[]).length;
}

export async function backfillCrawl(config: ServerConfig, crawl: CrawlRow): Promise<BackfillCrawlResult> {
  const sb = getServiceClient(config);
  const nowIso = new Date().toISOString();

  const { data: stateRow, error: stateError } = await sb.from('seo_backfill_state').select('*').eq('crawl_id', crawl.id).maybeSingle();
  mustSucceed('seo_backfill_state', stateError);
  const state = (stateRow as Record<string, number | string | null> | null) || null;
  let offset = Number(state?.cursor_offset ?? 0);

  const totals = {
    pagesProcessed: Number(state?.pages_processed ?? 0),
    urlsCreated: Number(state?.urls_created ?? 0),
    observationsCreated: Number(state?.observations_created ?? 0),
    membershipsCreated: Number(state?.memberships_created ?? 0),
    linkEdgesCreated: Number(state?.link_edges_created ?? 0),
    issueRefsLinked: Number(state?.issue_refs_linked ?? 0),
    performanceRefsLinked: Number(state?.performance_refs_linked ?? 0),
    duplicatesAvoided: Number(state?.duplicates_avoided ?? 0),
  };

  await sb.from('seo_backfill_state').upsert(
    {
      crawl_id: crawl.id,
      workspace_id: crawl.workspace_id,
      site_id: crawl.website_id,
      status: 'running',
      cursor_offset: offset,
      started_at: (state?.started_at as string | null) || nowIso,
      updated_at: nowIso,
      error: null,
    },
    { onConflict: 'crawl_id' },
  );

  try {
    for (;;) {
      const pages = await legacyPageBatch(config, crawl.id, offset);
      if (pages.length === 0) break;

      for (const page of pages) {
        const normalizedUrl = (page.normalized_url as string) || (page.url as string);
        if (!normalizedUrl) continue;

        const observation = await recordObservation({
          config,
          crawlId: crawl.id,
          workspaceId: crawl.workspace_id,
          siteId: crawl.website_id,
          normalizedUrl,
          observedAt: (page.created_at as string) || crawl.created_at,
          payload: page,
          fields: {
            statusCode: (page.http_status as number | null) ?? null,
            title: (page.title as string | null) ?? null,
            metaDescription: (page.meta_description as string | null) ?? null,
            canonicalStatus: (page.canonical_status as string | null) ?? null,
            isIndexable: page.is_indexable !== false,
            internalLinksCount: (page.internal_links_count as number) ?? 0,
            externalLinksCount: (page.external_links_count as number) ?? 0,
            incomingInternalLinksCount: (page.incoming_internal_links_count as number) ?? 0,
            issueFlags: {
              fetchError: (page.fetch_error as string | null) ?? null,
              hasMixedContent: page.has_mixed_content === true,
              h1Count: (page.h1_count as number) ?? 0,
            },
          },
        });
        if (!observation) throw new Error(`seo_backfill_observation_failed: ${normalizedUrl}`);

        totals.pagesProcessed++;
        totals.membershipsCreated++;
        if (observation.observationWritten) totals.observationsCreated++;
        else totals.duplicatesAvoided++;

        const links = await legacyLinksForPage(config, page.id as string);
        if (links.length > 0) {
          totals.linkEdgesCreated += await persistLinkEdges({
            config,
            crawlId: crawl.id,
            workspaceId: crawl.workspace_id,
            siteId: crawl.website_id,
            sourceUrlId: observation.urlId,
            links,
            observedAt: (page.created_at as string) || crawl.created_at,
          });
        }

        totals.issueRefsLinked += await linkLegacyReferences(config, 'seo_issue_pages', page.id as string, observation.urlId);
        totals.performanceRefsLinked += await linkLegacyReferences(config, 'seo_performance_results', page.id as string, observation.urlId);
      }

      offset += pages.length;
      await sb.from('seo_backfill_state').update({
        cursor_offset: offset,
        pages_processed: totals.pagesProcessed,
        urls_created: totals.urlsCreated,
        observations_created: totals.observationsCreated,
        memberships_created: totals.membershipsCreated,
        link_edges_created: totals.linkEdgesCreated,
        issue_refs_linked: totals.issueRefsLinked,
        performance_refs_linked: totals.performanceRefsLinked,
        duplicates_avoided: totals.duplicatesAvoided,
        updated_at: new Date().toISOString(),
      }).eq('crawl_id', crawl.id);

      if (pages.length < PAGE_BATCH) break;
    }

    const { data: summary, error: summaryError } = await sb.from('seo_crawl_summaries').select('crawl_id').eq('crawl_id', crawl.id).maybeSingle();
    if (summaryError) throw new Error(`seo_read_failed: crawl summary: ${summaryError.message}`);
    if (!summary) {
      await persistCrawlSummary(config, {
        crawlId: crawl.id,
        workspaceId: crawl.workspace_id,
        siteId: crawl.website_id,
        urlsDiscovered: crawl.pages_discovered ?? totals.pagesProcessed,
        urlsCrawled: crawl.pages_crawled ?? totals.pagesProcessed,
        urlsFailed: crawl.pages_failed ?? 0,
        internalLinks: 0,
        externalLinks: 0,
      });
    }

    const { error: doneError } = await sb.from('seo_backfill_state').update({
      status: 'completed',
      finished_at: new Date().toISOString(),
      updated_at: new Date().toISOString(),
      error: null,
    }).eq('crawl_id', crawl.id);
    mustSucceed('seo_backfill_state', doneError);

    return {
      crawlId: crawl.id,
      status: 'completed',
      pagesProcessed: totals.pagesProcessed,
      observationsCreated: totals.observationsCreated,
      membershipsCreated: totals.membershipsCreated,
      linkEdgesCreated: totals.linkEdgesCreated,
      issueRefsLinked: totals.issueRefsLinked,
      performanceRefsLinked: totals.performanceRefsLinked,
      duplicatesAvoided: totals.duplicatesAvoided,
    };
  } catch (err) {
    const message = (err as Error)?.message || 'unknown_error';
    await sb.from('seo_backfill_state').update({
      status: 'failed',
      error: message,
      updated_at: new Date().toISOString(),
    }).eq('crawl_id', crawl.id);
    return {
      crawlId: crawl.id,
      status: 'failed',
      pagesProcessed: totals.pagesProcessed,
      observationsCreated: totals.observationsCreated,
      membershipsCreated: totals.membershipsCreated,
      linkEdgesCreated: totals.linkEdgesCreated,
      issueRefsLinked: totals.issueRefsLinked,
      performanceRefsLinked: totals.performanceRefsLinked,
      duplicatesAvoided: totals.duplicatesAvoided,
      error: message,
    };
  }
}

/** One bounded pass. Safe to call repeatedly until `crawlsRemaining` is 0. */
export async function runCanonicalBackfill(config: ServerConfig, maxCrawls = 5): Promise<BackfillRunResult> {
  const pending = await pendingCrawls(config);
  const results: BackfillCrawlResult[] = [];
  for (const crawl of pending.slice(0, Math.min(Math.max(maxCrawls, 1), 25))) results.push(await backfillCrawl(config, crawl));
  const converted = results.filter((r) => r.status === 'completed').length;
  return { crawlsProcessed: results.length, crawlsRemaining: pending.length - converted, observationsCreated: results.reduce((sum, r) => sum + r.observationsCreated, 0), results };
}

/** Read-only parity/validation report used before trusting canonical reads. */
export async function validateCanonicalBackfill(config: ServerConfig): Promise<Record<string, number>> {
  const sb = getServiceClient(config);
  type CountQuery = { is(col: string, val: null): CountQuery; not(col: string, op: string, val: null): CountQuery; eq(col: string, val: string): CountQuery; count?: number | null };
  const count = async (table: string, apply?: (q: CountQuery) => CountQuery): Promise<number> => {
    let q = sb.from(table).select('*', { count: 'exact', head: true }) as unknown as CountQuery;
    if (apply) q = apply(q);
    const { count: c } = await (q as unknown as Promise<{ count: number | null }>);
    return c || 0;
  };
  return {
    legacyPages: await count('seo_pages'),
    legacyLinks: await count('seo_links'),
    canonicalUrls: await count('seo_urls'),
    observations: await count('seo_crawl_observations'),
    memberships: await count('seo_crawl_url_membership'),
    linkEdges: await count('seo_link_edges'),
    summaries: await count('seo_crawl_summaries'),
    issueRefsUnlinked: await count('seo_issue_pages', (q) => q.is('url_id', null).not('page_id', 'is', null)),
    performanceRefsUnlinked: await count('seo_performance_results', (q) => q.is('url_id', null).not('page_id', 'is', null)),
    backfillCompleted: await count('seo_backfill_state', (q) => q.eq('status', 'completed')),
    backfillFailed: await count('seo_backfill_state', (q) => q.eq('status', 'failed')),
  };
}
