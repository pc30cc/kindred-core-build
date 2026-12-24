/**
 * Public Knowledge Base API client (SPA-side).
 * Hits the same endpoints used by the widget so the SSR + SPA paths stay
 * in sync. Workspace is resolved server-side from the request Host header.
 *
 * A read that fails throws, so a page can say so and ask again (HelpUnavailable):
 * null and [] are answers, "there is none".
 */
import { API_BASE } from './api';

export interface KbCategory {
  id: string;
  name: string;
  slug: string;
  description?: string | null;
  icon?: string | null;
  sort_order?: number | null;
  /** Its published articles; missing when the server could not count them. */
  article_count?: number;
}

export interface KbArticleSummary {
  title: string;
  slug: string;
  excerpt?: string | null;
}

/** An article in a list of the whole help center. */
export interface KbListedArticle extends KbArticleSummary {
  id: string;
  category_id?: string | null;
}

/** What the front page shows. */
export interface KbIndex {
  categories: KbCategory[];
  /** The first page of the published articles, those of a category among them. */
  articles: KbListedArticle[];
  /** Where the next page starts; null when `articles` are all of them. */
  nextOffset: number | null;
  /** All published articles. */
  total: number;
}

export interface KbArticle extends KbArticleSummary {
  id: string;
  content: string;
  locale: string;
  updated_at: string | null;
  category_id?: string | null;
}

export interface KbSearchResult {
  title: string;
  slug: string;
  excerpt?: string | null;
  score?: number;
}

function workspaceIdFromMeta(): string | null {
  // The SSR public KB pages do not embed workspace_id. The widget endpoints
  // require it explicitly. SPA navigations on /help/:locale/... only happen
  // *after* an SSR-rendered first paint where the workspace is already
  // bound to the host. We expose the resolved workspace_id via a small
  // public bootstrap endpoint that uses the same host→workspace mapping.
  // Here we read it from a meta tag the SSR layer (or a follow-up patch)
  // can emit; if absent we fall back to a network lookup.
  if (typeof document === 'undefined') return null;
  const m = document.querySelector('meta[name="x-workspace-id"]');
  return m?.getAttribute('content') || null;
}

/** The answer of a read; null when there is none (404, or 400: an address nothing can have). Any other failure throws. */
async function read<T>(url: string, signal?: AbortSignal): Promise<T | null> {
  const r = await fetch(url, { credentials: 'include', ...(signal ? { signal } : {}) });
  if (r.status === 404 || r.status === 400) return null;
  if (!r.ok) throw new Error(`help_center_http_${r.status}`);
  return (await r.json()) as T;
}

let cachedWorkspaceId: string | null = null;
let cachedHostLookup: Promise<{ workspaceId: string | null; platform: boolean }> | null = null;

/** The host probe, answered once per page: the workspace bound to the host, and whether it is the platform's own. */
function lookupHelpHost(): Promise<{ workspaceId: string | null; platform: boolean }> {
  if (cachedHostLookup) return cachedHostLookup;
  // Lightweight host→workspace probe; returns 404 if host is not bound.
  const lookup = read<{ workspace_id?: string; platform?: boolean }>(`${API_BASE}/api/widget/kb/help-host`)
    .then((data) => ({ workspaceId: data?.workspace_id || null, platform: data?.platform === true }));
  cachedHostLookup = lookup;
  // Kept only once answered: the next read asks again.
  lookup.catch(() => { if (cachedHostLookup === lookup) cachedHostLookup = null; });
  return lookup;
}

/** A page load of its own, for a test. */
export function __resetKbApiForTests(): void {
  cachedWorkspaceId = null;
  cachedHostLookup = null;
}

async function resolveWorkspaceId(): Promise<string | null> {
  if (cachedWorkspaceId) return cachedWorkspaceId;
  const fromMeta = workspaceIdFromMeta();
  if (fromMeta) { cachedWorkspaceId = fromMeta; return fromMeta; }
  cachedWorkspaceId = (await lookupHelpHost()).workspaceId;
  return cachedWorkspaceId;
}

/**
 * Whether this help center is the platform's own (its own workspace's): only
 * that one wears the platform's uploaded logo (HelpBrandHead), as on the
 * server-rendered pages. False when the host is bound to no workspace, or
 * while that cannot be read: the logo is decoration.
 */
export async function isPlatformHelpCenter(): Promise<boolean> {
  return lookupHelpHost().then((host) => host.platform, () => false);
}

function buildUrl(path: string, params: Record<string, string | number>): string {
  const sp = new URLSearchParams();
  for (const [k, v] of Object.entries(params)) {
    if (v != null && v !== '') sp.set(k, String(v));
  }
  return `${API_BASE}${path}?${sp.toString()}`;
}

export async function fetchKbCategories(locale: string): Promise<KbCategory[]> {
  const workspace_id = await resolveWorkspaceId();
  if (!workspace_id) return [];
  const data = await read<{ categories?: KbCategory[] }>(buildUrl('/api/widget/kb/categories', { workspace_id, locale }));
  return data?.categories || [];
}

/** The categories and the first articles, one read. */
export async function fetchKbIndex(locale: string): Promise<KbIndex> {
  const workspace_id = await resolveWorkspaceId();
  if (!workspace_id) return { categories: [], articles: [], nextOffset: null, total: 0 };
  const data = await read<{ categories?: KbCategory[]; articles?: KbListedArticle[]; article_total?: number }>(
    buildUrl('/api/widget/kb/categories', { workspace_id, locale }),
  );
  const articles = data?.articles || [];
  const total = data?.article_total ?? articles.length;
  return {
    categories: data?.categories || [],
    articles,
    nextOffset: total > articles.length ? articles.length : null,
    total,
  };
}

/** The page of published articles that starts at `offset`. */
export async function fetchKbArticlesPage(locale: string, offset: number): Promise<{ articles: KbListedArticle[]; nextOffset: number | null }> {
  const workspace_id = await resolveWorkspaceId();
  if (!workspace_id) return { articles: [], nextOffset: null };
  const data = await read<{ articles?: KbListedArticle[]; next_offset?: number | null }>(
    buildUrl('/api/widget/kb/articles', { workspace_id, locale, offset, limit: 100 }),
  );
  return { articles: data?.articles || [], nextOffset: data?.next_offset ?? null };
}

/** A category's articles; the server reads the workspace from the host. */
export async function fetchKbCategoryArticles(locale: string, slug: string): Promise<KbArticleSummary[]> {
  const data = await read<{ articles?: KbArticleSummary[] }>(buildUrl('/api/widget/kb/category-articles', { locale, slug }));
  return data?.articles || [];
}

export async function fetchKbArticle(locale: string, slug: string): Promise<KbArticle | null> {
  const workspace_id = await resolveWorkspaceId();
  if (!workspace_id) return null;
  const data = await read<{ article?: KbArticle }>(buildUrl('/api/widget/kb/article', { workspace_id, locale, slug }));
  return data?.article || null;
}

export async function searchKbArticles(
  locale: string,
  query: string,
  limit = 20,
  signal?: AbortSignal,
): Promise<KbSearchResult[]> {
  if (!query.trim()) return [];
  const workspace_id = await resolveWorkspaceId();
  if (!workspace_id) return [];
  const data = await read<{ results?: KbSearchResult[] }>(buildUrl('/api/widget/kb/search', { workspace_id, locale, q: query, limit }), signal);
  return data?.results || [];
}