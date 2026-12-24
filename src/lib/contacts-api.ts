import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
/**
 * Contacts API client — canonical create / bulk-import chokepoint.
 * Calls POST /api/contacts and POST /api/contacts/bulk on the
 * self-hosted backend. The server enforces `max_contacts` via the
 * shared TypeScript entitlement stack before inserting.
 *
 * Auth: first-party gs_session HttpOnly cookie (credentials: 'include').
 */
const API_BASE = RESOLVED_API_BASE || '';

/** An Error that also carries the failed response, for callers that branch on it. */
type ApiError = Error & { status?: number; body?: unknown };

export interface CreateContactInput {
  workspace_id: string;
  email?: string | null;
  name?: string | null;
  phone?: string | null;
  tags?: string[];
  notes?: string | null;
  metadata?: Record<string, unknown>;
}

export interface BulkCreateResult {
  ok: boolean;
  inserted: number;
  /** Rows left out because the workspace (or an earlier row) already has that email or phone. */
  skipped_duplicates: number;
}

/** True for the 409 `contact_exists`: another contact already has this email or phone. */
export function isContactExistsError(err: unknown): boolean {
  return err instanceof Error && err.message === 'contact_exists';
}

/**
 * Plan locks (simple billing phase 4). A contact over the plan's
 * `max_contacts` comes back from the list redacted with `locked: true` (only
 * its id and creation time); opening, editing or looking up its IP answers
 * 403 `contact_locked`. A chat older than the plan's retention is listed with
 * `locked_by_retention: true` and no content.
 */
export interface ContactLockFields {
  locked?: boolean;
}

export interface ContactConversationLockFields {
  locked_by_retention?: boolean;
}

/** The 403 a locked contact or chat answers with. */
export interface LockedErrorBody {
  error: 'contact_locked' | 'conversation_locked';
  upgrade_required?: boolean;
  /** contact_locked: the plan's max_contacts. */
  limit?: number | null;
  /** conversation_locked: the plan's data_retention_days. */
  retention_days?: number | null;
}

/** Thrown when the server refuses a contact or chat locked by the plan. */
export class PlanLockedError extends Error {
  readonly status = 403;
  readonly code: LockedErrorBody['error'];
  readonly body: LockedErrorBody;
  constructor(body: LockedErrorBody) {
    super(body.error);
    this.name = 'PlanLockedError';
    this.code = body.error;
    this.body = body;
  }
}

/** True for the 403 `contact_locked` / `conversation_locked` answer. */
export function isPlanLockedError(err: unknown, code?: LockedErrorBody['error']): err is PlanLockedError {
  if (!(err instanceof PlanLockedError)) return false;
  return code ? err.code === code : true;
}

/** A PlanLockedError for a 403 lock answer, else null. */
export function planLockedErrorOf(status: number, json: unknown): PlanLockedError | null {
  const body = json as Partial<LockedErrorBody> | null;
  if (status !== 403 || !body) return null;
  if (body.error !== 'contact_locked' && body.error !== 'conversation_locked') return null;
  return new PlanLockedError(body as LockedErrorBody);
}

export const contactsApi = {
  async create(payload: CreateContactInput) {
    const res = await fetch(`${API_BASE}/api/contacts`, {
      credentials: 'include',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) {
      const err: ApiError = new Error(json.error || `Create failed: ${res.status}`);
      err.status = res.status;
      err.body = json;
      throw err;
    }
    return json.contact;
  },

  async bulkCreate(workspace_id: string, contacts: Array<Omit<CreateContactInput, 'workspace_id'>>): Promise<BulkCreateResult> {
    if (!contacts.length) return { ok: true, inserted: 0, skipped_duplicates: 0 };
    const res = await fetch(`${API_BASE}/api/contacts/bulk`, {
      credentials: 'include',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ workspace_id, contacts }),
    });
    const json = await res.json();
    if (!res.ok) {
      const err: ApiError = new Error(json.error || `Bulk create failed: ${res.status}`);
      err.status = res.status;
      err.body = json;
      throw err;
    }
    return { ok: true, inserted: Number(json.inserted ?? 0), skipped_duplicates: Number(json.skipped_duplicates ?? 0) };
  },

  // ─── List / read / update / delete ──────────────────────────
  // See server/routes/contacts.ts — replaces the previous direct
  // supabase.from('contacts'/'conversations'/...) reads/writes.
  async list(workspaceId: string) {
    const res = await fetch(`${API_BASE}/api/contacts?workspace_id=${encodeURIComponent(workspaceId)}`, {credentials: 'include', headers: {} });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.error || `List failed: ${res.status}`), { status: res.status });
    return json.contacts;
  },

  async get(id: string) {
    const res = await fetch(`${API_BASE}/api/contacts/${encodeURIComponent(id)}`, {credentials: 'include', headers: {} });
    if (res.status === 404) return null;
    const json = await res.json();
    if (!res.ok) throw planLockedErrorOf(res.status, json) ?? Object.assign(new Error(json.error || `Get failed: ${res.status}`), { status: res.status });
    return json.contact;
  },

  async getConversations(contactId: string) {
    const res = await fetch(`${API_BASE}/api/contacts/${encodeURIComponent(contactId)}/conversations`, {credentials: 'include', headers: {} });
    const json = await res.json();
    if (!res.ok) throw planLockedErrorOf(res.status, json) ?? Object.assign(new Error(json.error || `Get conversations failed: ${res.status}`), { status: res.status });
    return json.conversations;
  },

  async update(id: string, patch: Record<string, unknown>) {
    const res = await fetch(`${API_BASE}/api/contacts/${encodeURIComponent(id)}`, {
      credentials: 'include',
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(patch),
    });
    const json = await res.json();
    if (!res.ok) throw planLockedErrorOf(res.status, json) ?? Object.assign(new Error(json.error || `Update failed: ${res.status}`), { status: res.status, body: json });
    return json.contact;
  },

  async delete(id: string): Promise<void> {
    const res = await fetch(`${API_BASE}/api/contacts/${encodeURIComponent(id)}`, {credentials: 'include',
      method: 'DELETE',
    });
    if (!res.ok) {
      const json = await res.json().catch(() => ({}));
      throw new Error(json.error || `Delete failed: ${res.status}`);
    }
  },

  async bulkDelete(ids: string[]): Promise<{ deleted: number }> {
    if (!ids.length) return { deleted: 0 };
    const res = await fetch(`${API_BASE}/api/contacts/bulk-delete`, {
      credentials: 'include',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ ids }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Bulk delete failed: ${res.status}`);
    return json;
  },
};