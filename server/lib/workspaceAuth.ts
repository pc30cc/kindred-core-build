/**
 * Shared user + workspace authorization helpers for HTTP routes.
 *
 * AUTHENTICATION (this file's `requireUser`) is first-party as of the auth
 * migration: identity is derived from the `gs_session` HttpOnly cookie
 * (server/services/auth/sessions.ts, backed by `public.auth_sessions`), not
 * from a Supabase Auth JWT. `sb.auth.getUser()` / GoTrue is no longer this
 * codebase's root of trust for dashboard/application authentication —
 * Supabase/PostgreSQL remains only as database infrastructure.
 *
 * AUTHORIZATION (`authorizeWorkspaceAccess` below): workspace membership
 * and role are verified server-side from the caller's `workspace_members`
 * row (the same fact `is_workspace_member` checks), using service_role
 * (which bypasses RLS) — the anon key was never treated as an identity, and
 * still isn't.
 */

import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { isGlobalAdmin } from '../middleware/adminBypass.js';
import { keepFailureTexts } from '../middleware/failureAnswers.js';
import { watchAdminRequest } from '../services/adminTrail.js';
import * as sessions from '../services/auth/sessions.js';
import { verifyOriginForMutation, validateSessionToken } from '../services/auth/sessions.js';
import { rememberRequestSession } from '../services/auth/requestSession.js';
import { readSessionToken } from './sessionTransport.js';
import { coalesce } from './inflight.js';
import { mutationOrigins } from '../services/platformOrigins.js';
import { resolveLockState } from '../services/billing/locks/state.js';
import { isMemberLocked } from '../services/billing/locks/predicates.js';
import { isReadOnlyRole } from '../../shared/readOnlyRole.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const MUTATING_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);

export type WorkspaceAuth = {
  userId: string;
  isAdmin: boolean;
  role: string | null;
  /** Set (only with `allowSeatLocked`) when the plan has paused this member's seat. */
  seatLocked?: boolean;
};

/** An Express request, or a test double carrying the fields read here. */
type AuthRequest = object & {
  method?: string;
  headers?: Record<string, unknown>;
  cookies?: unknown;
  serverConfig?: unknown;
};
/** An Express response, or a test double with status().json(). */
type AuthResponse = { status(code: number): { json(body: unknown): unknown } };

export function serverConfigOf(req: object): ServerConfig {
  return (req as { serverConfig?: ServerConfig }).serverConfig as ServerConfig;
}

/**
 * Resolves the caller from the first-party session cookie. Writes 401 and
 * returns null on failure — missing cookie, unknown/expired/revoked
 * session, all indistinguishable to the caller (no information about
 * *why* auth failed is ever leaked here).
 *
 * A session read that FAILS is a 503, never a 401: the apps keep their
 * session on a 5xx and drop it on a 401.
 *
 * CSRF: for state-changing methods, also requires `verifyOriginForMutation`
 * to pass. This is the single choke point essentially every authenticated
 * dashboard route already goes through (directly, or via
 * `authorizeWorkspaceAccess`/`requirePlatformAdmin` below, which both call
 * this), so wiring the check here — rather than per-route — is what
 * actually makes it apply everywhere instead of existing only as unit-
 * tested, never-called dead code. SameSite=Lax (sessions.ts) is the primary
 * defense; this is the explicit defense-in-depth layer for SameSite=None
 * deployments and non-preflighted request shapes.
 *
 * DISABLED-ACCOUNT ENFORCEMENT — DELIBERATELY NOT CHECKED HERE. This
 * function validates the SESSION (exists, unrevoked, unexpired) but does
 * not independently re-check user_credentials.status on every request.
 * That is a conscious choice, not an oversight:
 *   - POST /api/admin/block-user revokes every active session for the
 *     target atomically WITH the status flip (admin_set_user_block_status,
 *     database/migrations/034) — a session that existed at block time is
 *     provably gone by the time that call returns, via the exact same
 *     `revoked_at IS NULL` check this function already performs
 *     (validateSessionToken, services/auth/sessions.ts). No separate
 *     status lookup is needed to catch that case.
 *   - POST /api/auth/login independently checks `identity.status ===
 *     'disabled'` before ever minting a session, so a disabled account
 *     cannot acquire a NEW valid session through the normal login path.
 *   - Admin impersonation (GET /api/auth/impersonate), which creates a
 *     session without a login, is separately gated: it rejects a disabled
 *     target before calling createSession() (see that route's own comment).
 *   - The session an accepted invitation opens (POST
 *     /api/workspace-invitations/accept-new) reads the status first too
 *     (issueSessionFor there).
 * Given those, the only remaining gap is a session minted by some
 * FUTURE code path that neither goes through login nor gets swept by a
 * block — and closing that hypothetical by joining user_credentials.status
 * into this function would add a query to literally every authenticated
 * request in the app for a case that does not currently exist. That cost
 * was judged not worth paying here; if a new session-issuing path is ever
 * added, it must perform its own status check the way impersonation now
 * does, rather than relying on this function to catch it.
 */
export async function requireUser(req: AuthRequest, res: AuthResponse): Promise<string | null> {
  const config = serverConfigOf(req);
  // Accepts BOTH first-party transports for the SAME opaque session token:
  // the `gs_session` cookie (web) and `Authorization: Bearer <token>`
  // (Capacitor native). Both go through the one `validateSessionToken`, so
  // expiry, revocation and logout-all behave identically.
  const { token, transport } = readSessionToken(req);
  if (!token) {
    res.status(401).json({ error: 'Not authenticated' });
    return null;
  }
  let session: Awaited<ReturnType<typeof validateSessionToken>>;
  try {
    session = await validateSessionToken(config, token);
  } catch (err) {
    console.error('[auth] session lookup failed:', err instanceof Error ? err.message : err);
    res.status(503).json({ error: 'Service temporarily unavailable', retryable: true });
    return null;
  }
  if (!session) {
    res.status(401).json({ error: 'Not authenticated' });
    return null;
  }
  // Sliding renewal for long-lived mobile sessions. Throttled server-side,
  // never extends past the absolute cap, and a failure here is non-fatal —
  // a renewal problem must never look like a logout.
  try {
    await sessions.renewMobileSessionIfDue(config, session);
  } catch {
    // Renewal is best-effort by design: a database hiccup (or a narrower
    // sessions module in a unit test) must never be turned into a 401.
  }
  // CSRF is a browser-cookie problem: it exists because a browser attaches
  // the cookie automatically to a cross-site request. A Bearer credential
  // is never attached automatically by anything, so applying the Origin
  // check to native requests would reject legitimate app traffic (which
  // sends `Origin: capacitor://localhost`) while protecting nothing. The
  // cookie path keeps the exact same check it had before.
  if (
    transport === 'cookie' &&
    MUTATING_METHODS.has(req.method ?? '') &&
    !verifyOriginForMutation({ headers: req.headers ?? {} }, mutationOrigins(config))
  ) {
    res.status(403).json({ error: 'Origin not allowed' });
    return null;
  }
  rememberRequestSession(req, session.sessionId);
  return session.userId;
}


/**
 * Whether the plan has paused `userId`'s seat in `workspaceId` (simple
 * billing phase 4, design §5): the workspace has more non-owner, active
 * members than `max_agents - 1`, and this member is among the most recently
 * joined. The owner and suspended members are never paused. Reuses the
 * cached lock state (60 s); nothing is paused while the edition's switch is
 * off, and an unreadable state pauses nobody (fail open). Never throws.
 */
export async function isSeatLocked(config: ServerConfig, workspaceId: string, userId: string): Promise<boolean> {
  const state = await resolveLockState(config, workspaceId, ['member']);
  return isMemberLocked(state, userId);
}

/**
 * Silent form of the membership half of `authorizeWorkspaceAccess`, for
 * routes that answer 404 for both "not found" and "forbidden": true when
 * `userId` is a member of `workspaceId` who is neither suspended nor past
 * the plan's seat limit. Writes nothing; a failed read answers false.
 * (Global admins are the caller's to decide, as before.)
 */
export async function isActiveWorkspaceMember(config: ServerConfig, workspaceId: string, userId: string): Promise<boolean> {
  if (!UUID_RE.test(workspaceId)) return false;
  const { data, error } = await getServiceClient(config)
    .from('workspace_members')
    .select('suspended_at')
    .eq('workspace_id', workspaceId)
    .eq('user_id', userId)
    .maybeSingle();
  if (error || !data) return false;
  if ((data as { suspended_at?: string | null }).suspended_at) return false;
  return !(await isSeatLocked(config, workspaceId, userId));
}

/**
 * Authenticates the caller and verifies they may act on `workspaceId`.
 * `manage: true` additionally requires workspace owner/admin. `write: true`
 * is for a route that changes the workspace's shared records or calls an
 * outside service: a read-only role (shared/readOnlyRole.ts) gets 403
 * `read_only_role`.
 *
 * A member whose seat the plan has paused gets 403 `seat_locked`, like a
 * suspended one gets `membership_suspended`. `allowSeatLocked: true` lets
 * them through with `seatLocked: true` instead — only for the reads that
 * tell the app "your seat is paused" (GET /api/workspace-members/me).
 */
export async function authorizeWorkspaceAccess(
  req: AuthRequest,
  res: AuthResponse,
  workspaceId: unknown,
  opts: { manage?: boolean; write?: boolean; allowSeatLocked?: boolean } = {},
): Promise<WorkspaceAuth | null> {
  const userId = await requireUser(req, res);
  if (!userId) return null;
  return authorizeWorkspaceAccessFor(req, res, userId, workspaceId, opts);
}

/**
 * `authorizeWorkspaceAccess` for a caller a route has already authenticated
 * (with `requireUser`): the same membership, suspension, seat-lock and role
 * verdict, without validating the session a second time. Writes the same
 * 400/403/500 and returns null on refusal.
 */
export async function authorizeWorkspaceAccessFor(
  req: AuthRequest,
  res: AuthResponse,
  userId: string,
  workspaceId: unknown,
  opts: { manage?: boolean; write?: boolean; allowSeatLocked?: boolean } = {},
): Promise<WorkspaceAuth | null> {
  if (typeof workspaceId !== 'string' || !UUID_RE.test(workspaceId)) {
    res.status(400).json({ error: 'Invalid workspaceId' });
    return null;
  }

  const config = serverConfigOf(req);
  if (await isGlobalAdmin(config, userId)) return { userId, isAdmin: true, role: null };

  const sb = getServiceClient(config);
  // ONE read answers membership, suspension and role. `is_workspace_member`
  // is defined as "a workspace_members row exists" — the very row read here —
  // so the separate RPC this used to call first was a second round-trip for
  // the same fact, on every workspace-scoped request.
  //
  // Concurrent requests for the same (workspace, user) share the read
  // (lib/inflight — not a cache: a removal or suspension applies to the next
  // request).
  const { data: member, error: memberError } = await coalesce(`ws_member:${workspaceId}:${userId}`, () =>
    sb
      .from('workspace_members')
      .select('role, suspended_at')
      .eq('workspace_id', workspaceId)
      .eq('user_id', userId)
      .maybeSingle(),
  );
  // A backend failure is NOT a negative membership answer: fail with 500 so we
  // never turn an outage into a silent (and misleading) authorization verdict.
  if (memberError) {
    res.status(500).json({ error: 'Authorization check failed' });
    return null;
  }
  if (!member) {
    res.status(403).json({ error: 'Not a workspace member' });
    return null;
  }
  // A suspended (banned) member keeps their membership row for audit/history
  // but loses every workspace capability until an owner/admin lifts the ban.
  if ((member as { suspended_at?: string | null } | null)?.suspended_at) {
    res.status(403).json({ error: 'membership_suspended' });
    return null;
  }
  const role = ((member as { role?: string } | null)?.role) ?? null;

  // The plan's seat limit (simple billing phase 4): the most recently joined
  // members past it keep their row but lose access until a seat is free.
  const seatLocked = await isSeatLocked(config, workspaceId, userId);
  if (seatLocked && !opts.allowSeatLocked) {
    res.status(403).json({ error: 'seat_locked', upgrade_required: true });
    return null;
  }

  if (opts.manage && role !== 'owner' && role !== 'admin') {
    res.status(403).json({ error: 'Insufficient workspace permissions' });
    return null;
  }
  if (opts.write && isReadOnlyRole(role)) {
    res.status(403).json({ error: 'read_only_role' });
    return null;
  }
  return seatLocked ? { userId, isAdmin: false, role, seatLocked: true } : { userId, isAdmin: false, role };
}

/**
 * Platform super-admin gate (`has_role(uid,'admin')`). A writing request that
 * then succeeds leaves a row in the change trail (services/adminTrail.ts).
 */
export async function requirePlatformAdmin(req: AuthRequest, res: AuthResponse): Promise<string | null> {
  const userId = await requireUser(req, res);
  if (!userId) return null;
  if (!(await isGlobalAdmin(serverConfigOf(req), userId))) {
    res.status(403).json({ error: 'Not authorized' });
    return null;
  }
  keepFailureTexts(req);
  watchAdminRequest(req, res, userId);
  return userId;
}

// SSRF guards moved to shared/net/hostGuard.ts so the AI Runtime and Channels
// Worker (separate deployables) can enforce the exact same policy. Re-exported
// here so existing Core imports keep working.
export {
  normalizeHostname,
  isBlockedHostname,
  ipv6First16Bits,
  isIpv6LinkLocal,
  isSafeOutboundUrl,
  isBlockedIpAddress,
  checkOutboundUrl,
} from '../../shared/net/hostGuard.js';
export type { OutboundUrlCheck } from '../../shared/net/hostGuard.js';
