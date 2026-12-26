/**
 * Knowledge Base routes — public-facing.
 *
 * Two surfaces:
 *
 * 1. Widget JSON endpoints (mounted under /api/widget/kb):
 *    - GET  /api/widget/kb/categories?workspace_id&locale
 *    - GET  /api/widget/kb/articles?workspace_id&category_id&offset&limit
 *    - GET  /api/widget/kb/article?workspace_id&locale&slug
 *    - GET  /api/widget/kb/search?workspace_id&locale&q&limit
 *    These reuse the existing widget CORS + rate-limit stack at the mount
 *    point in server/index.ts. Workspace scoping is enforced inside the
 *    `kb_search_articles` RPC and via WHERE clauses for the others.
 *    `locale` never picks the rows. It names the language the visitor reads:
 *    the published translations of the workspace (plan key
 *    `content_translation`, services/knowledge-base/contentOverlay.ts) are laid
 *    over the answer; without one in that language it is the originals.
 *
 * 2. Public SSR endpoints (mounted at root, no /api prefix):
 *    - GET  /help                     → redirects to /help/:defaultLocale
 *    - GET  /help/:locale             → SSR'd category index
 *    - GET  /help/:locale/c/:slug     → SSR'd category page
 *    - GET  /help/:locale/a/:slug     → SSR'd article page
 *    - GET  /help/:locale/search?q    → SSR'd search results
 *    - GET  /help/sitemap.xml         → workspace sitemap
 *    - GET  /help/robots.txt          → robots policy
 *    Workspace is resolved from the request host (Host header) via the
 *    existing platform_domains/widget origin mapping. If no workspace is
 *    bound to the host, the routes 404 — they never fall through to the
 *    SPA. This guarantees Google indexes server-rendered HTML.
 *
 * IMPORTANT — self-host friendly:
 *  - No edge functions. All logic runs in this Express server.
 *  - No external search service; relies only on Postgres + pg_trgm.
 *  - SSR HTML is intentionally minimal so the SPA can hydrate after.
 */

import express, { type NextFunction, type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { clampLocaleToPlatformRegion, getPlatformEditionOrNull } from '../services/platformRegion.js';
import { getServiceClient } from '../supabase.js';
import { resolveWorkspaceIdFromOrigin } from '../services/widget/public.js';
import { isPlatformWorkspace } from '../services/platformHosts.js';
import { getPlatformPublicConfig } from '../services/platformPublicConfig.js';
import { brandTokensFor } from '../../shared/brand.js';
import { cutText } from '../../shared/cutText.js';
import { visitorDisplayName } from '../../shared/systemMessages.js';
import { sanitizeKbArticleHtml } from '../services/knowledge-base/articleHtml.js';
import {
  kbContentLanguage, translatedArticles, translatedCategories, translatedMatches, withoutColumns,
} from '../services/knowledge-base/contentOverlay.js';
import { kbFoldedSearch } from '../services/knowledge-base/foldedSearch.js';
import { resolveKbLock, type KbLock } from '../services/knowledge-base/locks.js';
import { publicArticles } from '../services/knowledge-base/publicArticles.js';
import { withKbSearchSlot } from '../services/knowledge-base/searchSlots.js';
import {
  kbSearchOrFilter,
  kbSearchPhrase,
  kbSearchText,
  kbSearchWindow,
  kbSearchWords,
  rankKbSearchRows,
} from '../services/knowledge-base/widgetSearch.js';
import { kbMatchedWords, kbSnippet } from '../services/knowledge-base/widgetSuggest.js';
import { MemoCache } from '../lib/memoCache.js';
import { publicKbGlobalCeiling, publicKbRateLimiter, type TooManyPage } from '../middleware/security.js';

const SUPPORTED_LOCALES = ['en', 'fa', 'tr'] as const;
type Locale = (typeof SUPPORTED_LOCALES)[number];

function isLocale(v: string | undefined): v is Locale {
  return !!v && (SUPPORTED_LOCALES as readonly string[]).includes(v);
}

function normalizeLocale(v: string | undefined, fallback: Locale = 'en'): Locale {
  if (!v) return fallback;
  const short = v.toLowerCase().split('-')[0];
  return isLocale(short) ? short : fallback;
}

/** Coerce a possibly-array Express path param to a single string. */
function paramStr(v: string | string[] | undefined): string | undefined {
  if (Array.isArray(v)) return v[0];
  return v;
}

function escapeHtml(input: string): string {
  return String(input || '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function escapeAttr(input: string): string {
  return escapeHtml(input);
}

function dirForLocale(locale: Locale): 'rtl' | 'ltr' {
  return locale === 'fa' ? 'rtl' : 'ltr';
}

function getRequestHostUrl(req: Request): string {
  const proto = (req.headers['x-forwarded-proto'] as string) || req.protocol || 'https';
  const host = req.get('host') || '';
  return `${proto}://${host}`;
}

/**
 * Resolve the workspace bound to the current request host. We pass an
 * Origin-style URL into the existing helper so the same domain rules used
 * for widget CORS apply here.
 */
async function resolveWorkspaceForHost(config: ServerConfig, req: Request): Promise<string | null> {
  const origin = getRequestHostUrl(req);
  return resolveWorkspaceIdFromOrigin(config, origin);
}

// ──────────────────────────────────────────────────────────────────────
//  WIDGET JSON ROUTES
// ──────────────────────────────────────────────────────────────────────

/** The server config every request carries (set by the server bootstrap). */
function configOf(req: Request): ServerConfig {
  return (req as Request & { serverConfig: ServerConfig }).serverConfig;
}

/** The columns of `knowledge_base_categories` / `knowledge_base_articles` these pages read. */
interface KbCategoryRow {
  id?: string;
  name?: string;
  slug?: string;
  description?: string | null;
  locale?: string | null;
}
interface KbArticleRow {
  id?: string;
  title?: string;
  slug?: string;
  excerpt?: string | null;
  content?: string | null;
  locale?: string | null;
  updated_at?: string | null;
  category_id?: string | null;
}

/** How soon to ask again after a read that failed. */
const KB_RETRY_SECONDS = 30;

type ReadError = { message?: string } | null | undefined;

/**
 * A read of the help center failed: 503, never the 404 or the empty list of
 * a read that worked, which would tell a visitor (or a search engine) that
 * the articles are gone.
 */
function kbUnavailable(res: Response, what: string, error: ReadError): Response {
  console.error(`[kb] ${what} failed:`, error?.message);
  res.setHeader('Retry-After', String(KB_RETRY_SECONDS));
  return res.status(503);
}

/** A slug no row can have (text columns hold no NUL): not found, without a read that would fail. */
const isImpossibleSlug = (slug: string | undefined): boolean => String(slug ?? '').includes('\u0000');

export const widgetKbRouter: Router = express.Router();

/**
 * Host→workspace probe used by the SPA-side public KB pages to discover
 * the workspace bound to the current Host without exposing service-role
 * data. Returns { workspace_id, platform } or 404. Read-only and safe to
 * expose: the resolution is the same one already used by the public SSR
 * routes. `platform` says whether that is the platform's own help center,
 * the only one that wears the platform's uploaded logo (helpCenterBrand).
 */
widgetKbRouter.get('/help-host', async (req: Request, res: Response) => {
  const config = configOf(req);
  const workspaceId = await resolveWorkspaceForHost(config, req);
  if (!workspaceId) return res.status(404).json({ error: 'no_workspace' });
  const platform = await isPlatformWorkspace(config, workspaceId).catch(() => false);
  return res.json({ workspace_id: workspaceId, platform });
});

const categoriesSchema = z.object({
  workspace_id: z.string().uuid(),
  locale: z.string().min(2).max(10).optional(),
  featured: z.unknown().optional(),
});

/** The home cards' articles asked for with the categories (shared/widgetHomeCards.ts: 4 cards at most). */
const KB_FEATURED_MAX = 4;

/** `?featured=slug-a,slug-b`: the slugs a row can have, once each; more than 4 are left out. Null: not asked. */
function featuredSlugs(value: unknown): string[] | null {
  if (typeof value !== 'string') return null;
  const slugs = value.split(',').map((s) => s.trim())
    .filter((s) => s && s.length <= 200 && !isImpossibleSlug(s));
  return [...new Set(slugs)].slice(0, KB_FEATURED_MAX);
}

/**
 * Those articles' cards, in the order asked, of the ones a visitor may read:
 * the live title and excerpt, so an article taken back leaves the home page.
 * A slug is unique per language only: the newest one, as /article opens.
 * Null when the read fails.
 */
async function featuredArticles(
  config: ServerConfig, workspaceId: string, slugs: string[], kbLock: KbLock, language: string | null,
): Promise<Array<{ slug: string; title: string; excerpt: string }> | null> {
  if (!slugs.length) return [];
  const { data, error } = await publicArticles(config, workspaceId, `slug, title, excerpt, updated_at${language ? ', id, locale' : ''}`, kbLock)
    .in('slug', slugs)
    .order('updated_at', { ascending: false });
  if (error || !data) {
    console.error('[kb] featured articles failed:', error?.message);
    return null;
  }
  const rows = data as unknown as KbArticleRow[];
  const newest = slugs.flatMap((slug) => rows.find((r) => r.slug === slug) ?? []);
  return (await translatedArticles(config, workspaceId, language, newest))
    .map((row) => ({ slug: row.slug!, title: row.title ?? '', excerpt: row.excerpt ?? '' }));
}

/** The articles of a help center listed with its categories (the rest: GET /articles, page by page). */
const KB_FIRST_PAGE = 50;
/** Articles counted per category (a help center is far smaller; past it, counts stop growing). */
const KB_COUNT_CAP = 10_000;
/** Rows a read returns at most (the data layer's max rows). */
const KB_COUNT_PAGE = 1_000;
const KB_LIST_COLUMNS = 'id, title, slug, excerpt, category_id, sort_order, locale';

/**
 * `columns` of every published article a visitor may read, at most `cap` of
 * them, read in pages of KB_COUNT_PAGE. Null when a read fails.
 */
async function allPublished(config: ServerConfig, workspaceId: string, columns: string, kbLock: KbLock, cap: number): Promise<KbArticleRow[] | null> {
  const out: KbArticleRow[] = [];
  try {
    for (let from = 0; from < cap; from += KB_COUNT_PAGE) {
      const { data, error } = await publicArticles(config, workspaceId, columns, kbLock)
        .order('id', { ascending: true })
        .range(from, Math.min(from + KB_COUNT_PAGE, cap) - 1);
      if (error || !data) return null;
      out.push(...(data as KbArticleRow[]));
      if (data.length < KB_COUNT_PAGE) break;
    }
  } catch {
    return null;
  }
  return out;
}

/** The category of every published article (at most KB_COUNT_CAP). Null when a read fails. */
async function publishedCategoryIds(config: ServerConfig, workspaceId: string, kbLock: KbLock): Promise<Array<string | null> | null> {
  const rows = await allPublished(config, workspaceId, 'id, category_id', kbLock, KB_COUNT_CAP);
  return rows && rows.map((row) => row.category_id ?? null);
}

/**
 * Every listing of a help center's articles in one order (sort order, the
 * newest first, then id), so a page read later continues the first one
 * exactly.
 */
function listOrder<Q extends { order(column: string, opts: { ascending: boolean }): Q }>(query: Q): Q {
  return query
    .order('sort_order', { ascending: true })
    .order('updated_at', { ascending: false })
    .order('id', { ascending: true });
}

widgetKbRouter.get('/categories', async (req: Request, res: Response) => {
  const config = configOf(req);
  const parsed = categoriesSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });

  const { workspace_id } = parsed.data;
  const locale = normalizeLocale(parsed.data.locale);
  const asked = featuredSlugs(parsed.data.featured);

  const supabase = getServiceClient(config);
  const [kbLock, language] = await Promise.all([
    resolveKbLock(config, workspace_id), kbContentLanguage(config, workspace_id, parsed.data.locale),
  ]);
  // Articles are NOT split by language: every published article of the
  // workspace is returned regardless of its locale.
  const [{ data: cats, error: catsError }, { data: articles, error: articlesError }, categoryIds, featured] = await Promise.all([
    supabase
      .from('knowledge_base_categories')
      .select(`id, name, slug, description, icon, sort_order${language ? ', locale' : ''}`)
      .eq('workspace_id', workspace_id)
      .order('sort_order', { ascending: true }),
    listOrder(publicArticles(config, workspace_id, KB_LIST_COLUMNS, kbLock)).limit(KB_FIRST_PAGE),
    // What each category holds (V-29): every published article's category,
    // not only the first page's, which left a category past it at 0 (t1
    // hid it) or empty (t2).
    publishedCategoryIds(config, workspace_id, kbLock),
    asked ? featuredArticles(config, workspace_id, asked, kbLock, language) : null,
  ]);

  if (catsError || articlesError) return kbUnavailable(res, 'categories', catsError || articlesError).json({ error: 'unavailable' });

  const writtenCategories = (cats || []) as KbCategoryRow[];
  const [list, categories] = await Promise.all([
    translatedArticles(config, workspace_id, language, (articles || []) as KbArticleRow[]),
    language
      ? translatedCategories(config, workspace_id, language, writtenCategories).then((rows) => withoutColumns(rows, ['locale']))
      : writtenCategories,
  ]);
  // Only when asked for, and read: without it the widget keeps the cards it had.
  const cards = featured ? { featured } : {};
  // An unreadable count leaves the categories as they were: the widget then
  // counts the articles it has.
  if (!categoryIds) {
    return res.json({ locale, categories, articles: list, article_total: list.length, ...cards });
  }
  const perCategory = new Map<string, number>();
  for (const id of categoryIds) if (id) perCategory.set(id, (perCategory.get(id) ?? 0) + 1);
  return res.json({
    locale,
    categories: categories.map((c) => ({ ...c, article_count: perCategory.get(String(c.id)) ?? 0 })),
    articles: list,
    // All of them: more than `articles` → the widget reads the next pages.
    article_total: Math.max(categoryIds.length, list.length),
    ...cards,
  });
});

const articlesPageSchema = z.object({
  workspace_id: z.string().uuid(),
  locale: z.string().min(2).max(10).optional(),
  category_id: z.string().uuid().optional(),
  offset: z.coerce.number().int().min(0).max(KB_COUNT_CAP).optional().default(0),
  limit: z.coerce.number().int().min(1).max(100).optional().default(KB_FIRST_PAGE),
});

/**
 * GET /api/widget/kb/articles?workspace_id&category_id?&offset&limit — a
 * page of the help center's published articles (one category's, with
 * `category_id`), in the order of /categories, so the widget lists past its
 * first 50 and opens a category with all of its articles (V-29).
 * 200 { articles, next_offset } (next_offset null on the last page).
 */
widgetKbRouter.get('/articles', async (req: Request, res: Response) => {
  const config = configOf(req);
  const parsed = articlesPageSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const { workspace_id, category_id, offset, limit } = parsed.data;
  const [kbLock, language] = await Promise.all([
    resolveKbLock(config, workspace_id), kbContentLanguage(config, workspace_id, parsed.data.locale),
  ]);
  let query = publicArticles(config, workspace_id, KB_LIST_COLUMNS, kbLock);
  if (category_id) query = query.eq('category_id', category_id);
  // One row past the page says whether another one follows.
  let data: unknown[] | null = null;
  let error: { message: string } | null = null;
  try {
    ({ data, error } = await listOrder(query).range(offset, offset + limit));
  } catch (err) {
    error = { message: err instanceof Error ? err.message : String(err) };
  }
  if (error) {
    console.error('[kb-articles] failed:', error.message);
    return res.status(503).json({ error: 'unavailable' });
  }
  const rows = (data || []) as KbArticleRow[];
  return res.json({
    articles: await translatedArticles(config, workspace_id, language, rows.slice(0, limit)),
    next_offset: rows.length > limit ? offset + limit : null,
  });
});


const categoryArticlesSchema = z.object({
  locale: z.string().min(2).max(10).optional(),
  slug: z.string().min(1).max(200),
});

/**
 * Public-helper used by the SPA-side category page to list articles in a
 * category without requiring the SPA to know workspace_id. Workspace is
 * resolved from Host (same rules as the SSR routes).
 */
widgetKbRouter.get('/category-articles', async (req: Request, res: Response) => {
  const config = configOf(req);
  const parsed = categoryArticlesSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });
  const workspaceId = await resolveWorkspaceForHost(config, req);
  if (!workspaceId) return res.status(404).json({ error: 'no_workspace' });
  if (isImpossibleSlug(parsed.data.slug)) return res.json({ articles: [] });
  const supabase = getServiceClient(config);
  const { data: cats, error: catsError } = await supabase
    .from('knowledge_base_categories')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('slug', parsed.data.slug);
  if (catsError) return kbUnavailable(res, 'category', catsError).json({ error: 'unavailable' });
  const catIds = ((cats || []) as KbCategoryRow[]).map((c) => c.id);
  if (!catIds.length) return res.json({ articles: [] });
  const [kbLock, language] = await Promise.all([
    resolveKbLock(config, workspaceId), kbContentLanguage(config, workspaceId, parsed.data.locale),
  ]);
  const { data: arts, error: artsError } = await publicArticles(config, workspaceId, `title, slug, excerpt${language ? ', id, locale' : ''}`, kbLock)
    .in('category_id', catIds)
    .order('sort_order', { ascending: true });
  if (artsError) return kbUnavailable(res, 'category articles', artsError).json({ error: 'unavailable' });
  if (!language) return res.json({ articles: arts || [] });
  const list = await translatedArticles(config, workspaceId, language, (arts || []) as unknown as KbArticleRow[]);
  return res.json({ articles: withoutColumns(list, ['id', 'locale']) });

});

const articleSchema = z.object({
  workspace_id: z.string().uuid(),
  locale: z.string().min(2).max(10).optional(),
  slug: z.string().min(1).max(200),
});

const ARTICLE_COLUMNS = 'id, title, slug, excerpt, content, locale, updated_at, category_id';
const AUTHOR_NAME_MAX = 80;

/**
 * The name the article view shows as its author (`meta=1` only): the
 * author's profile name while they are still a member of the workspace,
 * else null (an e-mail address typed as the name is none). A failed read is
 * null too: the byline is decoration.
 */
async function articleAuthorName(config: ServerConfig, workspaceId: string, authorUserId: unknown): Promise<string | null> {
  if (typeof authorUserId !== 'string' || !authorUserId) return null;
  try {
    const sb = getServiceClient(config);
    const [{ data: member }, { data: profile }] = await Promise.all([
      sb.from('workspace_members').select('user_id').eq('workspace_id', workspaceId).eq('user_id', authorUserId).limit(1).maybeSingle(),
      sb.from('profiles').select('full_name').eq('id', authorUserId).maybeSingle(),
    ]);
    if (!member) return null;
    const name = visitorDisplayName((profile as { full_name?: unknown } | null)?.full_name);
    return name ? name.replace(/\s+/g, ' ').slice(0, AUTHOR_NAME_MAX) : null;
  } catch {
    return null;
  }
}

widgetKbRouter.get('/article', async (req: Request, res: Response) => {
  const config = configOf(req);
  const parsed = articleSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_params' });

  const { workspace_id, slug } = parsed.data;
  if (isImpossibleSlug(slug)) return res.status(404).json({ error: 'not_found' });
  // `meta=1` (the article view of a renderer declaring the author byline,
  // runtime-ext.js `kbMeta`) adds `author_name`. Without it the query and
  // the answer are exactly what they always were.
  const withMeta = req.query.meta === '1';

  const kbLock = await resolveKbLock(config, workspace_id);
  // Language-agnostic: a slug resolves to its published article whatever
  // locale it was authored in. A locked article is not found.
  const read = (columns: string) => publicArticles(config, workspace_id, columns, kbLock)
    .eq('slug', slug)
    .order('updated_at', { ascending: false })
    .limit(1);
  let { data: rows, error } = await read(withMeta ? `${ARTICLE_COLUMNS}, author_user_id` : ARTICLE_COLUMNS);
  // A database before migration 276 has no author column: the article
  // without its byline, never a 404.
  if (withMeta && error && (error as { code?: string }).code === '42703') {
    ({ data: rows, error } = await read(ARTICLE_COLUMNS));
  }
  if (error) return kbUnavailable(res, 'article', error).json({ error: 'unavailable' });
  const written = ((rows && rows[0]) || null) as KbArticleRow | null;


  if (!written) return res.status(404).json({ error: 'not_found' });
  // In the visitor's language where its translation is published: `locale` is
  // then that language, and the text is cleaned here as on its save.
  const language = await kbContentLanguage(config, workspace_id, parsed.data.locale);
  const [article] = await translatedArticles(config, workspace_id, language, [written], { content: true });

  if (withMeta) {
    const { author_user_id: authorUserId, ...rest } = article as KbArticleRow & { author_user_id?: unknown };
    // The name only: an operator's user id never reaches a visitor.
    return res.json({ article: { ...rest, author_name: await articleAuthorName(config, workspace_id, authorUserId) } });
  }
  return res.json({ article });
});

const searchSchema = z.object({
  workspace_id: z.string().uuid(),
  locale: z.string().min(2).max(10).optional(),
  q: z.string().min(1).max(200),
  limit: z.coerce.number().int().min(1).max(20).optional().default(8),
});

/** A help result's snippet length (instant answers keep theirs shorter). */
const KB_SEARCH_SNIPPET = 160;
/** When too many searches run at once: how soon to ask again. */
const KB_SEARCH_RETRY_SECONDS = 3;

widgetKbRouter.get('/search', async (req: Request, res: Response) => {
  const config = configOf(req);
  const parsed = searchSchema.safeParse(req.query);
  if (!parsed.success) return res.json({ results: [] });

  const { workspace_id, q, limit } = parsed.data;
  const locale = normalizeLocale(parsed.data.locale);

  // `match=words` (the widget's search as you type, runtime-ext.js
  // `kbSearch`, a t1/t2 feature): each word on its own, with the filter
  // grammar's and LIKE's own characters taken out
  // (services/knowledge-base/widgetSearch.ts). Without it (the help
  // center's search page of every workspace, and every older caller) the
  // query is one phrase, exactly as before. Either way a control character
  // is a space (widgetSearch.ts).
  const byWord = req.query.match === 'words';
  const words = byWord ? kbSearchWords(q) : [];
  const like = byWord ? '' : kbSearchPhrase(q);
  if (byWord ? !words.length : !like) return res.json({ locale, q, results: [] });

  const [kbLock, language] = await Promise.all([
    resolveKbLock(config, workspace_id), kbContentLanguage(config, workspace_id, parsed.data.locale),
  ]);
  // Search spans every language of the workspace, folded on both sides
  // («پيگيري» finds «پیگیری», «میخواهم» «می‌خواهم»: foldedSearch.ts, V-30).
  // A database before migration 280a runs the plain ILIKE, each word also
  // as typed. The published translations in the visitor's language are
  // searched as well: an article is found by either, and listed once.
  const columns = 'id, title, slug, excerpt, locale';
  const readLimit = byWord ? kbSearchWindow(limit) : limit;
  const terms = byWord ? words : [kbSearchText(q)];
  const searchOriginals = async () => {
    const folded = await kbFoldedSearch(config, workspace_id, columns, kbLock, terms, { content: true }, readLimit);
    if (folded) return folded;
    const articles = publicArticles(config, workspace_id, columns, kbLock);
    return byWord
      ? await articles.or(kbSearchOrFilter([...new Set([...words, ...kbSearchWords(q, false)])])).order('updated_at', { ascending: false }).limit(readLimit)
      : await articles.or(`title.ilike.${like},excerpt.ilike.${like},content.ilike.${like}`).limit(limit);
  };
  const found = await withKbSearchSlot(workspace_id, async () => {
    const originals = await searchOriginals();
    const translated = language && !originals.error
      ? await translatedMatches<KbArticleRow>(config, workspace_id, language, terms, { columns, lock: kbLock, content: true }, readLimit)
      : [];
    return { ...originals, translated };
  });
  if (!found) {
    // Too many at once: not an empty answer, the visitor may ask again.
    res.setHeader('Retry-After', String(KB_SEARCH_RETRY_SECONDS));
    return res.status(503).json({ error: 'unavailable', retry_after: KB_SEARCH_RETRY_SECONDS });
  }
  const { data: rows, error } = found;

  if (error) return kbUnavailable(res, 'search', error).json({ error: 'unavailable' });

  // Each article once: first the ones found by their translation, which is
  // what this visitor reads, then the ones only the original's words found.
  const foundInLanguage = new Set(found.translated.map((row) => row.id));
  const written = [...found.translated, ...((rows || []) as KbArticleRow[]).filter((row) => !foundInLanguage.has(row.id))];
  const read = await translatedArticles(config, workspace_id, language, written);
  if (!byWord) return res.json({ locale, q, results: read.slice(0, limit) });
  // Word by word, each result also carries the words it matched (the widget
  // marks them, escaped) and a snippet of its summary around the first one.
  return res.json({
    locale,
    q,
    // (Ranked by the words of its translation or its original, whichever holds more.)
    results: rankKbSearchRows(read, words, limit, (_row, i) => written[i]).map((row) => ({
      ...row,
      snippet: kbSnippet(row.excerpt, words, KB_SEARCH_SNIPPET),
      matches: kbMatchedWords(row, words),
    })),
  });

});

// ──────────────────────────────────────────────────────────────────────
//  PUBLIC SSR ROUTES (mounted at /help)
// ──────────────────────────────────────────────────────────────────────

export const publicKbRouter: Router = express.Router();

interface SsrShellOpts {
  title: string;
  description: string;
  canonical: string;
  locale: Locale;
  hreflangs: Array<{ hreflang: string; href: string }>;
  jsonLd?: Record<string, unknown> | Array<Record<string, unknown>>;
  bodyHtml: string;
  status?: number;
  /** An answer of the moment, not of the help center: no search engine keeps it. */
  noindex?: boolean;
  /** The platform's logo and icon, on the platform's own help center only (helpCenterBrand). */
  brand?: HelpCenterBrand | null;
}

interface HelpCenterBrand {
  /** The uploaded logo (light), linked home; null without one. */
  logo: string | null;
  /** The platform's name: the logo link's text. */
  name: string;
  /** The uploaded symbol's 192 px PNG, the tab's icon; null without one. */
  icon: string | null;
  home: string;
}

/**
 * The platform's own help center (its own workspace's) wears what the Super
 * Admin uploaded (Super Admin → Branding; server/services/platformBrandAssets.ts):
 * the logo at its head, the symbol in the tab. It never had the kit's, so
 * without an upload (and on a customer's help center, always) there is none
 * and the page is exactly as before. The SPA's help pages ask the same
 * (src/pages/public/kb/HelpBrandHead.tsx).
 */
async function helpCenterBrand(config: ServerConfig, workspaceId: string, locale: Locale): Promise<HelpCenterBrand | null> {
  if (!(await isPlatformWorkspace(config, workspaceId).catch(() => false))) return null;
  const pub = await getPlatformPublicConfig(config).catch(() => null);
  const logo = pub?.brand_assets?.logo_light ?? null;
  const icon = pub?.brand_assets?.icon_192 ?? null;
  if (!pub || (!logo && !icon)) return null;
  const names: Record<string, string> = {};
  for (const row of pub.localized) {
    const name = typeof row?.platform_name === 'string' ? row.platform_name.trim() : '';
    if (typeof row?.locale === 'string' && name) names[row.locale] = name;
  }
  const name = brandTokensFor(pub.brand.edition, locale, { names, siteUrl: pub.brand.site_url, supportEmail: null }).brand;
  return { logo, name, icon, home: `/help/${locale}` };
}

function renderShell(opts: SsrShellOpts): string {
  const dir = dirForLocale(opts.locale);
  const jsonLdScript = opts.jsonLd
    ? `<script type="application/ld+json">${JSON.stringify(opts.jsonLd).replace(/</g, '\\u003c')}</script>`
    : '';
  const hreflangTags = opts.hreflangs
    .map((h) => `<link rel="alternate" hreflang="${escapeAttr(h.hreflang)}" href="${escapeAttr(h.href)}" />`)
    .join('');
  // Each piece brings its own line, so a page without an upload is the same,
  // byte for byte, as before there were uploads.
  const brand = opts.brand;
  const iconTag = brand?.icon ? `\n  <link rel="icon" type="image/png" href="${escapeAttr(brand.icon)}" />` : '';
  const brandCss = brand?.logo
    ? '\n    .kb-brand{display:inline-block;margin-bottom:24px;}\n    .kb-brand img{display:block;height:28px;width:auto;}'
    : '';
  const brandHtml = brand?.logo
    ? `\n    <a class="kb-brand" href="${escapeAttr(brand.home)}"><img src="${escapeAttr(brand.logo)}" alt="${escapeAttr(brand.name)}" /></a>`
    : '';
  return `<!doctype html>
<html lang="${escapeAttr(opts.locale)}" dir="${dir}">
<head>
  <meta charset="utf-8" />
  <meta name="viewport" content="width=device-width, initial-scale=1" />
  <title>${escapeHtml(opts.title)}</title>
  <meta name="description" content="${escapeAttr(opts.description)}" />
  <link rel="canonical" href="${escapeAttr(opts.canonical)}" />${iconTag}
  ${hreflangTags}
  <meta property="og:title" content="${escapeAttr(opts.title)}" />
  <meta property="og:description" content="${escapeAttr(opts.description)}" />
  <meta property="og:type" content="article" />
  <meta property="og:url" content="${escapeAttr(opts.canonical)}" />
  <meta name="twitter:card" content="summary" />
  <meta name="twitter:title" content="${escapeAttr(opts.title)}" />
  <meta name="twitter:description" content="${escapeAttr(opts.description)}" />
  <meta name="robots" content="${opts.noindex ? 'noindex' : 'index,follow'}" />
  ${jsonLdScript}
  <style>
    body{font-family:system-ui,-apple-system,Segoe UI,Roboto,sans-serif;margin:0;padding:0;color:#111;background:#fff;}
    .kb-wrap{max-width:760px;margin:0 auto;padding:32px 20px;}
    .kb-breadcrumb{font-size:13px;color:#666;margin-bottom:16px;}
    .kb-breadcrumb a{color:#666;text-decoration:none;}
    .kb-breadcrumb a:hover{text-decoration:underline;}
    h1{font-size:32px;line-height:1.2;margin:0 0 12px;}
    .kb-meta{color:#888;font-size:13px;margin-bottom:24px;}
    article{font-size:16px;line-height:1.65;}
    article p{margin:0 0 1em;}
    article h2{font-size:22px;margin:32px 0 12px;}
    article h3{font-size:18px;margin:24px 0 8px;}
    article a{color:#2563eb;}
    article ul,article ol{padding-inline-start:24px;}
    article img{max-width:100%;height:auto;}
    .kb-card{display:block;padding:16px;border:1px solid #e5e5e5;border-radius:8px;margin-bottom:12px;text-decoration:none;color:inherit;}
    .kb-card:hover{border-color:#bbb;background:#fafafa;}
    .kb-card-title{font-weight:600;margin-bottom:4px;}
    .kb-card-excerpt{font-size:14px;color:#666;}
    .kb-search-form{margin-bottom:24px;}
    .kb-search-form input{width:100%;padding:10px 12px;border:1px solid #ddd;border-radius:8px;font-size:15px;box-sizing:border-box;}
    .kb-empty{color:#666;padding:24px 0;}${brandCss}
  </style>
</head>
<body>
  <div class="kb-wrap">${brandHtml}
    ${opts.bodyHtml}
  </div>
</body>
</html>`;
}

const UNAVAILABLE: Record<Locale, { title: string; text: string }> = {
  en: { title: 'The help center is not available right now', text: 'Please try again in a moment.' },
  fa: { title: 'مرکز راهنما فعلاً در دسترس نیست', text: 'لطفاً کمی بعد دوباره امتحان کنید.' },
  tr: { title: 'Yardım merkezine şu anda ulaşılamıyor', text: 'Lütfen biraz sonra yeniden deneyin.' },
};

/** An unknown article address: said, with the way back to the list (HelpNotFound.tsx in the app). */
const ARTICLE_NOT_FOUND: Record<Locale, { title: string; text: string; back: string }> = {
  en: { title: 'Article not found', text: 'It may have been removed or its address may have changed.', back: 'All articles' },
  fa: { title: 'این مقاله پیدا نشد', text: 'شاید حذف شده یا نشانی آن تغییر کرده باشد.', back: 'همهٔ مقاله‌ها' },
  tr: { title: 'Makale bulunamadı', text: 'Kaldırılmış veya adresi değişmiş olabilir.', back: 'Tüm makaleler' },
};

/** The help page of a read that failed (kbUnavailable). */
function sendUnavailablePage(req: Request, res: Response, locale: Locale, what: string, error: ReadError): Response {
  const { title, text } = UNAVAILABLE[locale];
  return kbUnavailable(res, what, error).send(renderShell({
    title,
    description: '',
    canonical: `${getRequestHostUrl(req)}${req.path}`,
    locale,
    hreflangs: [],
    bodyHtml: `<h1>${escapeHtml(title)}</h1><p>${escapeHtml(text)}</p>`,
  }));
}

function buildHreflangs(req: Request, pathBuilder: (l: Locale) => string): Array<{ hreflang: string; href: string }> {
  const base = getRequestHostUrl(req);
  return SUPPORTED_LOCALES.map((l) => ({ hreflang: l, href: `${base}${pathBuilder(l)}` }));
}

/**
 * The language GET /help opens the help center in: the platform's default
 * language, kept inside the VISITORS' languages (clampLocaleToPlatformRegion:
 * Iran, Persian only). `default_locale` is the dashboard's default since the
 * Super Admin sets the panel's languages (shared/panelLanguages.ts), and a
 * WebYar panel opened in English must not send its visitors to /help/en.
 */
async function loadDefaultLocale(config: ServerConfig): Promise<Locale> {
  const supabase = getServiceClient(config);
  const { data } = await supabase
    .from('platform_settings')
    .select('default_locale')
    .limit(1)
    .maybeSingle();
  const wanted = (data as { default_locale?: string } | null)?.default_locale;
  const visitorLocale = await clampLocaleToPlatformRegion(config, wanted).catch(() => wanted);
  return normalizeLocale(visitorLocale, 'en');
}

/**
 * A help page's language from its path: the language it names (any case, a
 * region tag dropped), else the help center's default (loadDefaultLocale,
 * the visitors' languages), as the dashboard's own help center does
 * (src/components/help/useHelpDefaultLocale.ts). An unknown one used to read
 * as English.
 */
async function helpLocaleOf(config: ServerConfig, raw: string | undefined): Promise<Locale> {
  const short = String(raw || '').toLowerCase().split('-')[0];
  return isLocale(short) ? short : loadDefaultLocale(config);
}

publicKbRouter.get('/help', async (req: Request, res: Response) => {
  const config = configOf(req);
  const def = await loadDefaultLocale(config);
  return res.redirect(302, `/help/${def}`);
});

// Serve robots.txt + sitemap before the parameterized :locale route.
publicKbRouter.get('/help/robots.txt', (_req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  return res.send(
    [
      'User-agent: *',
      'Allow: /help/',
      'Disallow: /help/*/search',
      `Sitemap: /help/sitemap.xml`,
      '',
    ].join('\n'),
  );
});

/** What the sitemap protocol lets one file hold. */
const SITEMAP_MAX_URLS = 50_000;
const EMPTY_SITEMAP = '<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>';
/** Up to fifty reads: requests for one help center's sitemap at one time share them. Nothing is kept. */
const sitemapArticles = new MemoCache<KbArticleRow[] | null>({ name: 'kb-sitemap', ttlMs: () => 0, max: () => 1 });

publicKbRouter.get('/help/sitemap.xml', async (req: Request, res: Response) => {
  const config = configOf(req);
  const workspaceId = await resolveWorkspaceForHost(config, req);
  res.setHeader('Content-Type', 'application/xml; charset=utf-8');
  if (!workspaceId) {
    return res.status(404).send(EMPTY_SITEMAP);
  }

  const supabase = getServiceClient(config);
  const { data: cats, error: catsError } = await supabase
    .from('knowledge_base_categories')
    .select('locale, slug')
    .eq('workspace_id', workspaceId);
  const kbLock = await resolveKbLock(config, workspaceId);
  const arts = catsError ? null : await sitemapArticles.get(workspaceId, () =>
    allPublished(config, workspaceId, 'locale, slug, updated_at', kbLock, SITEMAP_MAX_URLS));
  // Part of the list would tell search engines the rest is gone.
  if (!arts) return res.status(503).setHeader('Retry-After', '60').send(EMPTY_SITEMAP);

  const base = getRequestHostUrl(req);
  const urls: string[] = [];
  for (const l of SUPPORTED_LOCALES) {
    urls.push(`<url><loc>${escapeHtml(`${base}/help/${l}`)}</loc></url>`);
  }
  // A sitemap's addresses are written encoded, as a browser asks for them.
  for (const c of (cats || []) as KbCategoryRow[]) {
    const loc = `${base}/help/${c.locale}/c/${encodeURIComponent(String(c.slug))}`;
    urls.push(`<url><loc>${escapeHtml(loc)}</loc></url>`);
  }
  for (const a of arts.slice(0, SITEMAP_MAX_URLS - urls.length)) {
    const loc = `${base}/help/${a.locale}/a/${encodeURIComponent(String(a.slug))}`;
    const lastmod = a.updated_at ? `<lastmod>${escapeHtml(String(a.updated_at))}</lastmod>` : '';
    urls.push(`<url><loc>${escapeHtml(loc)}</loc>${lastmod}</url>`);
  }

  return res.send(
    `<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urls.join('')}</urlset>`,
  );
});

publicKbRouter.get('/help/:locale', async (req: Request, res: Response) => {
  const config = configOf(req);
  const rawLocale = paramStr(req.params.locale);
  const locale = await helpLocaleOf(config, rawLocale);
  if (rawLocale !== locale) {
    return res.redirect(302, `/help/${locale}`);
  }
  const workspaceId = await resolveWorkspaceForHost(config, req);
  if (!workspaceId) {
    return res.status(404).send(renderShell({
      title: 'Help center not found',
      description: '',
      canonical: `${getRequestHostUrl(req)}/help/${locale}`,
      locale,
      hreflangs: [],
      bodyHtml: '<h1>Help center not found</h1><p>This domain is not connected to a workspace.</p>',
      status: 404,
    }));
  }

  const supabase = getServiceClient(config);
  const { data: cats, error: catsError } = await supabase
    .from('knowledge_base_categories')
    .select('id, name, slug, description, icon, sort_order')
    .eq('workspace_id', workspaceId)
    .order('sort_order', { ascending: true });

  const kbLock = await resolveKbLock(config, workspaceId);
  const { data: featured, error: featuredError } = await publicArticles(config, workspaceId, 'title, slug, excerpt', kbLock)
    .order('sort_order', { ascending: true })
    .limit(12);
  if (catsError || featuredError) return sendUnavailablePage(req, res, locale, 'help index', catsError || featuredError);


  const base = getRequestHostUrl(req);
  const canonical = `${base}/help/${locale}`;
  const catCards = ((cats || []) as KbCategoryRow[])
    .map((c) =>
      `<a class="kb-card" href="/help/${locale}/c/${escapeAttr(c.slug)}">
         <div class="kb-card-title">${escapeHtml(c.name)}</div>
         ${c.description ? `<div class="kb-card-excerpt">${escapeHtml(c.description)}</div>` : ''}
       </a>`,
    )
    .join('');
  const featuredCards = ((featured || []) as KbArticleRow[])
    .map((a) =>
      `<a class="kb-card" href="/help/${locale}/a/${escapeAttr(a.slug)}">
         <div class="kb-card-title">${escapeHtml(a.title)}</div>
         ${a.excerpt ? `<div class="kb-card-excerpt">${escapeHtml(a.excerpt)}</div>` : ''}
       </a>`,
    )
    .join('');

  const titles: Record<Locale, string> = {
    en: 'Help center',
    fa: 'مرکز راهنما',
    tr: 'Yardım merkezi',
  };
  const searchPlaceholders: Record<Locale, string> = {
    en: 'Search articles…',
    fa: 'جست‌وجو در مقالات…',
    tr: 'Makalelerde ara…',
  };
  const noContent: Record<Locale, string> = {
    en: 'No articles published yet.',
    fa: 'هنوز مقاله‌ای منتشر نشده است.',
    tr: 'Henüz yayımlanmış makale yok.',
  };

  const body = `
    <h1>${escapeHtml(titles[locale])}</h1>
    <form class="kb-search-form" method="get" action="/help/${locale}/search">
      <input type="search" name="q" placeholder="${escapeAttr(searchPlaceholders[locale])}" />
    </form>
    ${catCards || featuredCards ? '' : `<p class="kb-empty">${escapeHtml(noContent[locale])}</p>`}
    ${catCards}
    ${featuredCards}
  `;

  return res.status(200).send(renderShell({
    title: titles[locale],
    description: titles[locale],
    canonical,
    locale,
    hreflangs: buildHreflangs(req, (l) => `/help/${l}`),
    jsonLd: {
      '@context': 'https://schema.org',
      '@type': 'CollectionPage',
      name: titles[locale],
      url: canonical,
      inLanguage: locale,
    },
    bodyHtml: body,
    brand: await helpCenterBrand(config, workspaceId, locale),
  }));
});

publicKbRouter.get('/help/:locale/c/:slug', async (req: Request, res: Response) => {
  const config = configOf(req);
  const rawLocale = paramStr(req.params.locale);
  const locale = await helpLocaleOf(config, rawLocale);
  if (rawLocale !== locale) return res.redirect(302, `/help/${locale}/c/${req.params.slug}`);

  const workspaceId = await resolveWorkspaceForHost(config, req);
  if (!workspaceId) return res.status(404).send('Not found');

  const supabase = getServiceClient(config);
  if (isImpossibleSlug(req.params.slug)) return res.status(404).send('Not found');
  const { data: catRows, error: catError } = await supabase
    .from('knowledge_base_categories')
    .select('id, name, slug, description')
    .eq('workspace_id', workspaceId)
    .eq('slug', req.params.slug);
  if (catError) return sendUnavailablePage(req, res, locale, 'help category', catError);

  const cat = ((catRows && catRows[0]) || null) as (KbCategoryRow & { name: string; slug: string }) | null;
  if (!cat) return res.status(404).send('Not found');

  const kbLock = await resolveKbLock(config, workspaceId);
  const { data: arts, error: artsError } = await publicArticles(config, workspaceId, 'title, slug, excerpt', kbLock)
    .in('category_id', ((catRows || []) as KbCategoryRow[]).map((c) => c.id))
    .order('sort_order', { ascending: true });
  if (artsError) return sendUnavailablePage(req, res, locale, 'help category', artsError);


  const base = getRequestHostUrl(req);
  const canonical = `${base}/help/${locale}/c/${cat.slug}`;
  const cards = ((arts || []) as KbArticleRow[])
    .map((a) =>
      `<a class="kb-card" href="/help/${locale}/a/${escapeAttr(a.slug)}">
         <div class="kb-card-title">${escapeHtml(a.title)}</div>
         ${a.excerpt ? `<div class="kb-card-excerpt">${escapeHtml(a.excerpt)}</div>` : ''}
       </a>`,
    )
    .join('');

  const body = `
    <nav class="kb-breadcrumb" aria-label="Breadcrumb">
      <a href="/help/${locale}">${escapeHtml(locale === 'fa' ? 'مرکز راهنما' : locale === 'tr' ? 'Yardım merkezi' : 'Help center')}</a>
      &nbsp;/&nbsp;${escapeHtml(cat.name)}
    </nav>
    <h1>${escapeHtml(cat.name)}</h1>
    ${cat.description ? `<p>${escapeHtml(cat.description)}</p>` : ''}
    ${cards || '<p class="kb-empty">—</p>'}
  `;

  return res.status(200).send(renderShell({
    title: cat.name,
    description: cat.description || cat.name,
    canonical,
    locale,
    hreflangs: buildHreflangs(req, (l) => `/help/${l}/c/${cat.slug}`),
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: cat.name,
        url: canonical,
        inLanguage: locale,
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Help', item: `${base}/help/${locale}` },
          { '@type': 'ListItem', position: 2, name: cat.name, item: canonical },
        ],
      },
    ],
    bodyHtml: body,
    brand: await helpCenterBrand(config, workspaceId, locale),
  }));
});

publicKbRouter.get('/help/:locale/a/:slug', async (req: Request, res: Response) => {
  const config = configOf(req);
  const rawLocale = paramStr(req.params.locale);
  const locale = await helpLocaleOf(config, rawLocale);
  if (rawLocale !== locale) return res.redirect(302, `/help/${locale}/a/${req.params.slug}`);

  const workspaceId = await resolveWorkspaceForHost(config, req);
  if (!workspaceId) return res.status(404).send('Not found');

  const supabase = getServiceClient(config);
  // A locked article (simple billing phase 4) is not found.
  const kbLock = await resolveKbLock(config, workspaceId);
  const { data: articleRows, error: articleError } = isImpossibleSlug(req.params.slug) ? { data: null, error: null } : await publicArticles(
    config, workspaceId, 'id, title, slug, excerpt, content, locale, updated_at, category_id', kbLock,
  )
    .eq('slug', req.params.slug)
    .order('updated_at', { ascending: false })
    .limit(1);
  if (articleError) return sendUnavailablePage(req, res, locale, 'help article', articleError);
  const article = ((articleRows && articleRows[0]) || null) as (KbArticleRow & { title: string; slug: string }) | null;
  // Persian dates: Jalali in the Iranian edition (and while unknown, as
  // before), Gregorian in the International one.
  const persianDateTag = (await getPlatformEditionOrNull(config)) === 'international' ? 'fa-IR-u-ca-gregory' : 'fa-IR';


  if (!article) return res.status(404).send(renderShell({
    title: ARTICLE_NOT_FOUND[locale].title,
    description: '',
    canonical: `${getRequestHostUrl(req)}/help/${locale}/a/${req.params.slug}`,
    locale,
    hreflangs: [],
    bodyHtml: `<h1>${escapeHtml(ARTICLE_NOT_FOUND[locale].title)}</h1><p>${escapeHtml(ARTICLE_NOT_FOUND[locale].text)}</p>
      <p><a href="/help/${locale}">${escapeHtml(ARTICLE_NOT_FOUND[locale].back)}</a></p>`,
    brand: await helpCenterBrand(config, workspaceId, locale),
    status: 404,
  }));

  let category: { name: string; slug: string } | null = null;
  if (article.category_id) {
    const { data: c } = await supabase
      .from('knowledge_base_categories')
      .select('name, slug')
      .eq('id', article.category_id)
      .maybeSingle();
    category = c as { name: string; slug: string } | null;
  }

  const base = getRequestHostUrl(req);
  const canonical = `${base}/help/${locale}/a/${article.slug}`;
  const description = cutText(article.excerpt || article.title || '', 160);

  const body = `
    <nav class="kb-breadcrumb" aria-label="Breadcrumb">
      <a href="/help/${locale}">${escapeHtml(locale === 'fa' ? 'مرکز راهنما' : locale === 'tr' ? 'Yardım merkezi' : 'Help center')}</a>
      ${category ? `&nbsp;/&nbsp;<a href="/help/${locale}/c/${escapeAttr(category.slug)}">${escapeHtml(category.name)}</a>` : ''}
    </nav>
    <h1>${escapeHtml(article.title)}</h1>
    <div class="kb-meta">${article.updated_at ? escapeHtml(new Date(article.updated_at).toLocaleDateString(locale === 'fa' ? persianDateTag : locale === 'tr' ? 'tr-TR' : 'en-US')) : ''}</div>
    <article>${sanitizeKbArticleHtml(article.content)}</article>
  `;

  return res.status(200).send(renderShell({
    title: article.title,
    description,
    canonical,
    locale,
    hreflangs: buildHreflangs(req, (l) => `/help/${l}/a/${article.slug}`),
    jsonLd: [
      {
        '@context': 'https://schema.org',
        '@type': 'Article',
        headline: article.title,
        description,
        inLanguage: locale,
        dateModified: article.updated_at,
        mainEntityOfPage: canonical,
      },
      {
        '@context': 'https://schema.org',
        '@type': 'BreadcrumbList',
        itemListElement: [
          { '@type': 'ListItem', position: 1, name: 'Help', item: `${base}/help/${locale}` },
          ...(category ? [{ '@type': 'ListItem', position: 2, name: category.name, item: `${base}/help/${locale}/c/${category.slug}` }] : []),
          { '@type': 'ListItem', position: category ? 3 : 2, name: article.title, item: canonical },
        ],
      },
    ],
    bodyHtml: body,
    brand: await helpCenterBrand(config, workspaceId, locale),
  }));
});

const SEARCH_BUSY: Record<Locale, string> = {
  en: 'Search is busy right now. Please try again in a few seconds.',
  fa: 'جست‌وجو الان شلوغ است. چند ثانیهٔ دیگر دوباره امتحان کنید.',
  tr: 'Arama şu anda yoğun. Birkaç saniye sonra yeniden deneyin.',
};

/** What was typed in the help center's search. A control character is a space (a NUL failed the database read). */
const helpSearchQuery = (req: Request): string =>
  typeof req.query.q === 'string' ? cutText(kbSearchText(req.query.q).trim(), 200) : '';

/** The search page: its box with what was typed, over the cards found; without any, `note`. */
function renderSearchPage(req: Request, locale: Locale, q: string, found: { cards?: string; note: string; busy?: boolean; brand?: HelpCenterBrand | null }): string {
  const placeholder = locale === 'fa' ? 'جست‌وجو در مقالات…' : locale === 'tr' ? 'Makalelerde ara…' : 'Search articles…';
  const heading = locale === 'fa' ? 'نتایج جست‌وجو' : locale === 'tr' ? 'Arama sonuçları' : 'Search results';
  const path = (l: Locale) => `/help/${l}/search${q ? `?q=${encodeURIComponent(q)}` : ''}`;
  return renderShell({
    title: q ? `${heading}: ${q}` : heading,
    description: heading,
    canonical: `${getRequestHostUrl(req)}${path(locale)}`,
    locale,
    hreflangs: buildHreflangs(req, path),
    noindex: found.busy,
    bodyHtml: `
    <nav class="kb-breadcrumb" aria-label="Breadcrumb">
      <a href="/help/${locale}">${escapeHtml(locale === 'fa' ? 'مرکز راهنما' : locale === 'tr' ? 'Yardım merkezi' : 'Help center')}</a>
    </nav>
    <h1>${escapeHtml(heading)}</h1>
    <form class="kb-search-form" method="get" action="/help/${locale}/search">
      <input type="search" name="q" value="${escapeAttr(q)}" placeholder="${escapeAttr(placeholder)}" />
    </form>
    ${found.cards || `<p class="kb-empty">${escapeHtml(found.note)}</p>`}
  `,
    brand: found.brand,
  });
}

/**
 * A search over a limit is still a reader's web page: the one of a busy
 * search, with 429. It reads nothing (no workspace, no logo), as the limits
 * are there to save those reads.
 */
function searchOverLimitAsPage(req: Request, res: Response, next: NextFunction): void {
  const page: TooManyPage = (retryAfter) => {
    const locale = normalizeLocale(paramStr(req.params.locale));
    res.setHeader('Retry-After', String(retryAfter));
    res.status(429).send(renderSearchPage(req, locale, helpSearchQuery(req), { note: SEARCH_BUSY[locale], busy: true }));
  };
  res.locals.tooManyPage = page;
  next();
}

// The one help page that reads every article's text: under the widget
// search's limits (the other pages have none, search engines read them). The
// per-address one comes first: the ceiling is one counter for everybody, the
// widget's knowledge base included, and counts only admitted requests.
publicKbRouter.get('/help/:locale/search', searchOverLimitAsPage, publicKbRateLimiter, publicKbGlobalCeiling, async (req: Request, res: Response) => {
  const config = configOf(req);
  const rawLocale = paramStr(req.params.locale);
  const locale = await helpLocaleOf(config, rawLocale);
  if (rawLocale !== locale) {
    const q = typeof req.query.q === 'string' ? req.query.q : '';
    return res.redirect(302, `/help/${locale}/search${q ? `?q=${encodeURIComponent(q)}` : ''}`);
  }

  const workspaceId = await resolveWorkspaceForHost(config, req);
  if (!workspaceId) return res.status(404).send('Not found');

  const q = helpSearchQuery(req);
  let results: KbArticleRow[] = [];
  let busy = false;
  // One phrase, as the help center always searched (the word search is the
  // t1/t2 widget's, `match=words` on /api/widget/kb/search).
  const like = kbSearchPhrase(q);
  if (q.length >= 2 && like) {
    const kbLock = await resolveKbLock(config, workspaceId);
    const columns = 'id, title, slug, excerpt, locale';
    // Folded on both sides (V-30), as the widget searches.
    const found = await withKbSearchSlot(workspaceId, async () => {
      const folded = await kbFoldedSearch<KbArticleRow>(config, workspaceId, columns, kbLock, [q], { content: true }, 20);
      return folded ?? await publicArticles(config, workspaceId, columns, kbLock)
        .or(`title.ilike.${like},excerpt.ilike.${like},content.ilike.${like}`)
        .limit(20);
    });
    if (found?.error) return sendUnavailablePage(req, res, locale, 'help search', found.error);
    busy = !found;
    results = (found?.data as KbArticleRow[] | null | undefined) || [];
  }

  const none = locale === 'fa' ? 'نتیجه‌ای یافت نشد.' : locale === 'tr' ? 'Sonuç bulunamadı.' : 'No results.';
  const cards = results
    .map((r) =>
      `<a class="kb-card" href="/help/${locale}/a/${escapeAttr(r.slug)}">
         <div class="kb-card-title">${escapeHtml(r.title)}</div>
         ${r.excerpt ? `<div class="kb-card-excerpt">${escapeHtml(r.excerpt)}</div>` : ''}
       </a>`,
    )
    .join('');

  if (busy) res.setHeader('Retry-After', String(KB_SEARCH_RETRY_SECONDS));
  return res.status(busy ? 503 : 200).send(renderSearchPage(req, locale, q, {
    cards,
    note: busy ? SEARCH_BUSY[locale] : none,
    busy,
    brand: await helpCenterBrand(config, workspaceId, locale),
  }));
});
