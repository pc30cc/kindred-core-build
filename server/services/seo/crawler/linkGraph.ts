/**
 * Post-crawl link-graph finalization: resolves `seo_links.target_page_id`
 * for internal links against the pages actually crawled in THIS crawl, marks
 * broken internal links, and backfills each page's
 * `incoming_internal_links_count`. External links are left exactly as
 * recorded (never fetched, never validated) — this pass only ever touches
 * `is_external = false` rows.
 */
import type { ServerConfig } from '../../../config.js';
import { keyPage } from '../../../lib/pagedRows.js';
import { getServiceClient } from '../../../supabase.js';
import { isBrokenTarget } from '../canonicalRepository.js';
import { readEveryRow } from '../everyRow.js';

const UPDATE_CHUNK = 500;

export async function finalizeLinkGraph(config: ServerConfig, crawlId: string): Promise<void> {
  const sb = getServiceClient(config);

  type Page = { id: string; normalized_url: string; http_status: number | null; fetch_error: string | null };
  const pages = await readEveryRow<Page>('seo_pages', 'id', (after, size) => keyPage(
    sb.from('seo_pages').select('id, normalized_url, http_status, fetch_error').eq('crawl_id', crawlId), 'id', after, size));
  const pageByUrl = new Map(pages.map((page) => [page.normalized_url, page]));

  const incomingCounts = new Map<string, number>();
  const linkUpdates: { id: string; target_page_id: string | null; http_status: number | null; is_broken: boolean }[] = [];

  type Link = { id: string; source_page_id: string; target_normalized_url: string | null };
  const links = await readEveryRow<Link>('seo_links', 'id', (after, size) => keyPage(sb
    .from('seo_links')
    .select('id, source_page_id, target_normalized_url')
    .eq('crawl_id', crawlId)
    .eq('is_external', false), 'id', after, size));
  for (const link of links) {
    const target = link.target_normalized_url ? pageByUrl.get(link.target_normalized_url) : undefined;
    if (!target) continue;
    if (target.id !== link.source_page_id) incomingCounts.set(target.id, (incomingCounts.get(target.id) || 0) + 1);
    linkUpdates.push({
      id: link.id, target_page_id: target.id, http_status: target.http_status,
      is_broken: isBrokenTarget(target.http_status, target.fetch_error),
    });
  }

  for (let i = 0; i < linkUpdates.length; i += UPDATE_CHUNK) {
    const chunk = linkUpdates.slice(i, i + UPDATE_CHUNK);
    await Promise.all(
      chunk.map((u) =>
        sb.from('seo_links').update({ target_page_id: u.target_page_id, http_status: u.http_status, is_broken: u.is_broken }).eq('id', u.id),
      ),
    );
  }

  const pageIds = Array.from(incomingCounts.keys());
  for (let i = 0; i < pageIds.length; i += UPDATE_CHUNK) {
    const chunk = pageIds.slice(i, i + UPDATE_CHUNK);
    await Promise.all(
      chunk.map((id) => sb.from('seo_pages').update({ incoming_internal_links_count: incomingCounts.get(id) || 0 }).eq('id', id)),
    );
  }
}
