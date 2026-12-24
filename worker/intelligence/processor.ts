/**
 * AI KB Builder — job processor.
 *
 * Pipeline (all bounded by job.plan_snapshot):
 *   1. Crawl: BFS within job.source_domain only, http/https only,
 *      max pages / depth from snapshot, and a limit on the tries and the
 *      time one scan may take. Blocks private IPs, redirects outside the
 *      allowed domain, non-text/html, oversized bodies.
 *   2. Extract: strip HTML to plain text; respect maxChars.
 *   3. Generate: for each page (or merged chunk), call the existing
 *      backend AI provider through the workspace's resolved AI config.
 *      Each call is charged to the workspace's AI wallet by the AI billing
 *      boundary (executeAICompletion's standalone Run), like every other AI
 *      path. Stops gracefully when the wallet is exhausted
 *      (ai_allowance_exhausted, ENFORCED mode) and marks the job 'partial'.
 *
 * NOTE: This v1 implementation focuses on safe scaffolding. The crawler
 * uses the shared SSRF-hardened transport (safeCrawlFetch: per-hop redirect
 * validation, fail-closed DNS checks, connect-time pinned lookup) plus
 * size/timeout caps. AI generation is delegated to the same provider
 * resolution code as the server (server/services/ai; no duplicate AI client).
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import { createHash } from 'node:crypto';
import type { WorkerEnv } from './index.js';
import { executeAICompletion, resolveAIConfig } from '../../server/services/ai/index.js';
import { logGateBypass } from '../../server/middleware/adminBypass.js';
import { isAllowanceExhausted } from '../../server/services/ai-billing/errors.js';
import { DbJobQueueProvider } from '../../server/services/ai-kb/queue.js';
import type { AiKbJobRow, PlanSnapshot } from '../../server/services/ai-kb/types.js';
import { envFlagEnabled, type ServerConfig } from '../../server/config.js';
import { selfHostBillingUnlimited } from '../../server/lib/selfHostMode.js';
import { aiKbFailure, type AiKbPublicErrorCode } from '../../server/services/ai-kb/dto.js';
import { normalizeArticleHtml } from '../../server/services/ai-kb/htmlNormalize.js';
import { workerLog } from './index.js';
import { linkBase } from '../../server/services/ai-agent/crawler/extractText.js';
import { safeCrawlFetch, type SafeCrawlFetchOptions } from '../../server/services/ai-agent/crawler/safeCrawlFetch.js';
import { intFromEnv } from '../../server/services/jobs/idleBackoff.js';
import { normalizeHostname } from '../../shared/net/hostGuard.js';
import { attributesOf, elements, removeElements, splitPage, startTags, stripTags } from '../../shared/markupScan.js';
import { cutText } from '../../shared/cutText.js';

const TIMEOUT_MS = parseInt(process.env.CRAWLER_TIMEOUT_MS || '15000', 10);
const MAX_BYTES = parseInt(process.env.CRAWLER_MAX_BYTES || '2000000', 10); // 2 MB
const USER_AGENT = process.env.CRAWLER_USER_AGENT || 'AiKbBuilder/1.0 (+self-hosted)';
const MAX_REDIRECTS = 5;

/**
 * How far one scan goes. Only pages that could be read count against the
 * plan's pages; dead links and slow answers have limits of their own, because
 * every workspace's scans share this worker's few places
 * (AI_KB_WORKER_MAX_CONCURRENT).
 */
const CRAWL_TRIES_PER_PAGE = 5;
const CRAWL_MIN_TRIES = 25;
/** What a scan reads at most when the plan sets no limit (-1): the most a website source may ask for. */
const CRAWL_MAX_PAGES = 5000;
const CRAWL_MAX_DEPTH = 5;
const CRAWL_BUDGET_MS = intFromEnv(process.env.CRAWLER_JOB_BUDGET_MS, 15 * 60_000, 60_000, 2 * 60 * 60_000);
/** Links to files: the crawler reads pages, so they are not asked for. */
const FILE_PATH = /\.(?:pdf|docx?|xlsx?|pptx?|csv|txt|xml|json|zip|rar|7z|gz|tar|exe|msi|dmg|apk|jpe?g|png|gif|webp|avif|svg|ico|bmp|mp4|webm|mov|avi|mp3|wav|ogg)$/i;

// SSRF policy: every fetch goes through the shared hardened crawler transport
// (safeCrawlFetch). It validates EVERY redirect hop (scheme, same-root-domain,
// blocked hostnames, all DNS answers public via the shared isBlockedIpAddress
// gate — covering 127/8, 0/8, 100.64/10, link-local/metadata, IPv4-mapped
// IPv6 and friends), fails CLOSED on DNS errors, and pins the connect-time
// DNS lookup so a rebinding resolver cannot swap in a private address after
// the pre-flight check. The former local guard (and its fail-open
// CRAWLER_STRICT_DNS toggle) is gone: DNS failure now always blocks the page.

function sameOrSubdomain(host: string, root: string): boolean {
  return host === root || host.endsWith('.' + root);
}

const withoutWww = (host: string): string => host.replace(/^www\./, '');

/** One page, one key: the scheme and `www.` do not make another page of it. */
function pageKey(url: string): string {
  const u = new URL(url);
  return `${withoutWww(u.host)}${u.pathname}${u.search}`;
}

/**
 * The address the page asked for at `asked` was read from, once its redirects
 * ended at `reached`: its links are relative to it. When only `www.` or the
 * scheme differs it is the same site, and the host stays as it was asked, so
 * a page keeps the one address its earlier drafts are stored under.
 */
function addressRead(asked: string, reached: string | undefined): string {
  const a = new URL(asked);
  const b = new URL(reached || asked);
  const origin = withoutWww(a.host) === withoutWww(b.host) ? a.origin : b.origin;
  return `${origin}${b.pathname}${b.search}`;
}

function hash(s: string): string {
  return createHash('sha256').update(s).digest('hex').slice(0, 32);
}

export function stripHtml(html: string): { text: string; title: string; links: string[] } {
  const { markup } = splitPage(html);
  const [titleElement] = elements(markup, 'title');
  const title = cutText((titleElement?.inner || '').trim(), 200);
  const links: string[] = [];
  for (const tag of startTags(markup, 'a')) {
    const href = attributesOf(tag).get('href');
    if (href) links.push(href);
  }
  const text = stripTags(removeElements(html, ['script', 'style'], ' '), ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return { text, title, links };
}

/** Maps a hardened-transport failure to the page-level reason codes the job log already uses. */
function crawlFailureReason(error: string | undefined): string {
  switch (error) {
    case 'invalid_url': return 'invalid_url';
    case 'unsupported_protocol': return 'bad_protocol';
    case 'blocked_host':
    case 'dns_failure': return 'unsafe_host';
    case 'redirect_blocked':
    case 'too_many_redirects': return 'redirect_unsafe';
    case 'unsupported_content_type': return 'non_html';
    case 'page_too_large': return 'too_large';
    case 'timeout': return 'timeout';
    default: return error && /^http_\d+$/.test(error) ? 'http_error' : 'fetch_error';
  }
}

export async function fetchPage(
  url: string,
  allowedRoot: string,
  deps: Pick<SafeCrawlFetchOptions, 'fetchImpl' | 'lookupImpl'> = {},
): Promise<{
  ok: boolean; status?: number; html?: string; bytes?: number; reason?: string; detail?: string;
  /** Where the redirects ended (a page that was read). */
  finalUrl?: string;
}> {
  let parsed: URL;
  try { parsed = new URL(url); } catch { return { ok: false, reason: 'invalid_url' }; }
  if (!/^https?:$/.test(parsed.protocol)) return { ok: false, reason: 'bad_protocol' };
  const root = normalizeHostname(allowedRoot);
  if (!sameOrSubdomain(normalizeHostname(parsed.hostname), root)) return { ok: false, reason: 'off_domain' };

  const result = await safeCrawlFetch(url, {
    userAgent: USER_AGENT,
    timeoutMs: TIMEOUT_MS,
    maxBytes: MAX_BYTES,
    maxRedirects: MAX_REDIRECTS,
    accept: 'text/html,application/xhtml+xml',
    // Verified-root-domain restriction, re-applied on EVERY redirect hop.
    isUrlAllowed: (hopUrl: string) => {
      try { return sameOrSubdomain(normalizeHostname(new URL(hopUrl).hostname), root); }
      catch { return false; }
    },
    ...deps,
  });

  if (!result.ok || typeof result.html !== 'string') {
    const error = String(result.error || 'fetch_error');
    return {
      ok: false,
      status: result.status,
      reason: crawlFailureReason(error),
      detail: result.finalUrl && result.finalUrl !== url ? `${error} @ ${result.finalUrl}` : error,
    };
  }
  return {
    ok: true,
    status: result.status,
    html: result.html,
    bytes: Buffer.byteLength(result.html, 'utf8'),
    finalUrl: result.finalUrl,
  };
}

/**
 * Generate one draft via the existing shared AI provider abstraction.
 * NEVER instantiates its own OpenAI/Anthropic/Gemini client — all routing
 * (workspace AI config → global default → provider-specific call) lives in
 * server/services/ai/index.ts. The worker only crafts the prompt.
 */
type GenerateDraftResult =
  | {
      ok: true;
      draft: {
        title: string; slug: string; excerpt: string; content_md: string;
        confidence: number; model: string; provider: string;
        locale?: 'en' | 'fa' | 'tr';
      };
    }
  | {
      ok: false;
      reason: 'ai_call_failed' | 'empty_response' | 'parse_failed' | 'invalid_schema';
      /** The AI wallet is exhausted (ENFORCED): no further page can be generated. */
      allowanceExhausted?: boolean;
      errorMessage?: string;
      errorName?: string;
      stackPreview?: string;
      rawPreview?: string;
      parsedKeys?: string[];
    };

/**
 * Explicit narrowing helpers.
 *
 * `tsconfig.server.json` runs with `strictNullChecks: false`, where TypeScript
 * cannot discriminate a `ok: true | false` union through `if (!result.ok)`.
 * These guards assert exactly the same runtime condition the code already
 * relied on (`ok === false`) — no behavior, ordering or logging changes.
 */
type GenerateDraftFailure = Extract<GenerateDraftResult, { ok: false }>;

function isDraftFailure(result: GenerateDraftResult): result is GenerateDraftFailure {
  return result.ok === false;
}

/** What the panel is told about a page that gave no draft. */
function draftFailureCode(result: GenerateDraftFailure): AiKbPublicErrorCode {
  if (result.allowanceExhausted) return 'credits_exhausted';
  return result.reason === 'ai_call_failed' ? 'provider_unavailable' : 'generation_failed';
}

/** `value` is whatever JSON.parse produced; fields are read defensively. */
type ParsedDraftJson = { ok: true; value: Record<string, unknown> } | { ok: false; error: string };

function isParsedDraftJsonFailure(
  parsed: ParsedDraftJson,
): parsed is Extract<ParsedDraftJson, { ok: false }> {
  return parsed.ok === false;
}

function safePreview(s: string, max = 500): string {
  return (s || '').slice(0, max).replace(/\s+/g, ' ').trim();
}


function tryParseDraftJson(raw: string): ParsedDraftJson {
  let s = (raw || '').trim();
  // Strip ``` or ```json fences.
  s = s.replace(/^```(?:json)?\s*/i, '').replace(/```$/i, '').trim();

  const candidates = [s];
  const firstObject = extractFirstCompleteJsonObject(s);
  if (firstObject && firstObject !== s) candidates.push(firstObject);

  const start = s.indexOf('{');
  if (start >= 0) {
    const repaired = repairTruncatedJson(s.slice(start));
    if (repaired) candidates.push(repaired);
  }

  let lastError = 'parse_failed';
  for (const candidate of candidates) {
    try {
      return { ok: true, value: JSON.parse(candidate) };
    } catch (e: unknown) {
      lastError = (e as { message?: string } | null | undefined)?.message || lastError;
    }
  }
  return { ok: false, error: lastError };
}

function extractFirstCompleteJsonObject(s: string): string | null {
  const start = s.indexOf('{');
  if (start < 0) return null;
  let inStr = false;
  let escape = false;
  let depth = 0;
  for (let i = start; i < s.length; i++) {
    const ch = s[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\') { escape = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === '{') depth++;
    if (ch === '}') {
      depth--;
      if (depth === 0) return s.slice(start, i + 1);
    }
  }
  return null;
}

/**
 * Best-effort repair for JSON truncated mid-string (common when the model
 * hits max_tokens). Closes the dangling string and any unclosed braces.
 */
function repairTruncatedJson(s: string): string | null {
  let inStr = false;
  let escape = false;
  let braces = 0;
  let brackets = 0;
  let lastSafe = -1;
  for (let i = 0; i < s.length; i++) {
    const ch = s[i];
    if (escape) { escape = false; continue; }
    if (ch === '\\') { escape = true; continue; }
    if (ch === '"') { inStr = !inStr; continue; }
    if (inStr) continue;
    if (ch === '{') braces++;
    else if (ch === '}') { braces--; if (braces >= 0 && brackets === 0) lastSafe = i; }
    else if (ch === '[') brackets++;
    else if (ch === ']') brackets--;
  }
  let out = s;
  if (inStr) out += '"';
  // Drop trailing comma before closing.
  out = out.replace(/,\s*$/, '');
  while (brackets-- > 0) out += ']';
  while (braces-- > 0) out += '}';
  return out;
}

async function generateArticle(
  serverConfig: ServerConfig,
  workspaceId: string,
  locale: string,
  pageText: string,
  pageUrl: string,
  pageTitle: string,
): Promise<GenerateDraftResult> {
  // The model MUST detect the source page's natural language and write the
  // article in that same language. The `locale` argument is only a fallback
  // hint when detection is ambiguous. Supported codes: en, fa, tr.
  const sys = `You are a senior multilingual help-center writer producing widget-ready articles.

LANGUAGE: FIRST detect the natural language of the SOURCE page (one of: en, fa, tr) and write title, excerpt and content in THAT SAME language. Never translate. Hint (use only if detection is impossible): ${locale}.

OUTPUT: Return STRICT JSON ONLY, no prose, no code fences. Exact shape:
{"title":"","slug":"","excerpt":"","content_html":"","confidence":0.0,"locale":"en|fa|tr"}

CONTENT FORMAT — content_html MUST be clean, semantic HTML suitable for direct injection into a help widget:
- Use ONLY these tags: <h2>, <h3>, <p>, <ul>, <ol>, <li>, <strong>, <em>, <a href="...">, <code>, <pre>, <blockquote>, <br>.
- DO NOT use markdown syntax. Never output #, ##, ###, **, __, \`\`\`, ---, > , - , * as list/heading/bold markers.
- DO NOT include <html>, <head>, <body>, <h1>, <style>, <script>, <img>, inline CSS, classes, ids, or data-* attributes.
- Start with one short intro <p>. Then organize into 2–5 <h2> sections. Use <h3> only if needed inside a section.
- Prefer concise paragraphs (2–4 sentences) and well-formed <ul>/<ol> lists for steps.
- Close every tag. No empty tags. No trailing whitespace inside tags.
- excerpt: 1–2 plain-text sentences, NO HTML, NO markdown.
- title: plain text, no quotes, no markdown.
- slug: lowercase ASCII a-z 0-9 and hyphens only.
- Keep tone helpful and factual. No marketing fluff. No "as an AI" disclaimers.

If the source is thin, still produce a useful article from what is there — never invent product facts that contradict the source.`;
  const user = `Source URL: ${pageUrl}\nPage title: ${pageTitle}\n---\n${pageText.slice(0, 6000)}`;
  let res: Awaited<ReturnType<typeof executeAICompletion>>;
  try {
    res = await executeAICompletion(serverConfig, {
      workspaceId,
      systemPrompt: sys,
      prompt: user,
      maxTokens: 4096,
      temperature: 0.2,
      jsonMode: true,
      // Nobody waits on a KB article: the longer failover budget applies.
      latencyClass: 'background',
    });
  } catch (caught: unknown) {
    const err = caught as { message?: string; name?: string; stack?: string } | null | undefined;
    return {
      ok: false,
      reason: 'ai_call_failed',
      allowanceExhausted: isAllowanceExhausted(caught),
      errorMessage: err?.message || String(err),
      errorName: err?.name,
      stackPreview: safePreview(err?.stack || '', 500),
    };
  }

  const text = (res.text || '').trim();
  if (!text) {
    return { ok: false, reason: 'empty_response' };
  }

  const parsed = tryParseDraftJson(text);
  if (isParsedDraftJsonFailure(parsed)) {
    return {
      ok: false,
      reason: 'parse_failed',
      errorMessage: parsed.error,
      rawPreview: safePreview(text, 500),
    };
  }

  const v = parsed.value || {};
  // Accept either content_html (preferred) or legacy content_md.
  const rawContent = String(v.content_html || v.content_md || '');
  if (!v.title || !rawContent) {
    return {
      ok: false,
      reason: 'invalid_schema',
      parsedKeys: Object.keys(v),
      rawPreview: safePreview(text, 500),
    };
  }

  const detectedRaw = String(v.locale || '').toLowerCase().split('-')[0];
  const detectedLocale = (['en', 'fa', 'tr'].includes(detectedRaw) ? detectedRaw : '') as 'en' | 'fa' | 'tr' | '';
  return {
    ok: true,
    draft: {
      title: cutText(String(v.title), 200),
      slug: String(v.slug || '').slice(0, 80),
      excerpt: cutText(String(v.excerpt || ''), 300),
      content_md: normalizeArticleHtml(rawContent),
      confidence: draftConfidence(v.confidence),
      model: res.model,
      provider: res.provider,
      locale: detectedLocale || undefined,
    },
  };
}

interface EarlierDraft { id: string; status: string; kb_article_id: string | null }

/**
 * The newest draft an earlier scan of this workspace made of the page, if any.
 *
 * The page's address alone decides. The article is written in the page's own
 * language, so the language a scan was started in says nothing about it. A
 * rejected draft counts too (the team said no to it); one whose article was
 * deleted since does not, nothing is left of it.
 */
async function findEarlierDraft(
  sb: SupabaseClient,
  workspaceId: string,
  pageUrl: string,
): Promise<{ draft: EarlierDraft | null; error?: string }> {
  try {
    const { data, error } = await sb
      .from('ai_kb_generated_articles')
      .select('id, status, kb_article_id')
      .eq('workspace_id', workspaceId)
      // source_urls is jsonb, so the value goes as JSON text: the client turns
      // an array argument into a PostgreSQL array literal, which jsonb refuses.
      .contains('source_urls', JSON.stringify([pageUrl]))
      .or('kb_article_id.not.is.null,status.in.(pending,rejected)')
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (error) return { draft: null, error: error.message || error.code || 'read_failed' };
    return { draft: (data as EarlierDraft | null) ?? null };
  } catch (e) {
    return { draft: null, error: (e as Error)?.message || 'read_failed' };
  }
}

/** The model's confidence as a share of one (the column is numeric(4,3)); some models answer in percent. */
function draftConfidence(value: unknown): number {
  const n = Number(value) || 0.7;
  return Math.min(1, Math.max(0, n > 1 ? n / 100 : n));
}

/** A claimed ai_kb_jobs row, plus admin-override columns some deployments carry. */
type ProcessableJob = AiKbJobRow & {
  admin_override?: boolean;
  created_by_global_admin?: string | null;
};

export async function processJob(sb: SupabaseClient, env: WorkerEnv, job: ProcessableJob): Promise<void> {
  const serverConfig: ServerConfig = {
    port: 0,
    supabaseUrl: env.supabaseUrl,
    supabaseAnonKey: env.supabaseUrl, // unused by AI service
    supabaseServiceRoleKey: env.supabaseServiceRoleKey,
    corsOrigins: ['*'],
    rateLimitWindowMs: 60000,
    rateLimitMax: 100,
    selfHostBillingUnlimited: selfHostBillingUnlimited(),
    // Provider isolation: Core/worker never calls a provider directly, it
    // calls the AI Runtime. Without these the worker's AI calls fail with
    // `runtime_not_configured`.
    aiRuntimeBaseUrl: env.aiRuntimeBaseUrl,
    aiRuntimeInternalSecret: env.aiRuntimeInternalSecret,
    // Logging switches. These workers build their ServerConfig by hand
    // instead of calling loadConfig(), so without these three lines the
    // request-path logging flags would silently NOT reach the writers this
    // container runs. envFlagEnabled() is the same parsing rule loadConfig()
    // uses: only the literal `off` disables, so omitting the env var here
    // leaves every write exactly as it is today.
    productAnalyticsLoggingEnabled: envFlagEnabled('PRODUCT_ANALYTICS_LOGGING'),
    deliveryDiagnosticsLoggingEnabled: envFlagEnabled('DELIVERY_DIAGNOSTICS_LOGGING'),
    complianceAuditLoggingEnabled: envFlagEnabled('COMPLIANCE_AUDIT_LOGGING'),
    // The platform's AI keys are stored encrypted (migration 307,
    // server/services/ai/providerStore.ts). With the same, unchanged
    // PLUGIN_SECRETS_MASTER_KEY as the backend this worker reads the routing
    // chain too; without it the keys read as unreadable and it keeps the
    // legacy default_ai_provider, whose model the routing save mirrors
    // (docs/operations/AI_MODELS.md, owner decision 7).
    pluginSecretsMasterKey: process.env.PLUGIN_SECRETS_MASTER_KEY || undefined,
  };
  const jobQueue = new DbJobQueueProvider(sb);
  const snap: Partial<PlanSnapshot> = job.plan_snapshot || {};
  const root = String(job.source_domain).toLowerCase();
  const seedUrl = `https://${root}/`;

  // Local counters (authoritative — DB row may be stale by the time we log).
  let pagesFetched = 0;
  let pagesBlocked = 0;
  let articlesGenerated = 0;
  let generationFailed = 0;
  let duplicatesSkipped = 0;
  let creditsUsed = 0;
  let lastGenerationError: string | null = null;
  let lastGenerationReason: string | null = null;
  let lastGenerationCode: AiKbPublicErrorCode | null = null;

  await jobQueue.updateJob(job.id, { status: 'crawling', progress: 5 });
  await jobQueue.recordEvent(job.id, job.workspace_id, 'info', 'Crawl started', { domain: root });
  workerLog('crawl started', { jobId: job.id, domain: root });

  // BFS crawl
  const crawlQueue: Array<{ url: string; depth: number }> = [{ url: seedUrl, depth: 0 }];
  const fetched: Array<{ url: string; title: string; text: string }> = [];
  // An unlimited plan (-1) reads up to the scan's own ceilings.
  const maxPages = snap.maxPages < 0 ? CRAWL_MAX_PAGES : Math.max(1, snap.maxPages || 3);
  const maxDepth = snap.maxDepth < 0 ? CRAWL_MAX_DEPTH : Math.max(0, snap.maxDepth || 1);
  /** Every page queued so far (pageKey), each once: never more than maxTries, so the scan ends. */
  const known = new Set<string>([pageKey(seedUrl)]);
  const maxTries = Math.max(CRAWL_MIN_TRIES, maxPages * CRAWL_TRIES_PER_PAGE);
  /** The pages that were read, by the address asked for and by the one it redirected to. */
  const read = new Set<string>();
  const crawlUntil = Date.now() + CRAWL_BUDGET_MS;
  let tried = 0;

  while (crawlQueue.length && fetched.length < maxPages && Date.now() < crawlUntil) {
    const { url, depth } = crawlQueue.shift()!;
    if (read.has(pageKey(url))) continue; // a redirect led here already
    const urlHash = hash(url);
    tried += 1;

    try {
      await sb.from('ai_kb_job_pages').insert({
        job_id: job.id, workspace_id: job.workspace_id, url, url_hash: urlHash, depth, status: 'pending',
      });
    } catch { /* swallow — worker may retry on next page */ }

    const r = await fetchPage(url, root);
    if (!r.ok || !r.html) {
      await sb.from('ai_kb_job_pages')
        .update({
          status: 'failed',
          http_status: r.status,
          error_message: r.detail ? `${r.reason}: ${r.detail}`.slice(0, 500) : r.reason,
        })
        .eq('job_id', job.id).eq('url_hash', urlHash);
      pagesBlocked += 1;
      await sb.from('ai_kb_jobs').update({ pages_failed: pagesBlocked }).eq('id', job.id);
      workerLog('page blocked', { jobId: job.id, url, reason: r.reason, detail: r.detail, status: r.status });
      await jobQueue.recordEvent(job.id, job.workspace_id, 'warn', 'Page blocked', {
        url, reason: r.reason, detail: r.detail, status: r.status,
      });
      continue;
    }
    const address = addressRead(url, r.finalUrl);
    if (read.has(pageKey(address))) {
      // Another address of a page this scan has: one draft is enough.
      await sb.from('ai_kb_job_pages').update({ status: 'fetched', http_status: r.status })
        .eq('job_id', job.id).eq('url_hash', urlHash);
      continue;
    }
    read.add(pageKey(url)).add(pageKey(address));
    const { text, title, links } = stripHtml(r.html);
    fetched.push({ url, title, text });
    pagesFetched += 1;
    workerLog('page fetched', { jobId: job.id, url, status: r.status, textLength: text.length });
    await sb.from('ai_kb_job_pages').update({
      status: 'extracted', http_status: r.status, bytes: r.bytes, text_length: text.length,
      content_hash: hash(text), title, fetched_at: new Date().toISOString(),
    }).eq('job_id', job.id).eq('url_hash', urlHash);

    if (depth < maxDepth) {
      const base = linkBase(splitPage(r.html).markup, address);
      for (const href of links) {
        if (known.size >= maxTries) break;
        try {
          const next = new URL(href, base).toString().split('#')[0];
          const np = new URL(next);
          if (!sameOrSubdomain(np.hostname, root) || !/^https?:$/.test(np.protocol)) continue;
          if (FILE_PATH.test(np.pathname) || known.has(pageKey(next))) continue;
          known.add(pageKey(next));
          crawlQueue.push({ url: next, depth: depth + 1 });
        } catch { /* skip */ }
      }
    }

    await jobQueue.updateJob(job.id, {
      pages_discovered: tried,
      pages_crawled: fetched.length,
      progress: Math.min(50, 5 + Math.floor((fetched.length / maxPages) * 45)),
    });
  }

  if (Date.now() >= crawlUntil) {
    await jobQueue.recordEvent(job.id, job.workspace_id, 'warn', 'Crawl stopped at its time limit', {
      tried, pagesCrawled: pagesFetched,
    });
    workerLog('crawl stopped at its time limit', { jobId: job.id, tried, pagesCrawled: pagesFetched });
  }

  // ── Crawl-only test job: maxArticles explicitly 0 → no generation. ──
  // Preserve explicit zero (Math.max(1, 0||3) was wrong).
  // An unlimited plan (-1) drafts every page that was read.
  const maxArticles = typeof snap.maxArticles !== 'number' ? 3 : snap.maxArticles < 0 ? Infinity : snap.maxArticles;

  if (maxArticles === 0) {
    await jobQueue.updateJob(job.id, {
      status: 'completed',
      progress: 100,
      pages_crawled: pagesFetched,
      pages_failed: pagesBlocked,
      articles_generated: 0,
      credits_used: 0,
      completed_at: new Date().toISOString(),
    });
    await jobQueue.recordEvent(job.id, job.workspace_id, 'info',
      'Crawl-only test completed', { reason: 'crawl_only_test', pagesCrawled: pagesFetched });
    await sb.from('ai_kb_usage').insert({
      workspace_id: job.workspace_id, job_id: job.id,
      event_type: 'job_completed', credits: 0,
      metadata: { completion_reason: 'crawl_only_test', pages_crawled: pagesFetched },
    });
    workerLog('crawl-only test completed', { jobId: job.id, pagesCrawled: pagesFetched });
    return;
  }

  // ── AI provider preflight ── (fail fast with a clear reason)
  const aiCfg = await resolveAIConfig(serverConfig, job.workspace_id).catch(() => null);
  if (!aiCfg) {
    const msg = 'AI provider is not configured';
    await jobQueue.recordEvent(job.id, job.workspace_id, 'error', msg, {});
    await jobQueue.failJob(job.id, aiKbFailure('provider_unavailable', msg));
    await sb.from('ai_kb_usage').insert({
      workspace_id: job.workspace_id, job_id: job.id,
      event_type: 'job_failed', credits: 0,
      metadata: {
        reason: 'provider_missing',
        pages_crawled: pagesFetched,
      },
    });
    workerLog('generation failed - ai provider missing', {
      jobId: job.id, workspaceId: job.workspace_id,
    });
    return;
  }

  // Generate
  await jobQueue.updateJob(job.id, { status: 'generating', progress: 55 });
  workerLog('generation started', { jobId: job.id, candidatePages: fetched.length });

  let creditExhausted = false;
  const adminOverride = job.admin_override === true || job.plan_snapshot?.admin_override === true;
  if (adminOverride) {
    await jobQueue.recordEvent(job.id, job.workspace_id, 'info',
      'Global admin credit bypass active', { reason: 'admin_override' });
    await logGateBypass(serverConfig, {
      userId: job.created_by_global_admin || job.requested_by,
      workspaceId: job.workspace_id,
      moduleKey: 'ai_credits',
      route: 'worker/intelligence/processJob',
      reason: 'ai_kb_admin_override',
    });
  }

  for (const page of fetched) {
    if (articlesGenerated >= maxArticles) break;

    // A page an earlier scan already made a draft of is not generated, and
    // not charged, again (findEarlierDraft).
    const earlier = await findEarlierDraft(sb, job.workspace_id, page.url);
    if (earlier.error) {
      // Not knowing is not "new": generating here could charge for a page
      // that already has its draft.
      generationFailed += 1;
      lastGenerationReason = 'duplicate_check_failed';
      lastGenerationCode = 'job_failed';
      lastGenerationError = 'Could not check for an earlier draft of the page';
      workerLog('duplicate check failed, page skipped', { jobId: job.id, pageUrl: page.url, error: earlier.error });
      await jobQueue.recordEvent(job.id, job.workspace_id, 'warn',
        'Duplicate check failed; page skipped', { url: page.url, error: earlier.error });
      continue;
    }
    if (earlier.draft) {
      duplicatesSkipped += 1;
      workerLog('draft skipped — duplicate source url', {
        jobId: job.id, pageUrl: page.url, existingId: earlier.draft.id, status: earlier.draft.status,
      });
      await sb.from('ai_kb_job_pages').update({ status: 'skipped' })
        .eq('job_id', job.id).eq('url_hash', hash(page.url));
      if (earlier.draft.status === 'pending') {
        // Nobody has reviewed it yet, and the panel lists the drafts of the
        // latest scan only: it moves to this one instead of dropping out of sight.
        await sb.from('ai_kb_generated_articles').update({ job_id: job.id })
          .eq('id', earlier.draft.id).eq('workspace_id', job.workspace_id).eq('status', 'pending');
      }
      await jobQueue.recordEvent(job.id, job.workspace_id, 'info',
        'Skipped duplicate page', {
          url: page.url,
          existing_generated_id: earlier.draft.id,
          existing_status: earlier.draft.status,
          existing_kb_article_id: earlier.draft.kb_article_id,
        });
      continue;
    }

    workerLog('draft generation attempt', {
      jobId: job.id,
      pageUrl: page.url,
      textLength: page.text.length,
      locale: job.locale || 'en',
    });

    const result = await generateArticle(
      serverConfig,
      job.workspace_id,
      job.locale || 'en',
      page.text,
      page.url,
      page.title,
    );

    if (isDraftFailure(result)) {
      generationFailed += 1;
      lastGenerationReason = result.reason;
      lastGenerationCode = draftFailureCode(result);
      lastGenerationError = result.errorMessage || result.reason;

      if (result.allowanceExhausted) {
        // The AI wallet ran out: every further page would be refused too.
        creditExhausted = true;
        lastGenerationReason = 'credits_exhausted';
        await jobQueue.recordEvent(job.id, job.workspace_id, 'warn',
          'AI credit exhausted; generation stopped', { url: page.url });
        workerLog('credits exhausted', { jobId: job.id });
        break;
      }
      if (result.reason === 'ai_call_failed') {
        workerLog('draft generation failed', {
          jobId: job.id, pageUrl: page.url,
          errorMessage: result.errorMessage,
          errorName: result.errorName,
          stackPreview: result.stackPreview,
        });
        await jobQueue.recordEvent(job.id, job.workspace_id, 'error',
          'AI call failed', {
            url: page.url,
            error: result.errorMessage,
            errorName: result.errorName,
          });
      } else if (result.reason === 'empty_response') {
        workerLog('draft empty response', { jobId: job.id, pageUrl: page.url });
        await jobQueue.recordEvent(job.id, job.workspace_id, 'warn',
          'AI returned empty response', { url: page.url });
      } else if (result.reason === 'parse_failed') {
        workerLog('draft parse failed', {
          jobId: job.id, pageUrl: page.url,
          rawPreview: result.rawPreview,
          errorMessage: result.errorMessage,
        });
        await jobQueue.recordEvent(job.id, job.workspace_id, 'warn',
          'AI response was not valid JSON', {
            url: page.url,
            error: result.errorMessage,
            rawPreview: result.rawPreview,
          });
      } else if (result.reason === 'invalid_schema') {
        workerLog('draft invalid', {
          jobId: job.id, pageUrl: page.url,
          parsedKeys: result.parsedKeys,
        });
        await jobQueue.recordEvent(job.id, job.workspace_id, 'warn',
          'AI JSON missing title/content_md', {
            url: page.url,
            parsedKeys: result.parsedKeys,
            rawPreview: result.rawPreview,
          });
      }
      continue;
    }

    const draft = result.draft;

    // No second charge here. The draft was already paid for by the AI
    // wallet when it was generated (and refused before the call when the
    // wallet is exhausted). The legacy deduct_ai_credits counter this used to
    // call reads an entitlement key ('ai_credits') no plan has had since
    // migration 047, so it refused every draft after the wallet had paid
    // for it, and the customer got nothing.

    const { data: ins, error: insertError } = await sb.from('ai_kb_generated_articles').insert({
      workspace_id: job.workspace_id,
      job_id: job.id,
      title: draft.title,
      slug: draft.slug || (draft.title.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80)),
      excerpt: draft.excerpt,
      content_md: draft.content_md,
      locale: draft.locale || job.locale || 'en',
      confidence: draft.confidence,
      source_urls: [page.url],
      model: draft.model,
      credits_used: adminOverride ? 0 : 1,
    }).select('id').single();

    if (insertError) {
      // Not an article of this job: the client reports a refused write, it does not throw.
      generationFailed += 1;
      lastGenerationReason = 'draft_not_saved';
      lastGenerationCode = 'generation_failed';
      lastGenerationError = 'The draft could not be saved';
      workerLog('draft not saved', { jobId: job.id, pageUrl: page.url, code: insertError.code, error: insertError.message });
      await jobQueue.recordEvent(job.id, job.workspace_id, 'error', lastGenerationError, { url: page.url, code: insertError.code });
      // Values this draft carries (class 22, 23) say nothing about the next
      // one. Anything else would refuse the next draft too, after it was paid for.
      if (/^2[23]/.test(insertError.code || '')) continue;
      break;
    }

    articlesGenerated += 1;
    creditsUsed += adminOverride ? 0 : 1;
    workerLog('draft generated', {
      jobId: job.id,
      generatedArticleId: ins?.id,
      title: draft.title,
      creditsUsed,
    });
    await jobQueue.recordEvent(job.id, job.workspace_id, 'info', 'Draft generated', {
      url: page.url, generatedArticleId: ins?.id, title: draft.title,
    });
    await jobQueue.updateJob(job.id, {
      articles_generated: articlesGenerated,
      credits_used: creditsUsed,
      progress: Math.min(95, 55 + Math.floor((articlesGenerated / Math.min(maxArticles, fetched.length)) * 40)),
    });
    await sb.from('ai_kb_usage').insert({
      workspace_id: job.workspace_id, job_id: job.id, generated_article_id: ins?.id || null,
      event_type: 'article_generated', credits: adminOverride ? 0 : 1, metadata: {
        url: page.url,
        model: draft.model,
        provider: draft.provider,
        admin_override: adminOverride || undefined,
      },
    });
  }

  // ── Final status decision ──
  let finalStatus: 'completed' | 'partial' | 'failed';
  let finalError: string | null = null;
  let completionReason: string;

  // Pages an earlier scan covered owed this one nothing.
  const newPages = pagesFetched - duplicatesSkipped;
  if (articlesGenerated === 0 && duplicatesSkipped > 0 && newPages === 0) {
    finalStatus = 'completed';
    completionReason = 'no_new_pages';
  } else if (articlesGenerated === 0) {
    // No drafts produced — never report this as a successful completion.
    finalStatus = 'failed';
    finalError = aiKbFailure(
      lastGenerationCode || (pagesFetched === 0 ? 'crawl_failed' : 'generation_failed'),
      lastGenerationError || (pagesFetched === 0 ? 'No pages were crawled successfully' : 'No AI drafts were generated'),
    );
    completionReason = lastGenerationReason || (pagesFetched === 0 ? 'no_pages_crawled' : 'no_drafts');
  } else if (creditExhausted || articlesGenerated < Math.min(maxArticles, newPages)) {
    finalStatus = 'partial';
    completionReason = creditExhausted ? 'credits_exhausted' : 'partial_generation';
    // The drafts made so far stay; the panel says why there are no more.
    if (creditExhausted) finalError = aiKbFailure('credits_exhausted', lastGenerationError || 'AI credit exhausted');
  } else {
    finalStatus = 'completed';
    completionReason = 'completed';
  }

  await jobQueue.updateJob(job.id, {
    status: finalStatus,
    progress: 100,
    pages_crawled: pagesFetched,
    pages_failed: pagesBlocked,
    articles_generated: articlesGenerated,
    credits_used: creditsUsed,
    completed_at: new Date().toISOString(),
    ...(finalError ? { error_message: finalError.slice(0, 1000) } : {}),
  });

  await sb.from('ai_kb_usage').insert({
    workspace_id: job.workspace_id, job_id: job.id,
    event_type: finalStatus === 'failed' ? 'job_failed' : 'job_completed', credits: 0,
    metadata: {
      articles_generated: articlesGenerated,
      pages_crawled: pagesFetched,
      pages_blocked: pagesBlocked,
      generation_failed: generationFailed,
      duplicates_skipped: duplicatesSkipped,
      credits_used: creditsUsed,
      status: finalStatus,
      completion_reason: completionReason,
      ...(finalError ? { error_message: finalError } : {}),
    },
  });

  workerLog('job finished', {
    jobId: job.id,
    status: finalStatus,
    pagesCrawled: pagesFetched,
    pagesBlocked,
    articlesGenerated,
    generationFailed,
    duplicatesSkipped,
    creditsUsed,
    reason: completionReason,
    ...(finalError ? { error: finalError } : {}),
  });
}
