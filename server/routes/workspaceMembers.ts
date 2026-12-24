/**
 * WORKSPACE MEMBERS ROUTES — canonical server-owned seat-creation
 * boundary.
 *
 * Phases:
 *   - "Workspace Member Write Boundary — Strict Seat-Creation
 *     Canonicalization Pass" (boundary introduction).
 *   - "Service-Role Companion RPC + Max Agents Activation — Strict
 *     Unblock Pass" (this file's current shape).
 *
 * Why this exists:
 *   The actual `workspace_members` INSERT happens inside the SQL
 *   `accept_workspace_invitation_as(_token, _user_id)` SECURITY
 *   DEFINER RPC, callable only by `service_role`. The original
 *   `accept_workspace_invitation(_token)` RPC has its EXECUTE
 *   revoked from `anon`/`authenticated`/`public`, closing the
 *   browser-callable bypass that previously made `requireLimit`
 *   gating circumventable.
 *
 * Scope discipline:
 *   - Seat creation via the invitation-acceptance RPC is unchanged.
 *   - Member listing/role/deletion and invitation CRUD (below) were
 *     added to move TeamPage / StaffAccessPage / TeamDepartmentsPage
 *     off direct `supabase.from()` calls (see the block comment
 *     further down this file for why).
 *   - `requireLimit('max_agents', usageFnForLimit('max_agents'))` is
 *     mounted on the seat-creation path. The bypass is closed (see
 *     companion-RPC migration), so middleware here is the canonical
 *     enforcement chokepoint.
 *   - Already-member acceptance is allowed through without consuming
 *     a new seat (idempotent re-accept of an existing membership).
 *   - Pre-flight invitation lookup uses service_role so well-formed
 *     RPC errors (Invalid/Revoked/Expired/email mismatch) keep their
 *     existing HTTP semantics even for users who would also be
 *     rejected by the limit gate.
 */

import { Router } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { publishCacheInvalidation } from '../lib/cacheBus.js';
import { requireLimit } from '../middleware/featureGating.js';
import { usageFnForLimit } from '../services/billing/usageResolvers.js';
import { requireUser as requireSessionUser, authorizeWorkspaceAccess, serverConfigOf, type WorkspaceAuth } from '../lib/workspaceAuth.js';
import { runIdempotent, peekCommitted } from '../services/invitations/idempotency.js';
import { hydrateUserAvatars } from '../services/storage/urlResolver.js';
import { clearLockStateCache, resolveLockState } from '../services/billing/locks/state.js';
import { isMemberLocked } from '../services/billing/locks/predicates.js';
import { releaseLockedAgentChats } from '../services/billing/locks/release.js';
import { invalidateDepartmentCache } from '../services/calls/departments.js';
import { afterMemberReleased, releaseMemberChats, releasedConversationIds } from '../services/chatRouting.js';
import { canUseInbox } from '../../shared/chatRoles.js';
import { readWithColumnFallback } from '../lib/missingColumn.js';
import { hiddenMembersFor } from '../services/teamVisibility.js';
import { disconnectMember } from '../services/realtime/memberConnections.js';
import { takeMemberOutOfCalls } from '../services/calls/memberCalls.js';

export const workspaceMembersRouter = Router();

// ── Auth middleware — delegates to the central first-party session helper ─
async function requireUser(req, res, next) {
  const userId = await requireSessionUser(req, res);
  if (!userId) return;
  req.authUser = { id: userId };
  next();
}

const legacyInvitationGone = (_req, res) => res.status(410).json({
  error: 'LEGACY_INVITATION_API_RETIRED',
  replacement: '/api/workspace-invitations',
});

// Everything that used to stand between a token and a new seat — the
// pre-flight invitation lookup, the invited-email match, the
// email-verification gate, the `max_agents` limit gate — was removed with
// the route rather than left behind it. Middleware that no longer runs is
// worse than no middleware: it reads like a live guard, so the next person
// to re-point this path at a handler inherits gates that were never
// actually wired. `workspaceInvitations.ts` owns all of it now, and owns
// the tests for it.

// ──────────────────────────────────────────────────────────────────
// POST /api/workspace-members/accept-invitation
// Canonical server-owned seat-creation boundary.
// Body: { token: string }
// Auth: Bearer access token (Supabase user JWT).
// ──────────────────────────────────────────────────────────────────
workspaceMembersRouter.post(
  '/accept-invitation',
  legacyInvitationGone,
);

// ──────────────────────────────────────────────────────────────────
// Team management — members, roles, invitations.
//
// These replace direct `supabase.from('workspace_members'/
// 'workspace_invitations')` calls from TeamPage.tsx / StaffAccessPage.tsx
// / TeamDepartmentsPage.tsx, which relied on RLS scoped to auth.uid() and
// silently returned/wrote nothing once the frontend stopped carrying a
// Supabase Auth session (see the class of bug this migration exists to
// close). Reads are any-member (authorizeWorkspaceAccess); writes/deletes
// require owner/admin (manage: true), matching the RLS policies these
// routes replace (ws_admins_manage_invitations, and workspace_members'
// own owner/admin-only write policy).
// ──────────────────────────────────────────────────────────────────

const workspaceIdQuerySchema = z.object({ workspaceId: z.string().uuid() });

// Mirrors the DB `workspace_role` enum (see supabase/migrations). Keep in
// sync — TeamPage.tsx's `assignableRoles` / `allRolesWithOwner` assumes the
// backend accepts every one of these, not just owner/admin/agent.
const workspaceRoleSchema = z.enum([
  'owner', 'admin', 'agent', 'viewer', 'team_lead', 'sales_agent',
  'support_agent', 'marketing_manager', 'seo_manager', 'analyst',
  'developer', 'billing',
]);

// ──────────────────────────────────────────────────────────────────
// Owner/admin privilege boundary.
//
// `authorizeWorkspaceAccess(..., { manage: true })` treats owner and
// admin as equivalent — this mirrors the pre-migration RLS policies
// exactly (`ws_admins_manage_invitations`, "Admins+ can insert/delete
// members" all used `role IN ('owner','admin')`, and there was never
// an UPDATE policy on workspace_members at all). That equivalence is
// intentional and preserved for ordinary team management.
//
// Admins themselves are the owner's to manage: only the owner makes,
// changes, suspends or removes an admin. Invitations and offboarding keep
// that rule in the database (wi_can_manage_invitation); mayManageRole()
// keeps it for the role change and the suspension.
//
// But `workspaces.owner_id` designates exactly one canonical owner
// per workspace (set once, atomically, at creation — see
// create_workspace_atomic), and nothing in the schema keeps a
// workspace_members role change in sync with it: there is no trigger,
// no owner-count constraint, and `workspace_role` already permits
// more than one 'owner' row today if a caller ever wrote one. If an
// admin (or the owner) could freely PATCH role='owner' onto another
// member, invite role='owner', or delete/demote the canonical owner's
// membership row, workspaces.owner_id would silently point at a user
// who is no longer a member, or at a non-canonical "owner" — an
// ambiguous, inconsistent state with no way back.
//
// There is no ownership-transfer feature anywhere in this codebase
// (no RPC, no route, no UI) to reassign workspaces.owner_id safely.
// Per product decision, generic role assignment therefore NEVER
// grants or touches 'owner': the role can be read (existing owners
// show up correctly in listings) but never written through these
// endpoints, and the workspace_members row whose user_id matches
// workspaces.owner_id can never be role-changed or deleted through
// them either — not by an admin, and not by the owner acting on
// their own row. This applies uniformly regardless of who is asking;
// it is not a permission check, it is "this operation doesn't exist
// yet." A future explicit, atomic ownership-transfer flow can lift
// the second restriction for the owner's own row; the first
// restriction (no PATCH/invite can ever set role='owner') should
// remain even then — transfers should use a dedicated endpoint.
const OWNER_ROLE_ERROR = {
  error: 'owner_role_not_assignable',
  message: 'The owner role cannot be granted through this endpoint. Ownership transfer is not currently supported.',
};

const OWNER_REMOVAL_ERROR = {
  error: 'cannot_remove_owner',
  message: 'The workspace owner cannot be removed through this endpoint.',
};

const ADMIN_ROLE_ERROR = {
  error: 'FORBIDDEN_ROLE_ESCALATION',
  message: 'Only the workspace owner can add, change or remove admins.',
};

/** Whether the caller, already let in to manage the workspace, may manage a member of this role. */
function mayManageRole(auth: WorkspaceAuth, role: string): boolean {
  return auth.isAdmin || auth.role === 'owner' || (role !== 'admin' && role !== 'owner');
}

/** What offboard_workspace_member refuses, in the words of the routes above it. */
function sendOffboardError(res, message: string) {
  if (/FORBIDDEN_ROLE_ESCALATION/.test(message)) return res.status(403).json(ADMIN_ROLE_ERROR);
  if (/CANNOT_REMOVE_WORKSPACE_OWNER/.test(message)) return res.status(403).json(OWNER_REMOVAL_ERROR);
  if (/MEMBER_NOT_FOUND/.test(message)) return res.status(404).json({ error: 'member_not_found' });
  return res.status(500).json({ error: message });
}

/**
 * True when `userId` is the single canonical owner recorded on the workspace
 * row. null after answering 500: a workspace that could not be read says
 * nothing about who owns it, so the change must not be made.
 */
async function isCanonicalOwner(
  sb: ReturnType<typeof getServiceClient>,
  res,
  workspaceId: string,
  userId: string,
): Promise<boolean | null> {
  const { data: workspace, error } = await sb
    .from('workspaces')
    .select('owner_id')
    .eq('id', workspaceId)
    .maybeSingle();
  if (error || !workspace) {
    res.status(500).json({ error: 'workspace_unreadable' });
    return null;
  }
  return (workspace as { owner_id: string }).owner_id === userId;
}

/**
 * A member was suspended, reinstated or removed: the seat ranks shift
 * (simple billing phase 4, design §5). The cached lock state is dropped so
 * the next request sees the new ranks, and the open chats of whoever is now
 * past the seat limit go back to the queue. Best-effort and never awaited
 * by the response: the change itself already succeeded.
 */
function afterSeatChange(config: ServerConfig, workspaceId: string): void {
  clearLockStateCache(workspaceId);
  // Routing's cached member list (who is suspended) follows at once.
  invalidateDepartmentCache(workspaceId);
  void releaseLockedAgentChats(config, workspaceId).catch(() => undefined);
}

// GET /api/workspace-members/me?workspaceId=... — the caller's own seat.
// The one workspace read a member whose seat the plan paused still gets
// (authorizeWorkspaceAccess answers `seat_locked` everywhere else), so the
// app can say "your seat is paused" instead of failing on every call.
workspaceMembersRouter.get('/me', async (req, res) => {
  const parsedQuery = workspaceIdQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) return res.status(400).json({ error: 'workspaceId is required' });
  const auth = await authorizeWorkspaceAccess(req, res, parsedQuery.data.workspaceId, { allowSeatLocked: true });
  if (!auth) return;
  res.setHeader('Cache-Control', 'private, no-store');
  return res.json({
    user_id: auth.userId,
    role: auth.isAdmin ? 'admin' : auth.role,
    seat_locked: auth.seatLocked === true,
  });
});

// GET /api/workspace-members?workspaceId=... — members with profile + department names.
// Each member carries `seat_locked`: the plan has paused this seat (only
// while billing locks are on; never the owner or a suspended member).
workspaceMembersRouter.get('/', async (req, res) => {
  const parsedQuery = workspaceIdQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) return res.status(400).json({ error: 'workspaceId is required' });
  const { workspaceId } = parsedQuery.data;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;

  const config: ServerConfig = serverConfigOf(req);
  const sb = getServiceClient(config);
  // Before migration 278 the routing columns are not there yet: the list
  // still loads, each member reading as receiving chats at the default
  // maximum (what routing then does too).
  const { data: memberRows, error: memberErr, degraded } = await readWithColumnFallback(
    (columns) => sb.from('workspace_members').select(columns).eq('workspace_id', workspaceId),
    'id, role, created_at, user_id, suspended_at, suspend_reason, receives_chats, max_concurrent_chats',
    'id, role, created_at, user_id, suspended_at, suspend_reason',
    ['receives_chats', 'max_concurrent_chats'],
  );
  if (memberErr) return res.status(500).json({ error: (memberErr as { message?: string }).message || 'members_unreadable' });
  // A member a pair hides from the viewer (services/teamVisibility.ts) is not listed.
  let hidden: Set<string>;
  try {
    hidden = await hiddenMembersFor(config, workspaceId, auth.userId);
  } catch (err) {
    return res.status(500).json({ error: (err as Error).message || 'members_unreadable' });
  }
  const members = ((memberRows || []) as Array<{ id: string; role: string; created_at: string; user_id: string; [k: string]: unknown }>)
    .filter((m) => !hidden.has(m.user_id))
    .map((m) => (degraded ? { ...m, receives_chats: true, max_concurrent_chats: null } : m));

  const userIds = members.map((m) => m.user_id);
  const [{ data: profiles }, { data: deptMembers }, { data: depts }] = await Promise.all([
    userIds.length
      ? sb.from('profiles').select('id, full_name, email, avatar_storage_key').in('id', userIds)
      : Promise.resolve({ data: [] }),
    sb.from('workspace_department_members').select('user_id, department_id').eq('workspace_id', workspaceId),
    sb.from('workspace_departments').select('id, name').eq('workspace_id', workspaceId),
  ]);
  // Avatars are derived from the stored key for the provider that is primary
  // right now — one provider resolution for the whole member list.
  await hydrateUserAvatars(config, (profiles || []));
  const deptNameById = new Map((depts || []).map((d) => [d.id, d.name]));
  const deptsByUser = new Map<string, string[]>();
  for (const dm of deptMembers || []) {
    const name = deptNameById.get(dm.department_id);
    if (!name) continue;
    const list = deptsByUser.get(dm.user_id) || [];
    list.push(name);
    deptsByUser.set(dm.user_id, list);
  }

  const lockState = await resolveLockState(config, workspaceId, ['member']);
  const result = members.map((m) => ({
    ...m,
    profile: (profiles || []).find((p) => p.id === m.user_id) || null,
    department_names: deptsByUser.get(m.user_id) || [],
    seat_locked: isMemberLocked(lockState, m.user_id),
  }));
  return res.json({ members: result });
});

const updateRoleSchema = z.object({ role: workspaceRoleSchema });

// PATCH /api/workspace-members/:memberId?workspaceId=... — update a member's role.
workspaceMembersRouter.patch('/:memberId', async (req, res) => {
  const parsedQuery = workspaceIdQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) return res.status(400).json({ error: 'workspaceId is required' });
  const parsedBody = updateRoleSchema.safeParse(req.body);
  if (!parsedBody.success) return res.status(400).json({ error: 'invalid_role' });
  if (parsedBody.data.role === 'owner') return res.status(400).json(OWNER_ROLE_ERROR);
  const { workspaceId } = parsedQuery.data;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;

  const config: ServerConfig = serverConfigOf(req);
  const sb = getServiceClient(config);

  const { data: member } = await sb
    .from('workspace_members')
    .select('user_id, role')
    .eq('id', req.params.memberId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!member) return res.status(404).json({ error: 'member_not_found' });
  const isOwner = await isCanonicalOwner(sb, res, workspaceId, (member as { user_id: string }).user_id);
  if (isOwner === null) return;
  if (isOwner) {
    return res.status(403).json({
      error: 'cannot_modify_owner',
      message: 'The workspace owner cannot be demoted through this endpoint.',
    });
  }
  if (!mayManageRole(auth, (member as { role: string }).role) || !mayManageRole(auth, parsedBody.data.role)) {
    return res.status(403).json(ADMIN_ROLE_ERROR);
  }

  const { error } = await sb
    .from('workspace_members')
    .update({ role: parsedBody.data.role })
    .eq('id', req.params.memberId)
    .eq('workspace_id', workspaceId);
  if (error) return res.status(500).json({ error: error.message });
  // The role decides who routing may give chats (shared/chatRoles.ts): its
  // cached member list follows at once. A role without an Inbox cannot
  // answer the chats this member holds: they go back to routing (R-03).
  invalidateDepartmentCache(workspaceId);
  if (!canUseInbox(parsedBody.data.role)) {
    void releaseMemberChats(config, {
      workspaceId,
      userId: (member as { user_id: string }).user_id,
      method: 'member_role_changed',
    });
  }
  // Their open connections were joined with the old role's rights.
  void disconnectMember(config, (member as { user_id: string }).user_id);
  publishCacheInvalidation([`widget:${workspaceId}`]);
  return res.json({ ok: true });
});

const suspensionSchema = z.object({
  suspended: z.boolean(),
  reason: z.string().trim().max(500).optional().nullable(),
});

// PATCH /api/workspace-members/:memberId/suspension?workspaceId=...
// Bans (suspends) or reinstates a member. A suspended member keeps their
// membership row — history and audit stay intact — but
// authorizeWorkspaceAccess denies every workspace capability while the ban
// is active. Their open and pending chats go back to routing (R-03: they
// stayed theirs, invisible to colleagues, notifying nobody); finished ones
// keep them as who handled them. They leave the call center's desk too:
// offline until they choose a status again. The canonical owner can never be banned,
// and an owner/admin cannot ban themselves (that would lock the workspace
// out of management).
workspaceMembersRouter.patch('/:memberId/suspension', async (req, res) => {
  const parsedQuery = workspaceIdQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) return res.status(400).json({ error: 'workspaceId is required' });
  const parsedBody = suspensionSchema.safeParse(req.body);
  if (!parsedBody.success) return res.status(400).json({ error: 'invalid_body' });
  const { workspaceId } = parsedQuery.data;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;

  const config: ServerConfig = serverConfigOf(req);
  const sb = getServiceClient(config);

  const { data: member } = await sb
    .from('workspace_members')
    .select('user_id, role')
    .eq('id', req.params.memberId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!member) return res.status(404).json({ error: 'member_not_found' });
  const targetUserId = (member as { user_id: string }).user_id;

  const isOwner = await isCanonicalOwner(sb, res, workspaceId, targetUserId);
  if (isOwner === null) return;
  if (isOwner) {
    return res.status(403).json({ error: 'cannot_modify_owner' });
  }
  if (targetUserId === auth.userId) {
    return res.status(403).json({ error: 'cannot_suspend_self' });
  }
  if (!mayManageRole(auth, (member as { role: string }).role)) {
    return res.status(403).json(ADMIN_ROLE_ERROR);
  }

  const { error } = await sb
    .from('workspace_members')
    .update(
      parsedBody.data.suspended
        ? {
            suspended_at: new Date().toISOString(),
            suspended_by: auth.userId,
            suspend_reason: parsedBody.data.reason || null,
          }
        : { suspended_at: null, suspended_by: null, suspend_reason: null },
    )
    .eq('id', req.params.memberId)
    .eq('workspace_id', workspaceId);
  if (error) return res.status(500).json({ error: error.message });
  // A suspended member holds no seat (D3): suspending one can unpause the
  // next, reinstating one can pause the most recently joined.
  afterSeatChange(config, workspaceId);
  if (parsedBody.data.suspended) {
    void releaseMemberChats(config, { workspaceId, userId: targetUserId, method: 'member_suspended' });
    void disconnectMember(config, targetUserId);
    void takeMemberOutOfCalls(config, targetUserId, workspaceId);
    const { error: deskError } = await sb
      .from('call_center_agent_presence')
      .update({ status: 'offline' })
      .eq('workspace_id', workspaceId)
      .eq('user_id', targetUserId);
    if (deskError) console.warn('[workspace-members] call center status not set offline:', deskError.message);
  }
  publishCacheInvalidation([`widget:${workspaceId}`]);
  return res.json({ ok: true, suspended: parsedBody.data.suspended });
});



const chatRoutingSchema = z.object({
  receives_chats: z.boolean().optional(),
  // null = the workspace default (widget_settings.default_max_concurrent_chats).
  max_concurrent_chats: z.number().int().min(1).max(50).nullable().optional(),
}).strict().refine((b) => b.receives_chats !== undefined || b.max_concurrent_chats !== undefined, {
  message: 'nothing_to_update',
});

// PATCH /api/workspace-members/:memberId/chat-routing?workspaceId=...
// The member's chat routing (migration 278): "Receive chats automatically"
// (receives_chats) and their own maximum of concurrent chats (null = the
// workspace default). The owner's own switch included — the owner decides
// whether routing gives them chats too. Owners and admins only.
workspaceMembersRouter.patch('/:memberId/chat-routing', async (req, res) => {
  const parsedQuery = workspaceIdQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) return res.status(400).json({ error: 'workspaceId is required' });
  const parsedBody = chatRoutingSchema.safeParse(req.body);
  if (!parsedBody.success) return res.status(400).json({ error: 'invalid_body' });
  const { workspaceId } = parsedQuery.data;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;

  const config: ServerConfig = serverConfigOf(req);
  const sb = getServiceClient(config);
  const update: Record<string, unknown> = {};
  if (parsedBody.data.receives_chats !== undefined) update.receives_chats = parsedBody.data.receives_chats;
  if (parsedBody.data.max_concurrent_chats !== undefined) update.max_concurrent_chats = parsedBody.data.max_concurrent_chats;
  const { data, error } = await sb
    .from('workspace_members')
    .update(update)
    .eq('id', req.params.memberId)
    .eq('workspace_id', workspaceId)
    .select('id, user_id, receives_chats, max_concurrent_chats');
  if (error) return res.status(500).json({ error: error.message });
  const row = Array.isArray(data) ? data[0] : null;
  if (!row) return res.status(404).json({ error: 'member_not_found' });
  // Routing's member cache, and the widget's online/offline (who counts).
  invalidateDepartmentCache(workspaceId);
  publishCacheInvalidation([`widget:${workspaceId}`]);
  return res.json({ ok: true, member: row });
});

// DELETE /api/workspace-members/:memberId?workspaceId=... — remove a member.
//
// Offboarding is DESTRUCTIVE and was previously non-idempotent: a lost
// response followed by the client's retry ran a second full offboarding
// (duplicate history + audit rows, a second invitation-revocation sweep) or,
// once the membership row was gone, answered a bogus 404. Section C.3 routes
// it through the same atomic ledger as every other invitation mutation:
//
//   - a committed replay is resolved BEFORE the membership lookup (the row it
//     would look for no longer exists — that is the whole point),
//   - the same requestId with a different payload fails closed (409),
//   - `requestId` stays OPTIONAL so non-UI/service callers keep working; the
//     dashboard always sends one from the shared request-id book.
workspaceMembersRouter.delete('/:memberId', async (req, res) => {
  const parsedQuery = workspaceIdQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) return res.status(400).json({ error: 'workspaceId is required' });
  const { workspaceId } = parsedQuery.data;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;

  const config: ServerConfig = serverConfigOf(req);
  const sb = getServiceClient(config);

  const memberId = String(req.params.memberId);
  const reason = typeof req.body?.reason === 'string' ? req.body.reason.trim().slice(0, 300) || null : null;
  const rawRequestId = typeof req.body?.requestId === 'string' ? req.body.requestId.trim() : '';
  const requestId = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(rawRequestId)
    ? rawRequestId
    : null;
  const idemCall = {
    operation: 'offboard' as const,
    scopeKind: 'workspace' as const,
    requestId: requestId || '',
    actorId: auth.userId,
    workspaceId,
    fingerprintInput: { workspaceId, memberId, reason },
  };

  if (requestId) {
    const peek = await peekCommitted(config, idemCall);
    if (peek.conflict) return res.status(409).json({ error: 'IDEMPOTENCY_KEY_REUSED' });
    if (peek.committed) {
      return res.json({ ok: true, replayed: true, offboarding: peek.outcome!.safeResult });
    }
  }

  const { data: member } = await sb
    .from('workspace_members')
    .select('user_id')
    .eq('id', memberId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (!member) return res.status(404).json({ error: 'member_not_found' });
  const isOwner = await isCanonicalOwner(sb, res, workspaceId, (member as { user_id: string }).user_id);
  if (isOwner === null) return;
  if (isOwner) {
    return res.status(403).json(OWNER_REMOVAL_ERROR);
  }

  // Removing a member must also clear the invitation that seated them:
  // an already-accepted invitation is a spent record, and leaving it behind
  // both clutters the invitation list and collides with a fresh re-invite.
  // The consent record given with it stays (migration 319b). A failure is
  // logged and changes nothing else: the member is removed already, and the
  // list's own Delete still clears the invitation.
  const purgeAcceptedInvitation = async () => {
    try {
      const { data: profile, error: profileError } = await sb
        .from('profiles')
        .select('email')
        .eq('id', (member as { user_id: string }).user_id)
        .maybeSingle();
      if (profileError) throw new Error(profileError.message);
      const email = String(profile?.email || '').trim().toLowerCase();
      if (!email) return;
      const { error } = await sb
        .from('workspace_invitations')
        .delete()
        .eq('workspace_id', workspaceId)
        .eq('invited_email_normalized', email)
        .eq('status', 'accepted');
      if (error) throw new Error(error.message);
    } catch (err) {
      console.warn(`[workspace-members] accepted invitation not cleared in workspace ${workspaceId}:`,
        err instanceof Error ? err.message : err);
    }
  };

  // Offboarding released the member's open and pending chats in its own
  // transaction (278b: `released_conversation_ids`): they are announced and
  // routed again. A database before 278b releases nothing itself, so they
  // are released here (the member is gone by now, which changes nothing).
  const removedUserId = (member as { user_id: string }).user_id;
  const afterRemoval = (result: unknown) => {
    void disconnectMember(config, removedUserId);
    void takeMemberOutOfCalls(config, removedUserId, workspaceId);
    const released = (result as { released_conversation_ids?: unknown } | null)?.released_conversation_ids;
    if (Array.isArray(released)) {
      void afterMemberReleased(config, {
        workspaceId, userId: removedUserId, conversationIds: releasedConversationIds(released), method: 'member_removed',
      });
    } else {
      void releaseMemberChats(config, { workspaceId, userId: removedUserId, method: 'member_removed' });
    }
  };

  if (!requestId) {
    const { data, error } = await sb.rpc('offboard_workspace_member', {
      _workspace_id: workspaceId,
      _user_id: removedUserId,
      _actor_id: auth.userId,
      _reason: reason,
    });
    if (error) return sendOffboardError(res, error.message);
    await purgeAcceptedInvitation();
    afterSeatChange(config, workspaceId);
    afterRemoval(data);
    // The widget's team stack and availability follow the member set.
    publishCacheInvalidation([`widget:${workspaceId}`]);
    return res.json({ ok: true, replayed: false, offboarding: data });
  }

  const outcome = await runIdempotent(config, {
    ...idemCall,
    args: { user_id: removedUserId, reason },
  });
  if (outcome.error) {
    if (/IDEMPOTENCY_KEY_REUSED/.test(outcome.error.message)) {
      return res.status(409).json({ error: 'IDEMPOTENCY_KEY_REUSED' });
    }
    if (/IDEMPOTENCY_CONFLICT/.test(outcome.error.message)) {
      return res.status(409).json({ error: 'IDEMPOTENCY_CONFLICT' });
    }
    return sendOffboardError(res, outcome.error.message);
  }
  await purgeAcceptedInvitation();
  if (!outcome.replayed) {
    afterSeatChange(config, workspaceId);
    afterRemoval(outcome.result);
  }
  publishCacheInvalidation([`widget:${workspaceId}`]);
  return res.json({
    ok: true,
    replayed: outcome.replayed,
    offboarding: outcome.replayed ? outcome.safeResult : outcome.result,
  });
});

/**
 * Explicit tenant-scoping check for department-assignment routes below.
 *
 * The route already authenticates the actor and verifies THEY manage
 * `workspaceId` (via `authorizeWorkspaceAccess`), but that says nothing
 * about whether `:userId` in the path — supplied by the client — is
 * actually a member of that same workspace. Without this check, an
 * admin of workspace A could read or overwrite the department
 * assignments of an arbitrary user id (e.g. a member of workspace B, or
 * a user with no relationship to A at all): `workspace_department_members`
 * has no FK tying `(workspace_id, user_id)` back to `workspace_members`,
 * so nothing in the schema would stop that write from succeeding.
 */
async function assertTargetIsWorkspaceMember(
  sb: ReturnType<typeof getServiceClient>,
  res,
  workspaceId: string,
  userId: string,
): Promise<boolean> {
  const { data } = await sb
    .from('workspace_members')
    .select('user_id')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle();
  if (!data) {
    res.status(404).json({ error: 'target_not_a_workspace_member' });
    return false;
  }
  return true;
}

// GET /api/workspace-members/user/:userId/departments?workspaceId=... — department ids
// assigned to a member, keyed by user id (not the workspace_members row id — a member
// can only belong to one workspace_members row per workspace, but department
// assignments in workspace_department_members are keyed by user_id).
workspaceMembersRouter.get('/user/:userId/departments', async (req, res) => {
  const parsedQuery = workspaceIdQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) return res.status(400).json({ error: 'workspaceId is required' });
  const { workspaceId } = parsedQuery.data;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;

  const config: ServerConfig = serverConfigOf(req);
  const sb = getServiceClient(config);
  if (!(await assertTargetIsWorkspaceMember(sb, res, workspaceId, req.params.userId))) return;

  const { data, error } = await sb
    .from('workspace_department_members')
    .select('department_id')
    .eq('workspace_id', workspaceId)
    .eq('user_id', req.params.userId);
  if (error) return res.status(500).json({ error: error.message });
  return res.json({ department_ids: (data || []).map((r) => r.department_id) });
});

const setMemberDeptsSchema = z.object({ department_ids: boundedArray(z.string().uuid(), 500) });

// PUT /api/workspace-members/user/:userId/departments?workspaceId=... — replace a
// member's full department assignment set.
workspaceMembersRouter.put('/user/:userId/departments', async (req, res) => {
  const parsedQuery = workspaceIdQuerySchema.safeParse(req.query);
  if (!parsedQuery.success) return res.status(400).json({ error: 'workspaceId is required' });
  const parsedBody = setMemberDeptsSchema.safeParse(req.body);
  if (!parsedBody.success) return res.status(400).json({ error: 'invalid_body' });
  const { workspaceId } = parsedQuery.data;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;

  const config: ServerConfig = serverConfigOf(req);
  const sb = getServiceClient(config);
  const userId = req.params.userId;
  const { department_ids } = parsedBody.data;

  if (!(await assertTargetIsWorkspaceMember(sb, res, workspaceId, userId))) return;

  // Every supplied department must belong to THIS workspace — reject the
  // whole request (no partial writes) if any id is foreign or unknown, so
  // the caller gets a clear error instead of a silently-trimmed write.
  if (department_ids.length > 0) {
    const { data: validDepts, error: deptErr } = await sb
      .from('workspace_departments')
      .select('id')
      .eq('workspace_id', workspaceId)
      .in('id', department_ids);
    if (deptErr) return res.status(500).json({ error: deptErr.message });
    const validIds = new Set((validDepts || []).map((d) => d.id));
    const invalid = department_ids.filter((id) => !validIds.has(id));
    if (invalid.length > 0) {
      return res.status(400).json({ error: 'department_not_in_workspace', invalid });
    }
  }

  const { error: delErr } = await sb
    .from('workspace_department_members')
    .delete()
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId);
  if (delErr) return res.status(500).json({ error: delErr.message });

  let insErr: { message: string } | null = null;
  if (department_ids.length > 0) {
    const rows = department_ids.map((department_id) => ({ workspace_id: workspaceId, user_id: userId, department_id }));
    ({ error: insErr } = await sb.from('workspace_department_members').insert(rows));
  }
  // Routing's cached member lists follow at once, also when only the delete was written.
  invalidateDepartmentCache(workspaceId);
  if (insErr) return res.status(500).json({ error: insErr.message });
  return res.json({ ok: true });
});

// GET /api/workspace-members/invitations?workspaceId=... — pending/past invitations.
workspaceMembersRouter.get('/invitations', legacyInvitationGone);

const createInvitationSchema = z.object({
  workspaceId: z.string().uuid(),
  role: workspaceRoleSchema,
  invitedEmail: z.string().email().nullable().optional(),
  expiresAt: z.string().datetime().nullable().optional(),
});

// POST /api/workspace-members/invitations — create an invitation.
workspaceMembersRouter.post('/invitations', legacyInvitationGone);

// PATCH /api/workspace-members/invitations/:id?workspaceId=... — revoke an invitation.
workspaceMembersRouter.patch('/invitations/:id', legacyInvitationGone);

// DELETE /api/workspace-members/invitations/:id?workspaceId=... — delete an invitation.
workspaceMembersRouter.delete('/invitations/:id', legacyInvitationGone);