/**
 * Phase 6-S5-R4 — Private Knowledge Base CRUD.
 *
 * Knowledge Base is a CORE product and is ALWAYS available: there is NO
 * `knowledge_base` plan/module/feature check on any route in this file, and
 * no route may ever return `knowledge_base_plan_required`.
 *
 * These routes are the ONLY supported write path for the dashboard; they
 * enforce authentication, workspace membership, granular workspace role
 * permissions and resource ownership before touching the database.
 *
 * NO AI dependency: nothing here calls an AI provider, the AI Agent API,
 * or the indexing pipeline. Indexing happens asynchronously from a neutral
 * database event (see the knowledge_base_change_events outbox).
 */
import { randomBytes } from 'node:crypto';
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { readRows } from '../lib/pagedRows.js';
import { authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import {
  checkKnowledgeBasePermission,
  checkKnowledgeBasePermissionDetailed,
  type KnowledgeBasePermission,
} from '../services/knowledge-base/access.js';
import {
  forgetKbLock,
  isKbArticleLocked,
  kbArticleLockedBody,
  resolveKbLock,
} from '../services/knowledge-base/locks.js';
import type { KbQuotaAllow } from '../services/billing/kbArticleQuota.js';
import { insertWithinPlanLimit } from '../services/billing/planLimitedInsert.js';
import { KB_TITLE_MAX, kbArticleSlug, kbSlugHasName } from '../../shared/kbArticleSlug.js';

export const knowledgeBaseRouter: Router = express.Router();

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** The values of `public.article_status`. */
export const KB_ARTICLE_STATUSES = ['draft', 'published', 'archived'] as const;

const articleInputSchema = z.object({
  title: z.string().trim().min(1).max(KB_TITLE_MAX),
  // Empty or absent: made from the title (withFreeSlug).
  slug: z.string().trim().max(300).default(''),
  content: z.string().max(500_000).default(''),
  excerpt: z.string().max(2_000).default(''),
  locale: z.string().trim().min(2).max(10),
  status: z.enum(KB_ARTICLE_STATUSES).default('draft'),
  category_id: z.string().uuid().nullable().optional().default(null),
  visible_in_widget: z.boolean().optional().default(true),
  // The member shown as the article's author in the widget (migration 276).
  // Absent on create: its creator; null: no author shown.
  author_user_id: z.string().uuid().nullable().optional(),
});
const articlePatchSchema = articleInputSchema.partial().extend({
  // The `updated_at` of the version the edit was made on: saved since by
  // someone else, 409 article_changed. Absent (an older panel): not checked.
  expected_updated_at: z.string().datetime({ offset: true }).optional(),
});

const categoryInputSchema = z.object({
  name: z.string().trim().min(1).max(200),
  slug: z.string().trim().min(1).max(200),
  description: z.string().max(2_000).nullable().optional(),
  icon: z.string().max(64).nullable().optional(),
  locale: z.string().trim().min(2).max(10),
  sort_order: z.number().int().min(0).max(10_000).optional(),
});
const categoryPatchSchema = categoryInputSchema.partial();

/**
 * Auth → membership → granular KB permission.
 *
 * NO plan/entitlement lookup happens here — Knowledge Base availability does
 * not depend on a subscription. Platform super-admins skip the granular
 * permission check.
 */
async function guard(
  req: Request,
  res: Response,
  workspaceId: unknown,
  permission?: KnowledgeBasePermission,
): Promise<{ config: ServerConfig; workspaceId: string; userId: string; isAdmin: boolean } | null> {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return null;
  const config = serverConfigOf(req);
  if (permission && !auth.isAdmin) {
    const permDenial = await checkKnowledgeBasePermission(
      config, workspaceId as string, auth.userId, permission,
    );
    if (permDenial) {
      res.status(403).json(permDenial);
      return null;
    }
  }
  return {
    config,
    workspaceId: workspaceId as string,
    userId: auth.userId,
    isAdmin: auth.isAdmin,
  };
}

/**
 * Publishing is a separate permission from editing. Returns true when the
 * response has already been written (caller must return).
 */
async function denyIfCannotPublish(
  g: { config: ServerConfig; workspaceId: string; userId: string; isAdmin: boolean },
  status: string | undefined,
  res: Response,
): Promise<boolean> {
  if (status !== 'published' || g.isAdmin) return false;
  const denial = await checkKnowledgeBasePermission(
    g.config, g.workspaceId, g.userId, 'can_publish_knowledge_base',
  );
  if (!denial) return false;
  res.status(403).json(denial);
  return true;
}

function workspaceIdOf(req: Request): unknown {
  return (
    (req.query.workspaceId as string | undefined) ??
    (req.query.workspace_id as string | undefined) ??
    (req.body as { workspaceId?: string } | undefined)?.workspaceId
  );
}

/** Confirms a resource belongs to the caller's workspace before mutating it. */
async function assertOwnership(
  config: ServerConfig,
  table: 'knowledge_base_articles' | 'knowledge_base_categories',
  id: string,
  workspaceId: string,
  res: Response,
): Promise<boolean> {
  if (!UUID_RE.test(id)) {
    res.status(400).json({ error: 'invalid_id' });
    return false;
  }
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from(table)
    .select('workspace_id')
    .eq('id', id)
    .maybeSingle();
  if (error) {
    res.status(500).json({ error: 'lookup_failed' });
    return false;
  }
  if (!data || (data as { workspace_id: string }).workspace_id !== workspaceId) {
    res.status(404).json({ error: 'not_found' });
    return false;
  }
  return true;
}

/**
 * Plan quota for Knowledge Base articles.
 *
 * The Knowledge Base MODULE itself stays ungated (core product) — only the
 * NUMBER of stored articles is capped, exactly like Contacts. Canonical key:
 * `max_kb_articles`; legacy fallbacks `ai_kb_max_articles` / `kb_articles`
 * are read only when the canonical key is absent. `-1` (or no plan limit at
 * all) = unlimited. Occupancy semantics: deleting an article frees capacity.
 *
 * Fail-closed: an unreadable plan or an unreadable count denies with a
 * retryable 503 rather than silently allowing an over-quota insert.
 * Returns null when the response has already been written, else the quota the
 * article is then written under (planLimitedInsert.ts counts again as it
 * writes).
 */
async function enforceArticleQuota(
  g: { config: ServerConfig; workspaceId: string },
  res: Response,
): Promise<KbQuotaAllow | null> {
  const { resolveKbArticleQuota, isKbQuotaDenied } = await import('../services/billing/kbArticleQuota.js');
  const quota = await resolveKbArticleQuota(g.config, g.workspaceId);
  if (!isKbQuotaDenied(quota)) return quota;
  res.status(quota.status).json(quota.body);
  return null;
}

/** Whether the article is locked by the plan (fail open: unreadable = not locked). */
async function isLockedArticle(
  g: { config: ServerConfig; workspaceId: string },
  articleId: string,
): Promise<boolean> {
  const kbLock = await resolveKbLock(g.config, g.workspaceId);
  if (!kbLock.active) return false;
  const { data, error } = await getServiceClient(g.config)
    .from('knowledge_base_articles')
    .select('id, created_at')
    .eq('id', articleId)
    .eq('workspace_id', g.workspaceId)
    .maybeSingle();
  if (error || !data) return false;
  return isKbArticleLocked(kbLock, data as { id: string; created_at: string | null });
}

/** Whether `userId` is a member of the workspace (the only people an article may name as its author). */
async function isWorkspaceMember(config: ServerConfig, workspaceId: string, userId: string): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('workspace_members')
    .select('user_id')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`member lookup failed: ${error.message}`);
  return !!data;
}

/**
 * The `author_user_id` to write. On create, absent means the creator (when
 * they are a member: a platform admin working in the workspace is not
 * named); on update, absent means unchanged. null clears it. A uuid must be
 * a member of the workspace: otherwise 400 invalid_author (written here;
 * `false` = the response is sent).
 */
async function resolveArticleAuthor(
  g: { config: ServerConfig; workspaceId: string; userId: string },
  value: string | null | undefined,
  onCreate: boolean,
  res: Response,
): Promise<{ author: string | null | undefined } | false> {
  if (value === undefined) {
    if (!onCreate) return { author: undefined };
    // The creator by default: a failed lookup names nobody rather than
    // refusing an article nobody asked an author for.
    const member = await isWorkspaceMember(g.config, g.workspaceId, g.userId).catch(() => false);
    return { author: member ? g.userId : null };
  }
  try {
    if (value === null) return { author: null };
    const id = value.toLowerCase();
    if (await isWorkspaceMember(g.config, g.workspaceId, id)) return { author: id };
    res.status(400).json({ error: 'invalid_author' });
    return false;
  } catch {
    res.status(500).json({ error: 'author_lookup_failed' });
    return false;
  }
}

/** A database before migration 276 has no author column (direct driver 42703, PostgREST PGRST204). */
function isMissingAuthorColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  if (!error) return false;
  return error.code === '42703' || (error.code === 'PGRST204' && /author_user_id/.test(String(error.message || '')));
}

/** A row's unique value is another row's: here, the slug in its language. */
const isTaken = (error: { code?: string } | null | undefined): boolean => error?.code === '23505';

/**
 * Writes an article under the slug of its title: the slug itself, else with a
 * number, else with a tail of its own. A title without a letter or digit
 * gets `article-<tail>`.
 */
async function withFreeSlug<R extends { error: { code?: string } | null }>(
  title: string,
  write: (slug: string) => Promise<R>,
): Promise<R> {
  const tail = () => randomBytes(4).toString('hex');
  const base = kbArticleSlug(title);
  if (!base) return write(`article-${tail()}`);
  for (const slug of [base, `${base}-2`, `${base}-3`]) {
    const result = await write(slug);
    if (!isTaken(result.error)) return result;
  }
  return write(`${base}-${tail()}`);
}

// ─── Articles ───


export interface ArticleFeedbackCounts {
  helpful: number;
  neutral: number;
  notHelpful: number;
}

/**
 * Votes per article (public.kb_article_feedback): 'up' helpful, 'down' not
 * helpful, and 'neutral' (the middle face a template may draw; the CHECK
 * accepts it from migration 275) counted on its own, so a vote moved from up
 * to neutral shows somewhere. Any other value counts nowhere.
 */
export function countArticleFeedback(
  rows: ReadonlyArray<{ article_id: string; rating: string | null }>,
): Record<string, ArticleFeedbackCounts> {
  const counts: Record<string, ArticleFeedbackCounts> = {};
  for (const row of rows) {
    const c = (counts[row.article_id] ||= { helpful: 0, neutral: 0, notHelpful: 0 });
    if (row.rating === 'up') c.helpful++;
    else if (row.rating === 'neutral') c.neutral++;
    else if (row.rating === 'down') c.notHelpful++;
  }
  return counts;
}

/**
 * What the caller may do here, by the checks the writes below make: `manage`
 * (articles and categories), `publish`, and `sources` (the Q&A and the files,
 * whose own routes take them from the owner and the admins). The panel shows
 * its buttons by it. A permission that could not be read is a 503, never a "no".
 */
knowledgeBaseRouter.get('/permissions', async (req: Request, res: Response) => {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceIdOf(req));
  if (!auth) return;
  if (auth.isAdmin) return res.json({ manage: true, publish: true, sources: true });
  const [manage, publish] = await Promise.all(
    (['can_manage_knowledge_base', 'can_publish_knowledge_base'] as const).map((permission) =>
      checkKnowledgeBasePermissionDetailed(serverConfigOf(req), workspaceIdOf(req) as string, auth.userId, permission)),
  );
  if (manage === 'unavailable' || publish === 'unavailable') {
    return res.status(503).json({ error: 'permission_check_unavailable', retryable: true });
  }
  return res.json({
    manage: manage === 'granted',
    publish: publish === 'granted',
    sources: auth.role === 'owner' || auth.role === 'admin',
  });
});

/** Articles of one page of the list. */
const ARTICLES_PAGE = 500;

/**
 * One page of the articles, the last edited first, from `offset` (0) on.
 * `has_more` says whether older ones follow.
 */
knowledgeBaseRouter.get('/articles', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req));
  if (!g) return;
  const locale = typeof req.query.locale === 'string' ? req.query.locale : undefined;
  const status = typeof req.query.status === 'string' ? req.query.status : undefined;
  if (status && status !== 'all' && !(KB_ARTICLE_STATUSES as readonly string[]).includes(status)) {
    return res.status(400).json({ error: 'invalid_status' });
  }
  const search = typeof req.query.search === 'string' ? req.query.search.slice(0, 200) : undefined;
  const offset = /^\d{1,9}$/.test(String(req.query.offset ?? '')) ? Number(req.query.offset) : 0;

  let q = getServiceClient(g.config)
    .from('knowledge_base_articles')
    .select('*, knowledge_base_categories(name, slug)')
    .eq('workspace_id', g.workspaceId)
    .order('updated_at', { ascending: false })
    .order('id', { ascending: false })
    // One more than the page: whether another follows.
    .range(offset, offset + ARTICLES_PAGE);
  if (locale) q = q.eq('locale', locale);
  if (status && status !== 'all') q = q.eq('status', status);
  if (search) q = q.ilike('title', `%${search}%`);

  const [{ data, error }, kbLock] = await Promise.all([q, resolveKbLock(g.config, g.workspaceId)]);
  if (error) return res.status(500).json({ error: 'query_failed' });
  type ListedArticle = {
    id: string;
    created_at: string | null;
    locked?: boolean;
    feedback?: ArticleFeedbackCounts;
  };
  const rows = (data ?? []) as ListedArticle[];
  const articles = rows.slice(0, ARTICLES_PAGE);

  // Simple billing phase 4: an article over the plan's max_kb_articles is
  // listed (the owner still sees, exports and can delete it) but marked
  // locked; the editor turns read-only.
  for (const a of articles) {
    a.locked = isKbArticleLocked(kbLock, a);
  }

  // Attach helpful / neutral / not-helpful aggregate counts from the widget
  // feedback extension (public.kb_article_feedback, migration 060; neutral
  // from 275) so the operator panel can surface them later without a second
  // round-trip.
  const articleIds = articles.map((a) => a.id).filter(Boolean);
  if (articleIds.length > 0) {
    // Every vote, page by page: the data layer caps a read at
    // DATABASE_MAX_ROWS, which would undercount busy articles.
    const fsb = getServiceClient(g.config);
    const { data: feedbackRows } = await readRows<{ id: string; article_id: string; rating: string | null }>((from, to) => fsb
      .from('kb_article_feedback')
      .select('id, article_id, rating')
      .in('article_id', articleIds)
      .order('id', { ascending: true })
      .range(from, to));
    const counts = countArticleFeedback(feedbackRows);
    for (const a of articles) {
      a.feedback = counts[a.id] || { helpful: 0, neutral: 0, notHelpful: 0 };
    }
  }

  return res.json({ articles, has_more: rows.length > ARTICLES_PAGE });
});

/** One article, for the editor: whatever its place in the list. */
knowledgeBaseRouter.get('/articles/:articleId', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req));
  if (!g) return;
  const articleId = String(req.params.articleId);
  if (!UUID_RE.test(articleId)) return res.status(400).json({ error: 'invalid_id' });
  const [{ data, error }, kbLock] = await Promise.all([
    getServiceClient(g.config)
      .from('knowledge_base_articles')
      .select('*, knowledge_base_categories(name, slug)')
      .eq('id', articleId)
      .eq('workspace_id', g.workspaceId)
      .maybeSingle(),
    resolveKbLock(g.config, g.workspaceId),
  ]);
  if (error) return res.status(500).json({ error: 'query_failed' });
  if (!data) return res.status(404).json({ error: 'not_found' });
  const article = data as { id: string; created_at: string | null };
  return res.json({ article: { ...article, locked: isKbArticleLocked(kbLock, article) } });
});

knowledgeBaseRouter.post('/articles', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req), 'can_manage_knowledge_base');
  if (!g) return;
  const parsed = articleInputSchema.safeParse((req.body as { article?: unknown })?.article ?? req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_article' });
  if (await denyIfCannotPublish(g, parsed.data.status, res)) return;
  const quota = await enforceArticleQuota(g, res);
  if (!quota) return;

  if (parsed.data.category_id) {
    const ok = await assertOwnership(
      g.config, 'knowledge_base_categories', parsed.data.category_id, g.workspaceId, res,
    );
    if (!ok) return;
  }
  const author = await resolveArticleAuthor(g, parsed.data.author_user_id, true, res);
  if (!author) return;
  const { author_user_id: _requested, ...fields } = parsed.data;
  const insertRow = async (row: Record<string, unknown>) => {
    const made = await insertWithinPlanLimit(getServiceClient(g.config), 'kb_article', g.workspaceId, [row], quota.limit);
    return { made, error: made.verdict === 'error' ? made.error : null };
  };
  const insert = async (slug: string) => {
    const row = { ...fields, slug, workspace_id: g.workspaceId };
    const result = await insertRow({ ...row, author_user_id: author.author ?? null });
    // Before migration 276: the article without its author.
    return isMissingAuthorColumn(result.error) ? insertRow(row) : result;
  };
  // Hyphens alone are what a panel opened before this one made of a Persian title.
  const { made, error } = kbSlugHasName(fields.slug)
    ? await insert(fields.slug)
    : await withFreeSlug(fields.title, insert);
  if (isTaken(error)) return res.status(409).json({ error: 'slug_taken' });
  if (made.verdict === 'limit_reached') {
    const { kbArticleLimitReached } = await import('../services/billing/kbArticleQuota.js');
    const denied = kbArticleLimitReached(quota, made.used);
    return res.status(denied.status).json(denied.body);
  }
  if (made.verdict === 'error') return res.status(500).json({ error: 'insert_failed' });
  return res.status(201).json({ article: made.row });
});

knowledgeBaseRouter.patch('/articles/:articleId', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req), 'can_manage_knowledge_base');
  if (!g) return;
  const articleId = String(req.params.articleId);
  if (!(await assertOwnership(g.config, 'knowledge_base_articles', articleId, g.workspaceId, res))) return;
  // A locked article (over the plan's max_kb_articles) is read-only until
  // the plan is upgraded or older articles are deleted. DELETE stays open.
  if (await isLockedArticle(g, articleId)) return res.status(403).json(kbArticleLockedBody());

  const parsed = articlePatchSchema.safeParse((req.body as { article?: unknown })?.article ?? req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_article' });
  if (await denyIfCannotPublish(g, parsed.data.status, res)) return;
  if (parsed.data.category_id) {
    const ok = await assertOwnership(
      g.config, 'knowledge_base_categories', parsed.data.category_id, g.workspaceId, res,
    );
    if (!ok) return;
  }
  const author = await resolveArticleAuthor(g, parsed.data.author_user_id, false, res);
  if (!author) return;
  const { author_user_id: _requested, expected_updated_at: expected, ...fields } = parsed.data;
  const updateRow = (row: Record<string, unknown>) => {
    const q = getServiceClient(g.config)
      .from('knowledge_base_articles')
      .update(row)
      .eq('id', articleId)
      .eq('workspace_id', g.workspaceId);
    return (expected ? q.eq('updated_at', expected) : q).select().maybeSingle();
  };
  const update = async (slug?: string) => {
    const row = { ...fields, ...(slug === undefined ? {} : { slug }), updated_at: new Date().toISOString() };
    if (author.author === undefined) return updateRow(row);
    const result = await updateRow({ ...row, author_user_id: author.author });
    // Before migration 276: the rest of the edit, without the author.
    return isMissingAuthorColumn(result.error) ? updateRow(row) : result;
  };
  let result: Awaited<ReturnType<typeof update>>;
  if (fields.slug === '') {
    // Emptied: made from the title again, the edit's or the article's own.
    let title = fields.title;
    if (title === undefined) {
      const { data: current, error: readError } = await getServiceClient(g.config)
        .from('knowledge_base_articles')
        .select('title')
        .eq('id', articleId)
        .eq('workspace_id', g.workspaceId)
        .maybeSingle();
      if (readError) return res.status(500).json({ error: 'update_failed' });
      if (!current) return res.status(404).json({ error: 'not_found' });
      title = (current as { title: string }).title;
    }
    result = await withFreeSlug(title, update);
  } else {
    result = await update();
  }
  const { data, error } = result;
  if (isTaken(error)) return res.status(409).json({ error: 'slug_taken' });
  if (error) return res.status(500).json({ error: 'update_failed' });
  // Nothing matched: saved by someone else since `expected`, or deleted meanwhile.
  if (!data) return expected ? res.status(409).json({ error: 'article_changed' }) : res.status(404).json({ error: 'not_found' });
  return res.json({ article: data });
});

knowledgeBaseRouter.delete('/articles/:articleId', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req), 'can_manage_knowledge_base');
  if (!g) return;
  const articleId = String(req.params.articleId);
  if (!(await assertOwnership(g.config, 'knowledge_base_articles', articleId, g.workspaceId, res))) return;
  const { error } = await getServiceClient(g.config)
    .from('knowledge_base_articles')
    .delete()
    .eq('id', articleId)
    .eq('workspace_id', g.workspaceId);
  if (error) return res.status(500).json({ error: 'delete_failed' });
  // Deleting frees a slot under max_kb_articles: the next locked article
  // unlocks at once.
  forgetKbLock(g.workspaceId);
  return res.json({ deleted: true, id: articleId });
});

// ─── Categories ───

knowledgeBaseRouter.get('/categories', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req));
  if (!g) return;
  const locale = typeof req.query.locale === 'string' ? req.query.locale : undefined;
  let q = getServiceClient(g.config)
    .from('knowledge_base_categories')
    .select('*')
    .eq('workspace_id', g.workspaceId)
    .order('sort_order', { ascending: true })
    .limit(500);
  if (locale) q = q.eq('locale', locale);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: 'query_failed' });
  return res.json({ categories: data ?? [] });
});

knowledgeBaseRouter.post('/categories', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req), 'can_manage_knowledge_base');
  if (!g) return;
  const parsed = categoryInputSchema.safeParse((req.body as { category?: unknown })?.category ?? req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_category' });
  const { data, error } = await getServiceClient(g.config)
    .from('knowledge_base_categories')
    .insert({ ...parsed.data, workspace_id: g.workspaceId })
    .select()
    .single();
  if (isTaken(error)) return res.status(409).json({ error: 'slug_taken' });
  if (error) return res.status(500).json({ error: 'insert_failed' });
  return res.status(201).json({ category: data });
});

knowledgeBaseRouter.patch('/categories/:categoryId', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req), 'can_manage_knowledge_base');
  if (!g) return;
  const categoryId = String(req.params.categoryId);
  if (!(await assertOwnership(g.config, 'knowledge_base_categories', categoryId, g.workspaceId, res))) return;
  const parsed = categoryPatchSchema.safeParse((req.body as { category?: unknown })?.category ?? req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_category' });
  const { data, error } = await getServiceClient(g.config)
    .from('knowledge_base_categories')
    .update(parsed.data)
    .eq('id', categoryId)
    .eq('workspace_id', g.workspaceId)
    .select()
    .single();
  if (isTaken(error)) return res.status(409).json({ error: 'slug_taken' });
  if (error) return res.status(500).json({ error: 'update_failed' });
  return res.json({ category: data });
});

knowledgeBaseRouter.delete('/categories/:categoryId', async (req: Request, res: Response) => {
  const g = await guard(req, res, workspaceIdOf(req), 'can_manage_knowledge_base');
  if (!g) return;
  const categoryId = String(req.params.categoryId);
  if (!(await assertOwnership(g.config, 'knowledge_base_categories', categoryId, g.workspaceId, res))) return;
  const { error } = await getServiceClient(g.config)
    .from('knowledge_base_categories')
    .delete()
    .eq('id', categoryId)
    .eq('workspace_id', g.workspaceId);
  if (error) return res.status(500).json({ error: 'delete_failed' });
  return res.json({ deleted: true, id: categoryId });
});

export default knowledgeBaseRouter;
