/**
 * Blocking a visitor (migration 467, docs/VISITOR_BLOCKS.md).
 *
 * A block names a person: their contact, the signed visitor ids seen with
 * them and, only when the operator asked for it, the hash of their last
 * address. It is asked at every door a visitor writes, calls or uploads
 * through (refuseBlockedVisitor, the call widget's two requests, and the
 * channels' inbound messages), so a new door on the widget's API is behind it
 * without being named here.
 *
 * A question that cannot be answered (a failed read, a database from before
 * 467) blocks nobody: a visitor who is not blocked must never be lost to it.
 */
import type { NextFunction, Request, Response } from 'express';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { getClientIp, hashIp } from '../utils/clientIp.js';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { readWidgetToken, verifySessionToken } from './widget/security.js';
import { readVisitorCookie } from './widget/visitorIdentity.js';
import { withdrawInvitationsOfConversations } from './calls/invitations.js';

/** What a blocked visitor's request is answered with. */
export const VISITOR_BLOCKED = { error: 'You can no longer contact this team here.', code: 'visitor_blocked' } as const;

interface DbError { code?: string; message?: string }

/** The function or table of 467 is not there yet. */
export function isBeforeVisitorBlocks(error: DbError | null | undefined): boolean {
  return ['42883', '42P01', '42703', 'PGRST202', 'PGRST205'].includes(String(error?.code ?? ''));
}

export async function isVisitorBlocked(
  config: ServerConfig,
  who: { workspaceId: string; visitorId?: string | null; contactId?: string | null; ip?: string | null },
): Promise<boolean> {
  try {
    const { data, error } = await getServiceClient(config).rpc('visitor_is_blocked', {
      p_workspace_id: who.workspaceId,
      p_visitor_id: who.visitorId ?? null,
      p_contact_id: who.contactId ?? null,
      p_ip_hash: who.ip ? hashIp(who.ip) || null : null,
    });
    if (error) {
      if (!isBeforeVisitorBlocks(error)) console.warn('[visitor-blocks] check failed:', error.message);
      return false;
    }
    return data === true;
  } catch (err) {
    console.warn('[visitor-blocks] check failed:', err instanceof Error ? err.message : err);
    return false;
  }
}

/** Who is asking, from what the server signed: never an id a body names. */
export function requestIsBlocked(config: ServerConfig, req: Request, workspaceId: string): Promise<boolean> {
  return isVisitorBlocked(config, {
    workspaceId,
    visitorId: readVisitorCookie(req, workspaceId)?.v ?? null,
    ip: getClientIp(req),
  });
}

/**
 * Writes under /api/widget that reach nobody: they start the widget, count,
 * mark as read, or step back from something. Everything else is refused.
 */
const HARMLESS_WRITES = [
  /^\/(bootstrap|boot|session\/refresh|track|event|smart\/event|action|validate-origin)\/?$/,
  /^\/conversations\/[^/]+\/(read|close)\/?$/,
  /^\/kb(\/|$)/,
  /^\/identity\/(logout|continuity\/revoke)\/?$/,
  /^\/call-queue\/[^/]+\/cancel\/?$/,
];

export function reachesTheTeam(method: string, path: string): boolean {
  if (method === 'GET' || method === 'HEAD' || method === 'OPTIONS') return false;
  return !HARMLESS_WRITES.some((r) => r.test(path));
}

/** Mounted on /api/widget, ahead of its router. */
export async function refuseBlockedVisitor(req: Request, res: Response, next: NextFunction): Promise<void> {
  if (!reachesTheTeam(req.method, req.path)) return next();
  // Without a valid token the router refuses the request itself.
  const token = readWidgetToken(req);
  const session = token ? verifySessionToken(token) : null;
  if (!session?.valid || !session.workspaceId) return next();
  if (await requestIsBlocked(serverConfigOf(req), req, session.workspaceId)) {
    res.status(403).json(VISITOR_BLOCKED);
    return;
  }
  next();
}

export interface BlockResult {
  outcome: 'blocked' | 'unblocked' | 'not_found' | 'not_a_visitor' | 'nobody';
  block_id?: string;
  contact_id?: string | null;
  conversation_ids?: string[];
  ip_blocked?: boolean;
}

/** The database has no blocks yet (467 is not applied). */
export class VisitorBlocksUnavailable extends Error {
  constructor() { super('visitor_blocks_migration_required'); }
}

function resultOf(step: string, data: unknown, error: DbError | null): BlockResult {
  if (error) {
    if (isBeforeVisitorBlocks(error)) throw new VisitorBlocksUnavailable();
    throw new Error(`visitor blocks: ${step} failed: ${error.message || 'unknown error'}`);
  }
  return data as BlockResult;
}

export async function blockVisitor(
  config: ServerConfig,
  input: { workspaceId: string; conversationId: string; operatorId: string; withIp: boolean },
): Promise<BlockResult> {
  const { data, error } = await getServiceClient(config).rpc('visitor_block', {
    p_workspace_id: input.workspaceId,
    p_conversation_id: input.conversationId,
    p_blocked_by: input.operatorId,
    p_with_ip: input.withIp,
  });
  const result = resultOf('blocking', data, error);
  if (result.outcome === 'blocked') {
    void withdrawInvitationsOfConversations(config, input.workspaceId, result.conversation_ids ?? []);
  }
  return result;
}

export async function unblockVisitor(
  config: ServerConfig,
  input: { workspaceId: string; conversationId?: string | null; blockId?: string | null },
): Promise<BlockResult> {
  const { data, error } = await getServiceClient(config).rpc('visitor_unblock', {
    p_workspace_id: input.workspaceId,
    p_conversation_id: input.conversationId ?? null,
    p_block_id: input.blockId ?? null,
  });
  return resultOf('unblocking', data, error);
}

export interface VisitorBlockRow {
  id: string;
  conversation_id: string | null;
  label: string | null;
  ip_blocked: boolean;
  blocked_by_name: string | null;
  created_at: string;
}

/** The newest 500 blocks of a workspace. No visitor id and no address hash leaves the server. */
export async function listVisitorBlocks(config: ServerConfig, workspaceId: string): Promise<VisitorBlockRow[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('visitor_blocks')
    .select('id, conversation_id, ip_hash, blocked_by, created_at, contacts(name, email, phone, visitor_code)')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: false })
    .limit(500);
  if (error) {
    if (isBeforeVisitorBlocks(error)) return [];
    throw new Error(`visitor blocks: reading the list failed: ${error.message}`);
  }
  type Known = { name: string | null; email: string | null; phone: string | null; visitor_code: string | null } | null;
  const rows = (data ?? []) as unknown as Array<{ id: string; conversation_id: string | null; contacts: Known | Known[]; ip_hash: string | null; blocked_by: string | null; created_at: string }>;
  const labelOf = (joined: Known | Known[]) => {
    const c = Array.isArray(joined) ? joined[0] : joined;
    return [c?.name, c?.email, c?.phone, c?.visitor_code].map((v) => v?.trim()).find(Boolean) || null;
  };
  const by = [...new Set(rows.map((r) => r.blocked_by).filter((v): v is string => !!v))];
  const names = new Map<string, string | null>();
  if (by.length) {
    const { data: profiles } = await sb.from('profiles').select('id, full_name').in('id', by);
    for (const p of (profiles ?? []) as Array<{ id: string; full_name: string | null }>) names.set(p.id, p.full_name);
  }
  return rows.map((r) => ({
    id: r.id,
    conversation_id: r.conversation_id,
    label: labelOf(r.contacts),
    ip_blocked: !!r.ip_hash,
    blocked_by_name: (r.blocked_by && names.get(r.blocked_by)) || null,
    created_at: r.created_at,
  }));
}
