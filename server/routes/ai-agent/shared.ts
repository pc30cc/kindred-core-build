/**
 * AI Agent router — shared route infrastructure.
 *
 * Genuinely shared auth helpers used by multiple domain subrouters.
 * Extracted verbatim from the original server/routes/aiAgent.ts as part of
 * the Phase 3 mechanical router split. No behavior change.
 */
import type { Request, Response } from 'express';
import type { ServerConfig } from '../../config.js';
import { validateSessionToken, SESSION_COOKIE_NAME } from '../../services/auth/sessions.js';
import { readSessionToken } from '../../lib/sessionTransport.js';
import { authorizeWorkspaceAccess } from '../../lib/workspaceAuth.js';

// ─── Shared auth resolution ───
// Resolves the current user from the first-party gs_session HttpOnly
// cookie (server/services/auth/sessions.ts). Mirrors the auth pattern used
// elsewhere in the AI Agent router so that middleware (advanced-tools
// guard, kill switch) and per-route handlers authenticate the same way.
export async function resolveCurrentUserId(
  req: Request,
  config: ServerConfig,
): Promise<{ userId: string | null; reason?: 'missing' | 'invalid' | 'unavailable' }> {
  const token = readSessionToken(req).token;
  if (!token) return { userId: null, reason: 'missing' };
  try {
    const session = await validateSessionToken(config, token);
    if (!session) return { userId: null, reason: 'invalid' };
    return { userId: session.userId };
  } catch {
    // The read failed: nothing is known about the session.
    return { userId: null, reason: 'unavailable' };
  }
}

/** The answer when `resolveCurrentUserId` found nobody: a 401 only for a session that is really gone. */
export function sendUnresolvedUser(res: Response, reason?: 'missing' | 'invalid' | 'unavailable') {
  return reason === 'unavailable'
    ? res.status(503).json({ error: 'Service temporarily unavailable', retryable: true })
    : res.status(401).json({ error: 'unauthenticated' });
}

// ─── Auth: workspace member (or global admin) ───
// `write: true` for a test that calls the AI (it spends the workspace's
// credit) or a route that changes the shared knowledge: not by a read-only role.
export async function authorizeMember(
  req: Request,
  res: Response,
  _config: ServerConfig,
  workspaceId: string,
  opts: { write?: boolean } = {},
): Promise<{ userId: string; isAdmin: boolean; role: string | null } | null> {
  return authorizeWorkspaceAccess(req, res, workspaceId, opts);
}

export function isOwnerOrAdmin(role: string | null, isGlobalAdmin: boolean): boolean {
  if (isGlobalAdmin) return true;
  return role === 'owner' || role === 'admin';
}

// ─── Auth: owner or admin (or global admin) ───
// For the AI section's reads that carry what visitors wrote and what the AI
// answered (the run log, the overview, the diagnostics, the learning list):
// the panel shows the section to owners and admins only, and most staff roles
// have no Inbox (docs/operations/CHAT_ROUTING.md).
export async function authorizeOwnerOrAdmin(
  req: Request,
  res: Response,
  config: ServerConfig,
  workspaceId: string,
): Promise<{ userId: string; isAdmin: boolean; role: string | null } | null> {
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return null;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) {
    res.status(403).json({ error: 'owner_or_admin_required' });
    return null;
  }
  return auth;
}

export function requireWorkspace(req: Request): string | null {
  return String(
    req.query.workspaceId || req.query.workspace_id || (req.body && req.body.workspaceId) || '',
  ) || null;
}

// ─── E5 — shared redaction helper ───
// Strips storage paths, signed URLs, credentials, tokens. Used by both the
// Answer Inspector (GET /runs/:id/inspect, activity domain) and the
// Retrieval Debugger (POST /debug/retrieval, internal-qa domain).
export const SENSITIVE_KEY_PATTERNS = [
  'storage_path','storage_url','signed_url','signedurl','signature','token','secret',
  'password','credential','access_key','accesskey','api_key','apikey','authorization',
];
export function redactDeep(obj: unknown, depth = 0): unknown {
  if (obj == null || depth > 6) return obj;
  if (Array.isArray(obj)) return obj.map((v) => redactDeep(v, depth + 1));
  if (typeof obj === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(obj)) {
      const lk = k.toLowerCase();
      if (SENSITIVE_KEY_PATTERNS.some((p) => lk.includes(p))) continue;
      out[k] = redactDeep(v, depth + 1);
    }
    return out;
  }
  return obj;
}
