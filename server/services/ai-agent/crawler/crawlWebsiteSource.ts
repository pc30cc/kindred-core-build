/**
 * Same-domain website crawler for the AI Agent Data Hub.
 *
 * SAFETY:
 *   - Same domain only (host equals workspace registered domain).
 *   - text/html only.
 *   - No JS execution.
 *   - Robots.txt respected unless AI_KB_IGNORE_ROBOTS=1.
 *   - Plan-resolved max_pages / max_depth caps.
 *   - Per-fetch timeout + max body size.
 *   - No external API/MCP/webhook calls of any kind.
 */

import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { canonicalize, isPathAllowed, isSameDomain, normalizeHost, urlHash, type PathFilter } from './urlRules.js';
import { safeCrawlFetch } from './safeCrawlFetch.js';
import { extractFromHtml, sha256Hex } from './extractText.js';
import { getRobotsRules, isPathAllowedByRobots } from './robots.js';
import { chunkText, storableText } from '../knowledgeIndex/chunker.js';
import { readRowsByKey, keyPage } from '../../../lib/pagedRows.js';
import { indexSource, getEmbedderForWorkspace } from '../knowledgeIndex/indexer.js';

export interface CrawlOptions {
  workspaceId: string;
  sourceId: string;
  baseUrl: string;
  rootHost: string;            // workspace registered host (no www)
  include: string[];
  exclude: string[];
  maxPages: number;            // already capped by plan resolver
  maxDepth: number;            // already capped by plan resolver
  workerId: string;
  jobId: string | null;
  /**
   * Asked before each page: why the crawl must stop (its source was paused or
   * deleted, its job is no longer this worker's), or null to go on.
   */
  stopReason?: () => Promise<string | null>;
}

export interface CrawlSummary {
  pages_seen: number;
  pages_fetched: number;
  pages_skipped: number;
  pages_failed: number;
  chunks_created: number;
  embeddings_generated: number;
  embedded_chunks: number;
  warnings: string[];
  truncated: boolean;
  errors: string[];
  /** Pages could not be indexed because the workspace's AI credit refused it. */
  billing_denied: boolean;
  /** What `stopReason` said, when it stopped the crawl. */
  stopped: string | null;
}

const DEFAULT_TIMEOUT_MS = parseInt(process.env.AI_KB_CRAWL_TIMEOUT_MS || '10000', 10);
const MAX_PAGE_BYTES = parseInt(process.env.AI_KB_MAX_PAGE_BYTES || String(2 * 1024 * 1024), 10);
const USER_AGENT = process.env.AI_KB_USER_AGENT || 'AiAgentDataHubBot/1.0 (+self-hosted)';
const MIN_TEXT_LEN = 200;

/**
 * Bounds on one crawl's work (audit ai-5): only fetched pages count toward
 * maxPages, so failed, skipped, robots-blocked and wrong-type URLs were
 * attempted without limit, every page queued all its links, and one site
 * could hold the shared, sequential source-sync worker for hours.
 *   - attempts: every URL taken from the queue, whatever its outcome;
 *   - queue: URLs waiting; links past it are dropped;
 *   - wall clock: the whole crawl.
 * A crawl stopped by one of these is truncated and prunes nothing.
 */
const ATTEMPTS_PER_PAGE = 3;
const ATTEMPTS_HEADROOM = 50;
const QUEUE_PER_PAGE = 10;
const QUEUE_MIN = 500;
const CRAWL_MAX_MS = parseInt(process.env.AI_KB_CRAWL_MAX_MS || String(60 * 60 * 1000), 10);

export function crawlAttemptCap(maxPages: number): number {
  return Math.max(1, maxPages) * ATTEMPTS_PER_PAGE + ATTEMPTS_HEADROOM;
}

export function crawlQueueCap(maxPages: number): number {
  return Math.max(QUEUE_MIN, Math.max(1, maxPages) * QUEUE_PER_PAGE);
}

/** A page whose fetch says it is gone: its old knowledge goes with it. */
function pageIsGone(status: number | null | undefined): boolean {
  return status === 404 || status === 410;
}

export async function crawlWebsiteSource(
  config: ServerConfig,
  opts: CrawlOptions,
): Promise<CrawlSummary> {
  const sb = getServiceClient(config);
  const summary: CrawlSummary = {
    pages_seen: 0, pages_fetched: 0, pages_skipped: 0, pages_failed: 0,
    chunks_created: 0, embeddings_generated: 0, embedded_chunks: 0,
    warnings: [], truncated: false, errors: [], billing_denied: false, stopped: null,
  };

  const filter: PathFilter = { include: opts.include, exclude: opts.exclude };
  const root = canonicalize(opts.baseUrl);
  if (!root.ok || !root.url) {
    summary.errors.push('invalid_base_url');
    return summary;
  }
  const rootHost = normalizeHost(opts.rootHost);
  const robots = await getRobotsRules(root.url, USER_AGENT);

  const seen = new Set<string>();
  const queue: { url: string; depth: number }[] = [{ url: root.url, depth: 0 }];
  seen.add(root.url);

  const pageIds = await storedPageIds(sb, opts);
  const pageId = (url: string) => pageIds.get(url) ?? urlHash(url);
  const recordPage = (url: string, patch: Record<string, unknown>) => writePage(sb, opts, url, pageId(url), patch);
  const seenSourceIds: string[] = [];
  const embedder = await getEmbedderForWorkspace(config, opts.workspaceId).catch(() => null);

  const attemptCap = crawlAttemptCap(opts.maxPages);
  const queueCap = crawlQueueCap(opts.maxPages);
  const deadline = Date.now() + CRAWL_MAX_MS;
  // Why the crawl did not see the whole site, when that was not the plan's
  // page cap: then what it did not see is unknown, not gone.
  let incomplete: string | null = null;
  // The pages of the plan's cap: those that loaded, kept in the index or not.
  let pagesRead = 0;
  // How many of them had their text, and those left with a short one.
  let pagesWithText = 0;
  const shortPages: PageText[] = [];

  const indexPage = (page: PageText) => indexSource(config, {
    workspaceId: opts.workspaceId,
    sourceType: 'web_page',
    sourceId: page.sourceId,
    title: page.title || page.url,
    sourceUrl: page.url,
    locale: page.locale,
    chunks: chunkText(page.text),
    metadata: {
      parent_source_id: opts.sourceId,
      page_content_hash: page.contentHash,
      fetched_at: new Date().toISOString(),
    },
  }, embedder || undefined);

  while (queue.length && pagesRead < opts.maxPages) {
    if (summary.pages_seen >= attemptCap) { incomplete = 'crawl_attempt_limit'; break; }
    if (Date.now() >= deadline) { incomplete = 'crawl_time_limit'; break; }
    summary.stopped = (await opts.stopReason?.()) ?? null;
    if (summary.stopped) { incomplete = summary.stopped; break; }
    const { url, depth } = queue.shift()!;
    summary.pages_seen += 1;

    // Same-domain check (defense in depth)
    if (!isSameDomain(url, rootHost)) {
      summary.pages_skipped += 1;
      await recordPage(url, { status: 'skipped', warning: 'outside_domain_skipped' });
      continue;
    }

    // Path include/exclude
    const pathCheck = isPathAllowed(url, filter);
    if (!pathCheck.allowed) {
      summary.pages_skipped += 1;
      await recordPage(url, { status: 'skipped', warning: pathCheck.reason || 'excluded_path' });
      continue;
    }

    // Robots
    const { pathname, search } = new URL(url);
    if (!isPathAllowedByRobots(pathname + search, robots)) {
      summary.pages_skipped += 1;
      await recordPage(url, { status: 'skipped', warning: 'robots_blocked' });
      continue;
    }

    // Fetch
    const fetched = await fetchPage(url, opts.rootHost);
    if (!fetched.ok || !fetched.html) {
      // A page that failed to load this time (5xx, timeout, a bot
      // challenge) keeps its knowledge until a run reads it again or it
      // answers 404/410 (audit ai-4).
      if (!pageIsGone(fetched.status)) seenSourceIds.push(`${opts.sourceId}:${pageId(url)}`);
      summary.pages_failed += 1;
      summary.errors.push(`${fetched.error || 'fetch_failed'}: ${url}`);
      await recordPage(url, {
        status: 'failed',
        http_status: fetched.status || null,
        warning: fetched.error || 'fetch_failed',
      });
      continue;
    }

    pagesRead += 1;
    const ex = extractFromHtml(fetched.html, linkBase(fetched.html, fetched.finalUrl || url));
    const contentHash = sha256Hex(ex.text);
    const lowText = ex.textLength < MIN_TEXT_LEN;
    const warning = lowText ? 'low_text_content_likely_csr' : null;

    // Chunk + index per page (use a stable per-page sourceId so rebuilds are surgical).
    const pageSourceId = `${opts.sourceId}:${pageId(url)}`;
    seenSourceIds.push(pageSourceId);

    let pageChunks = 0; let pageEmbeds = 0;
    // Why the page's text is not in the index: its chunks could not be written.
    let indexError: string | null = null;
    const page: PageText = { url, sourceId: pageSourceId, title: ex.title, locale: ex.locale, text: ex.text, contentHash };
    if (!lowText && ex.text.length > 0) {
      pagesWithText += 1;
      try {
        const r = await indexPage(page);
        pageChunks = r.chunksCreated + r.chunksUpdated;
        pageEmbeds = r.embeddingsGenerated;
        summary.chunks_created += r.chunksCreated;
        summary.embeddings_generated += r.embeddingsGenerated;
        if (!r.ok) indexError = r.errorCode || 'index_failed';
      } catch (err: unknown) {
        // ENFORCED billing denial (exhausted wallet, missing rate card) —
        // every remaining page would fail identically, so stop crawling
        // instead of burning through the queue on repeat failures. Distinct
        // from a page fetch/parse error: the page itself was fine, indexing
        // it is what's blocked.
        summary.billing_denied = true;
        summary.errors.push(`ai_billing_denied: ${err instanceof Error ? err.message : String(err)}`);
        await recordPage(url, {
          status: 'failed',
          http_status: fetched.status,
          warning: 'ai_billing_denied',
        });
      }
    } else if (lowText) {
      summary.warnings.push(`low_text_content: ${url}`);
      if (ex.text) shortPages.push(page);
    }
    if (summary.billing_denied) {
      summary.pages_fetched += 1;
      break;
    }

    if (indexError) {
      summary.pages_failed += 1;
      summary.errors.push(`${indexError}: ${url}`);
      await recordPage(url, { status: 'failed', http_status: fetched.status, warning: indexError });
    } else {
      summary.pages_fetched += 1;
      await recordPage(url, {
        status: 'fetched',
        http_status: fetched.status,
        title: storableText(ex.title) || null,
        locale: ex.locale,
        text_length: ex.textLength,
        content_hash: contentHash,
        chunks_created: pageChunks,
        embedding_status: pageEmbeds > 0 ? 'embedded' : (embedder ? 'pending' : 'no_embedder'),
        warning,
      });
    }

    // Expand queue if depth allows.
    if (depth < opts.maxDepth) {
      for (const link of ex.links) {
        const c = canonicalize(link, url);
        if (!c.ok || !c.url) continue;
        if (!isSameDomain(c.url, rootHost)) continue;
        if (seen.has(c.url)) continue;
        if (queue.length >= queueCap) { incomplete = incomplete || 'crawl_queue_limit'; break; }
        seen.add(c.url);
        queue.push({ url: c.url, depth: depth + 1 });
      }
    }
  }

  // A page left with a short text ("no longer sold") says that now, not what
  // it said before. Only for a page that has knowledge, and only when at least
  // half of the site's pages had their text: one that has next to none
  // everywhere is drawn by scripts or behind a bot check, and keeps what is
  // known of it. Nothing more is written for a source stopped meanwhile.
  if (!summary.billing_denied && !summary.stopped && pagesWithText * 2 >= pagesRead) {
    for (const page of shortPages) {
      if (!(await hasKnowledge(sb, opts, page.sourceId))) continue;
      try {
        const r = await indexPage(page);
        summary.chunks_created += r.chunksCreated;
        summary.embeddings_generated += r.embeddingsGenerated;
        if (r.ok) {
          await recordPage(page.url, { chunks_created: r.chunksCreated + r.chunksUpdated });
          continue;
        }
        const failure = r.errorCode || 'index_failed';
        summary.pages_fetched -= 1;
        summary.pages_failed += 1;
        summary.errors.push(`${failure}: ${page.url}`);
        await recordPage(page.url, { status: 'failed', warning: failure });
      } catch (err: unknown) {
        summary.billing_denied = true; // as above: the next page would be refused too
        summary.errors.push(`ai_billing_denied: ${err instanceof Error ? err.message : String(err)}`);
        await recordPage(page.url, { status: 'failed', warning: 'ai_billing_denied' });
        break;
      }
    }
  }

  if (queue.length > 0 || incomplete) {
    summary.truncated = true;
    summary.warnings.push(incomplete || 'plan_limit_truncated');
  }

  // Mark previously-known pages that we no longer saw as removed (deactivate
  // their chunks), only when this run read the site as far as the plan's
  // page cap: never after a run that fetched nothing (the site down, a bot
  // challenge), a billing denial, or a stop on the bounds above, which would
  // drop knowledge the run simply did not reach (audit ai-4).
  const pruneSkipped = shouldSkipPrune(summary, { billingDenied: summary.billing_denied, incomplete });
  if (pruneSkipped) {
    summary.warnings.push(`prune_skipped_${pruneSkipped}`);
  } else {
    await pruneUnseenPages(sb, config, opts, seenSourceIds);
  }

  // Count embedded chunks for this source (active only).
  const { count: embedded } = await sb
    .from('ai_knowledge_chunks')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', opts.workspaceId)
    .eq('source_type', 'web_page')
    .like('source_id', `${opts.sourceId}:%`)
    .eq('status', 'active')
    .not('embedding', 'is', null);
  summary.embedded_chunks = embedded || 0;

  return summary;
}

/** A page's text, and what its chunks are stored under. */
interface PageText {
  url: string;
  sourceId: string;
  title: string | null;
  locale: string | null;
  text: string;
  contentHash: string;
}

/** Whether the assistant knows something of the page. Unknown (a failed read) is no. */
async function hasKnowledge(sb: ReturnType<typeof getServiceClient>, opts: CrawlOptions, pageSourceId: string): Promise<boolean> {
  const { data, error } = await sb
    .from('ai_knowledge_chunks')
    .select('id')
    .eq('workspace_id', opts.workspaceId)
    .eq('source_type', 'web_page')
    .eq('source_id', pageSourceId)
    .neq('status', 'deleted')
    .limit(1);
  return !error && !!data?.length;
}

/**
 * Fetch one page through the SSRF-hardened transport: manual redirects,
 * per-hop DNS + same-domain revalidation and a streaming body cap.
 */
async function fetchPage(
  url: string,
  rootHost: string,
): Promise<{ ok: boolean; html?: string; status?: number; error?: string; finalUrl?: string }> {
  const result = await safeCrawlFetch(url, {
    userAgent: USER_AGENT,
    timeoutMs: DEFAULT_TIMEOUT_MS,
    maxBytes: MAX_PAGE_BYTES,
    isUrlAllowed: (candidate) => isSameDomain(candidate, rootHost),
  });
  return { ok: result.ok, html: result.html, status: result.status, error: result.error, finalUrl: result.finalUrl };
}

/** How far into a page its `<base>` is looked for: it stands in the head. */
const BASE_WITHIN = 64 * 1024;

/**
 * What a page's relative links start from, as in a browser: its
 * `<base href>`, else the address that answered, after its redirects. The
 * page's own address is no base: it is kept without its closing slash, and
 * `install.html` on `/docs/` is not `/install.html`.
 */
function linkBase(html: string, answeredAt: string): string {
  const base = html.slice(0, BASE_WITHIN).match(/<base\s[^>]{0,2000}>/i)?.[0];
  const href = base?.match(/\shref\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/i);
  try {
    return new URL((href?.[1] ?? href?.[2] ?? href?.[3] ?? '').trim(), answeredAt).toString();
  } catch {
    return answeredAt;
  }
}

/**
 * The ids the source's pages already have, by address. A page keeps its id
 * for good: its chunks are stored under it, and under another one they would
 * all be embedded (and billed) again. Only an address not seen before gets
 * one from urlHash. Ids of before were a 32-bit hash that two addresses could
 * share; the row, and the id, are then the address stored last.
 */
async function storedPageIds(
  sb: ReturnType<typeof getServiceClient>,
  opts: CrawlOptions,
): Promise<Map<string, string>> {
  const { data, error } = await readRowsByKey<{ id: string; url: string; url_hash: string }>('id', (after, size) => keyPage(sb
    .from('ai_source_pages')
    .select('id, url, url_hash')
    .eq('workspace_id', opts.workspaceId)
    .eq('source_id', opts.sourceId), 'id', after, size));
  if (error) throw new Error(`source_pages_read_failed: ${error.message}`);
  return new Map(data.map((page) => [page.url, page.url_hash]));
}

async function writePage(
  sb: ReturnType<typeof getServiceClient>,
  opts: CrawlOptions,
  url: string,
  urlHashOfPage: string,
  patch: Record<string, unknown>,
): Promise<void> {
  await sb.from('ai_source_pages').upsert({
    workspace_id: opts.workspaceId,
    source_id: opts.sourceId,
    url,
    url_hash: urlHashOfPage,
    last_seen_at: new Date().toISOString(),
    ...patch,
  }, { onConflict: 'source_id,url_hash' });
}

/** Why this run must not prune, or null when it may. */
export function shouldSkipPrune(
  summary: Pick<CrawlSummary, 'pages_fetched'>,
  run: { billingDenied: boolean; incomplete: string | null },
): string | null {
  if (run.billingDenied) return 'billing_denied';
  if (summary.pages_fetched === 0) return 'nothing_fetched';
  if (run.incomplete) return 'incomplete';
  return null;
}

/** Chunk ids per pruning update. */
const PRUNE_BATCH = 500;

async function pruneUnseenPages(
  sb: ReturnType<typeof getServiceClient>,
  config: ServerConfig,
  opts: CrawlOptions,
  seenSourceIds: string[],
): Promise<void> {
  // Deactivate chunks belonging to web_page rows that share this source's prefix
  // but were not visited this run.
  if (!seenSourceIds.length) {
    await sb.from('ai_knowledge_chunks')
      .update({ status: 'deleted' })
      .eq('workspace_id', opts.workspaceId)
      .eq('source_type', 'web_page')
      .like('source_id', `${opts.sourceId}:%`)
      .neq('status', 'deleted');
    return;
  }
  // Supabase JS doesn't support NOT IN with a list field directly via select-builder
  // for large lists, but our ceiling is maxPages (e.g. ≤2000). Use a server-side
  // "select then delete" pattern. The select is paged: the data layer caps a
  // read at DATABASE_MAX_ROWS, and a chunk past it would stay answerable.
  // A failed read prunes nothing.
  const { data: rows, error } = await readRowsByKey<{ id: string; source_id: string }>('id', (after, size) => keyPage(sb
    .from('ai_knowledge_chunks')
    .select('id, source_id')
    .eq('workspace_id', opts.workspaceId)
    .eq('source_type', 'web_page')
    .like('source_id', `${opts.sourceId}:%`)
    .neq('status', 'deleted'), 'id', after, size));
  if (error) return;
  const seenSet = new Set(seenSourceIds);
  const stale = rows
    .filter((r) => !seenSet.has(r.source_id))
    .map((r) => r.id);
  for (let i = 0; i < stale.length; i += PRUNE_BATCH) {
    await sb.from('ai_knowledge_chunks').update({ status: 'deleted' }).in('id', stale.slice(i, i + PRUNE_BATCH));
  }
  void config;
}