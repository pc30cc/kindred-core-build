import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';
/**
 * Conversations API client — backend-mediated agent reply send.
 * Calls POST /api/conversations/send-message on the self-hosted backend,
 * which inserts the message AND publishes to Centrifugo (if active) so
 * the visitor widget receives it live.
 *
 * Auth: first-party gs_session HttpOnly cookie (credentials: 'include').
 */
const API_BASE = RESOLVED_API_BASE || '';

const JSON_HEADERS = { 'Content-Type': 'application/json' };

/**
 * A message that is nothing but files that did not come carries a sentence as
 * its `body`, for the apps that show text only (`body_is_notice`). The panel
 * draws those files itself (`missing_files`): here the body is the empty one
 * that is stored, so nothing quotes, copies or searches the sentence.
 */
function asWritten<T>(row: T): T {
  return (row as { body_is_notice?: boolean } | null)?.body_is_notice ? { ...row, body: '' } : row;
}

function rowAsWritten<T>(conversation: T): T {
  const last = (conversation as { last_message?: unknown } | null)?.last_message;
  const written = asWritten(last);
  return written === last ? conversation : { ...conversation, last_message: written };
}

export interface SendMessageResult {
  ok: boolean;
  message: {
    id: string;
    conversation_id: string;
    sender_type: 'agent' | 'contact' | 'system' | 'bot' | 'ai';
    sender_id: string | null;
    body: string;
    created_at: string;
    metadata: Record<string, unknown>;
    seen_at: string | null;
    attachment?: {
      id: string;
      file_name: string;
      mime_type: string;
      size_bytes: number;
      kind: 'image' | 'file';
    };
  };
  realtime: { published: boolean; reason: string | null };
  /** The text was sent and its file was not: it can no longer be sent. */
  attachment_unavailable?: boolean;
  /** Split Send outcome — status transition applied after a successful send. */
  post_send?: {
    action: PostSendAction;
    changed: boolean;
    status: string | null;
    reason: string | null;
  };
}

/**
 * Idempotency key for one logical send attempt. Reused across retries of the
 * SAME message so the server collapses duplicates (migration 070).
 */
export function newClientMessageId(): string {
  try {
    if (typeof crypto !== 'undefined' && 'randomUUID' in crypto) return crypto.randomUUID();
  } catch { /* fall through */ }
  return `cm_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 12)}`;
}

/** Split Send actions available in the operator composer. */
export type PostSendAction = 'none' | 'wait_for_customer' | 'resolve';

/**
 * A refused assignment change, with the server's code: `invalid_target`
 * (400), `not_allowed` (403), `assignment_changed` / `already_assigned` /
 * `already_claimed` (409, someone else has it now: `assignedTo`).
 */
export class AssignmentError extends Error {
  readonly code: string;
  readonly status: number;
  readonly assignedTo: string | null;
  constructor(code: string, status: number, assignedTo: string | null = null) {
    super(code);
    this.name = 'AssignmentError';
    this.code = code;
    this.status = status;
    this.assignedTo = assignedTo;
  }
  /** Someone else changed who has it since this panel read it. */
  get conflict(): boolean {
    return this.status === 409;
  }
}

async function assignmentRequest(path: string, body: Record<string, unknown>): Promise<Record<string, unknown>> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    method: 'POST',
    headers: JSON_HEADERS,
    body: JSON.stringify(body),
  });
  const json = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) {
    const code = typeof json.error === 'string' ? json.error : `http_${res.status}`;
    const assignedTo = typeof json.assigned_to === 'string' ? json.assigned_to : null;
    throw new AssignmentError(code, res.status, assignedTo);
  }
  return json;
}

/**
 * The Inbox's unread number (GET /api/conversations/unread): this operator's
 * open conversations, nobody's or theirs, with a visitor message nobody has
 * read, and the first 100 of their ids, most recently active first.
 */
export interface InboxUnread {
  conversations: number;
  ids: string[];
}

/** A refused reply: its file can no longer be sent, and has to be attached again. */
export function isAttachmentUnavailable(err: unknown): boolean {
  return (err as { code?: unknown } | null)?.code === 'attachment_unavailable';
}

export interface OperatorAttachmentInit {
  attachment_id: string;
  file_name: string;
  mime_type: string;
  size_bytes: number;
}

export const conversationsApi = {
  async sendMessage(payload: {
    workspace_id: string;
    conversation_id: string;
    /** Required, unless a file, a form or a coupon goes without words. */
    body?: string;
    /** A form of the workspace (shared/widgetForms.ts), in place of `body` and a file. */
    form_id?: string;
    /** A coupon of the workspace (shared/widgetShop.ts), likewise. */
    coupon_id?: string;
    metadata?: Record<string, unknown>;
    attachment_id?: string | null;
    post_send_action?: PostSendAction;
    /** Server-side idempotency key — a retry with the same key sends once. */
    client_message_id?: string;
    /** `body` is this stored translation (POST /api/ai-agent/translation/preview) of what the operator wrote. */
    translation?: { id: string };
  }): Promise<SendMessageResult> {
    const res = await fetch(`${API_BASE}/api/conversations/send-message`, {credentials: 'include', 
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.error || `Send failed: ${res.status}`), { code: json.code });
    return json as SendMessageResult;
  },

  /**
   * Set (`on`) or take back the operator's reaction to a visitor's message
   * (issue #340 g2). Answers the message's reactions as this operator now
   * sees them, and `at` (ms) when the server read them.
   */
  async setReaction(payload: {
    workspace_id: string;
    conversation_id: string;
    message_id: string;
    emoji: string;
    on: boolean;
  }): Promise<{
    ok: boolean;
    message_id: string;
    reactions: Array<{ emoji: string; count: number; mine: boolean; visitor: boolean }>;
    at: number;
  }> {
    const res = await fetch(
      `${API_BASE}/api/conversations/${encodeURIComponent(payload.conversation_id)}/messages/${encodeURIComponent(payload.message_id)}/reactions`,
      {
        credentials: 'include',
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ workspace_id: payload.workspace_id, emoji: payload.emoji, on: payload.on }),
      },
    );
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(json.error || `Reaction failed: ${res.status}`);
    return json;
  },

  /**
   * Phase 1 — emit ephemeral operator typing.
   * Fire-and-forget; failure is silently ignored (typing is best-effort).
   */
  async sendTyping(payload: {
    workspace_id: string;
    conversation_id: string;
  }): Promise<void> {
    try {
      await fetch(`${API_BASE}/api/conversations/typing`, {credentials: 'include', 
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify(payload),
      });
    } catch {
      /* noop — typing is best-effort */
    }
  },

  // ─── Phase 2 — Operator attachment upload (Inbox composer) ─────
  /**
   * Reserve an attachment row server-side. Returns attachment_id +
   * server-normalized metadata. Storage path is built by the server.
   */
  async initAttachment(payload: {
    workspace_id: string;
    conversation_id: string | null;
    file: File;
  }): Promise<OperatorAttachmentInit> {
    const res = await fetch(`${API_BASE}/api/conversation-attachments/init`, {credentials: 'include', 
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify({
        workspace_id: payload.workspace_id,
        conversation_id: payload.conversation_id,
        file_name: payload.file.name,
        mime_type: payload.file.type || 'application/octet-stream',
        size_bytes: payload.file.size,
      }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Init failed: ${res.status}`);
    return json as OperatorAttachmentInit;
  },

  /**
   * Upload base64-encoded file bytes against a previously initialized
   * attachment. Server streams to the active storage provider.
   */
  async uploadAttachment(payload: {
    workspace_id: string;
    attachment_id: string;
    file: File;
    onProgress?: (pct: number) => void;
  }): Promise<{ attachment_id: string; status: string }> {
    // Read file as base64 (mirrors widget flow). Progress is granular at
    // read-completion since we use a single POST; consumers get 0→40→100.
    payload.onProgress?.(5);
    const b64 = await new Promise<string>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const result = String(reader.result || '');
        const idx = result.indexOf(',');
        resolve(idx >= 0 ? result.slice(idx + 1) : result);
      };
      reader.onerror = () => reject(reader.error || new Error('FileReader error'));
      reader.readAsDataURL(payload.file);
    });
    payload.onProgress?.(40);

    const res = await fetch(
      `${API_BASE}/api/conversation-attachments/${encodeURIComponent(payload.attachment_id)}/upload`,
      {credentials: 'include', 
        method: 'POST',
        headers: JSON_HEADERS,
        body: JSON.stringify({ workspace_id: payload.workspace_id, data: b64 }),
      },
    );
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Upload failed: ${res.status}`);
    payload.onProgress?.(100);
    return json;
  },

  async deleteAttachment(payload: {
    workspace_id: string;
    attachment_id: string;
  }): Promise<void> {
    await fetch(
      `${API_BASE}/api/conversation-attachments/${encodeURIComponent(payload.attachment_id)}?workspace_id=${encodeURIComponent(payload.workspace_id)}`,
      {credentials: 'include', method: 'DELETE', headers: JSON_HEADERS },
    );
  },

  /**
   * Operator-initiated outreach from the Visitors page. Returns an open
   * conversation for the visitor (reused if one already exists, otherwise
   * created). The caller then navigates to /inbox?c=<id> to compose the
   * first message through the normal send-message flow.
   */
  async startFromVisitor(payload: {
    workspace_id: string;
    visitor_session_id: string;
  }): Promise<{ ok: boolean; conversation_id: string; created: boolean }> {
    const res = await fetch(`${API_BASE}/api/conversations/start-from-visitor`, {credentials: 'include', 
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Start failed: ${res.status}`);
    return json;
  },

  // ─── Phase 3 — Editable conversation fields ────────────────────
  /**
   * Patch one or more editable conversation fields. Allowed:
   *   - status: 'open' | 'pending' | 'resolved' | 'closed'
   *   - priority: 'low' | 'normal' | 'high' | 'urgent'
   *   - assigned_to: workspace member uuid | null
   *   - tags: string[]  (server normalizes: trim, lowercase, dedupe)
   *
   * Server records a normalized conversation_events row + an audit_log
   * row per changed field. Widget unaffected (no realtime envelope added).
   */
  async patchConversation(payload: {
    workspace_id: string;
    conversation_id: string;
    status?: 'open' | 'pending' | 'resolved' | 'closed';
    priority?: 'low' | 'normal' | 'high' | 'urgent';
    assigned_to?: string | null;
    /**
     * With `assigned_to`: who the panel showed as the assignee, so the server
     * can answer 409 when somebody else changed it meanwhile.
     */
    expected_assigned_to?: string | null;
    tags?: string[];
  }): Promise<{
    ok: boolean;
    conversation: {
      id: string;
      workspace_id: string;
      status: string;
      priority: string;
      assigned_to: string | null;
      tags: string[];
      updated_at: string;
    };
  }> {
    const { workspace_id, conversation_id, ...rest } = payload;
    const res = await fetch(
      `${API_BASE}/api/conversations/${encodeURIComponent(conversation_id)}`,
      {credentials: 'include', 
        method: 'PATCH',
        headers: JSON_HEADERS,
        body: JSON.stringify({ workspace_id, ...rest }),
      },
    );
    const json = await res.json();
    if (!res.ok) {
      if (res.status === 409 || res.status === 403) {
        throw new AssignmentError(String(json.error || `http_${res.status}`), res.status, json.assigned_to ?? null);
      }
      throw new Error(json.error || `Update failed: ${res.status}`);
    }
    return json;
  },

  /**
   * Hand a conversation to an operator or to a department (exactly one).
   * A department unassigns it and routes it among that department's
   * available operators. Supervisors move anyone's conversation; everyone
   * else only an unassigned one or their own (shared/chatRoles.ts).
   * `expected_assigned_to`: who the panel showed as the assignee, so the
   * server answers 409 `assignment_changed` when somebody else moved it
   * since. Throws AssignmentError.
   */
  async transfer(payload: {
    workspace_id: string;
    conversation_id: string;
    user_id?: string;
    department_id?: string;
    expected_assigned_to?: string | null;
  }): Promise<{ conversation?: Record<string, unknown> } & Record<string, unknown>> {
    const { conversation_id, ...body } = payload;
    return assignmentRequest(`/api/conversations/${encodeURIComponent(conversation_id)}/transfer`, body);
  },

  /**
   * Take an unassigned conversation, atomically: 409 (AssignmentError,
   * `assignedTo`) when somebody else has it already.
   */
  async claim(payload: { workspace_id: string; conversation_id: string }): Promise<{ assigned_to?: string }> {
    const { conversation_id, workspace_id } = payload;
    return assignmentRequest(`/api/conversations/${encodeURIComponent(conversation_id)}/claim`, { workspace_id }) as Promise<{ assigned_to?: string }>;
  },

  /** One conversation, in the list's shape (GET /api/conversations/:id). */
  async getConversation(workspaceId: string, conversationId: string): Promise<{ conversation: Record<string, unknown> | null }> {
    const q = new URLSearchParams({ workspace_id: workspaceId });
    const res = await fetch(`${API_BASE}/api/conversations/${encodeURIComponent(conversationId)}?${q}`, {
      credentials: 'include',
      headers: JSON_HEADERS,
    });
    const json = await res.json().catch(() => ({}));
    if (!res.ok) throw Object.assign(new Error((json as { error?: string }).error || `Conversation failed: ${res.status}`), { status: res.status });
    const { conversation } = json as { conversation: Record<string, unknown> | null };
    return { ...json, conversation: rowAsWritten(conversation) };
  },

  /**
   * Mark a conversation (and its contact, if any) as spam.
   * Soft routing only — does not block the visitor.
   */
  async markSpam(payload: { workspace_id: string; conversation_id: string }) {
    const res = await fetch(`${API_BASE}/api/conversations/spam`, {credentials: 'include', 
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Mark spam failed: ${res.status}`);
    return json as { ok: true; conversation_ids: string[]; contact_id: string | null };
  },

  /** Clear the spam flag (and the contact's flag, if any). */
  async unmarkSpam(payload: { workspace_id: string; conversation_id: string }) {
    const res = await fetch(`${API_BASE}/api/conversations/not-spam`, {credentials: 'include',
      method: 'POST',
      headers: JSON_HEADERS,
      body: JSON.stringify(payload),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Unmark spam failed: ${res.status}`);
    return json as { ok: true; conversation_ids: string[]; contact_id: string | null };
  },

  // ─── Inbox list + counts ──────────────────────────────────────
  // See server/routes/conversations.ts (GET /) — replaces the previous
  // direct supabase.from('conversations') read in useConversations.ts.
  async list(params: {
    workspace_id: string;
    queue?: 'main' | 'automated' | 'spam';
    status?: string;
    needsHuman?: boolean;
    assignedToMe?: string | null;
    /** 'mine' (default) hides threads assigned to other operators. */
    scope?: 'mine' | 'all';
    /**
     * Only these conversations, filtered exactly like the full list: a row
     * comes back when it belongs in this list, and is absent when it does
     * not. The server echoes `ids` so an older server (which ignores the
     * parameter and returns the whole queue) can be told apart.
     */
    ids?: string[];
    /** The page after this one: `older` as the page before it answered. */
    before?: { before: string; before_id: string };
  }): Promise<{ conversations: unknown[]; ids?: string[]; older?: { before: string; before_id: string } | null }> {
    const q = new URLSearchParams({ workspace_id: params.workspace_id });
    if (params.ids && params.ids.length) q.set('ids', params.ids.join(','));
    if (params.queue) q.set('queue', params.queue);
    if (params.status) q.set('status', params.status);
    if (params.needsHuman) q.set('needs_human', 'true');
    if (params.assignedToMe) q.set('assigned_to_me', params.assignedToMe);
    if (params.scope) q.set('scope', params.scope);
    if (params.before) {
      q.set('before', params.before.before);
      q.set('before_id', params.before.before_id);
    }
    const res = await fetch(`${API_BASE}/api/conversations?${q}`, { credentials: 'include', headers: JSON_HEADERS });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.error || `List failed: ${res.status}`), { status: res.status });
    return { ...json, conversations: (json.conversations ?? []).map(rowAsWritten) };
  },

  async getInboxCounts(workspaceId: string, scope: 'mine' | 'all' = 'mine'): Promise<{ main: number; automated: number; needs_human: number; spam: number }> {
    const res = await fetch(`${API_BASE}/api/conversations/inbox-counts?workspace_id=${encodeURIComponent(workspaceId)}&scope=${scope}`, { credentials: 'include', headers: JSON_HEADERS });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.error || `Counts failed: ${res.status}`), { status: res.status });
    return json;
  },

  async getInboxUnread(workspaceId: string): Promise<InboxUnread> {
    const res = await fetch(`${API_BASE}/api/conversations/unread?workspace_id=${encodeURIComponent(workspaceId)}`, { credentials: 'include', headers: JSON_HEADERS });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.error || `Unread failed: ${res.status}`), { status: res.status });
    // Normalized, so an answer of another shape shows no badge, never "NaN".
    return {
      conversations: Math.max(0, Number(json.conversations) || 0),
      ids: Array.isArray(json.ids) ? json.ids.filter((id: unknown): id is string => typeof id === 'string') : [],
    };
  },

  async getInboxTabCounts(workspaceId: string, scope: 'mine' | 'all' = 'mine'): Promise<Record<string, number>> {
    const res = await fetch(`${API_BASE}/api/conversations/inbox-tab-counts?workspace_id=${encodeURIComponent(workspaceId)}&scope=${scope}`, { credentials: 'include', headers: JSON_HEADERS });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.error || `Tab counts failed: ${res.status}`), { status: res.status });
    return json;
  },

  /**
   * A page of one conversation's thread, enriched with attachment + sender
   * identity, in thread order: the newest `limit` messages, or with
   * `before` (the `older` an answer handed back, sent as given) the page
   * before them. `older` is null at the thread's start. `signal` aborts the
   * request (a superseded refresh).
   */
  async getMessages(
    conversationId: string,
    opts: { limit?: number; before?: { before: string; before_id: string } | null; signal?: AbortSignal } = {},
  ): Promise<{
    messages: unknown[];
    sync?: { mode: 'full' | 'delta'; cursor: string | null } | null;
    older: { before: string; before_id: string } | null;
    /** Newest page only: the conversation's channel takes no replies now. */
    channel_disconnected?: boolean;
    /** Translation is on in this website conversation; null: the server could not read whether it is. */
    translation_on?: boolean | null;
  }> {
    const params = new URLSearchParams();
    if (opts.limit) params.set('limit', String(opts.limit));
    if (opts.before) {
      params.set('before', opts.before.before);
      params.set('before_id', opts.before.before_id);
    }
    const query = params.toString();
    const res = await fetch(`${API_BASE}/api/conversations/${encodeURIComponent(conversationId)}/messages${query ? `?${query}` : ''}`, {
      credentials: 'include',
      headers: JSON_HEADERS,
      signal: opts.signal,
    });
    const json = await res.json();
    if (!res.ok) throw Object.assign(new Error(json.error || `Messages failed: ${res.status}`), { status: res.status });
    // An older server sends no `older`: a page it answers is the thread.
    return { ...json, messages: (json.messages ?? []).map(asWritten), older: json.older ?? null };
  },

  /** Mark every unseen visitor message in a conversation as seen. */
  async markSeen(conversationId: string): Promise<{ ok: boolean; count: number }> {
    const res = await fetch(`${API_BASE}/api/conversations/${encodeURIComponent(conversationId)}/seen`, {credentials: 'include',
      method: 'POST',
      headers: JSON_HEADERS,
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Mark seen failed: ${res.status}`);
    return json;
  },

  /** Delete every conversation (and its messages) in a workspace. Owner/admin only. */
  async deleteAll(workspaceId: string): Promise<{ deleted: number }> {
    const res = await fetch(`${API_BASE}/api/conversations`, {credentials: 'include',
      method: 'DELETE',
      headers: JSON_HEADERS,
      body: JSON.stringify({ workspace_id: workspaceId }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error || `Delete all failed: ${res.status}`);
    return json;
  },
};
