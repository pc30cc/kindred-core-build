/**
 * Email Inbox — workspace-scoped API client. Backs `/api/email-inbox/*`
 * (server/routes/emailInbox.ts) — NOT `/api/email/*`, which is a different,
 * pre-existing outbound-only transactional email surface — and the two
 * requests that connect and disconnect a mailbox (server/routes/plugins.ts).
 *
 * Every refusal is a PluginApiError, so its words are the plugins' own
 * (src/features/plugins/pluginErrors.ts).
 */
import { PluginApiError, pluginFetch } from '@/lib/plugins-api';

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
  const page = await pluginFetch<EmailThreadPage>(`/api/email-inbox/${workspaceId}/threads${qs({ ...rest, page_token: pageToken, provider: mailbox })}`);
  // Asked of no one mailbox, the list says it with an empty page, for the
  // apps; every other request with this error.
  if (page.connected === false) throw new PluginApiError('email_not_connected', 409);
  return page;
}

export function getEmailChanges(workspaceId: string, since: string, mailbox?: EmailMailbox) {
  return pluginFetch<{ historyId: string | null; threadIds: string[]; contentThreadIds?: string[]; reset: boolean }>(
    `/api/email-inbox/${workspaceId}/changes${qs({ since, provider: mailbox })}`,
  );
}

export function getEmailThread(workspaceId: string, threadId: string, mailbox?: EmailMailbox) {
  return pluginFetch<{ thread: EmailThreadSummary; messages: EmailMessageView[] }>(
    `/api/email-inbox/${workspaceId}/threads/${threadId}${qs({ provider: mailbox })}`,
  );
}

export function setEmailThreadRead(workspaceId: string, threadId: string, isRead: boolean, mailbox?: EmailMailbox) {
  return pluginFetch<{ ok: true }>(`/api/email-inbox/${workspaceId}/threads/${threadId}/read${qs({ provider: mailbox })}`, {
    method: 'POST',
    body: JSON.stringify({ is_read: isRead }),
  });
}

export function setEmailThreadStarred(workspaceId: string, threadId: string, starred: boolean, mailbox?: EmailMailbox) {
  return pluginFetch<{ ok: true }>(`/api/email-inbox/${workspaceId}/threads/${threadId}/star${qs({ provider: mailbox })}`, {
    method: 'POST',
    body: JSON.stringify({ starred }),
  });
}

export function uploadEmailAttachment(workspaceId: string, file: File, mailbox?: EmailMailbox) {
  const contentType = file.type || 'application/octet-stream';
  return pluginFetch<StagedEmailAttachment>(
    `/api/email-inbox/${workspaceId}/attachments${qs({ filename: file.name, content_type: contentType, provider: mailbox })}`,
    { method: 'POST', headers: { 'Content-Type': contentType }, body: file },
  );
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
  return pluginFetch<{ messageId: string; threadId?: string }>(`/api/email-inbox/${workspaceId}/send${qs({ provider: mailbox })}`, {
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

/**
 * Where to send the browser to sign in to the mailbox at Google or Yahoo.
 * `returnTo: 'plugins'` brings it back to the plugin's page, else it comes
 * back to the Email page; either finishes the connect (useConsentReturn).
 */
export function startMailboxSignIn(workspaceId: string, mailbox: EmailMailbox, returnTo?: 'plugins') {
  return pluginFetch<{ url: string }>(`/api/plugins/${mailbox}/oauth/start`, {
    method: 'POST',
    body: JSON.stringify({ workspace_id: workspaceId, return_to: returnTo }),
  });
}

export function disconnectMailbox(workspaceId: string, mailbox: EmailMailbox) {
  return pluginFetch<{ ok: true }>(`/api/plugins/${mailbox}/disconnect`, {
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
