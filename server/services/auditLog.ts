/**
 * COMPLIANCE — the single choke point for `audit_logs` writes from
 * TypeScript.
 *
 * What a platform admin changes always leaves a row (services/adminTrail.ts);
 * the producers here write a fuller one of their own, which then stands for
 * the request: conversation/audit pairs, commerce, privacy,
 * phone verification, the admin call-recording legal-hold surfaces, what a
 * Super Admin does to an account (deletion, block, password, address, "Login
 * as user"), the widget debug-mode toggle, the Map & Geo admin surface,
 * the platform call-center settings, and what a Super Admin changes about
 * money (plans, assignments, gateways, billing and AI billing settings:
 * recordAdminChange below). Each keeps building its own row
 * shape — this module exists only so there is ONE place where "is the
 * compliance record still being written?" can be answered and gated.
 *
 * Gated by COMPLIANCE_AUDIT_LOGGING, which is documented as
 * do-not-disable-in-production; see server/config.ts. When the flag is off
 * this resolves to `{ error: null }`: a suppressed write is a SUCCESSFUL
 * no-op, so callers that inspect `error` never surface a spurious failure to
 * a user for a row the operator asked not to keep.
 */
import { AsyncLocalStorage } from 'node:async_hooks';
import { isDeepStrictEqual } from 'node:util';
import type { ServerConfig } from '../config.js';
import type { ServiceClient } from '../supabase.js';
import { isPlainObject, isSecretField, redactRuntimeConfigValue } from '../lib/secretRedaction.js';

export type AuditLogRow = Record<string, unknown>;

/** The request under way, and whether a row about it was written. */
const inProgress = new AsyncLocalStorage<{ recorded: boolean }>();

const OWN_ROW = Symbol('changeInProgress');

/** Runs the rest of a request, so that its own row is told from none. Mounted once, in server/index.ts, before the routes. */
export function withChangeInProgress(req: object, next: () => void): void {
  const own = { recorded: false };
  (req as { [OWN_ROW]?: { recorded: boolean } })[OWN_ROW] = own;
  inProgress.run(own, next);
}

export function changeInProgress(req: object): { recorded: boolean } | undefined {
  return (req as { [OWN_ROW]?: { recorded: boolean } })[OWN_ROW];
}

/** The request's own row is written: by insertAuditLogRows, or by a database function whose caller says so here. */
export function markChangeRecorded(): void {
  const own = inProgress.getStore();
  if (own) own.recorded = true;
}

/**
 * Mirrors PostgREST's own `{ error }` result so call sites keep whatever
 * error handling they already had (inspect it, ignore it, or attach a
 * `.then()` and stay non-blocking).
 */
export async function insertAuditLogRows(
  config: ServerConfig,
  sb: ServiceClient,
  rows: AuditLogRow | AuditLogRow[],
): Promise<{ error: { message: string } | null }> {
  if (config.complianceAuditLoggingEnabled === false) return { error: null };
  const { error } = await sb.from('audit_logs').insert(rows);
  if (!error) markChangeRecorded();
  return { error: error ? { message: error.message } : null };
}

/**
 * The same write for a caller that has nothing to do about a failure: it is
 * logged with the action it lost, and never thrown. A row about no workspace
 * (a platform setting) says `workspace_id: null`, one about no person
 * (something a shop or the platform did by itself) `user_id: null`.
 */
export async function recordAudit(
  config: ServerConfig,
  sb: ServiceClient,
  rows: AuditLogRow | AuditLogRow[],
): Promise<void> {
  const action = String([rows].flat()[0]?.action ?? 'unknown');
  try {
    const { error } = await insertAuditLogRows(config, sb, rows);
    if (error) console.warn(`[audit_logs] ${action} was not recorded:`, error.message);
  } catch (err) {
    console.warn(`[audit_logs] ${action} was not recorded:`, err instanceof Error ? err.message : err);
  }
}

/** Columns that move with every save and say nothing about it. */
const BOOKKEEPING = new Set(['id', 'created_at', 'updated_at', 'updated_by']);

export interface FieldChanges {
  old_value: Record<string, unknown>;
  new_value: Record<string, unknown>;
}

/**
 * The fields a save changed, each with its old and its new value; an object
 * is compared field by field, so one new limit is one line and not the whole
 * list. A credential is never written, neither the old one nor the new one
 * nor anything about them: it only says 'changed'. Null when nothing changed.
 */
export function changedFields(before: unknown, after: unknown): FieldChanges | null {
  const a = isPlainObject(before) ? before : {};
  const b = isPlainObject(after) ? after : {};
  const old_value: Record<string, unknown> = {};
  const new_value: Record<string, unknown> = {};
  for (const field of new Set([...Object.keys(a), ...Object.keys(b)])) {
    const was = a[field] ?? undefined;
    const is = b[field] ?? undefined;
    if (isDeepStrictEqual(was, is)) continue;
    if (isSecretField(field, was) || isSecretField(field, is)) {
      new_value[field] = 'changed';
      continue;
    }
    if ((isPlainObject(was) || was === undefined) && (isPlainObject(is) || is === undefined)) {
      const inner = changedFields(was, is);
      if (inner && Object.keys(inner.old_value).length) old_value[field] = inner.old_value;
      if (inner && Object.keys(inner.new_value).length) new_value[field] = inner.new_value;
      continue;
    }
    // A list is one value; what it holds still never shows a credential.
    if (was !== undefined) old_value[field] = redactRuntimeConfigValue(was).value;
    if (is !== undefined) new_value[field] = redactRuntimeConfigValue(is).value;
  }
  return Object.keys(old_value).length || Object.keys(new_value).length ? { old_value, new_value } : null;
}

/** What a change is compared with, read for the record only: a read that fails never fails the change. */
export async function readForRecord<T>(read: () => PromiseLike<T>): Promise<T | null> {
  try {
    return await read();
  } catch (err) {
    console.warn('[audit_logs] the value before a change was not read:', err instanceof Error ? err.message : err);
    return null;
  }
}

/** The row's own columns, without the ones that move with every save. */
function recorded(row: unknown): Record<string, unknown> {
  return Object.fromEntries(Object.entries(isPlainObject(row) ? row : {}).filter(([field]) => !BOOKKEEPING.has(field)));
}

/**
 * What a Super Admin changed on the platform, for the change trail on Finance: who, what,
 * and the old and new value of the changed fields. The change has already
 * happened, so this never throws and never fails it; a save that changed
 * nothing leaves no row.
 */
export async function recordAdminChange(
  config: ServerConfig,
  sb: ServiceClient,
  change: {
    actorId: string | null | undefined;
    ip?: string | null;
    action: string;
    entityType: string;
    entityId?: string | null;
    /** The workspace it is about; a platform setting has none. */
    workspaceId?: string | null;
    before: unknown;
    after: unknown;
    /** What the row is about, in words (a plan's slug, a gateway's name). */
    about?: Record<string, unknown>;
  },
): Promise<void> {
  const changes = changedFields(recorded(change.before), recorded(change.after));
  if (!changes) return;
  await recordAudit(config, sb, {
    workspace_id: change.workspaceId ?? null,
    user_id: change.actorId ?? null,
    action: change.action,
    entity_type: change.entityType,
    entity_id: change.entityId ?? null,
    old_value: Object.keys(changes.old_value).length ? changes.old_value : null,
    new_value: { ...change.about, ...changes.new_value },
    ip_address: change.ip?.slice(0, 64) || null,
  });
}
