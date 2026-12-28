/**
 * Platform-admin user/workspace/role/feature-flag/audit-log/runtime-config
 * management. Mounted under adminRouter (server/routes/admin.ts), which
 * already gates every route here behind `requirePlatformAdmin`.
 *
 * Replaces useAdmin.ts's direct `supabase.rpc('admin_*')`/`supabase.from(...)`
 * calls. The admin_* RPCs this file calls had an internal
 * `has_role(auth.uid(), 'admin')` check that silently fails under
 * service_role (auth.uid() is NULL there) — 20260819170000_admin_rpcs_
 * actor_param.sql swapped that for an explicit `_actor_user_id` parameter,
 * the same pattern already used by create_workspace_atomic. This route
 * passes the Express-verified admin's own userId as that parameter — the
 * RPC's internal check is real defense-in-depth, not a rubber stamp.
 *
 * bootstrap_admin is intentionally NOT behind requirePlatformAdmin (see
 * the dedicated route below) — its own internal guard (auto-assign admin
 * only when zero admins exist platform-wide) is the correct trust model
 * for a first-run bootstrap, and requiring an existing admin to call it
 * would make it uncallable by definition.
 */
import { Router } from 'express';
import type { Request, Response } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import { PANEL_LOCALES } from '../../shared/panelLanguages.js';
import type { ServerConfig } from '../config.js';
import { changedFieldProblems } from '../../shared/platformFields.js';
import { PLATFORM_FLAG_KEYS } from '../../shared/platformFlags.js';
import { AI_MODEL_ROUTING_KEY, isAiRoutingProtectedKey, readStoredRouting } from '../../shared/ai/modelRouting.js';
import { getSmsProviderInfo } from '../services/sms/index.js';
import { insertAuditLogRows, markChangeRecorded, recordAdminChange, recordAudit } from '../services/auditLog.js';
import { getServiceClient } from '../supabase.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { requirePlatformAdmin } from '../lib/workspaceAuth.js';
import { isPlainObject, keepStoredRuntimeSecrets, redactRuntimeConfigValue } from '../lib/secretRedaction.js';
import { invalidateGlobalAdminCache } from '../lib/globalAdminCache.js';
import { disconnectMember } from '../services/realtime/memberConnections.js';
import { parseWorkspaceDomainInput, type DomainInputResult } from '../utils/workspaceDomainInput.js';
import { invalidateOriginHostCache, invalidateWorkspaceOriginCache } from '../services/widget/public.js';
import { invalidatePlatformHosts, isPlatformHost, isPlatformWorkspace } from '../services/platformHosts.js';
import { fixedDomainIds, isWebsiteRegistered, type DomainRowKey } from '../services/ownerWebsite.js';
import { invalidateSignupPolicyCache } from '../services/auth/signupPolicy.js';
import { invalidateSignupPlanCache } from '../services/billing/signupPlan.js';
import { isParseableDate } from '../lib/dateInput.js';
import { readCountedPage } from '../lib/pageParams.js';
import { ilikeExact, likeLiteral } from '../utils/ilike.js';
import {
  attachUserDetailFaces, attachUserListFaces, attachWorkspaceDetailFaces, attachWorkspaceListFaces,
} from '../services/admin/userFaces.js';
import { reviveFailedWorkspaceDeletion } from '../services/workspaceDeletion/revive.js';
import { invalidatePlatformPublicConfig } from '../services/platformPublicConfig.js';
import { readCustomBrandAssets } from '../services/platformBrandAssets.js';
import { platformBrandAssetsRouter } from './platformBrandAssets.js';
import { getPlatformAllowedLocales, getPlatformEdition, invalidatePlatformRegionCache } from '../services/platformRegion.js';
import { respondEditionUnavailable } from '../services/editionSettings.js';
import type { Edition } from '../../shared/edition.js';
import { parseEmailAddress } from '../../shared/emailProviders.js';
import { catalogView, isSentTemplate, templateLocale } from '../services/email/templateCatalog.js';
import { readEditionVisitorLanguages, readVisitorMailSwitch, visitorPackReview } from '../services/widget/visitorLanguages.js';
import { VISITOR_LANGUAGES } from '../../shared/visitorLanguages.js';
import {
  previewPlatformTemplate,
  readPlatformTemplate,
  refusedTemplateContent,
  sendPlatformTemplateTest,
  type TemplateContent,
} from '../services/email/templateAdmin.js';
import { takeEmailQuota } from '../services/email/sendQuota.js';
import { findIdentityById } from '../services/auth/identity.js';
import { PANEL_THEME_IDS, isValidPanelThemeOptions, resolvePanelThemeOptions } from '../../shared/panelThemes.js';
import {
  decodeEmailProviderRow,
  isEmailProviderKey,
  readEmailProviderForAdmin,
  writeEmailProviderConfig,
  type EmailProviderKey,
} from '../services/email/providerConfigStore.js';
import { dataDriver } from '../db/index.js';
import { emailProviderReadiness } from '../services/email/providers/index.js';


/** The types whose saved platform vendor is `default_<type>_provider` and is read by the server. */
const SAVED_PROVIDER_TYPES = ['ai', 'billing', 'cdn', 'email', 'realtime', 'storage'] as const;

export const adminManagementRouter = Router();

type ReqWithConfig = Request & { serverConfig: ServerConfig };

function serverConfigOf(req: Request): ServerConfig {
  return (req as unknown as ReqWithConfig).serverConfig;
}

// NOTE: "am I a platform admin" and "bootstrap the first admin" are NOT
// routes on this router — this whole router is mounted under adminRouter
// (server/routes/admin.ts), whose `adminRouter.use(requireAdmin)` gates
// the entire /api/admin/* prefix. A route that must be reachable by a
// non-admin (to learn "you're not one") or by the very first user on a
// fresh install (before any admin exists to pass that gate) cannot live
// here — see server/routes/adminBootstrap.ts, mounted separately and
// ungated in server/index.ts.

// ── Users ───────────────────────────────────────────────────────────────
const listProfilesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().max(200).default(''),
  sort: z.enum(['newest', 'oldest', 'name_asc']).default('newest'),
  phoneStatus: z.enum(['all', 'verified', 'unverified', 'no_phone']).default('all'),
});

adminManagementRouter.get('/users', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = listProfilesQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('admin_list_profiles', {
    _actor_user_id: actorId,
    _limit: parsed.data.limit,
    _offset: parsed.data.offset,
    _search: likeLiteral(parsed.data.search),
    _sort: parsed.data.sort,
    _phone_status: parsed.data.phoneStatus,
  });
  if (error) return res.status(500).json({ error: error.message });
  // Photos and workspace logos are derived from storage keys the RPC does not carry.
  const profiles = await attachUserListFaces(config, sb, Array.isArray(data) ? (data as Record<string, unknown>[]) : []);
  return res.json({ profiles });
});

adminManagementRouter.get('/users/count', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const search = typeof req.query.search === 'string' ? req.query.search : '';
  const phoneStatus = typeof req.query.phoneStatus === 'string' ? req.query.phoneStatus : 'all';
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('admin_count_profiles', {
    _actor_user_id: actorId,
    _search: likeLiteral(search),
    _phone_status: phoneStatus,
  });
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ count: data as number });
});

adminManagementRouter.get('/users/:userId', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('admin_get_user_detail', {
    _actor_user_id: actorId,
    _user_id: req.params.userId,
  });
  if (error) return res.status(500).json({ error: error.message });
  // `website_fixed`: the website is registered (services/ownerWebsite.ts),
  // so the profile edit offers no control to change it.
  const detail = data as { profile?: { website_domain?: string | null } | null; workspaces?: Record<string, unknown>[] | null } | null;
  if (!detail) return res.json(data);
  await attachUserDetailFaces(config, sb, req.params.userId, detail as Parameters<typeof attachUserDetailFaces>[3]);
  const website = detail.profile?.website_domain;
  const fixed = !!website?.trim() && (await isWebsiteRegistered(config, req.params.userId, website));
  return res.json({ ...detail, website_fixed: fixed });
});

adminManagementRouter.get('/users/:userId/roles', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('user_roles').select('*').eq('user_id', req.params.userId);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ roles: data });
});

const roleSchema = z.object({ role: z.enum(['admin', 'moderator', 'user']) });

/** A platform role given or taken, for the change trail: who, whom, which. */
const recordRole = (req: Request, actorId: string, action: 'granted' | 'revoked', userId: string, role: string) =>
  recordAudit(serverConfigOf(req), getServiceClient(serverConfigOf(req)), {
    workspace_id: null, user_id: actorId, action: `admin.user_role.${action}`, entity_type: 'user', entity_id: userId,
    old_value: action === 'revoked' ? { role } : null, new_value: action === 'granted' ? { role } : null,
    ip_address: req.ip?.slice(0, 64) || null,
  });

adminManagementRouter.post('/users/:userId/roles', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = roleSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { error } = await sb
    .from('user_roles')
    .upsert({ user_id: req.params.userId, role: parsed.data.role }, { onConflict: 'user_id,role' });
  if (error) return res.status(500).json({ error: error.message });
  invalidateGlobalAdminCache(req.params.userId);
  await recordRole(req, actorId, 'granted', req.params.userId, parsed.data.role);
  return res.json({ success: true });
});

adminManagementRouter.delete('/users/:userId/roles/:role', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  if (!roleSchema.safeParse({ role: req.params.role }).success) return res.status(400).json({ error: 'invalid_role' });
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  // Never one's own admin role, nor the last one: judged in the database, so
  // two admins who take each other's at the same moment leave one (443b).
  const { data, error } = await sb.rpc('admin_revoke_role', {
    _user_id: req.params.userId,
    _role: req.params.role,
    _actor_user_id: actorId,
  });
  if (error) return res.status(500).json({ error: error.message });
  if (!data?.ok) {
    const code = String(data?.error ?? 'role_not_removed');
    return res.status(code === 'forbidden' ? 403 : 409).json({ error: code, code });
  }
  await recordRole(req, actorId, 'revoked', req.params.userId, req.params.role);
  // Their open connections were joined with this role's rights.
  void disconnectMember(config, req.params.userId);
  return res.json({ success: true });
});

/**
 * Deletion is asynchronous and storage-aware (docs/STORAGE_ARCHITECTURE_AUDIT.md,
 * database/migrations/183_user_deletion_lifecycle.sql): this route only
 * atomically enqueues a user_deletion_jobs row (enqueue_user_deletion RPC —
 * idempotent, one active job per user via a partial unique index).
 * server/services/userDeletion/worker.ts does the actual work: enqueues a
 * workspace_deletion_jobs row for every workspace the user owns (reusing
 * the full multi-provider storage-aware machinery workspace deletion
 * already has — no separate, narrower storage sweep), waits for all of
 * them to fully complete (storage AND DB), cleans up the user's own
 * global users/<id>/ storage (e.g. the account avatar), and only then
 * calls admin_delete_user for the final DB purge. DB ownership rows are
 * never purged before storage cleanup completes.
 *
 * Returns 202 with the job id rather than a synchronous result — the
 * caller polls GET .../deletion-status, exactly like workspace deletion.
 */
adminManagementRouter.delete('/users/:userId', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const userId = req.params.userId;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  const { data, error } = await sb.rpc('enqueue_user_deletion', {
    _user_id: userId,
    _actor_user_id: actorId,
  });
  if (error) return res.status(500).json({ error: error.message });

  if (!data?.ok) {
    if (data?.error === 'user_not_found') return res.status(404).json({ error: 'User not found' });
    if (data?.error === 'cannot_delete_self') return res.status(400).json({ error: 'Cannot delete your own account', code: 'cannot_delete_self' });
    return res.status(409).json({ error: data?.error ?? 'enqueue_failed', code: data?.error ?? 'enqueue_failed' });
  }

  if (data.started) {
    await insertAuditLogRows(config, sb, {
      workspace_id: null,
      user_id: actorId,
      action: 'admin.user.deletion_requested',
      entity_type: 'user',
      entity_id: userId,
      new_value: { job_id: data.job?.id },
    });
  } else {
    markChangeRecorded(); // when the job under way was asked for
  }

  return res.status(202).json({ started: data.started, job: data.job });
});

adminManagementRouter.get('/users/:userId/deletion-status', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const [{ data: job, error }, { data: profile, error: profileError }] = await Promise.all([
    sb
      .from('user_deletion_jobs')
      .select('*')
      .eq('user_id', req.params.userId)
      .order('requested_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    sb.from('profiles').select('id').eq('id', req.params.userId).maybeSingle(),
  ]);
  if (error) return res.status(500).json({ error: error.message });
  if (profileError) return res.status(500).json({ error: profileError.message });
  // A finished deletion is no profile, with the job marked completed (296
  // keeps the job's row; before it the purge deleted it, so "no job and no
  // profile" means the same).
  return res.json({ job, user_exists: !!profile });
});

/**
 * Manual retry for a terminally-failed account deletion job (automatic
 * retries with backoff are exhausted). Resumes from wherever it left off —
 * never re-enqueues a workspace deletion job already completed, never
 * re-runs avatar cleanup once avatar_cleanup_done is true.
 */
adminManagementRouter.post('/users/:userId/deletion-retry', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  if (req.params.userId === actorId) return res.status(400).json({ error: 'Cannot delete your own account', code: 'cannot_delete_self' });
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  const { data: job, error: jobLookupError } = await sb
    .from('user_deletion_jobs')
    .select('id')
    .eq('user_id', req.params.userId)
    .eq('status', 'failed')
    .order('requested_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (jobLookupError) return res.status(500).json({ error: jobLookupError.message });
  if (!job) return res.status(404).json({ error: 'No failed deletion job found for this user' });

  // The account job usually failed BECAUSE an owned workspace's deletion
  // failed; retrying only the parent would fail it again on the next tick.
  const { data: owned, error: ownedError } = await sb.from('workspaces').select('id').eq('owner_id', req.params.userId);
  if (ownedError) return res.status(500).json({ error: ownedError.message });
  for (const w of owned ?? []) {
    const { data: latest, error: latestError } = await sb
      .from('workspace_deletion_jobs')
      .select('status')
      .eq('workspace_id', w.id)
      .order('requested_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (latestError) return res.status(500).json({ error: latestError.message });
    if (latest?.status !== 'failed') continue;
    const revived = await reviveFailedWorkspaceDeletion(config, w.id as string, actorId);
    if (!revived.ok) return res.status(409).json({ error: `workspace ${w.id}: ${revived.error}` });
  }

  const { data, error } = await sb.rpc('retry_user_deletion_job', {
    _job_id: job.id,
    _actor_user_id: actorId,
  });
  if (error) return res.status(500).json({ error: error.message });
  if (!data?.ok) return res.status(409).json({ error: data?.error ?? 'retry_failed' });

  return res.json({ retried: true, job_id: job.id });
});

// ── Workspaces ──────────────────────────────────────────────────────────
const listWorkspacesQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().max(200).default(''),
  sort: z.enum(['newest', 'oldest', 'name_asc']).default('newest'),
  phoneStatus: z.enum(['all', 'verified', 'unverified', 'no_phone']).default('all'),
});

adminManagementRouter.get('/workspaces', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = listWorkspacesQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('admin_list_workspaces', {
    _actor_user_id: actorId,
    _limit: parsed.data.limit,
    _offset: parsed.data.offset,
    _search: likeLiteral(parsed.data.search),
    _sort: parsed.data.sort,
    _phone_status: parsed.data.phoneStatus,
  });
  if (error) return res.status(500).json({ error: error.message });
  // Logos and the owners' names and photos are derived from storage keys.
  const workspaces = await attachWorkspaceListFaces(config, sb, Array.isArray(data) ? (data as Record<string, unknown>[]) : []);
  return res.json({ workspaces });
});

adminManagementRouter.get('/workspaces/count', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const search = typeof req.query.search === 'string' ? req.query.search : '';
  const phoneStatus = typeof req.query.phoneStatus === 'string' ? req.query.phoneStatus : 'all';
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('admin_count_workspaces', {
    _actor_user_id: actorId,
    _search: likeLiteral(search),
    _phone_status: phoneStatus,
  });
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ count: data as number });
});

adminManagementRouter.get('/workspaces/:workspaceId', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.rpc('admin_get_workspace_detail', {
    _actor_user_id: actorId,
    _workspace_id: req.params.workspaceId,
  });
  if (error) return res.status(500).json({ error: error.message });
  // The logo and the people's photos are derived from storage keys.
  if (data && typeof data === 'object') {
    await attachWorkspaceDetailFaces(config, sb, req.params.workspaceId, data as Parameters<typeof attachWorkspaceDetailFaces>[3]);
  }
  return res.json(data);
});

/**
 * Deletion is asynchronous and storage-aware (docs/STORAGE_ARCHITECTURE_AUDIT.md):
 * this route only atomically flips the workspace to 'deleting' and
 * enqueues a workspace_deletion_jobs row (via the enqueue_workspace_deletion
 * RPC — one transaction, so a job-creation failure can never leave the
 * workspace stuck 'deleting' with no job, and a DB-level partial unique
 * index guarantees at most one active job per workspace even under
 * concurrent requests); server/services/workspaceDeletion/worker.ts does
 * the actual work (walk + delete every physical storage scope that can
 * hold workspace/<id>/ objects, then run the existing admin_delete_workspace
 * DB purge). Returns 202 with the job id rather than 200 with a
 * synchronous result — the caller polls GET .../deletion-status.
 *
 * Never returns 202 with job: null — a workspace stuck 'deleting' with no
 * active job (every prior attempt exhausted its automatic retries) is a
 * distinct 409, pointing at POST .../deletion-retry.
 */
adminManagementRouter.delete('/workspaces/:workspaceId', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const workspaceId = req.params.workspaceId;

  const { data, error } = await sb.rpc('enqueue_workspace_deletion', {
    _workspace_id: workspaceId,
    _actor_user_id: actorId,
  });
  if (error) return res.status(500).json({ error: error.message });

  if (!data?.ok) {
    if (data?.error === 'workspace_not_found') return res.status(404).json({ error: 'Workspace not found' });
    if (data?.error === 'workspace_stuck_no_active_job') {
      return res.status(409).json({
        error: 'Workspace is in a deleting state with no active job — every previous attempt exhausted its retries',
        retry_endpoint: `/api/admin/management/workspaces/${workspaceId}/deletion-retry`,
      });
    }
    return res.status(409).json({ error: data?.error ?? 'enqueue_failed', status: data?.status });
  }

  // Without a workspace_id, so the entry outlives the workspace's own log.
  if (data.started) {
    await insertAuditLogRows(config, sb, {
      workspace_id: null,
      user_id: actorId,
      action: 'admin.workspace.deletion_requested',
      entity_type: 'workspace',
      entity_id: workspaceId,
      new_value: { job_id: data.job?.id, slug: data.job?.workspace_slug, name: data.job?.workspace_name },
    });
  } else {
    markChangeRecorded(); // when the job under way was asked for
  }

  return res.status(202).json({ started: data.started, job: data.job });
});

adminManagementRouter.get('/workspaces/:workspaceId/deletion-status', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: job, error } = await sb
    .from('workspace_deletion_jobs')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .order('requested_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ job });
});

/**
 * Manual retry for a terminally-failed deletion job (automatic retries
 * with backoff are exhausted — server/services/workspaceDeletion/worker.ts's
 * MAX_JOB_ATTEMPTS). Resumes from wherever storage_scopes progress left
 * off; never restarts a scope already marked done.
 */
adminManagementRouter.post('/workspaces/:workspaceId/deletion-retry', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  const { data: job, error: jobLookupError } = await sb
    .from('workspace_deletion_jobs')
    .select('id')
    .eq('workspace_id', req.params.workspaceId)
    .eq('status', 'failed')
    .order('requested_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (jobLookupError) return res.status(500).json({ error: jobLookupError.message });
  if (!job) return res.status(404).json({ error: 'No failed deletion job found for this workspace' });

  const { data, error } = await sb.rpc('retry_workspace_deletion_job', {
    _job_id: job.id,
    _actor_user_id: actorId,
  });
  if (error) return res.status(500).json({ error: error.message });
  if (!data?.ok) return res.status(409).json({ error: data?.error ?? 'retry_failed' });

  return res.json({ retried: true, job_id: job.id });
});

// ── Feature flags (platform-wide, workspace_id IS NULL) ────────────────
// Only the flags the code reads (shared/platformFlags.ts): a switch nothing reads would promise a change.
adminManagementRouter.get('/feature-flags', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('feature_flags').select('*').is('workspace_id', null)
    .in('key', [...PLATFORM_FLAG_KEYS]).order('key');
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ flags: data });
});

// ── Audit logs (platform-wide, read-only) ───────────────────────────────
// Filterable, paginated, and enriched with the actor's identity and the
// workspace name so the operator never has to read raw UUIDs.
/** Names of the trail's rows, by commas (a name is letters, digits and `._:-`). */
const trailNames = z.string().max(8000).optional().default('')
  .transform((v) => v.split(',').map((name) => name.trim()).filter((name) => /^[\w.:-]{1,120}$/.test(name)));

const auditLogsQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(200).default(50),
  offset: z.coerce.number().int().min(0).default(0),
  search: z.string().trim().max(200).optional().default(''),
  // What the page's own words for a row stand for, beside the text itself.
  searchActions: trailNames,
  searchEntityTypes: trailNames,
  action: trailNames,
  entityType: trailNames,
  userId: z.string().uuid().optional(),
  workspaceId: z.string().uuid().optional(),
  // Must be parseable (or empty = no bound): the handler calls
  // new Date(x).toISOString(), which throws a RangeError on garbage input.
  from: z.string().refine((v) => v === '' || isParseableDate(v)).optional(),
  to: z.string().refine((v) => v === '' || isParseableDate(v)).optional(),
});

adminManagementRouter.get('/audit-logs', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = auditLogsQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const q = parsed.data;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);

  let query = sb.from('audit_logs').select('*', { count: 'exact' });
  if (q.action.length) query = query.in('action', q.action);
  if (q.entityType.length) query = query.in('entity_type', q.entityType);
  if (q.userId) query = query.eq('user_id', q.userId);
  if (q.workspaceId) query = query.eq('workspace_id', q.workspaceId);
  if (q.from) query = query.gte('created_at', new Date(q.from).toISOString());
  if (q.to) {
    // The end is exclusive. The page sends an instant; a bare day means that
    // whole day (UTC).
    const end = new Date(q.to);
    if (/^\d{4}-\d{2}-\d{2}$/.test(q.to)) end.setUTCDate(end.getUTCDate() + 1);
    query = query.lt('created_at', end.toISOString());
  }
  if (q.search) {
    const s = likeLiteral(q.search.replace(/[,()]/g, ' '));
    const quoted = (names: string[]) => names.map((name) => `"${name}"`).join(',');
    const people = await sb.from('profiles').select('id').or(`email.ilike.%${s}%,full_name.ilike.%${s}%`).limit(200);
    if (people.error) return res.status(500).json({ error: people.error.message });
    query = query.or([
      ...['action', 'entity_type', 'ip_address'].map((column) => `${column}.ilike.%${s}%`),
      ...(people.data?.length ? [`user_id.in.(${people.data.map((p) => p.id).join(',')})`] : []),
      ...(q.searchActions.length ? [`action.in.(${quoted(q.searchActions)})`] : []),
      ...(q.searchEntityTypes.length ? [`entity_type.in.(${quoted(q.searchEntityTypes)})`] : []),
    ].join(','));
  }

  const { data, error, count } = await readCountedPage(query.order('created_at', { ascending: false }), q.offset, q.limit);
  if (error) return res.status(500).json({ error: error.message });

  const logs = data || [];
  const userIds = [...new Set(logs.map((l) => l.user_id).filter(Boolean))];
  const workspaceIds = [...new Set(logs.map((l) => l.workspace_id).filter(Boolean))];

  const [profiles, workspaces, facets] = await Promise.all([
    userIds.length
      ? sb.from('profiles').select('id, email, full_name').in('id', userIds)
      : Promise.resolve({ data: [] as { id: string; email: string; full_name: string }[] }),
    workspaceIds.length
      ? sb.from('workspaces').select('id, name, slug').in('id', workspaceIds)
      : Promise.resolve({ data: [] as { id: string; name: string; slug: string }[] }),
    sb.from('audit_logs').select('action, entity_type').order('created_at', { ascending: false }).limit(1000),
  ]);

  const profileById = new Map((profiles.data || []).map((p) => [p.id, p]));
  const workspaceById = new Map((workspaces.data || []).map((w) => [w.id, w]));

  const enriched = logs.map((l) => ({
    ...l,
    actor_email: profileById.get(l.user_id)?.email ?? null,
    actor_name: profileById.get(l.user_id)?.full_name ?? null,
    workspace_name: workspaceById.get(l.workspace_id)?.name ?? null,
  }));

  return res.json({
    logs: enriched,
    total: count ?? enriched.length,
    facets: {
      actions: [...new Set((facets.data || []).map((r) => r.action).filter(Boolean))].sort(),
      entityTypes: [...new Set((facets.data || []).map((r) => r.entity_type).filter(Boolean))].sort(),
    },
  });
});


// ── Provider configs (platform-wide, read-only from this surface — writes
// go through the existing dedicated provider-config routes) ────────────
adminManagementRouter.get('/provider-configs', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('provider_configs').select('*').order('provider_type');
  if (error) return res.status(500).json({ error: error.message });
  // Each workspace's own storage, CDN and other credentials stay on the
  // server: the config comes back without them, named in secretKeysSet.
  const configs = ((data ?? []) as Array<Record<string, unknown>>).map((row) => {
    const { value, secretKeysSet } = redactRuntimeConfigValue(row.config ?? null);
    return { ...row, config: value, secretKeysSet };
  });
  return res.json({ configs });
});

// ── What serves each provider type ───────────────────────────────────────
// The saved platform choice of every type, by name only: the Providers page
// and the dashboard say the same thing, and it is what the server uses. SMS
// has a table of its own, and AI answers with the head of its routing chain.
adminManagementRouter.get('/provider-states', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  try {
    const [{ data, error }, sms] = await Promise.all([
      getServiceClient(config).from('app_runtime_config').select('key, value')
        .in('key', [...SAVED_PROVIDER_TYPES.map((type) => `default_${type}_provider`), AI_MODEL_ROUTING_KEY]),
      getSmsProviderInfo(config),
    ]);
    if (error) throw new Error(error.message);
    const rows = new Map(((data ?? []) as Array<{ key: string; value: unknown }>).map((row) => [row.key, row.value]));
    const saved: Record<string, string> = {};
    for (const type of SAVED_PROVIDER_TYPES) {
      const row = rows.get(`default_${type}_provider`) as Record<string, unknown> | null | undefined;
      // An older realtime row names its vendor at the top (services/realtime/store.ts).
      const name = row?.provider_name ?? (type === 'realtime' ? row?.vendor : undefined);
      if (typeof name === 'string' && name && name !== 'disabled') saved[type] = name;
    }
    // A mail provider is one only when it can send, its blank fields filled
    // from the environment as a send fills them, whichever way its row names it.
    const mail = decodeEmailProviderRow(rows.get('default_email_provider'), config.pluginSecretsMasterKey);
    if (mail && emailProviderReadiness(mail) === 'configured') saved.email = mail.provider_name;
    else delete saved.email;
    const head = readStoredRouting(rows.get(AI_MODEL_ROUTING_KEY) ?? null)?.chain[0];
    if (head) saved.ai = head.provider;
    if (sms.configured && sms.enabled) saved.sms = sms.providerName;
    // Not a choice of the page: the database this server is running on.
    saved.database = dataDriver() === 'supabase-rest' ? 'supabase' : 'postgres_self_hosted';
    return res.json({ saved });
  } catch (err) {
    return res.status(500).json({ error: err instanceof Error ? err.message : 'provider_states_unavailable' });
  }
});

// ── Runtime config (platform-wide, read-only from this surface) ────────
// Every row comes back without its credentials (see redactRuntimeConfigValue
// below): the System page shows what is set, never a password or a key.
adminManagementRouter.get('/runtime-config', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('app_runtime_config').select('*').order('key');
  if (error) return res.status(500).json({ error: error.message });
  try {
    const rows = await Promise.all(((data ?? []) as Array<{ key: string; value: unknown }>).map(async (row) => {
      const view = isEmailProviderKey(row.key)
        ? await emailProviderView(config, row.key)
        : redactRuntimeConfigValue(row.value);
      return { ...row, value: view.value, secretKeysSet: view.secretKeysSet };
    }));
    return res.json({ config: rows });
  } catch {
    return res.status(500).json({ error: 'runtime_config_unavailable' });
  }
});

// ── Global default email templates (platform-wide, workspace_id IS NULL).
// These are the platform's default transactional emails, not any single
// workspace's overrides — RLS never covered this case (get_workspace_role
// on a NULL workspace_id doesn't resolve to owner/admin for anyone), so
// this was effectively unreachable/unsafe pre-migration. Gated the same
// as every other route here: requirePlatformAdmin only. ─────────────────
adminManagementRouter.get('/email-templates', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  // Only the running edition's templates (migration 260): the Iranian and
  // the International edition each keep and edit their own.
  let edition: Edition;
  try {
    edition = await getPlatformEdition(config);
  } catch (e) {
    if (!respondEditionUnavailable(res, e)) res.status(500).json({ error: 'EDITION_READ_FAILED' });
    return;
  }
  const { data, error } = await sb
    .from('email_templates')
    .select('*')
    .is('workspace_id', null)
    .eq('edition', edition)
    .order('slug');
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ templates: data, edition });
});

const emailTemplateSchema = z.object({
  slug: z.string().min(1).max(100),
  locale: z.string().min(1).max(10),
  subject: z.string().min(1),
  html_body: z.string().min(1),
  text_body: z.string().nullable().optional(),
  is_active: z.boolean().default(true),
});

/** A language this template is not kept in: a visitor language for any mail but a visitor's (templateCatalog.ts templateLocale). */
const TEMPLATE_LOCALE_NOT_SUPPORTED = { error: 'template_locale_not_supported' } as const;

/**
 * A template of a mail the platform sends (templateCatalog.ts, `sent`) is
 * edited, never deleted or switched off: without its row the mail would go
 * out in its sender's plain fallback, or not at all (owner, 2026-10-30: no
 * email without a template). The other languages' rows count too, since the
 * core falls back to them (resolveEmailScope).
 */
function refuseSentTemplateRemoval(res: Response): void {
  res.status(409).json({ error: 'template_in_use' });
}

/**
 * The slug and language of a platform row of this edition, '' when there is
 * no such row (the write then finds nothing either), or the read's error. A
 * read that failed stops the write: taken for "no such row", it let a sent
 * mail's row be deleted or switched off whenever that one lookup timed out.
 */
async function platformTemplateRow(config: ServerConfig, id: string, edition: Edition): Promise<{ slug: string; locale: string } | { error: string }> {
  const { data, error } = await getServiceClient(config)
    .from('email_templates')
    .select('slug, locale')
    .eq('id', id)
    .is('workspace_id', null)
    .eq('edition', edition)
    .maybeSingle();
  if (error) return { error: error.message };
  const row = data as { slug?: unknown; locale?: unknown } | null;
  return { slug: String(row?.slug ?? ''), locale: String(row?.locale ?? '') };
}

/**
 * A template is saved only as the platform may send it: without what would
 * run or load anything once the mail is opened, or hide from its reader,
 * and with the link or code its mail is for
 * (refusedTemplateContent; the preview shows the same codes in words). True
 * when the save was refused here.
 */
async function refuseTemplateContent(res: Response, config: ServerConfig, input: { edition: Edition; slug: string; locale: string; subject: string; html_body: string }): Promise<boolean> {
  const problems = await refusedTemplateContent(config, input);
  if (!problems.length) return false;
  res.status(422).json({ error: 'template_content_refused', problems });
  return true;
}

adminManagementRouter.post('/email-templates', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = emailTemplateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const locale = templateLocale(parsed.data.slug, parsed.data.locale);
  if (!locale) return res.status(400).json(TEMPLATE_LOCALE_NOT_SUPPORTED);
  parsed.data.locale = locale;
  if (!parsed.data.is_active && isSentTemplate(parsed.data.slug)) return refuseSentTemplateRemoval(res);
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  let edition: Edition;
  try {
    edition = await getPlatformEdition(config);
  } catch (e) {
    if (!respondEditionUnavailable(res, e)) res.status(500).json({ error: 'EDITION_READ_FAILED' });
    return;
  }
  if (await refuseTemplateContent(res, config, { edition, slug: parsed.data.slug, locale: parsed.data.locale, subject: parsed.data.subject, html_body: parsed.data.html_body })) return;
  // One platform row per (edition, slug, locale): a second save of the same
  // template updates it instead of adding a twin.
  const { data: existing } = await sb
    .from('email_templates')
    .select('id')
    .is('workspace_id', null)
    .eq('edition', edition)
    .eq('slug', parsed.data.slug)
    .eq('locale', parsed.data.locale)
    .maybeSingle();
  const { data, error } = existing
    ? await sb
        .from('email_templates')
        .update({ subject: parsed.data.subject, html_body: parsed.data.html_body, text_body: parsed.data.text_body ?? null, is_active: parsed.data.is_active })
        .eq('id', (existing as { id: string }).id)
        .select('*')
        .single()
    : await sb
        .from('email_templates')
        .insert({ ...parsed.data, workspace_id: null, edition })
        .select('*')
        .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ template: data });
});

const emailTemplateUpdateSchema = z.object({
  subject: z.string().min(1),
  html_body: z.string().min(1),
  text_body: z.string().nullable().optional(),
  is_active: z.boolean(),
});

adminManagementRouter.put('/email-templates/:id', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = emailTemplateUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  let edition: Edition;
  try {
    edition = await getPlatformEdition(config);
  } catch (e) {
    if (!respondEditionUnavailable(res, e)) res.status(500).json({ error: 'EDITION_READ_FAILED' });
    return;
  }
  const row = await platformTemplateRow(config, req.params.id, edition);
  if ('error' in row) return res.status(500).json({ error: row.error });
  if (!parsed.data.is_active && isSentTemplate(row.slug)) return refuseSentTemplateRemoval(res);
  // No such row: the update below finds nothing, and says so.
  if (row.slug && await refuseTemplateContent(res, config, { edition, slug: row.slug, locale: row.locale, subject: parsed.data.subject, html_body: parsed.data.html_body })) return;
  const { data, error } = await sb
    .from('email_templates')
    .update(parsed.data)
    .eq('id', req.params.id)
    .is('workspace_id', null)
    .eq('edition', edition)
    .select('*')
    .single();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ template: data });
});

adminManagementRouter.delete('/email-templates/:id', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  let edition: Edition;
  try {
    edition = await getPlatformEdition(config);
  } catch (e) {
    if (!respondEditionUnavailable(res, e)) res.status(500).json({ error: 'EDITION_READ_FAILED' });
    return;
  }
  const row = await platformTemplateRow(config, req.params.id, edition);
  if ('error' in row) return res.status(500).json({ error: row.error });
  if (isSentTemplate(row.slug)) return refuseSentTemplateRemoval(res);
  const { error } = await sb
    .from('email_templates')
    .delete()
    .eq('id', req.params.id)
    .is('workspace_id', null)
    .eq('edition', edition);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ success: true });
});

// ── The catalog, the preview and the test of a template ────────────────
// Branding → Email templates lists every template the platform keeps from
// the catalog (services/email/templateCatalog.ts): the ones it sends, with
// the placeholders their senders fill, and the ones it no longer sends. The
// preview and the test render a template through the email core, filled
// with the catalog's sample values, in the running edition only.

/**
 * The visitor languages beyond the platform's own, for the reply e-mail's
 * template, and whether the switch that sends it in them is on
 * (docs/visitor-widget/P2E.md §8.3). Null when they cannot be read: the tab
 * then shows the platform's languages, and everything else works.
 */
async function visitorMailLanguages(config: ServerConfig, edition: Edition, offered: readonly string[]) {
  try {
    const [{ policy }, mail] = await Promise.all([readEditionVisitorLanguages(config, edition), readVisitorMailSwitch(config, edition)]);
    const locales = VISITOR_LANGUAGES.filter((language) => !offered.includes(language.id)).map((language) => ({
      id: language.id,
      name: language.name,
      dir: language.dir,
      published: policy.enabled.includes(language.id),
      review: visitorPackReview(language.id),
    }));
    return { locales, mail };
  } catch (err) {
    console.warn('[admin] visitor languages of the email templates unreadable:', err instanceof Error ? err.message : String(err));
    return null;
  }
}

/**
 * GET /email-templates/catalog: every slug, and the languages this edition
 * sends. A mail goes out in a language the platform offers, else in the
 * first of them, then in English when that row is missing or switched off
 * (resolveEmailScope): an Iranian platform's English row is its last
 * resort, and its Turkish one is never sent.
 */
adminManagementRouter.get('/email-templates/catalog', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const config = serverConfigOf(req);
  let edition: Edition;
  try {
    edition = await getPlatformEdition(config);
  } catch (e) {
    if (!respondEditionUnavailable(res, e)) res.status(500).json({ error: 'EDITION_READ_FAILED' });
    return;
  }
  const offered = await getPlatformAllowedLocales(config);
  const visitor = await visitorMailLanguages(config, edition, offered);
  return res.json({
    edition,
    locales: { offered, fallback: 'en' },
    templates: catalogView(edition, visitor?.locales),
    ...(visitor ? { visitorMail: visitor.mail } : {}),
  });
});

/**
 * A template to render or try: the text being edited (subject and HTML
 * together), or none of it for the saved row. `.strict()`: an edition, a
 * recipient or anything else in the body is refused rather than ignored.
 */
const templateTryFields = {
  slug: z.string().min(1).max(100),
  locale: z.string().min(1).max(10),
  subject: z.string().max(2_000).optional(),
  html_body: z.string().max(500_000).optional(),
  text_body: z.string().max(500_000).nullable().optional(),
};
const templatePreviewSchema = z.object({ ...templateTryFields, scheme: z.enum(['light', 'dark']).default('light') }).strict();
const templateTestSchema = z.object(templateTryFields).strict();
interface TemplateTry {
  slug: string;
  locale: string;
  subject?: string;
  html_body?: string;
  text_body?: string | null;
}

/** The posted text, or the running edition's saved row when nothing was posted; null when there is neither. */
async function templateToTry(config: ServerConfig, edition: Edition, body: TemplateTry): Promise<TemplateContent | null> {
  if (body.html_body === undefined && body.subject === undefined) return readPlatformTemplate(config, edition, body.slug, body.locale);
  return { subject: body.subject ?? '', html_body: body.html_body ?? '', text_body: body.text_body || null };
}

/**
 * POST /email-templates/preview: the mail as it would be sent, as JSON (the
 * API's CSP would not let the panel frame a page of it; the panel draws it
 * in a sandboxed srcDoc), with its content problems as codes. Nothing is
 * sent and nothing is saved.
 */
adminManagementRouter.post('/email-templates/preview', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = templatePreviewSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  const body = parsed.data as TemplateTry & { scheme: 'light' | 'dark' };
  const locale = templateLocale(body.slug, body.locale);
  if (!locale) return res.status(400).json(TEMPLATE_LOCALE_NOT_SUPPORTED);
  body.locale = locale;
  const config = serverConfigOf(req);
  try {
    const edition = await getPlatformEdition(config);
    const content = await templateToTry(config, edition, body);
    if (!content) return res.status(404).json({ error: 'template_not_found' });
    const { slug, scheme } = body;
    return res.json(await previewPlatformTemplate(config, { edition, slug, locale, content, scheme }));
  } catch (e) {
    if (!respondEditionUnavailable(res, e)) {
      console.error('[admin] email template preview failed:', e instanceof Error ? e.message : e);
      res.status(500).json({ error: 'preview_failed' });
    }
  }
});

/** Template tests one Super Admin may send in ten minutes, and in a day. */
const TEMPLATE_TESTS_SHORT = { windowSeconds: 10 * 60, max: 10 };
const TEMPLATE_TESTS_DAY = { windowSeconds: 24 * 60 * 60, max: 50 };

/**
 * POST /email-templates/test-send: the template (as being edited, or as
 * saved), with the sample values, through the email core to the signed-in
 * Super Admin's own verified address, never another. Counted per admin in
 * the shared send quota (as the panel's own test buttons are, routes/email.ts),
 * so a held button or a script cannot turn it into a burst from the
 * platform's domain.
 */
adminManagementRouter.post('/email-templates/test-send', async (req, res) => {
  const adminId = await requirePlatformAdmin(req, res);
  if (!adminId) return;
  const parsed = templateTestSchema.safeParse(req.body ?? {});
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  const body = parsed.data as TemplateTry;
  const locale = templateLocale(body.slug, body.locale);
  if (!locale) return res.status(400).json(TEMPLATE_LOCALE_NOT_SUPPORTED);
  body.locale = locale;
  // A test is of a whole template: its subject and HTML both, or the saved row's.
  if ((body.subject === undefined) !== (body.html_body === undefined)) return res.status(400).json({ error: 'invalid_request' });
  const config = serverConfigOf(req);
  try {
    const edition = await getPlatformEdition(config);
    const content = await templateToTry(config, edition, body);
    if (!content) return res.status(404).json({ error: 'template_not_found' });
    if (!content.subject.trim() || !content.html_body.trim()) return res.status(400).json({ error: 'template_empty' });

    const identity = await findIdentityById(config, adminId);
    const to = identity?.emailVerifiedAt ? parseEmailAddress(identity.email) : null;
    if (!to) return res.status(400).json({ error: 'verified_email_required' });

    const short = await takeEmailQuota(config, { scope: 'email_template_test_admin', key: adminId, ...TEMPLATE_TESTS_SHORT });
    const day = short.allowed
      ? await takeEmailQuota(config, { scope: 'email_template_test_admin_day', key: adminId, ...TEMPLATE_TESTS_DAY })
      : short;
    if (!day.allowed) {
      res.setHeader('Retry-After', String(day.retryAfterSeconds));
      return res.status(429).json({ error: 'test_limit_reached', retry_after_seconds: day.retryAfterSeconds });
    }

    const { slug } = body;
    const result = await sendPlatformTemplateTest(config, { edition, slug, locale, content, to });
    return res.status(result.success ? 200 : 502).json({
      success: result.success,
      sent_to: to,
      ...(result.success ? {} : { error: result.error, error_code: result.errorCode ?? 'provider_error' }),
    });
  } catch (e) {
    if (!respondEditionUnavailable(res, e)) {
      console.error('[admin] email template test failed:', e instanceof Error ? e.message : e);
      res.status(500).json({ error: 'test_failed' });
    }
  }
});

// ═══════════════════════════════════════════════════════════════════════
// GOTRUE CUTOVER: dashboard operations that previously ran browser-direct
// against Supabase and depended on `authenticated`/auth.uid() RLS. They
// now run here behind requirePlatformAdmin + service_role.
// ═══════════════════════════════════════════════════════════════════════

// ── Platform settings (single row) ─────────────────────────────────────
adminManagementRouter.get('/platform-settings', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const sb = getServiceClient(serverConfigOf(req));
  const { data, error } = await sb
    .from('platform_settings')
    .select('*')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ settings: data });
});

function isKnownTimeZone(zone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: zone });
    return true;
  } catch {
    return false;
  }
}

/** A language of the panel, in any letter case. */
const panelLocaleSchema = z.string().trim().toLowerCase().pipe(z.enum(PANEL_LOCALES));
const platformSettingsSchema = z.object({
  default_locale: panelLocaleSchema.optional(),
  active_locales: boundedArray(panelLocaleSchema, 50, 1).transform((ids) => [...new Set(ids)]).optional(),
  // An IANA zone the runtime knows (Super Admin → Branding → General picks
  // from them); anything else would break the schedules that fall back to it.
  timezone: z.string().min(1).max(100).refine(isKnownTimeZone, 'Unknown time zone').optional(),
  site_mode: z.string().min(1).max(50).optional(),
  region_mode: z.string().min(1).max(50).optional(),
  region_currency: z.string().max(20).nullable().optional(),
  // Signup verification policy — see server/services/auth/signupPolicy.ts.
  signup_verification_method: z.enum(['link', 'otp']).optional(),
  signup_verification_gate: z.enum(['before', 'after']).optional(),
  // Public self-signup on/off — see server/services/auth/signupPolicy.ts.
  signup_enabled: z.boolean().optional(),
  // Default plan for NEW signups — see server/services/billing/signupPlan.ts.
  signup_default_plan_mode: z.enum(['free', 'trial']).optional(),
});


adminManagementRouter.put('/platform-settings', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = platformSettingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const sb = getServiceClient(serverConfigOf(req));
  const payload = { ...parsed.data, updated_at: new Date().toISOString() };
  const { data: existing, error: lookupError } = await sb
    .from('platform_settings')
    .select('*')
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (lookupError) return res.status(500).json({ error: lookupError.message });
  const q = existing
    ? sb.from('platform_settings').update(payload).eq('id', (existing as { id: string }).id).select('*').single()
    : sb.from('platform_settings').insert(payload).select('*').single();
  const { data: savedSettings, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  // The signup policy is memoised for 30s in the auth path — drop it now so
  // an operator's change takes effect on the very next signup.
  invalidateSignupPolicyCache();
  invalidateSignupPlanCache();
  // region_mode / active_locales / default_locale feed the public config.
  invalidatePlatformPublicConfig();
  // region_mode decides the allowed locales and the edition (Iran vs
  // International: currency, gateways) — the next money request must see it.
  invalidatePlatformRegionCache();
  publishCacheInvalidation(['platform']);
  // The plan a new workspace starts on: a trial or the free one.
  const signupPlan = (row: unknown) => ({ signup_default_plan_mode: (row as Record<string, unknown> | null)?.signup_default_plan_mode });
  await recordAdminChange(serverConfigOf(req), sb, {
    actorId,
    ip: req.ip,
    action: 'admin.signup_plan.updated',
    entityType: 'platform_settings',
    before: signupPlan(existing),
    after: signupPlan(savedSettings),
  });
  await recordAdminChange(serverConfigOf(req), sb, {
    actorId,
    ip: req.ip,
    action: 'admin.platform_settings.updated',
    entityType: 'platform_settings',
    before: { ...(existing as object | null), ...signupPlan(null) },
    after: { ...(savedSettings as object | null), ...signupPlan(null) },
  });
  return res.json({ success: true, settings: savedSettings });
});


// ── Platform domains / branding ────────────────────────────────────────
// RLS on these tables requires a Supabase-auth admin JWT (auth.uid()), which
// this first-party-session app never has in the browser — writes silently
// matched zero rows there. Writes must go through this admin-gated route.
const platformDomainsSchema = z.object({
  primary_domain: z.string().max(255).nullable().optional(),
  canonical_base_url: z.string().max(2000).nullable().optional(),
  app_base_url: z.string().max(2000).nullable().optional(),
  api_base_url: z.string().max(2000).nullable().optional(),
  // `widget_base_url` and `asset_base_url` are NOT here, and their absence is
  // the point. Widget deployment URLs live in `widget_platform_settings`
  // (Super Admin → Widget → Deployment URLs) and nothing reads these two —
  // migration 20260419082857 moved them and marked the columns DEPRECATED,
  // kept only so a rollback has somewhere to land. A zod object strips keys it
  // does not declare, so a client that still sends them is simply ignored
  // rather than writing a second, competing answer for the same URL.
  public_base_url: z.string().max(2000).nullable().optional(),
  help_center_base_url: z.string().max(2000).nullable().optional(),
  // `email_base_url` is not here either: no mail reads it (their links are the
  // app address's, services/auth-email.ts). Its column stays.
});

// Reads of the three rows the Branding page edits. They used to be read
// browser-direct from Supabase with the anon key, which only worked against
// hosted Supabase (the self-host chain grants anon nothing on two of them) and
// tied the dashboard to a Supabase URL. Same gate as the writes below.
adminManagementRouter.get('/platform-domains', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const sb = getServiceClient(serverConfigOf(req));
  const { data, error } = await sb.from('platform_domains').select('*').limit(1).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ domains: data });
});

adminManagementRouter.get('/platform-branding', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const sb = getServiceClient(serverConfigOf(req));
  const { data, error } = await sb.from('platform_branding').select('*').limit(1).maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  // The uploaded logo and symbol as URLs (the row holds their keys only).
  return res.json({ branding: data, assets: await readCustomBrandAssets(serverConfigOf(req)) });
});

// The platform's own logo and symbol: uploads, never typed URLs
// (server/routes/platformBrandAssets.ts).
adminManagementRouter.use('/platform-branding/assets', platformBrandAssetsRouter);

adminManagementRouter.get('/platform-branding-localized', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const sb = getServiceClient(serverConfigOf(req));
  const { data, error } = await sb.from('platform_branding_localized').select('*').order('locale');
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ branding: data ?? [] });
});

adminManagementRouter.put('/platform-domains', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = platformDomainsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const sb = getServiceClient(serverConfigOf(req));
  const payload = { ...parsed.data, updated_at: new Date().toISOString() };
  const { data: existing, error: readError } = await sb.from('platform_domains').select('*').limit(1).maybeSingle();
  if (readError) return res.status(500).json({ error: readError.message });
  const fields = changedFieldProblems(parsed.data, existing as Record<string, unknown> | null);
  if (fields.length) return res.status(400).json({ error: 'Invalid input', fields });
  const { data, error } = existing
    ? await sb
        .from('platform_domains')
        .update(payload)
        .eq('id', (existing as { id: string }).id)
        .select()
        .maybeSingle()
    : await sb.from('platform_domains').insert(payload).select().maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  invalidatePlatformHosts();
  await recordAdminChange(serverConfigOf(req), sb, {
    actorId, ip: req.ip, action: 'admin.platform_domains.updated', entityType: 'platform_domains', before: existing, after: data,
  });
  return res.json({ domains: data });
});

const platformBrandingSchema = z.object({
  logo_url: z.string().max(2000).nullable().optional(),
  favicon_url: z.string().max(2000).nullable().optional(),
  primary_color: z.string().max(50).nullable().optional(),
  secondary_color: z.string().max(50).nullable().optional(),
  pwa_icon_url: z.string().max(2000).nullable().optional(),
  pwa_enabled: z.boolean().optional(),
  pwa_short_name: z.string().max(30).nullable().optional(),
  pwa_background_color: z.string().max(50).nullable().optional(),
  // "Interface defaults": the values migration 104's CHECKs allow.
  default_ui_font_size: z.enum(['xs', 'sm', 'md', 'lg', 'xl']).optional(),
  default_ui_accent: z.enum(['blue', 'emerald', 'violet', 'amber', 'rose', 'slate']).optional(),
  default_ui_chroma: z.enum(['color', 'mono']).optional(),
  default_ui_skin: z.enum(['cloud', 'linen', 'graphite']).optional(),
});

adminManagementRouter.put('/platform-branding', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = platformBrandingSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const sb = getServiceClient(serverConfigOf(req));
  const payload = { ...parsed.data, updated_at: new Date().toISOString() };
  const { data: existing, error: readError } = await sb.from('platform_branding').select('*').limit(1).maybeSingle();
  if (readError) return res.status(500).json({ error: readError.message });
  const fields = changedFieldProblems(parsed.data, existing as Record<string, unknown> | null);
  if (fields.length) return res.status(400).json({ error: 'Invalid input', fields });
  const { data, error } = existing
    ? await sb
        .from('platform_branding')
        .update(payload)
        .eq('id', (existing as { id: string }).id)
        .select()
        .maybeSingle()
    : await sb.from('platform_branding').insert(payload).select().maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  invalidatePlatformPublicConfig();
  publishCacheInvalidation(['platform']);
  return res.json({ branding: data });
});

const platformBrandingLocalizedSchema = z
  .object({
    locale: z.string().min(2).max(10),
    platform_name: z.string().max(255).optional(),
    meta_title: z.string().max(500).nullable().optional(),
    meta_description: z.string().max(2000).nullable().optional(),
    social_share_title: z.string().max(500).nullable().optional(),
    social_share_description: z.string().max(2000).nullable().optional(),
    legal_company_display_name: z.string().max(255).nullable().optional(),
    footer_company_text: z.string().max(1000).nullable().optional(),
    // widget_display_name, knowledge_base_title, support_label,
    // browser_title_format and public_site_title are left out (stripped from
    // a save): nothing ever drew them, so the Branding page no longer offers
    // them. Their columns stay.
  })
  .strip();

adminManagementRouter.put('/platform-branding-localized', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = platformBrandingLocalizedSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const sb = getServiceClient(serverConfigOf(req));
  const payload = { ...parsed.data, updated_at: new Date().toISOString() };
  // One row per language: two first saves of one at once both land.
  const { data, error } = await sb
    .from('platform_branding_localized')
    .upsert(payload, { onConflict: 'locale' })
    .select()
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  // platform_name is the widget's powered-by brand and platform_display_name.
  invalidatePlatformPublicConfig();
  publishCacheInvalidation(['platform']);
  return res.json({ branding: data });
});

// ── Workspace panel theme ("قالب") ─────────────────────────────────────
// Which theme every workspace panel wears, platform-wide, and that theme's
// options (Art: its layout and colour scheme), from shared/panelThemes.ts.
// Everyone reads both through the public config
// (platform_branding.workspace_panel_theme / workspace_panel_theme_options);
// only this route writes them.
//
// `options` is optional and partial: the values given are merged into the
// stored entry of `theme`, and every other theme's entry is kept, so saving
// Art's colour scheme never forgets its layout or another theme's choices.
// Without options the options column is left alone (and need not exist yet:
// a database from before migration 254 can still switch themes).
const PANEL_THEME_OPTIONS_COLUMN = 'workspace_panel_theme_options';
const panelThemeSchema = z.object({ theme: z.enum(PANEL_THEME_IDS), options: z.unknown().optional() });

type PanelThemeRow = { id: string; workspace_panel_theme?: string; workspace_panel_theme_options?: unknown };

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

const PANEL_THEME_MIGRATION_REQUIRED = {
  error: 'Saving theme options needs database migration 254 (platform_branding.workspace_panel_theme_options).',
  code: 'migration_required',
} as const;

/** The write named the options column and the table has none (before 254). */
function isMissingOptionsColumn(error: { code?: string; message?: string }): boolean {
  return (
    (error.code === 'PGRST204' || error.code === '42703') &&
    String(error.message ?? '').includes(PANEL_THEME_OPTIONS_COLUMN)
  );
}

adminManagementRouter.put('/panel-theme', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = panelThemeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const { theme } = parsed.data;
  const options = parsed.data.options;
  if (options !== undefined && !isValidPanelThemeOptions(theme, options)) {
    return res.status(400).json({ error: 'Invalid theme options' });
  }
  const setsOptions = options !== undefined && Object.keys(options).length > 0;
  const config = serverConfigOf(req);
  const sb = getServiceClient(config);
  const { data: existing, error: lookupError } = await sb.from('platform_branding').select('*').limit(1).maybeSingle();
  if (lookupError) return res.status(500).json({ error: lookupError.message });
  const row = existing as PanelThemeRow | null;
  // `select('*')` returns every column the table has: no options column
  // means migration 254 is not applied yet, so options cannot be kept.
  // (Without a row there is nothing to look at: the insert below tells.)
  if (setsOptions && row && !(PANEL_THEME_OPTIONS_COLUMN in row)) {
    return res.status(409).json(PANEL_THEME_MIGRATION_REQUIRED);
  }

  const storedOptions = asObject(row?.workspace_panel_theme_options);
  const previousEntry = asObject(storedOptions[theme]);
  const nextEntry = setsOptions ? { ...previousEntry, ...(options as Record<string, string>) } : previousEntry;
  const nextOptions = { ...storedOptions, [theme]: nextEntry };
  const payload: Record<string, unknown> = { workspace_panel_theme: theme, updated_at: new Date().toISOString() };
  if (setsOptions) payload[PANEL_THEME_OPTIONS_COLUMN] = nextOptions;
  const { error } = row
    ? await sb.from('platform_branding').update(payload).eq('id', row.id).select().maybeSingle()
    : await sb.from('platform_branding').insert(payload).select().maybeSingle();
  if (error) {
    if (setsOptions && isMissingOptionsColumn(error)) return res.status(409).json(PANEL_THEME_MIGRATION_REQUIRED);
    return res.status(500).json({ error: error.message });
  }
  invalidatePlatformPublicConfig();
  publishCacheInvalidation(['platform']);
  await insertAuditLogRows(config, sb, {
    workspace_id: null,
    user_id: actorId,
    action: 'admin.panel_theme.changed',
    entity_type: 'platform_branding',
    entity_id: row?.id ?? null,
    old_value: setsOptions
      ? { theme: row?.workspace_panel_theme ?? null, options: storedOptions[theme] ?? null }
      : { theme: row?.workspace_panel_theme ?? null },
    new_value: setsOptions ? { theme, options: nextEntry } : { theme },
  });
  return res.json({ theme, options: resolvePanelThemeOptions(theme, setsOptions ? nextOptions : storedOptions) });
});


// ── Global email settings: gone ────────────────────────────────────────
//
// `email_settings` (workspace_id IS NULL) held one field the Super Admin
// could still set, `reply_to_email`, under Branding → Email settings. It was
// read by nothing: the offline-message fallback in server/routes/widget.ts
// reads the WORKSPACE's row, never this one, and no message ever carried it
// as a Reply-To. Reply-To is transport identity, like From, so it belongs to
// the email provider and nowhere else: it is the provider's `reply_to`
// (Super Admin → Providers → Email), which every message carries when set.
// A second place for it would be the same mistake as the old sender_email
// was, so the routes went with the field. The page offers a value stored
// here while the provider has none (server/routes/adminEmailProviders.ts),
// and the columns stay for rollback.


const featureFlagUpdateSchema = z.object({ enabled: z.boolean() });

adminManagementRouter.patch('/feature-flags/:id', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  const parsed = featureFlagUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const sb = getServiceClient(serverConfigOf(req));
  const { data, error } = await sb
    .from('feature_flags')
    .update({ enabled: parsed.data.enabled })
    .eq('id', req.params.id)
    .is('workspace_id', null)
    .select('*')
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Flag not found' });
  const flag = data as { id: string; key: string; enabled: boolean };
  await recordAdminChange(serverConfigOf(req), sb, {
    actorId, ip: req.ip, action: 'admin.feature_flag.updated', entityType: 'feature_flag', entityId: flag.id,
    before: null, after: { enabled: flag.enabled }, about: { key: flag.key },
  });
  return res.json({ flag: data });
});

// ── All workspace domains (platform-wide directory) ────────────────────
adminManagementRouter.get('/domains', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const sb = getServiceClient(serverConfigOf(req));
  const { data, error } = await sb
    .from('workspace_domains')
    .select('*, workspaces(name)')
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) return res.status(500).json({ error: error.message });
  // `fixed`: a workspace's registered website (services/ownerWebsite.ts).
  const rows = (data ?? []) as Array<DomainRowKey & Record<string, unknown>>;
  const fixed = await fixedDomainIds(serverConfigOf(req), rows);
  return res.json({ domains: rows.map((d) => ({ ...d, fixed: fixed.has(d.id) })) });
});

// ── Edit a workspace's own domain (platform admin override) ────────────
// The workspace owner manages these in Settings → Domains. A platform admin
// may correct/replace the value or move the "primary" flag without being a
// member of that workspace. Same canonical-input contract as the workspace
// route, and the same origin cache invalidation so the change is live at once.
const adminDomainPatchSchema = z.object({
  domain: z.string().min(1).max(300).optional(),
  is_primary: z.boolean().optional(),
});

adminManagementRouter.patch('/domains/:id', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = adminDomainPatchSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  if (parsed.data.domain === undefined && parsed.data.is_primary === undefined) {
    return res.status(400).json({ error: 'Nothing to update' });
  }

  const sb = getServiceClient(serverConfigOf(req));
  const { data: existing } = await sb
    .from('workspace_domains')
    .select('id, domain, workspace_id, is_primary, verified, normalized_domain')
    .eq('id', req.params.id)
    .maybeSingle();
  if (!existing) return res.status(404).json({ error: 'Domain not found' });
  const existingDomain = existing as DomainRowKey & { domain: string; is_primary: boolean | null };

  // The registered website (the row holding the account owner's website,
  // verified) is fixed for good (owner, 2026-10-28; services/ownerWebsite.ts),
  // for Super Admin too: it keeps its value and its flag, and while it is
  // the primary no other row takes the flag. Other rows edit as before.
  const fixed = { error: 'The primary domain cannot be changed.', code: 'PRIMARY_DOMAIN_FIXED' };
  const isFixed = (await fixedDomainIds(serverConfigOf(req), [existingDomain])).size > 0;
  if (isFixed && existingDomain.is_primary && parsed.data.is_primary === false) return res.status(403).json(fixed);
  if (!existingDomain.is_primary && parsed.data.is_primary === true) {
    const { data: primary, error: primaryError } = await sb
      .from('workspace_domains')
      .select('id, workspace_id, verified, normalized_domain')
      .eq('workspace_id', existingDomain.workspace_id)
      .eq('is_primary', true);
    if (primaryError) return res.status(500).json({ error: primaryError.message });
    if ((await fixedDomainIds(serverConfigOf(req), (primary ?? []) as DomainRowKey[])).size) return res.status(403).json(fixed);
  }

  const update: Record<string, unknown> = {};
  let nextDomain: string | null = null;
  if (parsed.data.domain !== undefined) {
    const input = parseWorkspaceDomainInput(parsed.data.domain);
    if (!input.ok) {
      const failure = input as Extract<DomainInputResult, { ok: false }>;
      return res.status(400).json({ error: failure.message, code: failure.code });
    }
    if (isFixed && input.domain !== existingDomain.domain) return res.status(403).json(fixed);
    // The row keeps its `verified` flag, so a platform host
    // (services/platformHosts.ts) would become a verified claim on it: only
    // the platform's own workspace may hold one.
    if ((await isPlatformHost(serverConfigOf(req), input.domain))
      && !(await isPlatformWorkspace(serverConfigOf(req), existingDomain.workspace_id))) {
      return res.status(409).json({ error: 'This domain belongs to the platform.', code: 'PLATFORM_DOMAIN' });
    }
    nextDomain = input.domain;
    update.domain = input.domain;
  }
  if (parsed.data.is_primary !== undefined) update.is_primary = parsed.data.is_primary;

  if (parsed.data.is_primary === true) {
    await sb
      .from('workspace_domains')
      .update({ is_primary: false })
      .eq('workspace_id', existingDomain.workspace_id);
  }

  const { data, error } = await sb
    .from('workspace_domains')
    .update(update)
    .eq('id', req.params.id)
    .select('*, workspaces(name)')
    .maybeSingle();
  if (error) {
    if (error.code === '23505') {
      return res.status(409).json({ error: 'This domain is already registered.', code: 'DOMAIN_TAKEN' });
    }
    return res.status(500).json({ error: error.message });
  }

  invalidateWorkspaceOriginCache(existingDomain.workspace_id);
  if (existingDomain.domain) invalidateOriginHostCache(existingDomain.domain);
  if (nextDomain) invalidateOriginHostCache(nextDomain);
  publishCacheInvalidation([
    `widget:${existingDomain.workspace_id}`,
    `origin:${existingDomain.workspace_id}`,
    ...(existingDomain.domain ? [`host:${existingDomain.domain}`] : []),
    ...(nextDomain ? [`host:${nextDomain}`] : []),
  ]);
  return res.json({ domain: data });
});


// ── Login attempts for an email (security forensics) ───────────────────
const loginAttemptsSchema = z.object({
  email: z.string().min(3).max(320),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

adminManagementRouter.get('/login-attempts', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  const parsed = loginAttemptsSchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const sb = getServiceClient(serverConfigOf(req));
  const { data, error } = await sb
    .from('login_attempts')
    .select('*')
    .ilike('email', ilikeExact(parsed.data.email))
    .order('created_at', { ascending: false })
    .limit(parsed.data.limit);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ attempts: data ?? [] });
});

// ── Runtime config writes (admin-only keys) ────────────────────────────
const RUNTIME_CONFIG_KEY_RE = /^[a-z0-9_]{3,80}$/;

/**
 * The call network row (signalling URLs, the TURN relay) has its own route,
 * PUT /api/admin/calls/rtc-endpoints (Super Admin → Voice & Video), which
 * keeps the relay's shared secret encrypted, works out whether one is
 * stored, validates the ICE URLs a browser would refuse and audits the
 * change. Written or removed raw from here it would lose the secret's
 * envelope or store one in clear, and a removed row takes every call's
 * signalling URL with it. No page writes it through this route.
 */
const CALL_RTC_ENDPOINTS_KEY = 'call_rtc_endpoints';
const CALL_RTC_ENDPOINTS_REFUSAL = 'call_rtc_endpoints is saved from Super Admin: use the Voice & Video settings.';

/**
 * The AI routing (`ai_model_routing`) and the measured conversation profile
 * (`ai_conversation_profile`) are written only by their validated, audited
 * routes (server/routes/adminAiModels.ts: Super Admin → Providers → AI).
 * Written raw from here, a chain could name an unpriced or disabled model
 * and skip the audit and the legacy mirror.
 */
const AI_ROUTING_REFUSAL = 'This setting is saved from Super Admin → Providers → AI.';

/**
 * Keys the cached widget config is derived from (storage URLs, the AI
 * provider check, the legacy pre-chat policy, call channels): a write
 * flushes every cache on every node.
 */
const WIDGET_INPUT_RUNTIME_KEYS = new Set([
  'default_storage_provider',
  'default_ai_provider',
  'widget_prechat_fields',
  'call_control_plane',
]);

// The credential redaction of runtime-config values lives in
// server/lib/secretRedaction.ts (Super Admin's billing gateways use it too);
// re-exported here for the existing imports.
export { redactRuntimeConfigValue, keepStoredRuntimeSecrets };

/**
 * The email provider rows go through their own store (server/services/
 * email/providerConfigStore.ts), here as on Super Admin → Providers → Email:
 * the read never carries a secret, encrypted or not, and a write is
 * validated against the provider registry, keeps a blank secret, encrypts
 * and is audited. This generic route used to read and write them raw.
 */
async function emailProviderView(config: ServerConfig, key: EmailProviderKey): Promise<{ value: unknown; secretKeysSet: string[] }> {
  const view = await readEmailProviderForAdmin(config, key);
  return {
    value: view.provider_name ? { provider_name: view.provider_name, config: view.config } : null,
    secretKeysSet: view.secretKeysSet.map((field) => `config.${field}`),
  };
}

adminManagementRouter.get('/runtime-config/:key', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  if (!RUNTIME_CONFIG_KEY_RE.test(req.params.key)) return res.status(400).json({ error: 'Invalid key' });
  const config = serverConfigOf(req);
  if (isEmailProviderKey(req.params.key)) {
    try {
      return res.json(await emailProviderView(config, req.params.key));
    } catch {
      return res.status(500).json({ error: 'email_provider_unavailable' });
    }
  }
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('app_runtime_config')
    .select('key, value')
    .eq('key', req.params.key)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  return res.json(redactRuntimeConfigValue((data as { value?: unknown } | null)?.value ?? null));
});

adminManagementRouter.put('/runtime-config/:key', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  if (!RUNTIME_CONFIG_KEY_RE.test(req.params.key)) return res.status(400).json({ error: 'Invalid key' });
  const body = req.body as { value?: unknown };
  if (body?.value === undefined || body.value === null || typeof body.value !== 'object') {
    return res.status(400).json({ error: 'Invalid input' });
  }
  // The auth provider is never DB-switchable — first-party gs_session auth
  // is the sole identity system (see src/providers/sync.ts).
  if (req.params.key === 'default_auth_provider') {
    return res.status(400).json({ error: 'The auth provider cannot be changed at runtime.' });
  }
  if (req.params.key === CALL_RTC_ENDPOINTS_KEY) return res.status(400).json({ error: CALL_RTC_ENDPOINTS_REFUSAL });
  if (isAiRoutingProtectedKey(req.params.key)) return res.status(400).json({ error: AI_ROUTING_REFUSAL });
  const config = serverConfigOf(req);
  if (isEmailProviderKey(req.params.key)) {
    const value = body.value as { provider_name?: unknown; config?: unknown };
    try {
      const result = await writeEmailProviderConfig(config, req.params.key, {
        provider_name: String(value.provider_name ?? ''),
        config: isPlainObject(value.config) ? value.config : {},
      }, { userId: actorId });
      if ('error' in result) {
        return res.status(result.error === 'storage_error' ? 500 : 400)
          .json({ error: result.error, ...(result.field ? { field: result.field } : {}) });
      }
      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: 'storage_error' });
    }
  }
  const sb = getServiceClient(config);
  const { data: stored, error: readError } = await sb
    .from('app_runtime_config')
    .select('value')
    .eq('key', req.params.key)
    .maybeSingle();
  if (readError) return res.status(500).json({ error: readError.message });
  const storedValue = (stored as { value?: unknown } | null)?.value ?? null;
  const value = keepStoredRuntimeSecrets(storedValue, body.value);
  const { error } = await sb
    .from('app_runtime_config')
    .upsert(
      { key: req.params.key, value, updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    );
  if (error) return res.status(500).json({ error: error.message });
  await recordAdminChange(config, sb, {
    actorId, ip: req.ip, action: 'admin.runtime_config.updated', entityType: 'app_runtime_config',
    before: storedValue, after: value, about: { key: req.params.key },
  });
  if (WIDGET_INPUT_RUNTIME_KEYS.has(req.params.key)) publishCacheInvalidation(['all']);
  return res.json({ success: true });
});

adminManagementRouter.delete('/runtime-config/:key', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  if (!RUNTIME_CONFIG_KEY_RE.test(req.params.key)) return res.status(400).json({ error: 'Invalid key' });
  if (req.params.key === CALL_RTC_ENDPOINTS_KEY) return res.status(400).json({ error: CALL_RTC_ENDPOINTS_REFUSAL });
  if (isAiRoutingProtectedKey(req.params.key)) return res.status(400).json({ error: AI_ROUTING_REFUSAL });
  const config = serverConfigOf(req);
  if (isEmailProviderKey(req.params.key)) {
    // Through the store, so removing the platform's mail transport is
    // audited like every other change to it.
    try {
      const result = await writeEmailProviderConfig(config, req.params.key, { provider_name: 'disabled', config: {} }, { userId: actorId });
      if ('error' in result) return res.status(500).json({ error: result.error });
      return res.json({ success: true });
    } catch {
      return res.status(500).json({ error: 'storage_error' });
    }
  }
  const sb = getServiceClient(config);
  const { error } = await sb.from('app_runtime_config').delete().eq('key', req.params.key);
  if (error) return res.status(500).json({ error: error.message });
  if (WIDGET_INPUT_RUNTIME_KEYS.has(req.params.key)) publishCacheInvalidation(['all']);
  return res.json({ success: true });
});
