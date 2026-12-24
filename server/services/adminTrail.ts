/**
 * Every change a platform admin makes leaves a row in the change trail.
 *
 * requirePlatformAdmin (server/lib/workspaceAuth.ts), which every Super Admin
 * route asks, hands its request here; when a writing request has succeeded,
 * one row is written: who, from where, which route with its ids, the
 * workspace or person it names, and the NAMES of the fields it carried, never
 * a value. A handler that wrote its own, fuller row for the request
 * (services/auditLog.ts) is not doubled. The words for each route, and the
 * writing requests that change nothing, are in shared/adminTrail.ts.
 *
 * It runs once the answer is sent, so a row that cannot be written costs the
 * change nothing. Reads leave nothing.
 */
import { ADMIN_PAGE_PREFIX, DRY_RUNS, NOT_A_CHANGE, adminChangeOf } from '../../shared/adminTrail.js';
import { isPlainObject } from '../lib/secretRedaction.js';
import { getServiceClient } from '../supabase.js';
import type { ServerConfig } from '../config.js';
import { changeInProgress, recordAudit } from './auditLog.js';

const WRITES = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const WATCHED = Symbol('adminTrail');
const UUID = /^[0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}$/i;
/** A field's name, never a value somebody used as one (an address, a sentence). */
const FIELD = /^[A-Za-z_][A-Za-z0-9_]{0,47}$/;
/** An id, a key or a slug in the address; anything else is left out. */
const ID = /^[A-Za-z0-9_.:-]{1,80}$/;
const MAX_FIELDS = 60;

interface WatchedRequest {
  [WATCHED]?: boolean;
  method?: string;
  baseUrl?: string;
  route?: { path?: unknown };
  params?: Record<string, unknown>;
  body?: unknown;
  ip?: string;
  serverConfig?: unknown;
}

/** The route as it is written ('/api/admin/users/:userId/phone'), or null when none answered. */
export function routePattern(req: Pick<WatchedRequest, 'baseUrl' | 'route'>): string | null {
  const path = req.route?.path;
  return typeof path === 'string' ? `${req.baseUrl ?? ''}${path}`.replace(/\/+$/, '') : null;
}

/** The names of the fields sent, one level into an object ('config.region'). */
export function fieldNames(body: unknown): string[] {
  if (!isPlainObject(body)) return [];
  const names: string[] = [];
  for (const [field, value] of Object.entries(body)) {
    if (!FIELD.test(field)) continue;
    const inner = isPlainObject(value) ? Object.keys(value).filter((k) => FIELD.test(k)) : [];
    names.push(...(inner.length ? inner.map((k) => `${field}.${k}`) : [field]));
  }
  return names.slice(0, MAX_FIELDS);
}

const uuid = (value: unknown): string | null => (typeof value === 'string' && UUID.test(value) ? value : null);

/** The general row of a request that succeeded, or null when it changed nothing. */
export function adminTrailRow(req: WatchedRequest, actorId: string): Record<string, unknown> | null {
  const pattern = routePattern(req);
  if (!pattern) return null;
  const route = `${req.method} ${pattern}`;
  const body = isPlainObject(req.body) ? req.body : {};
  if (NOT_A_CHANGE.has(route) || (DRY_RUNS.has(route) && body.dryRun === true)) return null;

  const ids = Object.fromEntries(Object.entries(req.params ?? {})
    .filter(([, value]) => typeof value === 'string' && ID.test(value)));
  const change = adminChangeOf(route);
  const workspace = uuid(ids.workspaceId) ?? uuid(body.workspace_id) ?? uuid(body.workspaceId);
  const person = uuid(ids.userId) ?? uuid(body.user_id) ?? uuid(body.userId);
  return {
    // A workspace being deleted takes its rows with it: this one stays, with the id among `ids`.
    workspace_id: change.verb === 'deletion_requested' ? null : workspace,
    user_id: actorId,
    action: `admin.${change.what}.${change.verb}`,
    entity_type: `${ADMIN_PAGE_PREFIX}${change.page}`,
    entity_id: person ?? uuid(Object.values(ids).filter(uuid).at(-1)) ?? workspace,
    old_value: null,
    new_value: {
      method: req.method, route: pattern,
      ...(Object.keys(ids).length ? { ids } : {}),
      ...(person && !ids.userId ? { user_id: person } : {}),
      fields: fieldNames(body),
    },
    ip_address: req.ip?.slice(0, 64) || null,
  };
}

/** Called for each request a platform admin was verified for, as often as it asks. */
export function watchAdminRequest(request: object, response: object, actorId: string): void {
  const req = request as WatchedRequest;
  const res = response as { statusCode?: number; end?: (...args: unknown[]) => unknown };
  if (req[WATCHED] || !WRITES.has(req.method ?? '') || typeof res.end !== 'function') return;
  req[WATCHED] = true;
  const own = changeInProgress(req);
  // Outside the server's own pipeline a fuller row could not be told from none.
  if (!own) return;
  // The handler's own end, not 'finish': that one never comes when the browser left before the answer.
  const end = res.end;
  res.end = (...args) => {
    res.end = end;
    setImmediate(() => {
      if ((res.statusCode ?? 500) >= 400 || own.recorded) return;
      void write(req, actorId);
    });
    return end.apply(res, args);
  };
}

async function write(req: WatchedRequest, actorId: string): Promise<void> {
  try {
    const row = adminTrailRow(req, actorId);
    if (!row) return;
    const config = req.serverConfig as ServerConfig;
    const sb = getServiceClient(config);
    // An id that is no workspace (or no longer one) would lose the whole row.
    if (row.workspace_id) {
      const { data } = await sb.from('workspaces').select('id').eq('id', row.workspace_id as string).maybeSingle();
      if (!data) {
        row.new_value = { ...(row.new_value as object), workspace_id: row.workspace_id };
        row.workspace_id = null;
      }
    }
    await recordAudit(config, sb, row);
  } catch (err) {
    console.warn('[audit_logs] a Super Admin change was not recorded:', err instanceof Error ? err.message : err);
  }
}
