/**
 * AI Knowledge Base Builder routes.
 *
 * Self-host, no edge functions. All work runs in this Express server, with
 * the actual crawling/AI generation handled by a separate worker process
 * that polls ai_kb_jobs (see worker/intelligence/*).
 *
 * Product rules enforced here:
 *   1. Operators NEVER provide a free-form URL. Source domain is resolved
 *      server-side from workspace_domains (preferred) or profile.website_domain.
 *   2. Module gating: knowledge_base + ai_kb_builder must both be enabled.
 *   3. Plan snapshot (limits) is captured at job creation so the worker
 *      cannot exceed limits even if the plan changes mid-job.
 *   4. Generated articles are drafts only — accepting creates a draft KB
 *      article in the existing knowledge_base_articles table; publish
 *      flips its status to 'published'.
 */

import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { requireLimit } from '../middleware/featureGating.js';
import { setTrustedGateWorkspaceId } from '../middleware/gateWorkspace.js';
import { usageFnForLimit } from '../services/billing/usageResolvers.js';
import { isGlobalAdmin } from '../middleware/adminBypass.js';
import { requireUser as requireSessionUser, authorizeWorkspaceAccess, isActiveWorkspaceMember, serverConfigOf } from '../lib/workspaceAuth.js';
import {
  checkAiKbAccess,
  readAiKbCapabilities,
  isAiKbPlanDenial,
  type AiKbAccessResult,
} from '../services/ai-kb/access.js';
import type { KnowledgeBasePermission } from '../services/knowledge-base/access.js';
import { resolveSourceDomainDetailed } from '../services/ai-kb/sourceDomain.js';
import { resolveAiKbLimitsDetailed, countJobsThisMonthDetailed } from '../services/ai-kb/limits.js';
import { readAiCreditStateDetailed, logAiKbUsage } from '../services/ai-kb/credits.js';
import { firstReadFailure } from '../services/ai-kb/readResult.js';
import { resolveKbArticleQuota, isKbQuotaDenied, kbArticleLimitReached, type KbQuotaAllow } from '../services/billing/kbArticleQuota.js';
import { isCountedLimit, isPlanLimitFunctionMissing } from '../services/billing/planLimitedInsert.js';
import {
  isKbArticleIdLocked,
  isKbArticleLockedError,
  kbArticleLockedBody,
  resolveKbLock,
} from '../services/knowledge-base/locks.js';

import { slugifyTitle, type PlanSnapshot } from '../services/ai-kb/types.js';
import { normalizeArticleHtml } from '../services/ai-kb/htmlNormalize.js';
import {
  AI_KB_JOB_COLUMNS,
  AI_KB_PAGE_COLUMNS,
  AI_KB_GENERATED_COLUMNS,
  AI_KB_GENERATED_INTERNAL_COLUMNS,
  AI_KB_EVENT_COLUMNS,
  toPublicAiKbJob,
  toPublicAiKbPage,
  toPublicAiKbGenerated,
  toPublicAiKbJobEvent,
  toPublicErrorCode,
  type AiKbJobRowLike,
  type AiKbPageRowLike,
  type AiKbGeneratedRowLike,
  type AiKbJobEventRowLike,
  toPublicAiKbVisibility,
  type AiKbLinkedArticle,
} from '../services/ai-kb/dto.js';

export const aiKbRouter: Router = express.Router();

/**
 * The service client is untyped (no generated Database schema), so rows read
 * with a column-list constant come back without a usable static shape. This
 * narrows such a result set to the DTO row shape the columns constant selects.
 */
function rowsAs<T>(rows: unknown): T[] {
  return (rows || []) as T[];
}

/** Draft row as selected by AI_KB_GENERATED_INTERNAL_COLUMNS. */
interface GeneratedDraftRow {
  id: string;
  job_id: string;
  workspace_id: string;
  title: string;
  slug: string | null;
  excerpt: string | null;
  locale: string;
  status: string;
  kb_article_id: string | null;
  content_md: string | null;
}

/**
 * Sanitized server-side logging. Internal error text never reaches the client:
 * routes respond with a stable code only (see docs/ENTITLEMENT_ARCHITECTURE.md).
 */
function logInternal(scope: string, error: unknown, context: Record<string, unknown> = {}): void {
  const message = error instanceof Error ? error.message : String(error);
  console.error(`[ai-kb] ${scope}`, JSON.stringify({ ...context, message: message.slice(0, 300) }));
}

// ─── Auth helpers (operator JWT + workspace membership) ────────

export interface AiKbAuth { userId: string; isAdmin: boolean }

/** Authenticate only. Writes 401 and returns null when the session cookie is invalid. */
async function authenticate(
  req: Request,
  res: Response,
  config: ServerConfig,
): Promise<AiKbAuth | null> {
  const userId = await requireSessionUser(req, res);
  if (!userId) return null;
  return { userId, isAdmin: await isGlobalAdmin(config, userId) };
}

/**
 * Silent membership probe used by resource-scoped routes so an unauthorized
 * cross-workspace request cannot distinguish "not found" from "forbidden".
 */
async function isAuthorizedForWorkspace(
  config: ServerConfig,
  auth: AiKbAuth,
  workspaceId: string,
): Promise<boolean> {
  if (auth.isAdmin) return true;
  // A suspended or seat-locked member is no member here: `is_workspace_member`,
  // used before, ignored both, so such a member could still read a job's
  // crawled pages and accept or publish drafts into the live knowledge base.
  return isActiveWorkspaceMember(config, workspaceId, auth.userId);
}

async function authorizeMember(
  req: Request,
  res: Response,
  _config: ServerConfig,
  workspaceId: string,
): Promise<{ userId: string; isAdmin: boolean } | null> {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return null;
  return { userId: auth.userId, isAdmin: auth.isAdmin };
}

/**
 * Full AI KB Builder gate: granular KB permission → knowledge_base module →
 * ai_assistant module → ai_kb_builder FEATURE → platform AI switch.
 *
 * Writes the canonical denial response and returns false when blocked, so no
 * provider call, job creation, KB write or credit deduction can follow.
 */
async function gateAiKb(
  res: Response,
  config: ServerConfig,
  workspaceId: string,
  auth: { userId: string; isAdmin: boolean },
  opts: { permissions?: KnowledgeBasePermission[]; route: string; customerFacing?: boolean },
): Promise<boolean> {
  const result: AiKbAccessResult = await checkAiKbAccess(config, workspaceId, {
    permissions: opts.permissions,
    isAdmin: auth.isAdmin,
    userId: auth.userId,
    route: opts.route,
    // Phase 6-S5-R4 — every /api/ai-kb route is a CUSTOMER-facing surface by
    // default, so the platform customer-visibility flag applies unless a route
    // explicitly opts out. Global admins are exempted inside the guard.
    customerFacing: opts.customerFacing ?? true,
  });
  if (result.ok) return true;
  const denial = result.denial!;
  res.status(denial.status).json(denial.body);
  return false;
}

// ──────────────────────────────────────────────────────────────
//  GET /api/ai-kb/source — resolved scan source
// ──────────────────────────────────────────────────────────────
aiKbRouter.get('/source', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = String(req.query.workspaceId || req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });

  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;

  const requestedDomainId = (req.query.domain_id as string) || undefined;

  // This is the designated upgrade-discovery surface: when the workspace is
  // not fully entitled it returns a REDACTED capability snapshot only — no
  // private source, credit or job data.
  // Phase 6-S5-R7.3 §1 — the snapshot must be computed with the SAME customer
  // context as the gate, or the UI would advertise a surface the platform has
  // hidden from customers.
  const capabilities = await readAiKbCapabilities(config, workspaceId, {
    customerFacing: !auth.isAdmin,
  });
  const entitled = await checkAiKbAccess(config, workspaceId, {
    isAdmin: auth.isAdmin,
    userId: auth.userId,
    route: 'GET /api/ai-kb/source',
    customerFacing: true,
  });
  if (!entitled.ok) {
    const denial = entitled.denial!;
    // R7.2 — the upgrade-discovery payload is only truthful when the denial is
    // AUTHORITATIVE. A 503 denial means the entitlement could not be read, and
    // rendering "upgrade required" for it would push the customer to pay for
    // something they may already own.
    if ((denial.status ?? 403) >= 500) {
      return res
        .status(denial.status)
        .json({ error: denial.body.error, retryable: true });
    }
    // Phase 6-S5-R7.3 §2 — only a PLAN denial is an upgrade path. A platform
    // kill switch, a hidden-from-customers switch or a per-workspace disable
    // cannot be resolved by buying a bigger plan, so those are returned as a
    // plain 403 with their own code and never as `upgrade_required`.
    if (!isAiKbPlanDenial(denial.body.error)) {
      return res.status(denial.status).json({
        ...denial.body,
        upgrade_required: false,
        modules: capabilities,
        is_global_admin: auth.isAdmin,
      });
    }
    return res.json({
      source: {
        domain: null, kind: null, workspace_domain_id: null,
        verified: false, is_primary: false, can_scan: false,
        reason_if_blocked: denial.body.error,
        available_domains: [],
      },
      plan: {
        slug: null,
        limits: { maxPages: 0, maxDepth: 0, jobsPerMonth: 0, maxArticles: 0, maxChars: 0, monthlyCredits: 0 },
        jobs_used_this_month: 0,
        can_start_job: false,
      },
      credits: { used: 0, limit: 0, remaining: 0, period: '' },
      modules: capabilities,
      upgrade_required: true,
      denial: denial.body,
      is_global_admin: auth.isAdmin,
    });
  }

  // Phase 6-S5-R7.3 §3 — every business-state read is fail-closed. A failed
  // read is reported as a retryable 503, never as "no domain", "Free plan",
  // "0 jobs used" or "0 credits left", all of which the customer would act on.
  const [sourceRead, limitsRead, creditsRead, jobsRead] = await Promise.all([
    resolveSourceDomainDetailed(config, workspaceId, requestedDomainId),
    resolveAiKbLimitsDetailed(config, workspaceId),
    readAiCreditStateDetailed(config, workspaceId),
    countJobsThisMonthDetailed(config, workspaceId),
  ]);
  const readFailure = firstReadFailure([sourceRead, limitsRead, creditsRead, jobsRead]);
  if (readFailure) {
    return res.status(503).json({ error: readFailure.errorCode, retryable: true });
  }
  const source = sourceRead.ok ? sourceRead.value : null!;
  const limitsInfo = limitsRead.ok ? limitsRead.value : null!;
  const credits = creditsRead.ok ? creditsRead.value : null!;
  const jobsThisMonth = jobsRead.ok ? jobsRead.value : 0;

  return res.json({
    source,
    plan: {
      slug: limitsInfo.planSlug,
      limits: limitsInfo.limits,
      unlimited: limitsInfo.unlimited,
      jobs_used_this_month: jobsThisMonth,
      can_start_job: auth.isAdmin || limitsInfo.limits.jobsPerMonth < 0 || jobsThisMonth < limitsInfo.limits.jobsPerMonth,
    },
    credits,
    modules: capabilities,
    is_global_admin: auth.isAdmin,
  });
});

// ──────────────────────────────────────────────────────────────
//  POST /api/ai-kb/jobs — create queued job (no inline crawl)
// ──────────────────────────────────────────────────────────────
const createJobSchema = z.object({
  workspaceId: z.string().uuid(),
  domain_id: z.string().uuid().optional(),
  locale: z.enum(['en', 'fa', 'tr']).optional(),
});

aiKbRouter.post('/jobs', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = createJobSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  }
  const { workspaceId, domain_id, locale } = parsed.data;

  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;

  if (!(await gateAiKb(res, config, workspaceId, auth, {
    permissions: ['can_manage_knowledge_base'],
    route: 'POST /api/ai-kb/jobs',
  }))) return;

  const sourceRead = await resolveSourceDomainDetailed(config, workspaceId, domain_id);
  if (!sourceRead.ok) {
    // Starting a scan on an unread domain state could target the wrong site.
    return res.status(503).json({ error: sourceRead.errorCode, retryable: true });
  }
  const source = sourceRead.value;
  if (!source.can_scan || !source.domain) {
    return res.status(409).json({
      error: 'no_scannable_domain',
      reason: source.reason_if_blocked || 'missing_domain',
      message: 'No verified workspace domain available for scanning. Add and verify a domain in Settings → Domains.',
    });
  }

  const limitsRead = await resolveAiKbLimitsDetailed(config, workspaceId);
  if (!limitsRead.ok) {
    // Snapshotting fallback limits onto a real job would let the worker run
    // with limits the customer never bought.
    return res.status(503).json({ error: limitsRead.errorCode, retryable: true });
  }
  const limitsInfo = limitsRead.value;

  // ── Monthly job cap enforcement ────────────────────────────
  // Route-local Super Admin bypass + shared requireLimit/usageFnForLimit.
  // The bypass is kept explicit and local (per docs/PLAN_LIMIT_ALIGNMENT.md)
  // — we do NOT add a global admin short-circuit to requireLimit.
  if (!auth.isAdmin) {
    // Evaluate the cap on the workspace authorized above.
    setTrustedGateWorkspaceId(req, workspaceId);
    const limitMw = requireLimit(
      'ai_kb_jobs_per_month',
      usageFnForLimit('ai_kb_jobs_per_month'),
    );
    let proceeded = false;
    await limitMw(req, res, () => {
      proceeded = true;
    });
    if (!proceeded) {
      // Middleware already wrote a 403 response.
      return;
    }
  }

  const planSnapshot: PlanSnapshot = {
    planSlug: limitsInfo.planSlug,
    ...limitsInfo.limits,
    admin_override: auth.isAdmin || undefined,
    source: {
      kind: source.kind,
      domain: source.domain,
      verified: source.verified,
      workspace_domain_id: source.workspace_domain_id,
    },
  };

  const sb = getServiceClient(config);
  const { data: job, error } = await sb
    .from('ai_kb_jobs')
    .insert({
      workspace_id: workspaceId,
      requested_by: auth.userId,
      source_kind: source.kind,
      source_domain: source.domain,
      source_workspace_domain_id: source.workspace_domain_id,
      source_verified: source.verified,
      locale: locale || 'en',
      status: 'queued',
      plan_snapshot: planSnapshot,
      admin_override: auth.isAdmin,
      created_by_global_admin: auth.isAdmin ? auth.userId : null,
    })
    .select(AI_KB_JOB_COLUMNS)
    .single<AiKbJobRowLike>();

  if (error || !job) {
    logInternal('job_create_failed', error, { workspaceId });
    return res.status(500).json({ error: 'job_create_failed' });
  }

  await logAiKbUsage(config, workspaceId, 'job_created', { jobId: job.id, metadata: { domain: source.domain } });

  return res.status(201).json({ job: toPublicAiKbJob(job) });
});

// ──────────────────────────────────────────────────────────────
//  GET /api/ai-kb/jobs — list jobs for workspace
// ──────────────────────────────────────────────────────────────
aiKbRouter.get('/jobs', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = String(req.query.workspaceId || req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });

  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;

  if (!(await gateAiKb(res, config, workspaceId, auth, { route: 'GET /api/ai-kb/jobs' }))) return;

  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('ai_kb_jobs')
    .select(AI_KB_JOB_COLUMNS)
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(50);

  if (error) {
    logInternal('list_failed', error, { workspaceId });
    return res.status(500).json({ error: 'list_failed' });
  }
  return res.json({ jobs: rowsAs<AiKbJobRowLike>(data).map((r) => toPublicAiKbJob(r)) });
});

// ──────────────────────────────────────────────────────────────
//  GET /api/ai-kb/jobs/:id — job + pages + generated drafts
// ──────────────────────────────────────────────────────────────
aiKbRouter.get('/jobs/:id', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  const auth = await authenticate(req, res, config);
  if (!auth) return;

  // Phase 6-S5-R7 — a lookup FAILURE is not a 404. Collapsing it into
  // "job_not_found" tells the operator their job disappeared while the real
  // cause is a transient backend fault.
  const { data: job, error: jobError } = await sb
    .from('ai_kb_jobs')
    .select(AI_KB_JOB_COLUMNS)
    .eq('id', req.params.id)
    .maybeSingle<AiKbJobRowLike>();
  if (jobError) {
    console.error('[ai-kb] job lookup failed', JSON.stringify({ code: jobError.code }));
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }

  // Canonical 404 for both "missing" and "not yours" — no existence leak.
  if (!job || !(await isAuthorizedForWorkspace(config, auth, job.workspace_id))) {
    return res.status(404).json({ error: 'job_not_found' });
  }
  if (!(await gateAiKb(res, config, job.workspace_id, auth, { route: 'GET /api/ai-kb/jobs/:id' }))) return;

  const [pagesRes, generatedRes, eventsRes] = await Promise.all([
    sb.from('ai_kb_job_pages').select(AI_KB_PAGE_COLUMNS).eq('job_id', job.id).order('created_at', { ascending: true }).limit(500),
    sb.from('ai_kb_generated_articles').select(AI_KB_GENERATED_COLUMNS).eq('job_id', job.id).order('created_at', { ascending: true }),
    sb.from('ai_kb_job_events').select(AI_KB_EVENT_COLUMNS).eq('job_id', job.id).order('created_at', { ascending: false }).limit(50),
  ]);

  // A failed sub-query must never be rendered as an empty list: the operator
  // would read "0 generated drafts" as an authoritative result and re-run a
  // job that already produced content.
  const subError = pagesRes.error || generatedRes.error || eventsRes.error;
  if (subError) {
    console.error('[ai-kb] job detail subquery failed', JSON.stringify({ code: subError.code }));
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }
  const { data: pages } = pagesRes;
  const { data: generated } = generatedRes;
  const { data: events } = eventsRes;

  // Phase 6-S5-R7.3 §6 — resolve the AUTHORITATIVE published identity for
  // every draft that is linked to a KB article. The draft's own `slug` is a
  // suggestion the database may have de-duplicated during publish, so a link
  // built from it can 404. The lookup is scoped to this job's workspace.
  const generatedRows = rowsAs<AiKbGeneratedRowLike>(generated);
  const linkedIds = generatedRows
    .map((g) => g.kb_article_id)
    .filter((id: unknown): id is string => typeof id === 'string' && !!id);
  const articleById = new Map<string, AiKbLinkedArticle>();
  if (linkedIds.length) {
    const { data: articles, error: articlesError } = await sb
      .from('knowledge_base_articles')
      .select('id, slug, locale, status')
      .eq('workspace_id', job.workspace_id)
      .in('id', linkedIds);
    if (articlesError) {
      // Rendering "not published" for an unread article would tell the
      // operator to republish content that is already live.
      console.error('[ai-kb] linked article lookup failed', JSON.stringify({ code: articlesError.code }));
      return res.status(503).json({ error: 'ai_kb_status_unavailable' });
    }
    for (const a of rowsAs<{ id: string; slug: string | null; locale: string | null; status: string | null }>(articles)) {
      articleById.set(a.id, {
        slug: a.slug ?? null,
        locale: a.locale ?? null,
        status: a.status ?? null,
      });
    }
  }

  return res.json({
    job: toPublicAiKbJob(job),
    pages: rowsAs<AiKbPageRowLike>(pages).map((r) => toPublicAiKbPage(r)),
    generated: generatedRows.map((r) =>
      toPublicAiKbGenerated(r, (r.kb_article_id && articleById.get(r.kb_article_id)) || null),
    ),
    events: rowsAs<AiKbJobEventRowLike>(events).map((r) => toPublicAiKbJobEvent(r)),
  });
});

// ──────────────────────────────────────────────────────────────
//  POST /api/ai-kb/generated/:id/(accept|reject|publish)
// ──────────────────────────────────────────────────────────────
async function loadGenerated(
  req: Request,
  res: Response,
  config: ServerConfig,
  permissions: KnowledgeBasePermission[],
) {
  const auth = await authenticate(req, res, config);
  if (!auth) return null;

  const sb = getServiceClient(config);
  const { data: gen, error: genError } = await sb
    .from('ai_kb_generated_articles')
    .select(AI_KB_GENERATED_INTERNAL_COLUMNS)
    .eq('id', req.params.id)
    .maybeSingle<GeneratedDraftRow>();
  if (genError) {
    console.error('[ai-kb] generated lookup failed', JSON.stringify({ code: genError.code }));
    res.status(503).json({ error: 'ai_kb_status_unavailable' });
    return null;
  }

  // Canonical 404 for missing OR cross-workspace — no existence leak.
  if (!gen || !(await isAuthorizedForWorkspace(config, auth, gen.workspace_id))) {
    res.status(404).json({ error: 'not_found' });
    return null;
  }

  const ok = await gateAiKb(res, config, gen.workspace_id, auth, {
    permissions,
    route: `${req.method} ${req.baseUrl}${req.path}`,
  });
  if (!ok) return null;
  return { gen, sb, userId: auth.userId };
}

aiKbRouter.post('/generated/:id/reject', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const ctx = await loadGenerated(req, res, config, ['can_manage_knowledge_base']);
  if (!ctx) return;
  const { gen, sb, userId } = ctx;

  // R7.1 §11 — a mutation whose result is never inspected reports success
  // for a write that did not happen.
  const { data, error } = await sb.rpc('reject_ai_kb_generated_article', {
    _generated_id: gen.id,
    _workspace_id: gen.workspace_id,
    _reviewer: userId,
  });
  if (error) {
    logInternal('reject_failed', error, { generatedId: gen.id });
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }
  const result = (data || {}) as { ok?: boolean; error?: string };
  if (!result.ok) {
    if (result.error === 'not_found') return res.status(404).json({ error: 'not_found' });
    // R7.2 §B — an illegal transition (e.g. rejecting an already published
    // draft) is a client-visible conflict, not a server fault. Returning 500
    // here made a deterministic refusal look like an outage worth retrying.
    if (result.error === 'invalid_state') {
      return res.status(409).json({
        error: 'invalid_state',
        current_status: (data as { current_status?: string | null } | null)?.current_status ?? null,
      });
    }
    return res.status(500).json({ error: 'reject_failed' });
  }
  return res.json({ ok: true });
});

/**
 * R7.1 §12 — accept / publish are ONE transaction.
 *
 * Previously the KB article was written first and the generated row was
 * linked afterwards; a failure between the two orphaned the article and the
 * next retry produced a duplicate. `accept_ai_kb_generated_article` /
 * `publish_ai_kb_generated_article` perform the upsert, the slug
 * de-duplication and the back-link atomically, keyed on
 * (generated_id, workspace_id) so a cross-workspace write is impossible.
 *
 * A draft that already has an article never writes over it (migration 379):
 * the text is the team's from then on, and only the article's status changes.
 *
 * HTML normalization stays in the application layer and is passed in.
 *
 * A draft that becomes a new article does it within the plan's
 * max_kb_articles: `ai_kb_apply_within_limit` (migration 394) counts under the
 * workspace's lock and then runs the same transaction, or answers
 * `limit_reached`. A database without it runs the transaction alone.
 */
interface ApplyGeneratedResult {
  ok: boolean;
  error?: string;
  /** With `limit_reached`: the articles counted. */
  used?: number;
  current_status?: string;
  kb_article_id?: string;
  status?: string;
  slug?: string;
  locale?: string;
}

async function applyGeneratedDraft(
  sb: ServiceClient,
  gen: GeneratedDraftRow,
  userId: string,
  mode: 'accept' | 'publish',
  maxArticles: number | null,
): Promise<{ result?: ApplyGeneratedResult; transportError?: unknown }> {
  // R7.2 §C — the title-derived slug is a SEED handed to the transaction, not
  // a local mutation of `gen`. Assigning `gen.slug` only changed an in-memory
  // copy the RPC never saw, so a draft without a stored slug always fell back
  // to the generic `article-<id>` slug inside the database.
  const args = {
    _generated_id: gen.id,
    _workspace_id: gen.workspace_id,
    _reviewer: userId,
    _content: normalizeArticleHtml(gen.content_md),
    _slug_seed: gen.slug || slugifyTitle(gen.title),
  };
  if (!gen.kb_article_id && isCountedLimit(maxArticles)) {
    const { data, error } = await sb.rpc('ai_kb_apply_within_limit', { ...args, _mode: mode, _max_articles: Math.floor(maxArticles) });
    if (!error) return { result: (data || { ok: false }) as ApplyGeneratedResult };
    if (!isPlanLimitFunctionMissing(error)) return { transportError: error };
  }
  const { data, error } = await sb.rpc(
    mode === 'accept' ? 'accept_ai_kb_generated_article' : 'publish_ai_kb_generated_article',
    args,
  );
  if (error) return { transportError: error };
  return { result: (data || { ok: false }) as ApplyGeneratedResult };
}

/** Shared terminal handling for an unsuccessful accept/publish transaction. */
function respondApplyFailure(
  res: Response,
  result: ApplyGeneratedResult | undefined,
  fallback: 'accept_failed' | 'publish_failed',
  generatedId: string,
  quota: KbQuotaAllow | null,
): Response {
  if (result?.error === 'not_found') return res.status(404).json({ error: 'not_found' });
  if (result?.error === 'limit_reached' && quota) {
    const denied = kbArticleLimitReached(quota, Number(result.used ?? 0));
    return res.status(denied.status).json(denied.body);
  }
  if (result?.error === 'invalid_state') {
    return res.status(409).json({
      error: 'invalid_state',
      current_status: result.current_status ?? null,
    });
  }
  logInternal(fallback, new Error(result?.error || 'unknown'), { generatedId });
  return res.status(500).json({ error: fallback });
}

/**
 * The accept/publish transaction INSERTS a knowledge_base_articles row, so it
 * is subject to the same `max_kb_articles` plan cap as the manual editor.
 * Drafts already linked to an article update that row instead and therefore
 * consume no additional capacity (`quota` is null). `ok: false` when the
 * response was sent.
 */
async function enforceKbArticleQuotaForDraft(
  res: Response,
  config: ServerConfig,
  gen: { workspace_id: string; kb_article_id?: string | null },
): Promise<{ ok: true; quota: KbQuotaAllow | null } | { ok: false }> {
  if (gen.kb_article_id) return { ok: true, quota: null };
  const quota = await resolveKbArticleQuota(config, gen.workspace_id);
  if (!isKbQuotaDenied(quota)) return { ok: true, quota };
  res.status(quota.status).json(quota.body);
  return { ok: false };
}

/**
 * Simple billing phase 4 — a draft linked to an article the plan has locked
 * (over max_kb_articles) would overwrite a read-only article. Refused here
 * with a clean 403; `_ai_kb_apply_generated` (migration 265) raises
 * 'kb_article_locked' as the backstop. Returns false when the response was sent.
 */
async function refuseLockedLinkedArticle(
  res: Response,
  config: ServerConfig,
  gen: { workspace_id: string; kb_article_id?: string | null },
): Promise<boolean> {
  if (!gen.kb_article_id) return true;
  if (!(await isKbArticleIdLocked(config, gen.workspace_id, gen.kb_article_id))) return true;
  res.status(403).json(kbArticleLockedBody());
  return false;
}

aiKbRouter.post('/generated/:id/accept', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const ctx = await loadGenerated(req, res, config, ['can_manage_knowledge_base']);
  if (!ctx) return;
  const { gen, sb, userId } = ctx;
  const room = await enforceKbArticleQuotaForDraft(res, config, gen);
  if (!room.ok) return;
  if (!(await refuseLockedLinkedArticle(res, config, gen))) return;

  const { result, transportError } = await applyGeneratedDraft(sb, gen, userId, 'accept', room.quota?.limit ?? null);
  if (transportError && isKbArticleLockedError(transportError)) {
    return res.status(403).json(kbArticleLockedBody());
  }
  if (transportError) {
    logInternal('accept_transport_failed', transportError, { generatedId: gen.id });
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }
  if (!result?.ok) {
    return respondApplyFailure(res, result, 'accept_failed', gen.id, room.quota);
  }
  return res.json({ ok: true, kb_article_id: result.kb_article_id });
});

aiKbRouter.post('/generated/:id/publish', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const ctx = await loadGenerated(req, res, config, [
    'can_manage_knowledge_base',
    'can_publish_knowledge_base',
  ]);
  if (!ctx) return;
  const { gen, sb, userId } = ctx;
  const room = await enforceKbArticleQuotaForDraft(res, config, gen);
  if (!room.ok) return;
  if (!(await refuseLockedLinkedArticle(res, config, gen))) return;

  const { result, transportError } = await applyGeneratedDraft(sb, gen, userId, 'publish', room.quota?.limit ?? null);
  if (transportError && isKbArticleLockedError(transportError)) {
    return res.status(403).json(kbArticleLockedBody());
  }
  if (transportError) {
    logInternal('publish_transport_failed', transportError, { generatedId: gen.id });
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }
  if (!result?.ok) {
    return respondApplyFailure(res, result, 'publish_failed', gen.id, room.quota);
  }
  // The transaction itself is the proof of publication: the article row was
  // written with status='published' in the same statement that linked it.
  if (result.status !== 'published') {
    return res.status(500).json({
      error: 'publish_verification_failed',
      kb_article_id: result.kb_article_id,
    });
  }
  return res.json({
    ok: true,
    kb_article_id: result.kb_article_id,
    status: 'published',
    slug: result.slug,
    locale: result.locale,
  });
});

// ──────────────────────────────────────────────────────────────
//  POST /api/ai-kb/jobs/:jobId/publish-all
//  Bulk publish all pending/accepted generated drafts for a job.
// ──────────────────────────────────────────────────────────────
aiKbRouter.post('/jobs/:jobId/publish-all', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  const auth = await authenticate(req, res, config);
  if (!auth) return;

  const { data: job, error: jobError } = await sb
    .from('ai_kb_jobs')
    .select('id, workspace_id')
    .eq('id', req.params.jobId)
    .maybeSingle();
  if (jobError) {
    // R7.1 §10 — an unreadable job is NOT a missing job.
    console.error('[ai-kb] publish-all job lookup failed', JSON.stringify({ code: jobError.code }));
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }
  if (!job || !(await isAuthorizedForWorkspace(config, auth, job.workspace_id))) {
    return res.status(404).json({ error: 'job_not_found' });
  }

  if (!(await gateAiKb(res, config, job.workspace_id, auth, {
    permissions: ['can_manage_knowledge_base', 'can_publish_knowledge_base'],
    route: 'POST /api/ai-kb/jobs/:jobId/publish-all',
  }))) return;

  const { data: drafts, error: draftsError } = await sb
    .from('ai_kb_generated_articles')
    .select(AI_KB_GENERATED_INTERNAL_COLUMNS)
    .eq('job_id', job.id)
    .eq('workspace_id', job.workspace_id)
    .in('status', ['pending', 'accepted']);
  if (draftsError) {
    // Never report "0 published" on an unread draft set.
    console.error('[ai-kb] publish-all draft lookup failed', JSON.stringify({ code: draftsError.code }));
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }

  // What the team archived stays archived: a draft whose article is archived
  // is left out of the bulk publish.
  const draftRows = rowsAs<GeneratedDraftRow>(drafts);
  const linkedIds = draftRows.map((g) => g.kb_article_id).filter((id): id is string => !!id);
  const archivedIds = new Set<string>();
  if (linkedIds.length) {
    const { data: archived, error: archivedError } = await sb
      .from('knowledge_base_articles')
      .select('id')
      .eq('workspace_id', job.workspace_id)
      .eq('status', 'archived')
      .in('id', linkedIds);
    if (archivedError) {
      console.error('[ai-kb] publish-all article lookup failed', JSON.stringify({ code: archivedError.code }));
      return res.status(503).json({ error: 'ai_kb_status_unavailable' });
    }
    for (const a of rowsAs<{ id: string }>(archived)) archivedIds.add(a.id);
  }

  // Plan cap is evaluated ONCE for the batch and then decremented locally,
  // so a bulk publish can never push the workspace past `max_kb_articles`.
  const quota = await resolveKbArticleQuota(config, job.workspace_id);
  if (isKbQuotaDenied(quota) && quota.status === 503) return res.status(503).json(quota.body);
  let remaining = quota.ok
    ? quota.remaining
    : 0;

  const published: Array<{ generated_id: string; kb_article_id: string }> = [];
  const failed: Array<{
    generated_id: string;
    error: 'publish_failed' | 'invalid_state' | 'limit_reached' | 'kb_article_locked';
    current_status?: string | null;
  }> = [];
  // Linked drafts of articles the plan has locked are skipped, not failed
  // anonymously (simple billing phase 4).
  const kbLock = await resolveKbLock(config, job.workspace_id);
  for (const gen of draftRows) {
    if (gen.kb_article_id && archivedIds.has(gen.kb_article_id)) continue;
    const consumesCapacity = !gen.kb_article_id;
    if (consumesCapacity && remaining <= 0) {
      failed.push({ generated_id: gen.id, error: 'limit_reached' });
      continue;
    }
    if (gen.kb_article_id && (await isKbArticleIdLocked(config, job.workspace_id, gen.kb_article_id, kbLock))) {
      failed.push({ generated_id: gen.id, error: 'kb_article_locked' });
      continue;
    }
    const { result, transportError } = await applyGeneratedDraft(sb, gen, auth.userId, 'publish', quota.ok ? quota.limit : null);
    if (transportError && isKbArticleLockedError(transportError)) {
      failed.push({ generated_id: gen.id, error: 'kb_article_locked' });
      continue;
    }
    // The last place was taken while this batch ran.
    if (result?.error === 'limit_reached') {
      remaining = 0;
      failed.push({ generated_id: gen.id, error: 'limit_reached' });
      continue;
    }
    if (transportError || !result?.ok || !result.kb_article_id) {
      // A draft another operator already rejected is reported as a conflict,
      // not as an anonymous failure the caller cannot interpret.
      if (!transportError && result?.error === 'invalid_state') {
        failed.push({
          generated_id: gen.id,
          error: 'invalid_state',
          current_status: result.current_status ?? null,
        });
        continue;
      }
      logInternal(
        'bulk_publish_failed',
        transportError ?? new Error(result?.error || 'unknown'),
        { generatedId: gen.id },
      );
      failed.push({ generated_id: gen.id, error: 'publish_failed' });
      continue;
    }
    if (consumesCapacity) remaining -= 1;
    published.push({ generated_id: gen.id, kb_article_id: result.kb_article_id });
  }
  const limitReached = failed.some((f) => f.error === 'limit_reached');
  const articlesLocked = failed.some((f) => f.error === 'kb_article_locked');
  return res.json({
    ok: true,
    published_count: published.length,
    failed_count: failed.length,
    published,
    failed,
    ...(limitReached
      ? {
          limit_reached: true,
          feature: 'max_kb_articles',
          upgrade_required: true,
          ...(quota.ok && quota.limit !== null ? { limit: quota.limit } : {}),
        }
      : {}),
    ...(articlesLocked ? { articles_locked: true, upgrade_required: true } : {}),
  });
});


// ──────────────────────────────────────────────────────────────
//  GET /api/ai-kb/generated/:id/visibility — diagnostics
// ──────────────────────────────────────────────────────────────
aiKbRouter.get('/generated/:id/visibility', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const ctx = await loadGenerated(req, res, config, []);
  if (!ctx) return;
  const { gen, sb } = ctx;

  const base = { generatedStatus: gen.status, kbArticleId: gen.kb_article_id || null };

  if (!gen.kb_article_id) {
    return res.json(toPublicAiKbVisibility({
      ...base, article: null, widgetVisible: false, reason: 'no_kb_article',
    }));
  }

  const { data: art, error: artError } = await sb
    .from('knowledge_base_articles')
    .select('id, status, locale, slug, workspace_id')
    .eq('id', gen.kb_article_id)
    .maybeSingle();
  if (artError) {
    // R7.1 §10 — an unreadable article must never be reported as "missing".
    console.error('[ai-kb] visibility article lookup failed', JSON.stringify({ code: artError.code }));
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }
  if (!art) {
    return res.json(toPublicAiKbVisibility({
      ...base, article: null, widgetVisible: false, reason: 'article_missing',
    }));
  }
  // The workspace id itself is internal — only the VERDICT is exposed.
  if (art.workspace_id !== gen.workspace_id) {
    return res.json(toPublicAiKbVisibility({
      ...base, article: null, widgetVisible: false, reason: 'workspace_mismatch',
    }));
  }
  if (art.status !== 'published') {
    return res.json(toPublicAiKbVisibility({
      ...base, article: art, widgetVisible: false, reason: 'not_published',
    }));
  }
  // Not fatal — the widget falls back across locales — but still reported.
  const localeMismatch = art.locale !== gen.locale;
  return res.json(toPublicAiKbVisibility({
    ...base,
    article: art,
    widgetVisible: true,
    reason: localeMismatch ? 'locale_mismatch' : null,
  }));
});

// ──────────────────────────────────────────────────────────────
//  GET /api/ai-kb/worker/diagnostics — observability for AI Builder
// ──────────────────────────────────────────────────────────────
aiKbRouter.get('/worker/diagnostics', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = String(req.query.workspaceId || req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });

  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;

  if (!(await gateAiKb(res, config, workspaceId, auth, {
    route: 'GET /api/ai-kb/worker/diagnostics',
  }))) return;

  const sb = getServiceClient(config);

  const [
    queuedRes,
    runningRes,
    failedRes,
    latestRes,
    sourceRead,
    limitsRead,
    creditsRead,
    jobsRead,
  ] = await Promise.all([
    sb.from('ai_kb_jobs').select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId).eq('status', 'queued'),
    sb.from('ai_kb_jobs').select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId).in('status', ['running', 'crawling', 'generating']),
    sb.from('ai_kb_jobs').select('id', { count: 'exact', head: true })
      .eq('workspace_id', workspaceId).eq('status', 'failed'),
    sb.from('ai_kb_jobs').select(AI_KB_JOB_COLUMNS)
      .eq('workspace_id', workspaceId).order('created_at', { ascending: false }).limit(1).maybeSingle<AiKbJobRowLike>(),
    resolveSourceDomainDetailed(config, workspaceId),
    resolveAiKbLimitsDetailed(config, workspaceId),
    readAiCreditStateDetailed(config, workspaceId),
    countJobsThisMonthDetailed(config, workspaceId),
  ]);

  const capabilities = await readAiKbCapabilities(config, workspaceId, {
    customerFacing: !auth.isAdmin,
  });

  // R7.2 — diagnostics that silently report "0 queued, 0 running, 0 failed"
  // on an unreadable table are worse than no diagnostics: an operator uses
  // this page to decide whether the worker is stuck.
  const countError =
    queuedRes.error || runningRes.error ||
    failedRes.error || latestRes.error;
  if (countError) {
    console.error('[ai-kb] diagnostics lookup failed', JSON.stringify({ code: countError.code }));
    return res.status(503).json({ error: 'ai_kb_status_unavailable' });
  }
  if (capabilities.platform_status_unavailable) {
    return res.status(503).json({ error: 'ai_platform_status_unavailable' });
  }
  const readFailure = firstReadFailure([sourceRead, limitsRead, creditsRead, jobsRead]);
  if (readFailure) {
    return res.status(503).json({ error: readFailure.errorCode, retryable: true });
  }
  const source = sourceRead.ok ? sourceRead.value : null!;
  const limitsInfo = limitsRead.ok ? limitsRead.value : null!;
  const credits = creditsRead.ok ? creditsRead.value : null!;
  const jobsThisMonth = jobsRead.ok ? jobsRead.value : 0;

  const latest: AiKbJobRowLike | null = latestRes.data || null;

  return res.json({
    counts: {
      queued_jobs_count: queuedRes.count || 0,
      running_jobs_count: runningRes.count || 0,
      failed_jobs_count: failedRes.count || 0,
    },
    latest_job: latest ? toPublicAiKbJob(latest) : null,
    latest_job_status: latest?.status || null,
    latest_heartbeat_at: latest?.updated_at || null,
    latest_error_code: latest
      ? toPublicErrorCode({ status: latest.status, errorMessage: latest.error_message })
      : null,
    source_domain_status: {
      domain: source.domain,
      kind: source.kind,
      verified: source.verified,
      can_scan: source.can_scan,
      reason_if_blocked: source.reason_if_blocked,
    },
    modules: capabilities,
    plan: {
      slug: limitsInfo.planSlug,
      limits: limitsInfo.limits,
      unlimited: limitsInfo.unlimited,
      jobs_used_this_month: jobsThisMonth,
    },
    credits,
    is_global_admin: auth.isAdmin,
  });
});

// ──────────────────────────────────────────────────────────────
//  POST /api/ai-kb/jobs/test — dry-run job, platform admins only
//  Creates a tiny queued job (maxPages=1, maxArticles configurable)
//  to verify the worker claim & crawl path without burning credits.
// ──────────────────────────────────────────────────────────────
const testJobSchema = z.object({
  workspaceId: z.string().uuid(),
  generate: z.boolean().optional(),
});

aiKbRouter.post('/jobs/test', async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = testJobSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  }
  const { workspaceId, generate } = parsed.data;

  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;

  // Platform admins only: a test job skips the plan's monthly cap and shares
  // the worker's queue with every customer's scans.
  if (!auth.isAdmin) return res.status(403).json({ error: 'admin_required' });

  if (!(await gateAiKb(res, config, workspaceId, auth, {
    permissions: ['can_manage_knowledge_base'],
    route: 'POST /api/ai-kb/jobs/test',
  }))) return;

  const testSourceRead = await resolveSourceDomainDetailed(config, workspaceId);
  if (!testSourceRead.ok) {
    return res.status(503).json({ error: testSourceRead.errorCode, retryable: true });
  }
  const source = testSourceRead.value;
  if (!source.can_scan || !source.domain) {
    return res.status(409).json({
      error: 'no_scannable_domain',
      reason: source.reason_if_blocked || 'missing_domain',
    });
  }

  const testLimitsRead = await resolveAiKbLimitsDetailed(config, workspaceId);
  if (!testLimitsRead.ok) {
    return res.status(503).json({ error: testLimitsRead.errorCode, retryable: true });
  }
  const limitsInfo = testLimitsRead.value;
  const planSnapshot: PlanSnapshot = {
    planSlug: limitsInfo.planSlug,
    ...limitsInfo.limits,
    // Force minimal scope for the dry-run.
    maxPages: 1,
    maxDepth: 0,
    maxArticles: generate ? 1 : 0,
    admin_override: auth.isAdmin || undefined,
    source: {
      kind: source.kind,
      domain: source.domain,
      verified: source.verified,
      workspace_domain_id: source.workspace_domain_id,
    },
  };

  const sb = getServiceClient(config);
  const { data: job, error } = await sb
    .from('ai_kb_jobs')
    .insert({
      workspace_id: workspaceId,
      requested_by: auth.userId,
      source_kind: source.kind,
      source_domain: source.domain,
      source_workspace_domain_id: source.workspace_domain_id,
      source_verified: source.verified,
      locale: 'en',
      status: 'queued',
      plan_snapshot: planSnapshot,
      admin_override: auth.isAdmin,
      created_by_global_admin: auth.isAdmin ? auth.userId : null,
    })
    .select(AI_KB_JOB_COLUMNS)
    .single<AiKbJobRowLike>();

  if (error || !job) {
    logInternal('test_job_create_failed', error, { workspaceId });
    return res.status(500).json({ error: 'job_create_failed' });
  }

  await logAiKbUsage(config, workspaceId, 'job_created', {
    jobId: job.id,
    metadata: { domain: source.domain, test: true, generate: !!generate },
  });

  return res.status(201).json({ job: toPublicAiKbJob(job), test: true });
});
