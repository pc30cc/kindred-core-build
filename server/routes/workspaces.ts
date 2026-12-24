/**
 * WORKSPACE RESOLUTION ROUTES — release-critical.
 *
 * Backs `useWorkspaces()`/`useAccount()`/`useCreateWorkspace()`
 * (src/hooks/useWorkspace.ts), which used to query `workspaces`/`accounts`
 * directly from the browser and rely on RLS scoped to `auth.uid()`. Now
 * that dashboard identity comes from the first-party `gs_session` cookie
 * (server/lib/workspaceAuth.ts) instead of a Supabase Auth session,
 * `auth.uid()` is NULL for those browser-direct queries — they silently
 * returned zero rows, meaning no logged-in user could resolve a workspace
 * to enter the app at all. This router replaces those direct queries with
 * service_role-backed, session-authenticated lookups.
 *
 * ROUTE ORDERING: every STATIC path (`/`, `/account`, `/provision-account`)
 * is registered before any `/:workspaceId`-shaped route. Express matches
 * routes in registration order, so a dynamic param registered first would
 * "shadow" a static route with the same segment count — `GET /account`
 * would never be reached, captured instead by `GET /:workspaceId` with
 * workspaceId="account" (this happened; see the fix commit). The
 * workspaceId param itself is ALSO constrained to a UUID shape via an
 * inline path-to-regexp pattern (not just checked inside the handler via
 * authorizeWorkspaceAccess's own UUID_RE, which still runs too, as
 * defense-in-depth) — this is what makes the ordering fix structural
 * rather than incidental: even a future static route added in the wrong
 * position could not be captured by `:workspaceId`, because a non-UUID
 * segment can never match that param pattern in the first place.
 */
import { Router, type Request } from 'express';
import { z } from 'zod';
import { CONTACT_EMAIL, CONTACT_ROW_LIMITS } from '../../shared/contactRow.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { requireUser, authorizeWorkspaceAccess, serverConfigOf } from '../lib/workspaceAuth.js';
import { assertPhoneVerificationSatisfied } from '../services/phoneVerification/index.js';
import { PhoneVerificationError } from '../services/phoneVerification/types.js';
import { isEmailVerified } from '../services/auth/identity.js';
import { getSignupVerificationPolicy } from '../services/auth/signupPolicy.js';
import { applySignupPlanToWorkspace } from '../services/billing/signupPlan.js';

import { checkEntitlementFromDB } from '../middleware/featureGating.js';
import { isErrorCode } from '../middleware/failureAnswers.js';
import { getCapability } from '../services/billing/capabilityRegistry.js';
import { invalidateOriginHostCache, invalidateWorkspaceOriginCache } from '../services/widget/public.js';
import { parseWorkspaceDomainInput, type DomainInputResult } from '../utils/workspaceDomainInput.js';
import { shownHost } from '../utils/shownHost.js';
import { sitesWithSeoData } from '../services/seo/siteResolver.js';
import { dropPlatformWebsite, isPlatformHost, isPlatformWorkspace } from '../services/platformHosts.js';
import { fixedDomainIds, isOwnerWebsiteTaken, storeWebsite, storedWebsite, websiteEdit, type DomainRowKey } from '../services/ownerWebsite.js';
import { createStorageUrlResolver } from '../services/storage/urlResolver.js';
import { maySeeModelNames, withoutModelNames } from '../services/ai/modelNames.js';

export const workspacesRouter = Router();

// Matches server/lib/workspaceAuth.ts's own UUID_RE shape (case-insensitive
// by allowing both cases directly in the character class, since Express's
// route regex matching does not honor a separate `i` flag here).
// Explicitly widened to `string` (not a preserved literal type) — Express's
// route-param type inference otherwise tries to parse a param NAME out of
// this literal at the type level and chokes on the parenthesized regex,
// inferring a bogus property like `workspaceId([0`. Widening makes every
// route below fall back to the generic (index-signature) params type,
// where `req.params.workspaceId: string` is valid and correct.
const WORKSPACE_ID_PARAM: string = ':workspaceId([0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12})';

// Because the param pattern above is a computed (non-literal-preserving)
// string, Express's type-level route-param parser can't infer `req.params`
// from the path text the way it does for a plain `:workspaceId` literal —
// these two request types spell it out explicitly for the handlers below.
type WorkspaceIdRequest = Request<{ workspaceId: string }>;
type WorkspaceDomainRequest = Request<{ workspaceId: string; domainId: string }>;

// ═══════════════════ STATIC ROUTES (no :workspaceId) ═══════════════════

// ── GET /api/workspaces — every workspace the caller is a member of ──────
workspacesRouter.get('/', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const userId = await requireUser(req, res);
  if (!userId) return;

  const sb = getServiceClient(config);
  const { data: memberships, error: memberErr } = await sb
    .from('workspace_members')
    .select('workspace_id')
    .eq('user_id', userId);
  if (memberErr) return res.status(500).json({ error: memberErr.message });

  const workspaceIds = (memberships || []).map((m) => m.workspace_id);
  if (workspaceIds.length === 0) return res.json({ workspaces: [] });

  const { data: workspaces, error: wsErr } = await sb
    .from('workspaces')
    .select('*')
    .in('id', workspaceIds);
  if (wsErr) return res.status(500).json({ error: wsErr.message });

  // The logo, so a client can show a workspace as a face rather than a line
  // of text. It does not live on `workspaces` — `workspace_branding` owns it,
  // as either a URL somebody pasted or a key into our own storage, and the
  // widget resolves it the same way (see routes/widget.ts).
  const { data: branding } = await sb
    .from('workspace_branding')
    .select('workspace_id, logo_url, logo_storage_key')
    .in('workspace_id', workspaceIds);

  const resolver = createStorageUrlResolver(config);
  const logos = new Map<string, string | null>();
  for (const row of branding ?? []) {
    const id = String(row.workspace_id);
    logos.set(id, row.logo_url || (await resolver.workspace(id, row.logo_storage_key)) || null);
  }

  // The website, so a client can show which site a workspace serves beside
  // its name (the native apps' Settings). It lives on `workspace_domains`,
  // one row per domain: the verified primary first, then any verified one,
  // then the primary, then the oldest.
  const { data: domains } = await sb
    .from('workspace_domains')
    .select('workspace_id, domain, verified, is_primary, created_at')
    .in('workspace_id', workspaceIds);

  const websites = new Map<string, string>();
  const rank = (d: { verified?: boolean | null; is_primary?: boolean | null }) =>
    (d.verified ? 2 : 0) + (d.is_primary ? 1 : 0);
  const ordered = [...(domains ?? [])].sort(
    (a, b) => rank(b) - rank(a) || String(a.created_at ?? '').localeCompare(String(b.created_at ?? '')),
  );
  for (const row of ordered) {
    const id = String(row.workspace_id);
    const domain = typeof row.domain === 'string' ? row.domain.trim() : '';
    if (domain && !websites.has(id)) websites.set(id, domain);
  }

  return res.json({
    workspaces: (workspaces || []).map((w) => ({
      ...w,
      logo_url: logos.get(String(w.id)) ?? null,
      website_domain: websites.get(String(w.id)) ?? null,
    })),
  });
});

// ── GET /api/workspaces/account — the caller's account ───────────────────
// Named distinctly from the (unrelated) `accounts` business entity vs.
// `profiles`/user identity — see database/README.md's account/workspace
// hierarchy. Kept under this router rather than accountRouter (account.ts)
// because accountRouter's `/me` already means "the user's own profile",
// a different concept from the account/workspace business entity here.
workspacesRouter.get('/account', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const userId = await requireUser(req, res);
  if (!userId) return;

  const sb = getServiceClient(config);
  const { data: membership, error: memberErr } = await sb
    .from('account_members')
    .select('account_id')
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle();
  if (memberErr) return res.status(500).json({ error: memberErr.message });
  if (!membership?.account_id) return res.status(404).json({ error: 'No account found' });

  const { data: account, error: accErr } = await sb
    .from('accounts')
    .select('*')
    .eq('id', membership.account_id)
    .maybeSingle();
  if (accErr) return res.status(500).json({ error: accErr.message });
  if (!account) return res.status(404).json({ error: 'No account found' });

  return res.json({ account });
});

// ── POST /api/workspaces/provision-account — first-run account+workspace ─
// Backs WorkspaceRedirect.tsx's auto-provision path, which used to call
// supabase.rpc('provision_account_on_signup', { _user_id: user.id })
// directly from the browser. That RPC is SECURITY DEFINER but — unlike
// create_workspace_atomic — takes _user_id with NO internal check that it
// matches the caller: any authenticated caller could provision a phantom
// account/workspace attributed to an ARBITRARY other user's profile id
// (their own access is unaffected, but it pollutes the target user's data
// and is unbounded resource-exhaustion griefing). Routing it through the
// session-derived userId here closes that off — the RPC is now only ever
// invoked with the caller's own id, mirroring how /api/workspaces (POST,
// above/below) already calls create_workspace_within_limit.
workspacesRouter.post('/provision-account', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const userId = await requireUser(req, res);
  if (!userId) return;

  // Same NEW-signup policy as POST / above: provisioning the first-run
  // account/workspace makes this user its owner, so it must not be
  // reachable as a verification bypass for that same policy.
  //
  // EXCEPTION — and only here: when the operator has set the signup gate to
  // 'after', first-run provisioning is exactly the step that is meant to
  // happen before verification, with the in-app banner driving the user to
  // verify afterwards. Every OTHER owner-creating path (POST /, extra
  // workspaces, invitations) keeps the hard gate regardless of this policy.
  const signupPolicy = await getSignupVerificationPolicy(config);
  if (signupPolicy.gate !== 'after' && !(await isEmailVerified(config, userId))) {
    return res.status(403).json({ error: 'email_verification_required' });
  }


  const sb = getServiceClient(config);
  // The workspace this creates verifies its account owner's website
  // (trg_workspaces_auto_register_owner_domain). The account is the caller's
  // first one, as the RPC picks it, or a new one the caller owns.
  const { data: firstAccount, error: firstAccountError } = await sb
    .from('account_members')
    .select('account_id')
    .eq('user_id', userId)
    .order('created_at', { ascending: true })
    .limit(1)
    .maybeSingle();
  if (firstAccountError) return res.status(500).json({ error: firstAccountError.message });
  const accountId = (firstAccount as { account_id?: string } | null)?.account_id;
  const ownerId = (accountId && (await accountOwnerId(config, accountId))) || userId;
  await dropPlatformWebsite(config, ownerId, accountId);

  // The caller's own account: its website is the owner's, required for a NEW
  // account as at signup (owner, 2026-10-28; services/ownerWebsite.ts), so an
  // invited or offboarded member gets one only with a website. One no
  // workspace holds yet (missing, or taken meanwhile) may come with this
  // request: WorkspaceRedirect asks for it after such a refusal.
  if (ownerId === userId) {
    const sent = typeof req.body?.website === 'string' ? req.body.website : undefined;
    const website = await websiteEdit(config, userId, sent);
    if (website.ok === false) return res.status(website.status).json({ error: website.code, code: website.code });
    if (website.write) await storeWebsite(config, userId, website.write);
    else if (!accountId && !(await storedWebsite(config, userId))?.trim()) {
      return res.status(400).json({ error: 'EMPTY', code: 'EMPTY' });
    }
  }

  // The RPC creates a workspace only while the account has none, and that
  // INSERT verifies the owner's website unchecked (the trigger): refused
  // first while the origin resolver hands it to another account's workspace.
  const { data: firstWorkspace, error: firstWorkspaceError } = accountId
    ? await sb.from('workspaces').select('id').eq('account_id', accountId).limit(1).maybeSingle()
    : { data: null, error: null };
  if (firstWorkspaceError) return res.status(500).json({ error: firstWorkspaceError.message });
  if (!firstWorkspace && (await isOwnerWebsiteTaken(config, ownerId))) {
    return res.status(409).json({ error: 'DOMAIN_TAKEN', code: 'DOMAIN_TAKEN' });
  }

  const { error } = await sb.rpc('provision_account_on_signup', { _user_id: userId });
  if (isVerifiedDomainConflict(error)) return res.status(409).json({ error: 'DOMAIN_TAKEN', code: 'DOMAIN_TAKEN' });
  if (error) return res.status(500).json({ error: error.message });

  // NEW signups only: the workspace this call created gets its starting plan
  // (trial or free) per the platform policy. An account that already had one
  // keeps what it has, with or without a subscription, so changing the
  // setting is not retroactive.
  if (!firstWorkspace) {
    const { data: newWs } = await sb
      .from('workspaces')
      .select('id')
      .eq('owner_id', userId)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (newWs?.id) {
      try { await applySignupPlanToWorkspace(config, (newWs as { id: string }).id); }
      catch (e) { console.error('[provision-account] signup plan failed:', e); }
    }
  }
  return res.json({ ok: true });
});

/**
 * The workspace INSERT trigger verified the owner's website, and another
 * workspace already holds it verified (workspace_domains_verified_domain_uniq).
 * Signup refuses such a website first (services/ownerWebsite.ts); this is a
 * claim made in between, or a website stored before. The RPC rolls back as a
 * whole, so no account or workspace is left behind, and the website, not
 * registered, may still be replaced.
 */
function isVerifiedDomainConflict(error: { message?: string } | null): boolean {
  return !!error && /workspace_domains_verified_domain_uniq/.test(error.message || '');
}

/**
 * The owner of an account: the profile whose website the workspace INSERT
 * trigger reads, which is not necessarily the member creating the workspace.
 */
async function accountOwnerId(config: ServerConfig, accountId: string): Promise<string | null> {
  const { data } = await getServiceClient(config)
    .from('accounts')
    .select('owner_id')
    .eq('id', accountId)
    .maybeSingle();
  return (data as { owner_id?: string | null } | null)?.owner_id ?? null;
}

// ── Workspace capacity (max_workspaces) ──────────────────────────────────
// `max_workspaces` is an ACCOUNT-level cap (see usageResolvers.ts's
// KNOWN_UNSUPPORTED note): it is enforced at workspace creation, not as a
// per-workspace usage counter. The effective cap for an account is the
// most generous cap among its workspaces' plans, so a single upgraded
// workspace lifts the account.
interface WorkspaceCapacity {
  used: number;
  limit: number | null; // null = unlimited
  canCreate: boolean;
  plan: string | null;
}

async function resolveWorkspaceCapacity(
  config: ServerConfig,
  accountId: string,
): Promise<WorkspaceCapacity> {
  const sb = getServiceClient(config);
  const { data: rows, error } = await sb
    .from('workspaces')
    .select('id')
    .eq('account_id', accountId);
  // Unread is not "none": the account would look empty, and on no plan.
  if (error) throw new Error(`workspace_capacity_read_failed: ${error.message}`);
  const ids = (rows || []).map((r) => r.id as string);
  const used = ids.length;

  const registryDefault = getCapability('max_workspaces')?.defaultValue;
  let limit: number | null = typeof registryDefault === 'number' ? registryDefault : 1;
  let plan: string | null = null;
  let unlimited = false;

  for (const id of ids) {
    const ent = await checkEntitlementFromDB(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      id,
      'max_workspaces',
      { numeric: true, selfHostBillingUnlimited: config.selfHostBillingUnlimited },
    );
    if (ent.plan && !plan) plan = ent.plan;
    if (!ent.limitValid || typeof ent.limit !== 'number') continue;
    if (ent.limit < 0) { unlimited = true; break; }
    if (limit !== null && ent.limit > limit) limit = ent.limit;
  }

  if (unlimited) return { used, limit: null, canCreate: true, plan };
  return { used, limit, canCreate: limit === null || used < limit, plan };
}

// ── GET /api/workspaces/capacity — can the caller create another one? ────
workspacesRouter.get('/capacity', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const userId = await requireUser(req, res);
  if (!userId) return;

  const sb = getServiceClient(config);
  const { data: membership } = await sb
    .from('account_members')
    .select('account_id')
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle();
  if (!membership?.account_id) return res.status(404).json({ error: 'No account found' });

  const capacity = await resolveWorkspaceCapacity(config, membership.account_id);
  return res.json(capacity);
});

// ── POST /api/workspaces — create a workspace within the caller's account ─
const createWorkspaceSchema = z.object({
  accountId: z.string().uuid(),
  name: z.string().trim().min(1).max(120),
});

workspacesRouter.post('/', async (req, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const userId = await requireUser(req, res);
  if (!userId) return;

  const parsed = createWorkspaceSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors });
  }

  // NEW-signup policy: an unverified account cannot become a workspace
  // owner. See identity.ts's isEmailVerified for why this is enforced here
  // rather than at login — legacy/migrated users are unaffected once
  // 029_backfill_legacy_email_verification.sql has run.
  if (!(await isEmailVerified(config, userId))) {
    return res.status(403).json({ error: 'email_verification_required' });
  }

  const sb = getServiceClient(config);

  // Membership BEFORE the plan cap: resolveWorkspaceCapacity reads the
  // target account's workspace count and plan, and its 403 body reports
  // them (limit/used/plan). Evaluating it for an arbitrary client-supplied
  // accountId would let a non-member probe another tenant's plan/usage and
  // would mask the real rejection reason. create_workspace_within_limit
  // still performs its own is_account_member check (the authoritative,
  // race-free one); this early check only keeps the cap from running for
  // strangers, and answers exactly as that RPC would.
  const { data: membership, error: memberErr } = await sb
    .from('account_members')
    .select('account_id')
    .eq('account_id', parsed.data.accountId)
    .eq('user_id', userId)
    .limit(1)
    .maybeSingle();
  if (memberErr) return res.status(500).json({ error: memberErr.message });
  if (!membership) return res.status(400).json({ error: 'Not an account member' });

  // Plan cap — enforced server-side so the UI gate can never be the only
  // thing standing between a client and an over-quota workspace.
  const capacity = await resolveWorkspaceCapacity(config, parsed.data.accountId);
  const limitReached = (used: number) => res.status(403).json({
    error: 'workspace_limit_reached',
    feature: 'max_workspaces',
    limit: capacity.limit,
    used,
    plan: capacity.plan,
    upgrade_required: true,
  });
  if (!capacity.canCreate) return limitReached(capacity.used);

  // The new workspace verifies the account OWNER's website (the trigger),
  // so a platform host stored there is dropped first, and one the origin
  // resolver hands to another account's workspace is refused.
  const ownerId = await accountOwnerId(config, parsed.data.accountId);
  if (ownerId) await dropPlatformWebsite(config, ownerId, parsed.data.accountId);
  if (ownerId && (await isOwnerWebsiteTaken(config, ownerId))) {
    return res.status(409).json({ error: 'DOMAIN_TAKEN', code: 'DOMAIN_TAKEN' });
  }

  // `create_workspace_within_limit` (migration 319d) counts the account's
  // workspaces again under the account's lock and writes the new one in the
  // same step, so requests sent together do not each pass the check above.
  // It is SECURITY DEFINER but takes `_user_id` explicitly rather than
  // reading auth.uid() — it does its own is_account_member(_account_id,
  // _user_id) check internally, so a caller who isn't a member of accountId
  // is rejected by the function itself, not by anything client-supplied here.
  const { data, error } = await sb.rpc('create_workspace_within_limit', {
    _account_id: parsed.data.accountId,
    _name: parsed.data.name,
    _user_id: userId,
    _max_workspaces: capacity.limit,
  });
  if (isVerifiedDomainConflict(error)) return res.status(409).json({ error: 'DOMAIN_TAKEN', code: 'DOMAIN_TAKEN' });
  if (error) {
    // The caller was no member any more when the function looked, or a code
    // raised on purpose. Anything else is a failure, not a refusal.
    if (error.message === 'Not an account member' || isErrorCode(error.message)) return res.status(400).json({ error: error.message });
    console.error('[workspaces] create failed:', error.message);
    return res.status(500).json({ error: 'workspace_create_failed' });
  }
  const verdict = data as { verdict?: string; workspace_id?: string; used?: number } | null;
  if (verdict?.verdict === 'limit_reached') return limitReached(verdict.used ?? capacity.used);

  return res.json({ workspaceId: verdict?.workspace_id });
});

// ═══════════════════ DYNAMIC ROUTES (/:workspaceId/...) ═══════════════════

// ── GET /api/workspaces/:workspaceId — minimal identity (id/slug/name) ───
// Backs CreateWorkspaceDialog.tsx's post-create redirect (previously a
// direct `supabase.from('workspaces').select('slug')` — same auth.uid()
// problem as everything else in this file).
workspacesRouter.get(`/${WORKSPACE_ID_PARAM}`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId);
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspaces')
    .select('id, slug, name')
    .eq('id', req.params.workspaceId)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  if (!data) return res.status(404).json({ error: 'Workspace not found' });
  return res.json(data);
});

const updateWorkspaceSchema = z.object({ name: z.string().trim().min(1).max(120) });

// ── PATCH /api/workspaces/:workspaceId — rename (settings/GeneralPage.tsx) ─
workspacesRouter.patch(`/${WORKSPACE_ID_PARAM}`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const parsed = updateWorkspaceSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true });
  if (!auth) return;
  const sb = getServiceClient(config);
  const { error } = await sb
    .from('workspaces')
    .update({ name: parsed.data.name, updated_at: new Date().toISOString() })
    .eq('id', req.params.workspaceId);
  if (error) return res.status(500).json({ error: error.message });
  publishCacheInvalidation([`widget:${req.params.workspaceId}`]);
  return res.json({ success: true });
});

// ── GET /api/workspaces/:workspaceId/role — the caller's own role ────────
// Backs src/hooks/useWorkspaceRole.ts, which used to query
// workspace_members directly (RLS on auth.uid(), silently empty without a
// Supabase Auth session). This endpoint drives client-side authorization UI,
// so a platform super admin who bypasses workspace membership must receive an
// admin-capable role. Returning null for that caller made the UI render the
// operator restrictions even though the server correctly authorized them.
workspacesRouter.get(`/${WORKSPACE_ID_PARAM}/role`, async (req: WorkspaceIdRequest, res) => {
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId);
  if (!auth) return;
  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({ role: auth.isAdmin ? 'admin' : auth.role });
});

// ── GET /api/workspaces/:workspaceId/primary-domain ───────────────────────
// Backs the sidebar's workspace-name subtitle. Narrow, read-only reuse of
// the "Members can view domains" read access (full domain CRUD is a
// separate, not-yet-migrated settings page — out of scope here).
workspacesRouter.get(`/${WORKSPACE_ID_PARAM}/primary-domain`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId);
  if (!auth) return;

  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_domains')
    .select('domain, is_primary, verified')
    .eq('workspace_id', req.params.workspaceId)
    .order('is_primary', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({
    domain: data?.domain ?? null,
    is_primary: data?.is_primary ?? null,
    verified: data?.verified ?? null,
  });
});

// ── Workspace branding (settings/GeneralPage.tsx, useBranding.ts) ─────────
/** The branding of a workspace that has no row: what the columns hold in a new one. Its first save writes the row. */
const unsavedBranding = (workspaceId: string): Record<string, unknown> => ({
  workspace_id: workspaceId,
  platform_name: '',
  short_name: 'Platform',
  primary_color: '#3B82F6',
  accent_color: '#1E40AF',
  contact_info: {},
});

workspacesRouter.get(`/${WORKSPACE_ID_PARAM}/branding`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId);
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_branding')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .maybeSingle();
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ branding: await withDerivedLogoUrl(config, req.params.workspaceId, data ?? unsavedBranding(req.params.workspaceId)) });
});

/**
 * `workspace_branding.logo_storage_key` is the only persisted record of an
 * uploaded workspace icon; `logo_url` is derived here for whichever provider
 * is primary right now, so promoting a new one rewrites no rows. A row that
 * still carries an operator-typed external link keeps it.
 */
async function withDerivedLogoUrl(
  config: ServerConfig,
  workspaceId: string,
  row: Record<string, unknown> | null,
): Promise<Record<string, unknown> | null> {
  if (!row) return row;
  const key = typeof row.logo_storage_key === 'string' ? row.logo_storage_key : null;
  const derived = await createStorageUrlResolver(config).workspace(workspaceId, key);
  return { ...row, logo_url: derived ?? row.logo_url ?? null };
}

/** The contact email is an address or none; every other field is taken as it comes. */
const brandingUpdateSchema = z.object({
  support_email: z.preprocess(
    (v) => (typeof v === 'string' ? v.trim() || null : v),
    z.string().max(CONTACT_ROW_LIMITS.email).regex(CONTACT_EMAIL, 'Invalid email').nullable().optional(),
  ),
}).passthrough();

/**
 * Platform-owned branding columns. Workspace owners/admins must never be able
 * to write these — the widget "powered by" credit and platform identity are
 * configured exclusively by the platform admin (widget_platform_settings /
 * platform_branding). Silently stripped so older clients keep working.
 */
const PLATFORM_OWNED_BRANDING_FIELDS = ['platform_name'] as const;

/** Which row it is: the route's own workspace, never the body's. */
const ROW_KEY_BRANDING_FIELDS = ['id', 'workspace_id'] as const;

/**
 * Storage-owned branding columns. `logo_storage_key` names an object in the
 * workspace's bucket namespace and is written ONLY by the icon upload route
 * (account.ts), never from a client body — a caller that could set it could
 * point this row at any key.
 *
 * The `*_url` columns are stripped for the opposite reason: this PATCH is a
 * `passthrough()` schema, so without this list a workspace admin could type
 * an arbitrary `https://…` into a media column. WebYar-managed media has
 * exactly one path — upload to WebYar storage, persist the canonical key,
 * derive the link on read — and a manually entered URL is not it. The
 * workspace icon already has that path (POST /api/account/workspace-icon);
 * `favicon_url` and `social_image_url` have no upload endpoint yet and are
 * therefore simply not writable until one exists, rather than being left
 * open as a manual-URL hole.
 */
const STORAGE_OWNED_BRANDING_FIELDS = [
  'logo_storage_key',
  'logo_url',
  'favicon_url',
  'social_image_url',
] as const;

workspacesRouter.patch(`/${WORKSPACE_ID_PARAM}/branding`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const parsed = brandingUpdateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input', details: parsed.error.flatten().fieldErrors });
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true });
  if (!auth) return;
  const updates = { ...(parsed.data as Record<string, unknown>) };
  for (const field of PLATFORM_OWNED_BRANDING_FIELDS) delete updates[field];
  for (const field of STORAGE_OWNED_BRANDING_FIELDS) delete updates[field];
  for (const field of ROW_KEY_BRANDING_FIELDS) delete updates[field];
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_branding')
    .upsert({ ...updates, workspace_id: req.params.workspaceId, updated_at: new Date().toISOString() }, { onConflict: 'workspace_id' })
    .select()
    .single();
  if (error) return res.status(500).json({ error: error.message });
  publishCacheInvalidation([`widget:${req.params.workspaceId}`]);
  return res.json({ branding: await withDerivedLogoUrl(config, req.params.workspaceId, data) });
});

// ── Domain management (settings/DomainsPage.tsx) ──────────────────────────
// Replaces direct browser supabase.from('workspace_domains') CRUD. Writes
// mirror the RLS policy being replaced exactly: workspace owner/admin AND
// `workspace_owner_phone_verified` (supabase/migrations/20260801223349_...sql,
// "Admins+ manage ws domains (phone gated)"). Reads stay member-level, same
// as the pre-existing "Authenticated users can view domains" read policy
// (scoped to this workspace here, since the old policy was USING (true)
// cross-tenant — a laxness we don't need to reproduce).

async function requireDomainManage(req, res, workspaceId: string): Promise<{ userId: string } | null> {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return null;
  try {
    await assertPhoneVerificationSatisfied(serverConfigOf(req), {
      actorUserId: auth.userId,
      purpose: 'widget_access',
      workspaceId,
    });
  } catch (err) {
    if (err instanceof PhoneVerificationError) {
      res.status(err.status).json({ error: err.code });
      return null;
    }
    throw err;
  }
  return { userId: auth.userId };
}

workspacesRouter.get(`/${WORKSPACE_ID_PARAM}/domains`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId);
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('workspace_domains')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .order('created_at', { ascending: true });
  if (error) return res.status(500).json({ error: error.message });
  // `fixed`: the registered website (services/ownerWebsite.ts), which the
  // page offers no control to remove or replace. `shown`: the name as people
  // read it (a Persian domain is stored as xn--…). `seo_data`: SEO results go
  // with the row when it is removed.
  const rows = (data ?? []) as Array<DomainRowKey & Record<string, unknown>>;
  const fixed = await fixedDomainIds(config, rows);
  const withSeo = await sitesWithSeoData(config, rows.map((d) => d.id).filter((id) => !fixed.has(id)));
  return res.json({ domains: rows.map((d) => ({ ...d, fixed: fixed.has(d.id), shown: shownHost(String(d.domain ?? '')), seo_data: withSeo.has(d.id) })) });
});

const addDomainSchema = z.object({ domain: z.string().min(1).max(300) });

workspacesRouter.post(`/${WORKSPACE_ID_PARAM}/domains`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const workspaceId = req.params.workspaceId;
  const parsed = addDomainSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  // Only a value that the INDEXED origin resolver can find may be stored —
  // see server/utils/workspaceDomainInput.ts for the canonical contract.
  const domainInput = parseWorkspaceDomainInput(parsed.data.domain);
  if (!domainInput.ok) {
    const failure = domainInput as Extract<DomainInputResult, { ok: false }>;
    return res.status(400).json({ error: failure.message, code: failure.code });
  }
  if (!(await requireDomainManage(req, res, workspaceId))) return;
  // The platform's own hosts (services/platformHosts.ts) belong to its own
  // workspace only.
  if ((await isPlatformHost(config, domainInput.domain)) && !(await isPlatformWorkspace(config, workspaceId))) {
    return res.status(409).json({ error: 'This domain belongs to the platform.', code: 'PLATFORM_DOMAIN' });
  }
  const sb = getServiceClient(config);
  // Once per workspace, however it was typed: the input above has the form of
  // the generated column (no scheme, no `www.`). Another workspace may add it too.
  const { data: listed, error: listedError } = await sb.from('workspace_domains')
    .select('id').eq('workspace_id', workspaceId).eq('normalized_domain', domainInput.domain).limit(1).maybeSingle();
  if (listedError) return res.status(500).json({ error: listedError.message });
  if (listed) return res.status(409).json({ error: 'This domain is already on your list.', code: 'DOMAIN_LISTED' });
  const { error } = await sb.from('workspace_domains').insert({
    workspace_id: workspaceId,
    domain: domainInput.domain,
  });
  if (error) {
    // Partial unique index: one VERIFIED domain may belong to one workspace.
    if (error.code === '23505') {
      return res.status(409).json({ error: 'This domain is already registered.', code: 'DOMAIN_TAKEN' });
    }
    return res.status(500).json({ error: error.message });
  }
  // Adding a customer domain is a DATA operation: no redeploy, no CORS env
  // change. Invalidate the origin caches so the new domain works right away.
  invalidateWorkspaceOriginCache(workspaceId);
  invalidateOriginHostCache(domainInput.domain);
  publishCacheInvalidation([`widget:${workspaceId}`, `origin:${workspaceId}`, `host:${domainInput.domain}`]);
  return res.json({ success: true });
});

async function loadDomainForWorkspace(sb: ReturnType<typeof getServiceClient>, workspaceId: string, domainId: string) {
  const { data } = await sb
    .from('workspace_domains')
    .select('id, domain, is_primary, workspace_id, verified, normalized_domain')
    .eq('id', domainId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  return data as (DomainRowKey & { domain: string | null; is_primary: boolean | null }) | null;
}

/**
 * THE REGISTERED WEBSITE IS FIXED (owner, 2026-10-28): the row that holds
 * the account owner's website, verified (services/ownerWebsite.ts
 * fixedDomainIds), is never removed and keeps the primary flag. Other
 * domains are added, removed and made primary as before.
 */
const PRIMARY_DOMAIN_FIXED = { error: 'The primary domain cannot be changed.', code: 'PRIMARY_DOMAIN_FIXED' };

workspacesRouter.delete(`/${WORKSPACE_ID_PARAM}/domains/:domainId`, async (req: WorkspaceDomainRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const { workspaceId, domainId } = req.params;
  if (!(await requireDomainManage(req, res, workspaceId))) return;
  const sb = getServiceClient(config);
  const existing = await loadDomainForWorkspace(sb, workspaceId, domainId);
  if (!existing) return res.status(404).json({ error: 'Domain not found' });
  if ((await fixedDomainIds(config, [existing])).size) return res.status(403).json(PRIMARY_DOMAIN_FIXED);
  const { error } = await sb.from('workspace_domains').delete().eq('id', domainId);
  if (error) return res.status(500).json({ error: error.message });
  // Removal must take effect immediately — a removed domain keeps working
  // until its cached entry is dropped.
  invalidateWorkspaceOriginCache(workspaceId);
  if (existing.domain) invalidateOriginHostCache(existing.domain);
  publishCacheInvalidation([
    `widget:${workspaceId}`,
    `origin:${workspaceId}`,
    ...(existing.domain ? [`host:${existing.domain}`] : []),
  ]);
  return res.json({ success: true });
});

workspacesRouter.patch(`/${WORKSPACE_ID_PARAM}/domains/:domainId/primary`, async (req: WorkspaceDomainRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const { workspaceId, domainId } = req.params;
  if (!(await requireDomainManage(req, res, workspaceId))) return;
  const sb = getServiceClient(config);
  const existing = await loadDomainForWorkspace(sb, workspaceId, domainId);
  if (!existing) return res.status(404).json({ error: 'Domain not found' });
  if (existing.is_primary) return res.json({ success: true });
  // The registered website keeps the flag; any other primary moves as before.
  const { data: primary, error: primaryError } = await sb
    .from('workspace_domains')
    .select('id, workspace_id, verified, normalized_domain')
    .eq('workspace_id', workspaceId)
    .eq('is_primary', true);
  if (primaryError) return res.status(500).json({ error: primaryError.message });
  if ((await fixedDomainIds(config, (primary ?? []) as DomainRowKey[])).size) return res.status(403).json(PRIMARY_DOMAIN_FIXED);
  await sb.from('workspace_domains').update({ is_primary: false }).eq('workspace_id', workspaceId);
  const { error } = await sb.from('workspace_domains').update({ is_primary: true }).eq('id', domainId);
  if (error) return res.status(500).json({ error: error.message });
  publishCacheInvalidation([`widget:${workspaceId}`, `origin:${workspaceId}`]);
  return res.json({ success: true });
});

// ── Provider usage logs (workspace-scoped) ───────────────────────────────
// Replaces browser-direct reads of `ai_usage_logs`/`storage_usage_logs`
// (src/hooks/useProviderUsage.ts), which relied on `authenticated` RLS.
// Workspace isolation is enforced server-side: the caller can only read the
// workspace in the path, and only after authorizeWorkspaceAccess passes.
const usageQuerySchema = z.object({
  limit: z.coerce.number().int().min(1).max(500).default(50),
  since: z.string().datetime().optional(),
});

workspacesRouter.get(`/${WORKSPACE_ID_PARAM}/usage/ai`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId);
  if (!auth) return;
  const parsed = usageQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const sb = getServiceClient(config);
  let q = sb
    .from('ai_usage_logs')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .order('created_at', { ascending: false })
    .limit(parsed.data.limit);
  if (parsed.data.since) q = q.gte('created_at', parsed.data.since);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  const logs = (data ?? []) as Array<Record<string, unknown>>;
  if (await maySeeModelNames(config, auth, req.params.workspaceId)) return res.json({ logs });
  // `metadata` lists the models that were tried.
  return res.json({ logs: logs.map((log) => ({ ...withoutModelNames(log), provider_name: null, metadata: {} })) });
});

workspacesRouter.get(`/${WORKSPACE_ID_PARAM}/usage/storage`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId);
  if (!auth) return;
  const parsed = usageQuerySchema.safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid input' });
  const sb = getServiceClient(config);
  let q = sb
    .from('storage_usage_logs')
    .select('*')
    .eq('workspace_id', req.params.workspaceId)
    .order('created_at', { ascending: false })
    .limit(parsed.data.limit);
  if (parsed.data.since) q = q.gte('created_at', parsed.data.since);
  const { data, error } = await q;
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ logs: data ?? [] });
});

// ── Non-secret provider selection metadata (workspace-scoped) ────────────
// Replaces browser-direct `provider_configs` SELECTs (src/providers/sync.ts,
// src/realtime/resolveClientRealtimeProvider.ts). Only the vendor selection
// fields are returned — the `config` column (credentials/secrets) never
// leaves the backend.
workspacesRouter.get(`/${WORKSPACE_ID_PARAM}/provider-selection`, async (req: WorkspaceIdRequest, res) => {
  const config: ServerConfig = serverConfigOf(req);
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId);
  if (!auth) return;
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('provider_configs')
    .select('provider_type, provider_name, is_active')
    .eq('workspace_id', req.params.workspaceId)
    .eq('is_active', true);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ overrides: data ?? [] });
});
