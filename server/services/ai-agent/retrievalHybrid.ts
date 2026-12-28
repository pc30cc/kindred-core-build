/**
 * AI Agent — Hybrid retrieval (Pass 2).
 *
 * Pipeline:
 *   1. Keyword retrieval over Q&A + KB articles + ai_knowledge_chunks.
 *   2. Vector retrieval over ai_knowledge_chunks (when embeddings available).
 *   3. Merge by (source_type, source_id): the text is its best chunk's
 *      (passages.ts), an article's is read from the article as it is now.
 *   4. Final score = 0.32*keyword + 0.40*vector + 0.10*priority + 0.05*locale
 *      + the topic, address and page boosts. When the vector phase did not run
 *      the words have its weight too, so a score says as much without it.
 *
 * Always returns a result. Falls back to keyword-only when vector unavailable
 * or fails. Never throws to the caller — engine treats failures as "use the
 * legacy retriever".
 *
 * NOTE: the underlying per-source-type allow/deny policy (workspace +
 * enabled/status/used_by_ai/approved) is shared with Source Health via
 * ./sourcePolicy.ts — see that file for the single source of truth. Chunk/
 * embedding health, excluded-summary counters, and cross-workspace
 * attribution below remain owned by this file only.
 * Excluded counters here mirror Source Health reasons:
 *   disabled_qna_excluded ↔ disabled_qna
 *   draft_kb_excluded ↔ draft_kb
 *   inactive_file_excluded ↔ file_not_active
 *   inactive_web_page_excluded ↔ website_not_active
 *   unapproved_learned_qna_excluded ↔ candidate_not_approved
 *   locked_kb_excluded ↔ kb_locked
 *
 * Simple billing phase 4: an article the plan has locked (over
 * max_kb_articles) is invisible to the AI. Its chunks may still be 'active'
 * until the index catches up, so the parent re-check drops it from all three
 * phases; the KB keyword phase never reads it.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { resolveEmbeddingProvider, isUsableEmbeddingProvider } from './embeddings/index.js';
import { detectTopics, type TopicKey } from './queryExpansion.js';
import {
  deriveWebPageParentSourceId,
  isQnaSourceAllowed,
  isKbArticleSourceAllowed,
  isLearnedQnaSourceAllowed,
  isFileSourceAllowed,
  isWebsiteSourceAllowed,
} from './sourcePolicy.js';
import { diversifySources } from './sourceDiversity.js';
import { lockedKbIdsOf, resolveKbLock } from '../knowledge-base/locks.js';
import { helpArticleAddress, helpArticlePath, helpCenterOrigin } from '../knowledge-base/publicAddress.js';
import { articlePassage, keywordScore, passageScore, type PassageQuery } from './passages.js';
import {
  CHUNK_COLUMNS, matchingArticles, matchingChunks, matchingQna, nearestChunks, type ChunkRow,
} from './knowledgeSearch.js';
import { errorMessage } from '../../lib/errorMessage.js';
import { sameLanguage } from '../../../shared/translationLanguage.js';

export type HybridSourceKind = 'qna' | 'kb_article' | 'learned_qna' | 'business_profile' | 'web_page' | 'file';

export interface HybridSource {
  /** id of the chunk row when vector hit, otherwise of the source row. */
  id: string;
  kind: HybridSourceKind;
  source_type: HybridSourceKind;
  source_id: string;
  title: string;
  content?: string | null;
  excerpt?: string | null;
  locale?: string | null;
  source_url?: string | null;
  slug?: string | null;
  score: number;
  keyword_score: number;
  vector_score: number;
  final_score: number;
  topic_boost: number;
  url_boost: number;
  /** What the page the visitor is on adds to `final_score`. */
  page_share?: number;
  locale_bonus: number;
  source_priority: number;
  metadata?: Record<string, unknown>;
}

export interface HybridRetrievalInput {
  workspaceId: string;
  /** AI billing — Run that owns this retrieval's embedding usage. */
  runCtx?: import('../ai-billing/runContext.js').AiRunContext | null;
  originalMessage: string;
  retrievalQuery: string;
  expandedQuery?: string;
  /**
   * What to look for in the languages of the knowledge, one query each
   * (understand.ts), while the AI answers in more than the region's languages;
   * empty when nothing could say it. Absent: that is off, and the search is
   * the region's own. Only the words are searched with them: the meaning is
   * the visitor's own message's.
   */
  glossQueries?: readonly string[];
  responseLanguage: string;
  inputLanguage?: string;
  limit?: number;
  /** E2C — visitor's current page context for URL-aware retrieval. */
  pageContext?: {
    currentPageUrl?: string | null;
    currentPageOrigin?: string | null;
    currentPagePath?: string | null;
    currentPageTitle?: string | null;
  } | null;
}

export interface HybridRetrievalResult {
  sources: HybridSource[];
  vectorUsed: boolean;
  keywordUsed: boolean;
  hybridUsed: boolean;
  fallbackReason?: string;
  embeddingProvider: string;
  embeddingModel: string;
  retrievalResultsCount: number;
  topics: TopicKey[];
  /** E2C — debug info about the page-aware match. */
  pageContextDebug?: {
    current_page_url: string | null;
    current_page_title: string | null;
    exact_page_match: boolean;
    same_path_match: boolean;
    same_host_match: boolean;
    page_matched_source_ids: string[];
    page_url_boost_applied: boolean;
  };
  /** E5 — counts of items dropped by defense-in-depth eligibility filters. */
  excludedSummary?: {
    disabled_qna_excluded: number;
    draft_kb_excluded: number;
    /** PHASE 2 FIX — a stale chunk whose parent row exists but belongs to a
     *  different workspace (drift/defense-in-depth catch, not a normal
     *  runtime path since the initial retrieval queries are already
     *  workspace-scoped). Previously dropped silently with no counter. */
    cross_workspace_excluded: number;
    inactive_file_excluded: number;
    inactive_web_page_excluded: number;
    /** E5-Final — chunks for learned_qna whose candidate isn't approved. */
    unapproved_learned_qna_excluded: number;
    /** Simple billing phase 4 — KB articles locked by the plan (over max_kb_articles). */
    locked_kb_excluded: number;
    /**
     * @deprecated Response-shape compatibility field only. Inactive chunks
     * are filtered by status='active' at SQL query time, before ever
     * reaching this JS-level eligibility re-check, so this can never be
     * incremented here — always 0. Do not read it for observability; a
     * genuinely inactive/stale chunk that reached the candidate set would
     * instead be reflected in one of the other *_excluded counters above.
     */
    inactive_chunks_excluded: number;
    /**
     * @deprecated Response-shape compatibility field only. A pending (or
     * rejected) learning candidate is fully and correctly represented by
     * unapproved_learned_qna_excluded above — this field is never
     * independently incremented and always 0.
     */
    pending_candidates_excluded: number;
  };
  /** E5 — fully-formed debug payload, safe to persist to ai_agent_runs.metadata. */
  retrievalDebug?: Record<string, unknown>;
}

const SOURCE_PRIORITY: Record<HybridSourceKind, number> = {
  qna: 1.0,
  learned_qna: 0.95,
  kb_article: 0.85,
  web_page: 0.55,
  file: 0.5,
  business_profile: 0.45,
};

interface PageAddress { full: string; host: string; path: string; search: string }

/** Chunks read of the page the visitor is on, and of the rest of its site. */
const CURRENT_PAGE_ROWS = 50;
const SITE_ROWS = 200;

/** The weights of the words and of the meaning in the final score. */
const KEYWORD_WEIGHT = 0.32;
const VECTOR_WEIGHT = 0.40;
/** An exact match with the page the visitor is on dominates the ranking. */
const PAGE_WEIGHT = 0.55;

/** Canonicalize a URL for page-aware match: strip hash, strip sensitive
 *  query params, drop trailing slash, lowercase host, normalize www. */
function canonicalizeUrl(raw: string | null | undefined): PageAddress | null {
  if (!raw) return null;
  try {
    const u = new URL(raw);
    u.hash = '';
    for (const k of ['token','access_token','refresh_token','code','password','session','auth','key','secret','api_key','sig','signature']) {
      u.searchParams.delete(k);
    }
    let host = u.hostname.toLowerCase();
    if (host.startsWith('www.')) host = host.slice(4);
    let path = u.pathname || '/';
    if (path.length > 1 && path.endsWith('/')) path = path.slice(0, -1);
    const search = u.search || '';
    const full = `${u.protocol}//${host}${path}${search}`;
    return { full, host, path, search };
  } catch { return null; }
}

/**
 * The addresses the crawler may have stored this page under (urlRules.ts):
 * either protocol, with or without www, a closing slash and the query.
 */
function storedPageAddresses(page: PageAddress): string[] {
  const paths = page.path === '/' ? ['/'] : [page.path, `${page.path}/`];
  const out: string[] = [];
  for (const protocol of ['https:', 'http:']) {
    for (const host of [page.host, `www.${page.host}`]) {
      for (const path of paths) {
        out.push(`${protocol}//${host}${path}`);
        if (page.search) out.push(`${protocol}//${host}${path}${page.search}`);
      }
    }
  }
  return out;
}

/** How near an indexed page is to the one the visitor is on: 1 the same, 0.8 its path, 0.35 its site, 0 another site. */
function pageNearness(current: PageAddress, sourceUrl: string | null | undefined): number {
  const page = canonicalizeUrl(sourceUrl);
  if (!page || page.host !== current.host) return 0;
  if (page.full === current.full) return 1.0;
  return page.path === current.path ? 0.8 : 0.35;
}

// Multilingual topic-keyword boosts. Lowercased and Unicode-aware.
const TOPIC_KEYWORD_BOOSTS: Record<TopicKey, string[]> = {
  pricing:  ['pricing', 'price', 'plan', 'plans', 'package', 'subscription', 'tier',
             'fiyat', 'ücret', 'paket', 'tarife', 'abonelik',
             'قیمت', 'تعرفه', 'پلن', 'اشتراک', 'هزینه', 'بسته'],
  features: ['feature', 'features', 'integration', 'module', 'capability',
             'özellik', 'özellikler', 'modül', 'entegrasyon',
             'ویژگی', 'امکانات', 'قابلیت', 'ماژول'],
  support:  ['support', 'help', 'agent', 'operator',
             'destek', 'yardım', 'temsilci',
             'پشتیبانی', 'کمک', 'پشتیبان'],
  contact:  ['contact', 'sales', 'iletişim', 'iletisim', 'satış', 'تماس', 'ارتباط'],
  billing:  ['invoice', 'payment', 'billing', 'refund', 'fatura', 'ödeme', 'فاکتور', 'پرداخت'],
  demo:     ['demo', 'trial', 'sandbox', 'deneme', 'دمو'],
  account:  ['account', 'login', 'signup', 'register', 'hesap', 'giriş', 'kayıt', 'حساب', 'ورود'],
};

const TOPIC_URL_HINTS: Record<TopicKey, string[]> = {
  pricing:  ['pricing', 'price', 'plans', 'fiyat', 'paket', 'tarife'],
  features: ['features', 'feature', 'ozellik', 'özellik', 'entegrasyon'],
  support:  ['support', 'destek', 'help', 'yardim', 'yardım'],
  contact:  ['contact', 'iletisim', 'iletişim'],
  billing:  ['billing', 'invoice', 'fatura', 'odeme', 'ödeme'],
  demo:     ['demo', 'trial', 'deneme'],
  account:  ['account', 'login', 'signup', 'hesap', 'giris', 'giriş'],
};

function computeTopicBoost(topics: TopicKey[], a: { title: string; content: string; slug: string | null; source_url: string | null }): { topic: number; url: number } {
  if (!topics.length) return { topic: 0, url: 0 };
  const hayText = ((a.title || '') + ' ' + (a.content || '')).toLowerCase();
  const hayUrl = ((a.slug || '') + ' ' + (a.source_url || '')).toLowerCase();
  let topicBoost = 0;
  let urlBoost = 0;
  for (const t of topics) {
    const kw = TOPIC_KEYWORD_BOOSTS[t] || [];
    if (kw.some((w) => hayText.includes(w.toLowerCase()))) topicBoost = Math.max(topicBoost, 0.25);
    const uh = TOPIC_URL_HINTS[t] || [];
    if (uh.some((w) => hayUrl.includes(w.toLowerCase()))) urlBoost = Math.max(urlBoost, 0.2);
  }
  return { topic: topicBoost, url: urlBoost };
}

function localeBonus(sourceLocale: string | null | undefined, responseLang: string, inputLang: string | undefined, everyLanguage: boolean): number {
  if (everyLanguage) {
    if (!sourceLocale) return 0.3;
    return sameLanguage(sourceLocale, responseLang) ? 1 : sameLanguage(sourceLocale, inputLang) ? 0.7 : 0.3;
  }
  const sl = (sourceLocale || '').toLowerCase().split(/[-_]/)[0];
  const rl = (responseLang || '').toLowerCase().split(/[-_]/)[0];
  const il = (inputLang || '').toLowerCase().split(/[-_]/)[0];
  if (!sl) return 0.3;
  if (sl === rl) return 1;
  if (il && sl === il) return 0.7;
  return 0.3;
}

interface Aggregated {
  key: string;
  source_type: HybridSourceKind;
  source_id: string;
  id: string;
  title: string;
  content: string;
  excerpt: string | null;
  locale: string | null;
  source_url: string | null;
  slug: string | null;
  metadata: Record<string, unknown>;
  keywordScore: number;
  vectorScore: number;
  /**
   * How well this text answers, among the texts of its source: the source
   * keeps the best one. A Q&A's own answer is always kept (Infinity).
   */
  textRank: number;
  /** The article as it is now: its text is cut from it at the end. */
  article?: { title: string | null; content: string | null };
  /** An indexed chunk of the article was found: the part to send. */
  matchedChunk?: string;
  // Set by the scoring step (3) for every merged candidate.
  finalScore?: number;
  topicBoost?: number;
  urlBoost?: number;
  pageShare?: number;
  localeBonus?: number;
  sourcePriority?: number;
}

export async function retrieveHybridSources(
  config: ServerConfig,
  input: HybridRetrievalInput,
): Promise<HybridRetrievalResult> {
  const sb = getServiceClient(config);
  const limit = Math.min(20, Math.max(1, input.limit ?? 5));
  const queryForKeyword = (input.expandedQuery || input.retrievalQuery || input.originalMessage || '').trim();
  const queryForVector = (input.retrievalQuery || input.originalMessage || '').trim();

  const result: HybridRetrievalResult = {
    sources: [],
    vectorUsed: false,
    keywordUsed: false,
    hybridUsed: false,
    embeddingProvider: 'noop',
    embeddingModel: 'noop',
    retrievalResultsCount: 0,
    topics: [],
  };

  const { glossQueries } = input;
  const topics = detectTopics(glossQueries?.length ? glossQueries.join(' ') : `${input.originalMessage} ${input.expandedQuery || ''}`);
  result.topics = topics;

  // Never throws; nothing is locked while billing locks are off or unreadable.
  const kbLock = await resolveKbLock(config, input.workspaceId);

  const passageQuery: PassageQuery = {
    message: input.originalMessage, expanded: queryForKeyword, ...(glossQueries ? { glosses: glossQueries, pairs: true } : {}),
  };
  /** A chunk's place among the chunks of its source: its words, and its meaning when it is known. */
  const chunkRank = (content: string, vectorScore = 0) =>
    KEYWORD_WEIGHT * passageScore(passageQuery, content) + VECTOR_WEIGHT * vectorScore;

  const aggregated = new Map<string, Aggregated>();
  const upsert = (a: Aggregated) => {
    const prev = aggregated.get(a.key);
    if (!prev) {
      aggregated.set(a.key, a);
      return;
    }
    prev.keywordScore = Math.max(prev.keywordScore, a.keywordScore);
    prev.vectorScore = Math.max(prev.vectorScore, a.vectorScore);
    if (!prev.title && a.title) prev.title = a.title;
    if (a.textRank > prev.textRank && a.content) {
      // This chunk answers better: the source is told by it.
      prev.textRank = a.textRank;
      prev.id = a.id;
      prev.content = a.content;
      prev.metadata = a.metadata;
      if (prev.article) prev.matchedChunk = a.content;
      else prev.excerpt = a.excerpt;
    } else if (!prev.excerpt && a.excerpt) {
      prev.excerpt = a.excerpt;
    }
  };

  // ── E2C — page-aware injection. Always-on, separate from keyword/vector.
  // Pulls active web_page/website chunks matching the visitor's current URL
  // and stores per-key url_boost so they outrank generic vector matches when
  // the question is about "this page".
  const pageBoosts = new Map<string, number>();
  const pageMatchedIds: string[] = [];
  const pageDebug = {
    current_page_url: null as string | null,
    current_page_title: input.pageContext?.currentPageTitle || null,
    exact_page_match: false,
    same_path_match: false,
    same_host_match: false,
    page_matched_source_ids: [] as string[],
    page_url_boost_applied: false,
  };
  const canonical = canonicalizeUrl(input.pageContext?.currentPageUrl || null);
  if (canonical) {
    pageDebug.current_page_url = canonical.full;
    try {
      // The page itself by its address, wherever it stands among the
      // workspace's chunks; then the first chunks of the site around it.
      const activePages = () => sb
        .from('ai_knowledge_chunks')
        .select(CHUNK_COLUMNS)
        .eq('workspace_id', input.workspaceId)
        .eq('status', 'active')
        .in('source_type', ['web_page', 'website']);
      const [current, site] = await Promise.all([
        activePages().in('source_url', storedPageAddresses(canonical)).order('chunk_index', { ascending: true }).limit(CURRENT_PAGE_ROWS),
        activePages().order('id', { ascending: true }).limit(SITE_ROWS),
      ]);
      for (const c of [...(current.data || []), ...(site.data || [])] as ChunkRow[]) {
        const boost = pageNearness(canonical, c.source_url);
        if (boost <= 0) continue;
        if (boost === 1.0) pageDebug.exact_page_match = true;
        else if (boost === 0.8) pageDebug.same_path_match = true;
        else pageDebug.same_host_match = true;
        const key = `${c.source_type}:${c.source_id}`;
        const prevBoost = pageBoosts.get(key) || 0;
        if (boost > prevBoost) pageBoosts.set(key, boost);
        if (!pageMatchedIds.includes(c.source_id as string)) pageMatchedIds.push(c.source_id as string);
        upsert({
          key,
          source_type: c.source_type as HybridSourceKind,
          source_id: c.source_id as string,
          id: c.id as string,
          title: (c.title as string) || '',
          content: (c.content as string) || '',
          excerpt: ((c.content as string) || '').slice(0, 240),
          locale: (c.locale as string) || null,
          source_url: (c.source_url as string) || null,
          slug: null,
          metadata: (c.metadata as Record<string, unknown> | null) || {},
          // Inject a synthetic keyword score so it survives merges that have
          // no other signal — final scoring still adds url boost on top.
          keywordScore: 0,
          vectorScore: 0,
          textRank: chunkRank((c.content as string) || ''),
        });
      }
      pageDebug.page_matched_source_ids = pageMatchedIds;
      pageDebug.page_url_boost_applied = pageBoosts.size > 0;
    } catch (err) {
      console.warn('[ai-agent.retrievalHybrid] page-aware lookup failed:', errorMessage(err) || err);
    }
  }

  // ── 1) Keyword retrieval ──────────────────────────────────────────────
  try {
    // Retrieval safety contract (Pass E1):
    //   Only active workspace-scoped chunks are eligible. Draft/unpublished/
    //   disabled/rejected sources must be excluded before or during indexing,
    //   and inactive chunks must not be returned here.
    //   - Q&A: enabled = true only
    //   - KB articles: status = 'published' only
    //   - ai_knowledge_chunks: status = 'active' only, current workspace_id only
    //   - Vector phase below applies the same workspace_id + status='active' filters
    //   - No cross-workspace data, no pending/rejected learning candidates,
    //     no draft/unpublished KB, no disabled Q&A, no paused/deleted sources.

    // Each kind is searched whole, in the database (knowledgeSearch.ts).
    const [qna, arts, chunks] = await Promise.all([
      // Q&A — enabled only, workspace-scoped
      matchingQna(sb, input.workspaceId, passageQuery),
      // KB articles — published only, workspace-scoped, not locked by the plan
      matchingArticles(sb, input.workspaceId, passageQuery, kbLock),
      // Chunk-level keyword (covers business_profile, learned_qna, web_page, file)
      // Active chunks only, workspace-scoped. Inactive/deleted chunks excluded.
      matchingChunks(sb, input.workspaceId, passageQuery),
    ]);
    for (const q of qna) {
      const score = Math.max(
        keywordScore(passageQuery, q.question) * 1.4,
        keywordScore(passageQuery, q.answer) * 0.6,
      );
      if (score <= 0) continue;
      upsert({
        key: `qna:${q.id}`,
        source_type: 'qna',
        source_id: q.id as string,
        id: q.id as string,
        title: q.question as string,
        content: q.answer as string,
        excerpt: (q.answer as string)?.slice(0, 240) ?? null,
        locale: (q.locale as string) || null,
        source_url: null,
        slug: null,
        metadata: {},
        keywordScore: Math.min(1, score),
        vectorScore: 0,
        textRank: Infinity,
      });
    }

    for (const a of arts) {
      const score = Math.max(
        keywordScore(passageQuery, a.title) * 1.2,
        keywordScore(passageQuery, a.excerpt || '') * 0.8,
        // The whole article, so its words count wherever they are.
        keywordScore(passageQuery, (a.content as string) || '') * 0.6,
      );
      if (score <= 0) continue;
      upsert({
        key: `kb_article:${a.id}`,
        source_type: 'kb_article',
        source_id: a.id as string,
        id: a.id as string,
        title: (a.title as string) || '',
        content: (a.content as string) || '',
        excerpt: (a.excerpt as string) || null,
        locale: (a.locale as string) || null,
        source_url: helpArticlePath(a),
        slug: (a.slug as string) || null,
        metadata: {},
        keywordScore: Math.min(1, score),
        vectorScore: 0,
        // Any indexed chunk of it says better which part answers.
        textRank: -1,
        article: { title: (a.title as string) || null, content: (a.content as string) || null },
      });
    }

    for (const c of chunks) {
      const score = Math.max(
        keywordScore(passageQuery, c.title || '') * 1.2,
        keywordScore(passageQuery, (c.content as string) || '') * 0.7,
      );
      if (score <= 0) continue;
      upsert({
        key: `${c.source_type}:${c.source_id}`,
        source_type: c.source_type as HybridSourceKind,
        source_id: c.source_id as string,
        id: c.id as string,
        title: (c.title as string) || '',
        content: (c.content as string) || '',
        excerpt: ((c.content as string) || '').slice(0, 240),
        locale: (c.locale as string) || null,
        source_url: (c.source_url as string) || null,
        slug: null,
        metadata: (c.metadata as Record<string, unknown> | null) || {},
        keywordScore: Math.min(1, score),
        vectorScore: 0,
        textRank: chunkRank((c.content as string) || ''),
      });
    }

    result.keywordUsed = true;
  } catch (err) {
    console.warn('[ai-agent.retrievalHybrid] keyword phase failed:', errorMessage(err));
    result.fallbackReason = `keyword_failed:${errorMessage(err) || 'unknown'}`;
  }

  // ── 2) Vector retrieval ───────────────────────────────────────────────
  try {
    const embedder = await resolveEmbeddingProvider(config, input.workspaceId);
    result.embeddingProvider = embedder.name;
    result.embeddingModel = embedder.model;
    if (isUsableEmbeddingProvider(embedder) && queryForVector) {
      const vec = (await embedder.embedTexts([queryForVector], { runCtx: input.runCtx ?? null }))[0];
      if (vec && vec.length) {
        for (const row of await nearestChunks(sb, input.workspaceId, vec)) {
          const sim = Math.min(1, row.similarity);
          upsert({
            key: `${row.source_type}:${row.source_id}`,
            source_type: row.source_type as HybridSourceKind,
            source_id: row.source_id as string,
            id: row.id as string,
            title: (row.title as string) || '',
            content: (row.content as string) || '',
            excerpt: ((row.content as string) || '').slice(0, 240),
            locale: (row.locale as string) || null,
            source_url: (row.source_url as string) || null,
            slug: null,
            metadata: (row.metadata as Record<string, unknown> | null) || {},
            keywordScore: 0,
            vectorScore: sim,
            textRank: chunkRank((row.content as string) || '', sim),
          });
        }
        result.vectorUsed = true;
      }
    }
  } catch (err) {
    console.warn('[ai-agent.retrievalHybrid] vector phase failed:', errorMessage(err));
    if (!result.fallbackReason) result.fallbackReason = `vector_failed:${errorMessage(err) || 'unknown'}`;
  }

  result.hybridUsed = result.keywordUsed && result.vectorUsed;

  /** The page of each article that may answer, as it is now (an indexed one keeps the slug it was indexed with). */
  const articlePages = new Map<string, { slug?: string | null; locale?: string | null }>();

  // ── 2.5) Defense-in-depth eligibility filter (E5 / Pass 3) ───────────
  // Even if a chunk is status='active', re-verify the parent row is still
  // eligible. Protects against drift between ai_knowledge_chunks and
  // ai_data_sources / ai_agent_qna / knowledge_base_articles.
  const excludedSummary = {
    disabled_qna_excluded: 0,
    draft_kb_excluded: 0,
    cross_workspace_excluded: 0,
    inactive_file_excluded: 0,
    inactive_web_page_excluded: 0,
    unapproved_learned_qna_excluded: 0,
    locked_kb_excluded: 0,
    // @deprecated compatibility fields — see HybridRetrievalResult['excludedSummary']
    // doc comments. Never incremented; kept at 0 for response-shape stability.
    inactive_chunks_excluded: 0,
    pending_candidates_excluded: 0,
  };
  try {
    const all = Array.from(aggregated.values());
    const idsByKind: Record<string, Set<string>> = {};
    for (const a of all) {
      if (!idsByKind[a.source_type]) idsByKind[a.source_type] = new Set();
      idsByKind[a.source_type].add(a.source_id);
    }
    const eligibleQna = new Set<string>();
    const eligibleKb = new Set<string>();
    const eligibleFiles = new Set<string>();
    const eligibleWebPages = new Set<string>();
    const eligibleLearnedQna = new Set<string>();
    // PHASE 2 FIX — track rows found under a DIFFERENT workspace separately
    // from rows found under the right workspace but genuinely ineligible, so
    // the final loop below can attribute the drop to cross_workspace_excluded
    // instead of misreporting it as disabled/draft/inactive/unapproved.
    const crossWorkspaceQna = new Set<string>();
    const crossWorkspaceKb = new Set<string>();
    // Simple billing phase 4 — published articles the plan has locked.
    let lockedKb = new Set<string>();
    const crossWorkspaceLearnedQna = new Set<string>();
    // ai_data_sources ids (shared by file + web_page parent lookups) found
    // under a different workspace.
    const crossWorkspaceParents = new Set<string>();
    // Map web_page chunk source_id -> derived parent ai_data_sources.id.
    // web_page chunks use compound source_id like "${parentId}:${urlHash}" or
    // store parent_source_id in metadata. They are NOT directly rows in
    // ai_data_sources, so we cannot look them up by source_id.
    const webPageChunkParent = new Map<string, string>();
    if (idsByKind['web_page']?.size) {
      for (const a of all) {
        if (a.source_type !== 'web_page') continue;
        const meta = a.metadata || {};
        const parent = deriveWebPageParentSourceId(a.source_id, meta);
        if (parent) webPageChunkParent.set(a.source_id, parent);
      }
    }
    if (idsByKind['qna']?.size) {
      const { data } = await sb
        .from('ai_agent_qna')
        .select('id, workspace_id, enabled')
        .in('id', Array.from(idsByKind['qna']));
      for (const r of data || []) {
        if (r.workspace_id !== input.workspaceId) { crossWorkspaceQna.add(r.id as string); continue; }
        if (isQnaSourceAllowed(r, input.workspaceId)) eligibleQna.add(r.id as string);
      }
    }
    if (idsByKind['kb_article']?.size) {
      const { data } = await sb
        .from('knowledge_base_articles')
        .select('id, workspace_id, status, used_by_ai, created_at, slug, locale')
        .in('id', Array.from(idsByKind['kb_article']));
      const own = (data || []).filter((r) => r.workspace_id === input.workspaceId);
      lockedKb = lockedKbIdsOf(kbLock, own as Array<{ id: string; created_at: string | null }>);
      for (const r of data || []) {
        if (r.workspace_id !== input.workspaceId) { crossWorkspaceKb.add(r.id as string); continue; }
        if (isKbArticleSourceAllowed(r, input.workspaceId, lockedKb)) {
          eligibleKb.add(r.id as string);
          articlePages.set(r.id as string, r);
        }
      }
    }
    if (idsByKind['learned_qna']?.size) {
      const { data } = await sb
        .from('ai_agent_learning_candidates')
        .select('id, workspace_id, status')
        .in('id', Array.from(idsByKind['learned_qna']));
      for (const r of data || []) {
        if (r.workspace_id !== input.workspaceId) { crossWorkspaceLearnedQna.add(r.id as string); continue; }
        if (isLearnedQnaSourceAllowed(r, input.workspaceId)) eligibleLearnedQna.add(r.id as string);
      }
    }
    // File chunks: source_id IS ai_data_sources.id directly.
    const fileSourceIds = idsByKind['file'] ? Array.from(idsByKind['file']) : [];
    // Web page chunks: derive parent ids from compound source_id / metadata.
    const webParentIds = Array.from(new Set(Array.from(webPageChunkParent.values())));
    const lookupIds = Array.from(new Set([...fileSourceIds, ...webParentIds]));
    const activeParentBySrc = new Map<string, 'file' | 'website'>();
    if (lookupIds.length) {
      const { data } = await sb
        .from('ai_data_sources')
        .select('id, workspace_id, source_type, status')
        .in('id', lookupIds);
      for (const r of data || []) {
        if (r.workspace_id !== input.workspaceId) { crossWorkspaceParents.add(r.id as string); continue; }
        if (isFileSourceAllowed(r, input.workspaceId)) {
          eligibleFiles.add(r.id as string);
          activeParentBySrc.set(r.id as string, 'file');
        } else if (isWebsiteSourceAllowed(r, input.workspaceId)) {
          activeParentBySrc.set(r.id as string, 'website');
        }
      }
      // A web_page chunk is eligible iff its derived parent website may answer
      // (active, syncing or failed; never paused or deleted: sourcePolicy.ts).
      for (const [chunkSrcId, parent] of webPageChunkParent.entries()) {
        if (activeParentBySrc.get(parent) === 'website') eligibleWebPages.add(chunkSrcId);
      }
    }
    for (const [key, a] of Array.from(aggregated.entries())) {
      let drop = false;
      if (a.source_type === 'qna') {
        if (crossWorkspaceQna.has(a.source_id)) {
          excludedSummary.cross_workspace_excluded += 1; drop = true;
        } else if (!eligibleQna.has(a.source_id)) {
          excludedSummary.disabled_qna_excluded += 1; drop = true;
        }
      } else if (a.source_type === 'kb_article') {
        if (crossWorkspaceKb.has(a.source_id)) {
          excludedSummary.cross_workspace_excluded += 1; drop = true;
        } else if (lockedKb.has(a.source_id)) {
          excludedSummary.locked_kb_excluded += 1; drop = true;
        } else if (!eligibleKb.has(a.source_id)) {
          excludedSummary.draft_kb_excluded += 1; drop = true;
        }
      } else if (a.source_type === 'file') {
        if (crossWorkspaceParents.has(a.source_id)) {
          excludedSummary.cross_workspace_excluded += 1; drop = true;
        } else if (!eligibleFiles.has(a.source_id)) {
          excludedSummary.inactive_file_excluded += 1; drop = true;
        }
      } else if (a.source_type === 'web_page') {
        const parent = webPageChunkParent.get(a.source_id);
        if (parent && crossWorkspaceParents.has(parent)) {
          excludedSummary.cross_workspace_excluded += 1; drop = true;
        } else if (!eligibleWebPages.has(a.source_id)) {
          excludedSummary.inactive_web_page_excluded += 1; drop = true;
        }
      } else if (a.source_type === 'learned_qna') {
        if (crossWorkspaceLearnedQna.has(a.source_id)) {
          excludedSummary.cross_workspace_excluded += 1; drop = true;
        } else if (!eligibleLearnedQna.has(a.source_id)) {
          excludedSummary.unapproved_learned_qna_excluded += 1; drop = true;
        }
      }
      if (drop) aggregated.delete(key);
    }
  } catch (err) {
    console.warn('[ai-agent.retrievalHybrid] eligibility filter failed:', errorMessage(err));
  }
  result.excludedSummary = excludedSummary;

  // ── 3) Score & rank ───────────────────────────────────────────────────
  const merged = Array.from(aggregated.values());
  // Without the vector phase the best score would be 0.60, below what
  // answerStrategy.ts asks of an exact Q&A: the words stand in for it.
  const keywordWeight = result.vectorUsed ? KEYWORD_WEIGHT : KEYWORD_WEIGHT + VECTOR_WEIGHT;
  for (const m of merged) {
    const prio = SOURCE_PRIORITY[m.source_type] ?? 0.5;
    const lb = localeBonus(m.locale, input.responseLanguage, input.inputLanguage, !!glossQueries);
    const boosts = computeTopicBoost(topics, {
      title: m.title || '',
      content: m.content || '',
      slug: m.slug,
      source_url: m.source_url,
    });
    // A page of the visitor's site found by its words or its meaning has the
    // same nearness as one read above.
    if (canonical && m.source_type === 'web_page' && !pageBoosts.has(m.key)) {
      const nearness = pageNearness(canonical, m.source_url);
      if (nearness > 0) pageBoosts.set(m.key, nearness);
    }
    const pageBoost = pageBoosts.get(m.key) || 0;
    const final =
      (m.keywordScore * keywordWeight)
      + (m.vectorScore * VECTOR_WEIGHT)
      + (prio * 0.10)
      + (lb * 0.05)
      + (boosts.topic * 0.08)
      + (boosts.url * 0.05)
      // E2C — page-aware URL boost.
      + (pageBoost * PAGE_WEIGHT);
    m.finalScore = final;
    m.pageShare = pageBoost * PAGE_WEIGHT;
    m.topicBoost = boosts.topic;
    m.urlBoost = Math.max(boosts.url, pageBoost);
    m.localeBonus = lb;
    m.sourcePriority = prio;
  }
  merged.sort((a, b) => b.finalScore - a.finalScore);

  // ── 3.5) Phase 2.4 — dedupe + bounded per-source diversity ────────────
  const diversified = diversifySources(
    merged,
    (m) => ({
      key: `${m.source_type}:${m.source_id}:${m.id}`,
      parentKey: `${m.source_type}:${
        (m.source_type === 'web_page'
          ? deriveWebPageParentSourceId(m.source_id, m.metadata || {})
          : null) || m.source_id
      }`,
      score: m.finalScore || 0,
      text: `${m.title || ''} ${(m.content || m.excerpt || '').slice(0, 600)}`,
    }),
    { limit },
  );
  const diversityDebug = diversified.debug;

  // An article is linked by the address its page has now, or not at all.
  const helpOrigin = diversified.selected.some((m) => m.source_type === 'kb_article')
    ? await helpCenterOrigin(config, input.workspaceId)
    : null;
  const top = diversified.selected.map((m) => {
    if (m.article) m.content = articlePassage(m.article, passageQuery, m.matchedChunk) || m.content;
    const isFile = m.source_type === 'file';
    return {
      id: m.id,
      kind: m.source_type as HybridSourceKind,
      source_type: m.source_type,
      source_id: m.source_id,
      title: m.title,
      content: m.content,
      excerpt: m.excerpt,
      locale: m.locale,
      // Files MUST NEVER expose any URL (storage_path/storage_url/signed_url).
      source_url: isFile ? null
        : m.source_type === 'kb_article' ? helpArticleAddress(helpOrigin, articlePages.get(m.source_id) ?? m)
        : (m.source_url || null),
      slug: m.slug,
      score: Number(m.finalScore.toFixed(4)),
      keyword_score: Number(m.keywordScore.toFixed(4)),
      vector_score: Number(m.vectorScore.toFixed(4)),
      final_score: Number(m.finalScore.toFixed(4)),
      topic_boost: Number((m.topicBoost || 0).toFixed(4)),
      url_boost: Number((m.urlBoost || 0).toFixed(4)),
      page_share: Number((m.pageShare || 0).toFixed(4)),
      locale_bonus: Number((m.localeBonus || 0).toFixed(4)),
      source_priority: Number((m.sourcePriority || 0).toFixed(4)),
      metadata: sanitizeChunkMetadata(m.metadata),
    };
  });

  result.sources = top as HybridSource[];
  result.retrievalResultsCount = top.length;
  result.pageContextDebug = pageDebug;
  // ── 4) Standardized retrieval_debug payload (E5 Phase 2) ──────────────
  // Safe to persist into ai_agent_runs.metadata. Never includes storage_path,
  // signed_url, credentials, or full chunk content (preview capped at 300 chars).
  result.retrievalDebug = {
    query: {
      original_message: input.originalMessage,
      retrieval_query: input.retrievalQuery,
      expanded_query: input.expandedQuery || null,
      input_language: input.inputLanguage || null,
      response_language: input.responseLanguage,
    },
    execution: {
      hybrid_used: result.hybridUsed,
      vector_used: result.vectorUsed,
      keyword_used: result.keywordUsed,
      embedding_provider: result.embeddingProvider,
      embedding_model: result.embeddingModel,
      fallback_reason: result.fallbackReason || null,
      retrieval_results_count: result.retrievalResultsCount,
    },
    diversity: diversityDebug,
    page_context: {
      current_page_url: pageDebug.current_page_url,
      current_page_path: input.pageContext?.currentPagePath || null,
      current_page_title: pageDebug.current_page_title,
      exact_page_match: pageDebug.exact_page_match,
      same_path_match: pageDebug.same_path_match,
      same_host_match: pageDebug.same_host_match,
      page_url_boost_applied: pageDebug.page_url_boost_applied,
      page_matched_source_ids: pageDebug.page_matched_source_ids,
    },
    // With `execution.vector_used` false the keyword weight is the sum of both.
    ranking_weights: {
      keyword_weight: KEYWORD_WEIGHT,
      vector_weight: VECTOR_WEIGHT,
      source_priority_weight: 0.10,
      locale_bonus_weight: 0.05,
      topic_boost_weight: 0.08,
      url_boost_weight: 0.05,
      page_boost_weight: 0.55,
    },
    selected_sources: top.map((s, i: number) => ({
      id: s.source_id,
      source_type: s.source_type,
      title: s.title,
      // Files MUST never expose source_url / storage path.
      source_url: s.source_type === 'file' ? null : (s.source_url || null),
      locale: s.locale,
      score: s.score,
      final_score: s.final_score,
      keyword_score: s.keyword_score,
      vector_score: s.vector_score,
      source_priority: s.source_priority,
      locale_bonus: s.locale_bonus,
      topic_boost: s.topic_boost,
      url_boost: s.url_boost,
      page_boost: pageBoosts.get(`${s.source_type}:${s.source_id}`) || 0,
      matched_reason:
        s.vector_score >= 0.5 && s.keyword_score >= 0.3 ? 'hybrid'
        : s.vector_score >= 0.5 ? 'vector'
        : s.keyword_score >= 0.3 ? 'keyword'
        : (pageBoosts.get(`${s.source_type}:${s.source_id}`) || 0) > 0 ? 'page_context'
        : 'priority',
      included_in_prompt: i < 5,
      content_preview: ((s.content || s.excerpt || '') as string).slice(0, 300),
    })),
    excluded_sources_summary: excludedSummary,
  };
  return result;
}

/**
 * E5 — strip storage / credential / token leaks from chunk metadata before it
 * is shipped through retrieval results, prompts, or run metadata.
 */
const SENSITIVE_META_KEYS = [
  'storage_path','storage_url','signed_url','signedurl','public_url',
  'token','secret','password','credential','credentials','api_key','apikey',
  'access_key','accesskey','authorization','signature',
];
function sanitizeChunkMetadata(meta: unknown): Record<string, unknown> | undefined {
  if (!meta || typeof meta !== 'object') return (meta || undefined) as Record<string, unknown> | undefined;
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(meta)) {
    const lk = k.toLowerCase();
    if (SENSITIVE_META_KEYS.some((p) => lk.includes(p))) continue;
    out[k] = v as unknown;
  }
  return out;
}