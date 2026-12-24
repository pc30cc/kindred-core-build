/**
 * AI Proactive Nudge — whose limits: the trusted key of a visitor's visit.
 *
 * This is the ONLY identity ever used to gate AI evaluation quota,
 * cooldown, per-session display caps, dedup, and AI billing operation
 * identity for this feature. The workspace's limits are per VISIT ("at most
 * two messages in a visit"), so a site whose every link loads a new page is
 * one visit, and so are two tabs.
 *
 *  - The visitor is the one the server signed (visitorIdentity.ts
 *    readVisitorCookie); the visit is the one it already keeps for them:
 *    `visitor_sessions`, whose row a page view continues while the visitor
 *    was last seen within 30 minutes (POST /track), and starts anew after.
 *  - A visitor without such a row (nothing of theirs is tracked) has no visit
 *    the server can tell the end of: their limits hold for the 24 hours the
 *    counters live (sessionState.ts, evaluate.ts).
 *  - A browser that keeps no identity is known by its widget token only: the
 *    verified token's nonce, a random, server-minted value that stays STABLE
 *    across token refresh (widget.ts /session/refresh threads it forward) and
 *    is new on every page load, so its limits hold for that page.
 *
 * A client-supplied `session_id` or `visitor_id` must NEVER be used for
 * any of the above — they remain purely display/debug fields, exactly
 * like every other widget route's precedence of the signed visitor cookie
 * over client-supplied identity.
 */
import { createHash } from 'node:crypto';
import type { Request } from 'express';
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';

/** A visit is over once the visitor was away this long (POST /track's rule, routes/widget.ts). */
const VISIT_GAP_MS = 30 * 60_000;

/** Pure function — sha256("ai-nudge-session:" + nonce), hex-encoded. */
export function hashTrustedNudgeSession(nonce: string): string {
  return createHash('sha256').update('ai-nudge-session:' + nonce).digest('hex');
}

function hashOf(kind: 'visit' | 'visitor', id: string): string {
  return createHash('sha256').update(`ai-nudge-${kind}:${id}`).digest('hex');
}

/**
 * Reads the nonce enforceWidgetToken already verified on this request and
 * derives the trusted session key. Returns null when no verified widget
 * token context exists — callers MUST fail closed in that case (suppress),
 * never fall back to a client-supplied identifier.
 */
export function resolveTrustedNudgeSessionKey(req: Request): string | null {
  const nonce = (req as Request & { _widgetNonce?: unknown })._widgetNonce;
  if (typeof nonce !== 'string' || !nonce) return null;
  return hashTrustedNudgeSession(nonce);
}

type VisitRow = { id: string; started_at: string | null; last_seen_at: string | null };

/**
 * The visit among a visitor's rows, newest seen first. Two pages opened at
 * the same moment may each have made a row: they are one visit, the first
 * begun of those less than 30 minutes behind the newest.
 */
function currentVisit(rows: VisitRow[]): VisitRow {
  const seen = (r: VisitRow) => Date.parse(r.last_seen_at || '') || 0;
  const begun = (r: VisitRow) => Date.parse(r.started_at || '') || 0;
  const newest = seen(rows[0]);
  return rows
    .filter((r) => newest - seen(r) < VISIT_GAP_MS)
    .reduce((a, b) => (begun(b) < begun(a) || (begun(b) === begun(a) && b.id < a.id) ? b : a));
}

/**
 * The key this request's limits are counted under. `visitorId` is the signed
 * one (readVisitorCookie), or null for a browser that keeps none. Null when
 * the key cannot be told — callers MUST fail closed then (suppress).
 */
export async function resolveNudgeVisitKey(
  config: ServerConfig,
  req: Request,
  workspaceId: string,
  visitorId: string | null,
): Promise<string | null> {
  const pageKey = resolveTrustedNudgeSessionKey(req);
  if (!pageKey || !visitorId) return pageKey;
  try {
    const { data, error } = await getServiceClient(config)
      .from('visitor_sessions')
      .select('id, started_at, last_seen_at')
      .eq('workspace_id', workspaceId)
      .eq('visitor_id', visitorId)
      .order('last_seen_at', { ascending: false })
      .limit(10);
    if (error) return null;
    const rows = (data || []) as VisitRow[];
    return rows.length ? hashOf('visit', currentVisit(rows).id) : hashOf('visitor', visitorId);
  } catch {
    return null;
  }
}
