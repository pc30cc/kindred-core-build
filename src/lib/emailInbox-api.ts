/**
 * Email Inbox — workspace-scoped API client. Auth is the first-party
 * gs_session HttpOnly cookie (credentials: 'include'), same convention as
 * seo-api.ts / webAnalytics-api.ts. Backs `/api/email-inbox/*`
 * (server/routes/emailInbox.ts) — NOT `/api/email/*`, which is a different,
 * pre-existing outbound-only transactional email surface.
 */
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';

const API_BASE = RESOLVED_API_BASE || '';

export interface EmailThreadSummary {
  id: string;
  provider: string;
  subject: string | null;
  participants: Array<{ email: string }>;
  lastMessageAt: string | null;
  isRead: boolean;
  isStarred: boolean;
  labels: string[];
  lastMessageSnippet: string | null;
  /** Gmail only: the thread's historyId — a cached body is valid while it is unchanged. */
  historyId?: string | null;
  messageCount?: number;
}

export interface EmailAttachmentView {
  id: string;
  filename: string;
  contentType: string | null;
  sizeBytes: number | null;
  contentId: string | null;
  url: string | null;
  /** Signed-in API path for the file (`/api/email-inbox/...`); Gmail attachments have only this. */
  downloadPath?: string;
  /** The mail had this file and it could not be stored: `filename` says so, and there is nothing to download. */
  missing?: boolean;
}

export interface EmailMessageView {
  id: string;
  externalMessageId: string;
  direction: 'inbound' | 'outbound';
  fromAddress: string;
  /** Where the mail asks to be answered (Reply-To); empty or absent when it names nowhere else. */
  replyToAddresses?: Array<{ email: string }>;
  toAddresses: Array<{ email: string }>;
  ccAddresses: Array<{ email: string }>;
  bccAddresses: Array<{ email: string }>;
  textBody: string | null;
  htmlBody: string | null;
  snippet: string | null;
  isRead: boolean;
  deliveryStatus: 'queued' | 'sent' | 'failed' | 'draft';
  deliveryError: string | null;
  sentAt: string;
  attachments: EmailAttachmentView[];
}

export interface StagedEmailAttachment {
  storageKey: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

export class EmailInboxApiError extends Error {
  status: number;
  code: string;
  constructor(status: number, body: unknown) {
    const error = (body as { error?: unknown } | null)?.error;
    const code = typeof error === 'string' ? error : 'email_inbox_request_failed';
    super(code);
    this.name = 'EmailInboxApiError';
    this.status = status;
    this.code = code;
  }
}

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...init,
    headers: { 'Content-Type': 'application/json', ...(init?.headers || {}) },
  });
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) throw new EmailInboxApiError(res.status, body);
  return body as T;
}

function safeJson(t: string): unknown {
  try { return JSON.parse(t); } catch { return null; }
}

function qs(params: Record<string, string | number | boolean | undefined>): string {
  const entries = Object.entries(params).filter(([, v]) => v !== undefined && v !== '');
  if (!entries.length) return '';
  return '?' + entries.map(([k, v]) => `${encodeURIComponent(k)}=${encodeURIComponent(String(v))}`).join('&');
}

/**
 * The mailbox a request is about (`?provider=`). A workspace may have Gmail
 * and Yahoo Mail both connected; without it the server picks Gmail.
 */
export type EmailMailbox = 'gmail' | 'yahoo';

export interface EmailThreadPage {
  threads: EmailThreadSummary[];
  nextBefore: string | null;
  /** Gmail pagination cursor for the next page. */
  nextPageToken?: string | null;
  /** Gmail mailbox cursor for `/changes`. */
  historyId?: string | null;
  syncing?: boolean;
  /** False: no mailbox is connected any more, so the list is empty for that reason. */
  connected?: boolean;
}

export async function listEmailThreads(
  workspaceId: string,
  opts: { limit?: number; before?: string; pageToken?: string; unread?: boolean; starred?: boolean; q?: string } = {},
  mailbox?: EmailMailbox,
) {
  const { pageToken, ...rest } = opts;
  const page = await api<EmailThreadPage>(`/api/email-inbox/${workspaceId}/threads${qs({ ...rest, page_token: pageToken, provider: mailbox })}`);
  // The list says it with an empty page, for the apps; every other route with this error.
  if (page.connected === false) throw new EmailInboxApiError(409, { error: 'email_not_connected' });
  return page;
}

export function getEmailChanges(workspaceId: string, since: string, mailbox?: EmailMailbox) {
  return api<{ historyId: string | null; threadIds: string[]; contentThreadIds?: string[]; reset: boolean }>(
    `/api/email-inbox/${workspaceId}/changes${qs({ since, provider: mailbox })}`,
  );
}

export function getEmailThread(workspaceId: string, threadId: string, mailbox?: EmailMailbox) {
  return api<{ thread: EmailThreadSummary; messages: EmailMessageView[] }>(
    `/api/email-inbox/${workspaceId}/threads/${threadId}${qs({ provider: mailbox })}`,
  );
}

export function setEmailThreadRead(workspaceId: string, threadId: string, isRead: boolean, mailbox?: EmailMailbox) {
  return api<{ ok: true }>(`/api/email-inbox/${workspaceId}/threads/${threadId}/read${qs({ provider: mailbox })}`, {
    method: 'POST',
    body: JSON.stringify({ is_read: isRead }),
  });
}

export function setEmailThreadStarred(workspaceId: string, threadId: string, starred: boolean, mailbox?: EmailMailbox) {
  return api<{ ok: true }>(`/api/email-inbox/${workspaceId}/threads/${threadId}/star${qs({ provider: mailbox })}`, {
    method: 'POST',
    body: JSON.stringify({ starred }),
  });
}

export async function uploadEmailAttachment(workspaceId: string, file: File, mailbox?: EmailMailbox): Promise<StagedEmailAttachment> {
  const qsStr = qs({ filename: file.name, content_type: file.type || 'application/octet-stream', provider: mailbox });
  const res = await fetch(`${API_BASE}/api/email-inbox/${workspaceId}/attachments${qsStr}`, {
    method: 'POST',
    credentials: 'include',
    headers: { 'Content-Type': file.type || 'application/octet-stream' },
    body: file,
  });
  const text = await res.text();
  const body = text ? safeJson(text) : null;
  if (!res.ok) throw new EmailInboxApiError(res.status, body);
  return body as StagedEmailAttachment;
}

export interface SendEmailInput {
  threadId?: string | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  textBody: string;
  htmlBody?: string | null;
  attachments?: StagedEmailAttachment[];
  /** The same id on a retry keeps one reply from going out twice (both mailboxes). */
  clientRequestId?: string;
  /** Live (Gmail) inbox: files sent with the reply itself, never stored. */
  inlineAttachments?: Array<{ filename: string; contentType: string; dataBase64: string }>;
}

export function sendEmail(workspaceId: string, input: SendEmailInput, mailbox?: EmailMailbox) {
  return api<{ messageId: string; threadId?: string }>(`/api/email-inbox/${workspaceId}/send${qs({ provider: mailbox })}`, {
    method: 'POST',
    body: JSON.stringify({
      thread_id: input.threadId ?? null,
      to: input.to,
      cc: input.cc,
      bcc: input.bcc,
      subject: input.subject,
      text_body: input.textBody,
      html_body: input.htmlBody,
      attachments: input.attachments,
      client_request_id: input.clientRequestId,
      inline_attachments: input.inlineAttachments?.map((a) => ({
        filename: a.filename,
        content_type: a.contentType,
        data_base64: a.dataBase64,
      })),
    }),
  });
}

// ── Gmail connection (server/routes/plugins.ts) ─────────────────────────

export interface GmailConnectionInfo {
  connected: boolean;
  emailAddress: string | null;
  status: 'pending' | 'connected' | 'disconnected' | 'error' | null;
  lastErrorCode: string | null;
  connectedAt: string | null;
}

export function getGmailConnection(workspaceId: string) {
  return api<{ connection: GmailConnectionInfo; platformConfigured: boolean }>(
    `/api/plugins/gmail/connection${qs({ workspace_id: workspaceId })}`,
  );
}

export function startGmailOAuth(workspaceId: string) {
  return api<{ url: string }>('/api/plugins/gmail/oauth/start', {
    method: 'POST',
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
}

export function disconnectGmail(workspaceId: string) {
  return api<{ ok: true }>('/api/plugins/gmail/disconnect', {
    method: 'POST',
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
}

// ── Yahoo Mail connection (server/routes/plugins.ts) ────────────────────

export interface YahooConnectionInfo {
  connected: boolean;
  emailAddress: string | null;
  status: 'pending' | 'connected' | 'disconnected' | 'error' | null;
  lastErrorCode: string | null;
  connectedAt: string | null;
}

export function getYahooConnection(workspaceId: string) {
  return api<{ connection: YahooConnectionInfo; platformConfigured: boolean }>(
    `/api/plugins/yahoo/connection${qs({ workspace_id: workspaceId })}`,
  );
}

export function startYahooOAuth(workspaceId: string) {
  return api<{ url: string }>('/api/plugins/yahoo/oauth/start', {
    method: 'POST',
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
}

/**
 * Finishes a mailbox connect after the provider's consent: the server's
 * callback hands the code and state to the panel, and the connect completes
 * with the signed-in member's session, for the member who started it only.
 */
export function completeMailOAuth(provider: 'gmail' | 'yahoo', state: string, code: string) {
  return api<{ ok: true; workspace_id: string }>(`/api/plugins/${provider}/oauth/complete`, {
    method: 'POST',
    body: JSON.stringify({ state, code }),
  });
}

export function disconnectYahoo(workspaceId: string) {
  return api<{ ok: true }>('/api/plugins/yahoo/disconnect', {
    method: 'POST',
    body: JSON.stringify({ workspace_id: workspaceId }),
  });
}

/** Reads a file as base64 for an inline (not staged) attachment. */
export function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = String(reader.result || '');
      resolve(result.slice(result.indexOf(',') + 1));
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}
