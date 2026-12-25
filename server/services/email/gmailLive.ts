/**
 * GMAIL LIVE INBOX — reads the mailbox from Gmail on demand; stores no email
 * content on our side.
 *
 * Gmail is the source of truth. Nothing here writes a subject, body, snippet,
 * address or attachment to the database, storage or logs: the thread list is
 * `users.threads.list` + `threads.get?format=metadata`, a thread is
 * `threads.get?format=full` when it is opened, attachments are streamed
 * straight from `messages.attachments.get`, read/star are Gmail labels, and a
 * reply is sent with `messages.send` in the request that composes it. The only
 * rows kept are the connection itself and its sync cursor (`gmail_history_id`
 * in `channel_integrations.metadata`). Requirements:
 * docs/EMAIL_INBOX_ARCHITECTURE.md.
 *
 * Every entry point is called after the route has authorized the caller for
 * the workspace; the in-flight de-duplication below only shares a Gmail call
 * between callers that were each authorized for the same integration.
 */
import type { ServerConfig } from '../../config.js';
import { updateIntegration, type ChannelIntegration } from '../channels/integrations.js';
import { createHash } from 'node:crypto';
import { mailboxSenderName } from './mailboxSender.js';
import { getGmailAccessToken, evictGmailAccessToken } from '../channels/gmail/oauth.js';
import { getGmailOAuthConfig } from '../channels/gmail/oauthConfig.js';
import { GmailError, isGmailGrantRevoked } from '../channels/gmail/types.js';
import {
  createGmailAdapter,
  parseGmailMessage,
  type GmailAdapter,
  type ParsedGmailMessage,
} from '../../../channels/mail/gmail/client.js';
import { SYSTEM_FOLDERS, isLabelFolder, type EmailFolder, type MailFolderSummary, type SystemFolder } from './folders.js';

export class GmailLiveError extends Error {
  constructor(
    readonly code:
      | 'email_thread_not_found' | 'email_attachment_not_found' | 'email_provider_error' | 'email_not_connected' | 'email_rate_limited'
      | 'send_outcome_unknown',
    message?: string,
  ) {
    super(message || code);
    this.name = 'GmailLiveError';
  }
}

export interface LiveThreadSummary {
  id: string;
  provider: 'gmail';
  subject: string | null;
  participants: Array<{ email: string }>;
  lastMessageAt: string | null;
  isRead: boolean;
  isStarred: boolean;
  labels: string[];
  lastMessageSnippet: string | null;
  /** Gmail's thread historyId: a client's cached body is valid while this is unchanged. */
  historyId: string | null;
  messageCount: number;
}

export interface LiveAttachmentView {
  id: string;
  filename: string;
  contentType: string | null;
  sizeBytes: number | null;
  contentId: string | null;
  /** The same signed-in API path as downloadPath (nothing public exists for Gmail mail). */
  url: string;
  downloadPath: string;
}

export interface LiveMessageView {
  id: string;
  externalMessageId: string;
  direction: 'inbound' | 'outbound';
  fromAddress: string;
  /** Where the mail asks to be answered (Reply-To); empty when it names nowhere else. */
  replyToAddresses: Array<{ email: string }>;
  toAddresses: Array<{ email: string }>;
  ccAddresses: Array<{ email: string }>;
  bccAddresses: Array<{ email: string }>;
  textBody: string | null;
  htmlBody: string | null;
  snippet: string | null;
  isRead: boolean;
  /** `draft`: a message not sent yet (the Drafts folder shows it). */
  deliveryStatus: 'sent' | 'draft';
  deliveryError: null;
  sentAt: string;
  attachments: LiveAttachmentView[];
}

const LIST_METADATA_HEADERS = ['From', 'To', 'Subject', 'Date'];
const METADATA_CONCURRENCY = 8;

function adapter(): GmailAdapter {
  const cfg = getGmailOAuthConfig();
  // A platform without Google OAuth configured is an outage, not this mailbox's fault.
  if (!cfg) throw new GmailLiveError('email_provider_error', 'gmail_not_configured');
  return createGmailAdapter(cfg);
}

// ─── In-flight de-duplication (single-flight) ──────────────────────────
//
// Concurrent identical reads for the same mailbox (two tabs, a web tab and
// the phone, a burst of realtime-triggered refreshes) share one Gmail call.
// Nothing is cached after the promise settles — this is not a content cache.

const inFlight = new Map<string, Promise<unknown>>();

export function singleFlight<T>(key: string, run: () => Promise<T>): Promise<T> {
  const existing = inFlight.get(key) as Promise<T> | undefined;
  if (existing) return existing;
  const promise = run().finally(() => inFlight.delete(key));
  inFlight.set(key, promise);
  return promise;
}

// ─── Error mapping ─────────────────────────────────────────────────────
//
// Only a grant that is really gone becomes `email_not_connected` (clients
// drop their device cache on it); quota and rate limits are transient.

/** Gmail thread/message ids are hex; anything else (a legacy UUID) is not one of ours to ask Gmail about. */
const GMAIL_ID = /^[0-9a-f]{1,32}$/i;

function isQuota(err: GmailError): boolean {
  return err.code === 'gmail_rate_limited' || /rate ?limit|quota|limit exceeded/i.test(err.detail || '');
}

/** Gmail rejected the access token itself (401 from the API, not the token endpoint). */
function isApiUnauthorized(err: unknown): boolean {
  return err instanceof GmailError && err.code === 'gmail_auth_failed' && /^Google 401 @ https:\/\/gmail\.googleapis\.com/.test(err.detail || '');
}

function classify(err: unknown): GmailLiveError {
  if (err instanceof GmailLiveError) return err;
  if (err instanceof GmailError) {
    const detail = err.detail || '';
    if (isQuota(err)) return new GmailLiveError('email_rate_limited');
    if (isGmailGrantRevoked(err) || isApiUnauthorized(err)) return new GmailLiveError('email_not_connected', err.message);
    if (/^Gmail 404\b/.test(detail) || (/^Gmail 400\b/.test(detail) && /invalid id value/i.test(detail))) {
      return new GmailLiveError('email_thread_not_found');
    }
  }
  return new GmailLiveError('email_provider_error', (err as Error)?.message);
}

/**
 * Runs one Gmail operation with an access token and maps its failure.
 *
 * A 401 from Gmail on a cached token (revoked elsewhere, or reissued after a
 * reconnect on another instance) drops that token and retries once with a
 * fresh one. Only a grant the token endpoint itself refuses marks the
 * integration errored, so every app shows the mailbox disconnected and clears
 * its cache instead of retrying.
 */
async function withGmail<T>(
  config: ServerConfig,
  integration: ChannelIntegration,
  run: (ga: GmailAdapter, accessToken: string) => Promise<T>,
): Promise<T> {
  try {
    const ga = adapter();
    try {
      return await run(ga, await getGmailAccessToken(config, integration.installation_id));
    } catch (err) {
      if (!isApiUnauthorized(err)) throw err;
      evictGmailAccessToken(integration.installation_id);
      return await run(ga, await getGmailAccessToken(config, integration.installation_id));
    }
  } catch (err) {
    const mapped = classify(err);
    if (err instanceof GmailError && isGmailGrantRevoked(err)) {
      await updateIntegration(config, integration.id, {
        status: 'error',
        last_error_code: 'gmail_token_revoked',
        last_error_at: new Date().toISOString(),
      }).catch(() => {});
    }
    throw mapped;
  }
}

function isNotFound(err: unknown): boolean {
  return err instanceof GmailError && /^Gmail 404\b/.test(err.detail || '');
}

/** Bounded fan-out; the first failure stops the remaining work. */
async function mapWithConcurrency<T, R>(items: T[], limit: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  let failed = false;
  const workers = Array.from({ length: Math.min(limit, items.length) }, async () => {
    while (next < items.length && !failed) {
      const index = next++;
      try {
        out[index] = await fn(items[index]);
      } catch (err) {
        failed = true;
        throw err;
      }
    }
  });
  await Promise.all(workers);
  return out;
}

function toIso(internalDate: string | null): string | null {
  const ms = Number(internalDate);
  return internalDate && Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

/** Messages the inbox shows: not drafts (unsent work), not trashed or spam messages of an inbox thread. */
const HIDDEN_LABELS = ['DRAFT', 'TRASH', 'SPAM'];

/** The Gmail label each system folder lists; `all` is every thread outside Spam and Trash. */
const FOLDER_LABEL: Record<SystemFolder, string | null> = {
  inbox: 'INBOX',
  starred: 'STARRED',
  important: 'IMPORTANT',
  sent: 'SENT',
  drafts: 'DRAFT',
  all: null,
  spam: 'SPAM',
  trash: 'TRASH',
};

function folderLabel(folder: EmailFolder): string | null {
  return isLabelFolder(folder) ? folder.slice('label:'.length) : FOLDER_LABEL[folder];
}

/**
 * Which of a thread's messages a folder shows, as Gmail shows them: Spam and
 * Trash show the messages that are there; Drafts shows the thread with its
 * draft; every other folder the thread without its drafts, spam or trash.
 */
function shownIn(folder: EmailFolder): (m: ParsedGmailMessage) => boolean {
  switch (folder) {
    case 'spam': return (m) => m.labelIds.includes('SPAM');
    case 'trash': return (m) => m.labelIds.includes('TRASH');
    case 'drafts': return (m) => !m.labelIds.includes('SPAM') && !m.labelIds.includes('TRASH');
    default: return (m) => !m.labelIds.some((l) => HIDDEN_LABELS.includes(l));
  }
}

/**
 * A thread's messages in a folder. With no folder named it is the inbox's
 * messages, or, when the thread has none there (all of it is in Spam or
 * Trash), those it has where it is: a reply does not say which folder its
 * thread was opened from, and older apps open their composer without it.
 */
function visibleMessages(raw: Record<string, unknown>, folder?: EmailFolder): ParsedGmailMessage[] {
  const messages = ((Array.isArray(raw.messages) ? raw.messages : []) as Record<string, unknown>[]).map(parseGmailMessage);
  const shown = messages.filter(shownIn(folder ?? 'inbox'));
  return shown.length || folder ? shown : messages.filter((m) => !m.labelIds.includes('DRAFT'));
}

/**
 * Whom a row names. Most folders show who wrote to us: the latest message not
 * sent from this mailbox. A thread nobody answered shows whom our last mail
 * was to (the apps also answer such a thread there), as Sent and Drafts always
 * do, like mail clients.
 */
function rowPeople(messages: ParsedGmailMessage[], folder: EmailFolder | undefined): string[] {
  if (folder === 'sent' || folder === 'drafts') {
    const own = folder === 'sent' ? 'SENT' : 'DRAFT';
    const mine = [...messages].reverse().find((m) => m.labelIds.includes(own)) ?? messages[messages.length - 1];
    return mine.toAddresses;
  }
  const lastInbound = [...messages].reverse().find((m) => !m.labelIds.includes('SENT'));
  if (lastInbound?.fromAddress) return [lastInbound.fromAddress];
  const written = lastInbound ? undefined : [...messages].reverse().find((m) => m.toAddresses.length);
  if (written) return written.toAddresses;
  return messages[0].fromAddress ? [messages[0].fromAddress] : [];
}

function summarize(raw: Record<string, unknown>, fallbackSnippet: string | null, folder?: EmailFolder): LiveThreadSummary | null {
  const messages = visibleMessages(raw, folder);
  if (!messages.length) return null;
  const first = messages[0];
  const last = messages[messages.length - 1];
  const labels = Array.from(new Set(messages.flatMap((m) => m.labelIds)));
  return {
    id: String(raw.id ?? first.threadId),
    provider: 'gmail',
    subject: first.subject,
    participants: rowPeople(messages, folder).map((email) => ({ email })),
    lastMessageAt: toIso(last.internalDate),
    isRead: !labels.includes('UNREAD'),
    isStarred: labels.includes('STARRED'),
    labels,
    lastMessageSnippet: last.snippet ?? fallbackSnippet,
    historyId: raw.historyId != null ? String(raw.historyId) : null,
    messageCount: messages.length,
  };
}

// ─── Reads ─────────────────────────────────────────────────────────────

export async function listGmailThreads(
  config: ServerConfig,
  integration: ChannelIntegration,
  opts: { pageToken?: string | null; limit?: number; unreadOnly?: boolean; starredOnly?: boolean; search?: string; folder?: EmailFolder },
): Promise<{ threads: LiveThreadSummary[]; nextPageToken: string | null; historyId: string | null }> {
  const folder = opts.folder ?? 'inbox';
  const base = folderLabel(folder);
  const labelIds = base ? [base] : [];
  if (opts.unreadOnly) labelIds.push('UNREAD');
  if (opts.starredOnly && !labelIds.includes('STARRED')) labelIds.push('STARRED');
  const q = opts.search?.trim().slice(0, 200) || null;
  const limit = Math.min(Math.max(opts.limit ?? 25, 1), 50);
  const key = `list:${integration.id}:${folder}:${labelIds.join(',')}:${q ?? ''}:${opts.pageToken ?? ''}:${limit}`;

  return singleFlight(key, () => withGmail(config, integration, async (ga, accessToken) => {
    const page = await ga.listThreads(accessToken, {
      labelIds,
      q,
      pageToken: opts.pageToken,
      maxResults: limit,
      includeSpamTrash: folder === 'spam' || folder === 'trash',
    });
    const threads = await mapWithConcurrency(page.threads, METADATA_CONCURRENCY, async (t) => {
      try {
        const raw = await ga.getThreadRaw(accessToken, t.id, 'metadata', LIST_METADATA_HEADERS);
        return summarize(raw, t.snippet, folder);
      } catch (err) {
        // Deleted between list and get: nothing to show. Anything else fails
        // the page rather than silently dropping rows.
        if (isNotFound(err)) return null;
        throw err;
      }
    });
    const historyId = page.threads.reduce<string | null>((max, t) => {
      if (!t.historyId) return max;
      return !max || Number(t.historyId) > Number(max) ? t.historyId : max;
    }, null);
    return {
      threads: threads.filter((t): t is LiveThreadSummary => !!t),
      nextPageToken: page.nextPageToken,
      historyId,
    };
  }));
}

/**
 * Unread INBOX threads, from Gmail's own counter on the INBOX label
 * (`users.labels.get`): one small call, no thread or message is read.
 */
export async function countGmailUnreadThreads(config: ServerConfig, integration: ChannelIntegration): Promise<number | null> {
  return singleFlight(`unread:${integration.id}`, () => withGmail(config, integration, async (ga, accessToken) =>
    (await ga.getLabelCounts(accessToken, 'INBOX')).threadsUnread));
}

/** Labels counted for the folder menu at most; a mailbox with more lists the rest without a count. */
const MAX_COUNTED_LABELS = 40;
const LABEL_ID = /^[A-Za-z0-9_-]{1,100}$/;

/**
 * The mailbox's folder menu: the system folders, then the user's own labels
 * by name, with Gmail's own counters (`users.labels.get`) — unread for Inbox,
 * Spam and each label, the number of drafts for Drafts. No thread or message
 * is read. A counter that cannot be read is left null rather than failing
 * the menu.
 */
export async function listGmailFolders(config: ServerConfig, integration: ChannelIntegration): Promise<MailFolderSummary[]> {
  return singleFlight(`folders:${integration.id}`, () => withGmail(config, integration, async (ga, accessToken) => {
    const labels = (await ga.listLabels(accessToken))
      .filter((l) => l.type === 'user' && LABEL_ID.test(l.id))
      .sort((a, b) => a.name.localeCompare(b.name));
    const counted = ['INBOX', 'SPAM', 'DRAFT', ...labels.slice(0, MAX_COUNTED_LABELS).map((l) => l.id)];
    const counts = new Map<string, { threadsUnread: number | null; threadsTotal: number | null }>();
    await mapWithConcurrency(counted, METADATA_CONCURRENCY, async (id) => {
      try {
        counts.set(id, await ga.getLabelCounts(accessToken, id));
      } catch (err) {
        // A token Gmail refused is retried once by withGmail; anything else
        // only costs this folder its number.
        if (isApiUnauthorized(err)) throw err;
      }
    });
    const system = SYSTEM_FOLDERS.map((id): MailFolderSummary => {
      const label = FOLDER_LABEL[id];
      const count = label ? counts.get(label) : undefined;
      return {
        id,
        kind: 'system',
        name: null,
        unread: id === 'inbox' || id === 'spam' ? count?.threadsUnread ?? null : null,
        total: id === 'drafts' ? count?.threadsTotal ?? null : null,
      };
    });
    const own = labels.map((l): MailFolderSummary => ({
      id: `label:${l.id}`,
      kind: 'label',
      name: l.name,
      unread: counts.get(l.id)?.threadsUnread ?? null,
      total: null,
    }));
    return [...system, ...own];
  }));
}

// Attachment ids: `<hash>-p<partId>~<messageId>`. The MIME part id is stable
// for a message, unlike Gmail's attachmentId, which is reissued on every
// read; the root part of a single-part message has partId "". The short hash
// of both comes first so ids differ from their first characters (Android
// keys its file cache on a 12-character prefix). '~' and '-p' never appear
// in the parts they separate.
function attachmentKey(gmailMessageId: string, partId: string): string {
  const hash = createHash('sha256').update(`${gmailMessageId}:${partId}`).digest('hex').slice(0, 12);
  return `${hash}-p${partId}~${gmailMessageId}`;
}

function parseAttachmentKey(id: string): { gmailMessageId: string; partId: string } | null {
  const match = /^(?:[0-9a-f]{12}-)?p([0-9.]*)~([0-9a-f]{1,32})$/i.exec(id);
  return match ? { partId: match[1], gmailMessageId: match[2] } : null;
}

function attachmentPath(workspaceId: string, id: string): string {
  return `/api/email-inbox/${encodeURIComponent(workspaceId)}/attachments/${encodeURIComponent(id)}/file`;
}

function messageView(workspaceId: string, m: ParsedGmailMessage): LiveMessageView {
  return {
    id: m.id,
    externalMessageId: m.messageIdHeader || `gmail-${m.id}`,
    direction: m.labelIds.includes('SENT') || m.labelIds.includes('DRAFT') ? 'outbound' : 'inbound',
    fromAddress: m.fromAddress || '',
    replyToAddresses: m.replyToAddresses.map((email) => ({ email })),
    toAddresses: m.toAddresses.map((email) => ({ email })),
    ccAddresses: m.ccAddresses.map((email) => ({ email })),
    bccAddresses: m.bccAddresses.map((email) => ({ email })),
    textBody: m.textBody,
    htmlBody: m.htmlBody,
    snippet: m.snippet,
    isRead: !m.labelIds.includes('UNREAD'),
    deliveryStatus: m.labelIds.includes('DRAFT') ? 'draft' : 'sent',
    deliveryError: null,
    sentAt: toIso(m.internalDate) || new Date(0).toISOString(),
    attachments: m.attachments.map((a) => {
      const id = attachmentKey(m.id, a.partId);
      const path = attachmentPath(workspaceId, id);
      return {
        id,
        filename: a.filename,
        contentType: a.mimeType || null,
        sizeBytes: a.sizeBytes ?? null,
        contentId: a.contentId,
        // Apps that only read `url` resolve an /api/ path against their API
        // origin and fetch it signed in; nothing public exists for Gmail mail.
        url: path,
        downloadPath: path,
      };
    }),
  };
}

export async function getGmailThread(
  config: ServerConfig,
  workspaceId: string,
  integration: ChannelIntegration,
  threadId: string,
  /** The folder it was opened from: Spam and Trash show the messages that are there, Drafts its draft. */
  folder?: EmailFolder,
): Promise<{ thread: LiveThreadSummary; messages: LiveMessageView[] }> {
  if (!GMAIL_ID.test(threadId)) throw new GmailLiveError('email_thread_not_found');
  return singleFlight(`thread:${integration.id}:${folder ?? ''}:${threadId}`, () => withGmail(config, integration, async (ga, accessToken) => {
    const raw = await ga.getThreadRaw(accessToken, threadId, 'full');
    const thread = summarize(raw, null, folder);
    if (!thread) throw new GmailLiveError('email_thread_not_found');
    return { thread, messages: visibleMessages(raw, folder).map((m) => messageView(workspaceId, m)) };
  }));
}

/** Attachment bytes streamed from Gmail for one download; never stored. */
export async function getGmailAttachment(
  config: ServerConfig,
  integration: ChannelIntegration,
  compositeId: string,
): Promise<{ data: Buffer; filename: string; contentType: string } | null> {
  const key = parseAttachmentKey(compositeId);
  if (!key) return null;
  try {
    return await withGmail(config, integration, async (ga, accessToken) => {
      // Re-read the message for a current attachmentId and the part's name/type.
      const parsed = await ga.getMessage(accessToken, key.gmailMessageId);
      const ref = parsed.attachments.find((a) => a.partId === key.partId);
      if (!ref) return null;
      const data = await ga.getAttachmentBytes(accessToken, key.gmailMessageId, ref.attachmentId);
      return { data, filename: ref.filename || 'attachment', contentType: ref.mimeType || 'application/octet-stream' };
    });
  } catch (err) {
    if (err instanceof GmailLiveError && err.code === 'email_thread_not_found') return null;
    throw err;
  }
}

// ─── Label writes (Gmail is the store for read/star) ───────────────────

export async function setGmailThreadRead(config: ServerConfig, integration: ChannelIntegration, threadId: string, isRead: boolean): Promise<void> {
  if (!GMAIL_ID.test(threadId)) throw new GmailLiveError('email_thread_not_found');
  await withGmail(config, integration, (ga, accessToken) =>
    ga.modifyThread(accessToken, threadId, isRead ? [] : ['UNREAD'], isRead ? ['UNREAD'] : []));
}

export async function setGmailThreadStarred(config: ServerConfig, integration: ChannelIntegration, threadId: string, starred: boolean): Promise<void> {
  if (!GMAIL_ID.test(threadId)) throw new GmailLiveError('email_thread_not_found');
  await withGmail(config, integration, (ga, accessToken) =>
    ga.modifyThread(accessToken, threadId, starred ? ['STARRED'] : [], starred ? [] : ['STARRED']));
}

// ─── Incremental changes ───────────────────────────────────────────────

/**
 * Thread ids changed since the client's cursor: `threadIds` for any change,
 * `contentThreadIds` for those whose messages were added or removed (only
 * these invalidate a cached body; label changes such as read/star do not).
 * `reset` means the cursor is too old (or the delta too large): the client
 * reloads page one.
 */
export async function listGmailChanges(
  config: ServerConfig,
  integration: ChannelIntegration,
  sinceHistoryId: string,
): Promise<{ historyId: string | null; threadIds: string[]; contentThreadIds: string[]; reset: boolean }> {
  return singleFlight(`changes:${integration.id}:${sinceHistoryId}`, () => withGmail(config, integration, async (ga, accessToken) => {
    const result = await ga.listChangedThreadIds(accessToken, sinceHistoryId);
    if (result.expired || result.truncated) {
      return { historyId: await ga.getProfileHistoryId(accessToken), threadIds: [], contentThreadIds: [], reset: true };
    }
    return {
      historyId: result.historyId ?? sinceHistoryId,
      threadIds: result.threadIds,
      contentThreadIds: result.contentThreadIds,
      reset: false,
    };
  }));
}

// ─── Send (synchronous; the reply exists only in the request) ──────────

export interface GmailSendInput {
  /** Client-chosen key for this reply: a retry with the same key within SEND_REPLAY_MS gets the first result, not a second email. */
  clientRequestId?: string | null;
  threadId: string | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  textBody: string;
  htmlBody?: string | null;
  attachments?: Array<{ filename: string; contentType: string; bytes: Buffer }>;
}

// A send the client gave up on (timeout, dropped connection) may still have
// gone out; its retry must not send the mail twice. Results are kept by
// client request id for a few minutes, in this process only — ids, not content.
//
// Our own Gmail call can time out too (GMAIL_TIMEOUT_MS) after Google has
// already taken the mail; a large one is the likely case. Such a send is not
// a definite failure: its entry stays, marked `uncertain`, and a retry first
// asks Gmail for the copy carrying this send's Message-ID, sending again only
// when there is none. It stays uncertain until a retry gets an answer it can
// return: whatever a later attempt fails on, the one after it asks again.
// The Message-ID is derived from the request id and the mail itself, so even a
// retry this process cannot see (another backend, or after a deploy) goes out
// with the same Message-ID, which a recipient's mail service treats as the
// same message.
const SEND_REPLAY_MS = 10 * 60 * 1000;
type ReplayEntry = { at: number; result: Promise<{ messageId: string; threadId: string }>; uncertain: boolean };
const recentSends = new Map<string, ReplayEntry>();

/** What one send attempt learnt about its own outcome. */
interface SendProgress {
  /** The mail was handed to Gmail, by this attempt or one before it, and may have gone out. */
  outcomeUnknown: boolean;
}

/**
 * A failed send Gmail may have taken all the same: no answer came back (our
 * timeout, a dropped connection), it could not be read, or it was a server
 * error. A 4xx is a refusal.
 */
function mayHaveBeenSent(err: unknown): boolean {
  if (!(err instanceof GmailError)) return false;
  if (err.code === 'gmail_timeout' || err.code === 'gmail_network_error') return true;
  return err.code === 'gmail_provider_error' && !/^Gmail 4\d\d\b/.test(err.detail || '');
}

function stableMessageId(replayKey: string, fromEmail: string): string {
  const domain = fromEmail.split('@')[1] || 'localhost';
  return `<${createHash('sha256').update(`gmail-send:${replayKey}`).digest('hex').slice(0, 40)}@${domain}>`;
}

/**
 * What a mail says, to whom and with which files. A retry has the same one; an
 * edited or different mail sent under a reused request id has another, and is
 * sent for real. Both mailboxes' sends tell the two apart by it.
 */
export function mailFingerprint(
  mail: { threadId: string | null; to: string[]; cc?: string[]; bcc?: string[]; subject: string; textBody: string; htmlBody?: string | null },
  files: Array<{ filename: string; contentType: string; sizeBytes: number }>,
): string {
  return createHash('sha256').update(JSON.stringify([
    mail.threadId, mail.to, mail.cc ?? [], mail.bcc ?? [], mail.subject, mail.textBody, mail.htmlBody ?? null,
    files.map((f) => [f.filename, f.contentType, f.sizeBytes]),
  ])).digest('hex');
}

export async function sendGmail(
  config: ServerConfig,
  integration: ChannelIntegration,
  input: GmailSendInput,
  subjectForReply: (subject: string) => string,
): Promise<{ messageId: string; threadId: string }> {
  const now = Date.now();
  for (const [key, entry] of recentSends) if (now - entry.at > SEND_REPLAY_MS) recentSends.delete(key);
  const files = (input.attachments ?? []).map((a) => ({ filename: a.filename, contentType: a.contentType, sizeBytes: a.bytes.byteLength }));
  const replayKey = input.clientRequestId ? `${integration.id}:${input.clientRequestId}:${mailFingerprint(input, files)}` : null;
  const previous = replayKey ? recentSends.get(replayKey) : undefined;
  if (previous && !previous.uncertain) return previous.result;
  if (!replayKey) return sendGmailOnce(config, integration, input, subjectForReply, { outcomeUnknown: false });

  const messageIdHeader = integration.external_account_id ? stableMessageId(replayKey, integration.external_account_id) : undefined;
  const progress: SendProgress = { outcomeUnknown: previous?.uncertain ?? false };
  const result = (async () => {
    if (previous?.uncertain && messageIdHeader) {
      const found = await withGmail(config, integration, (ga, accessToken) => ga.findMessageByRfc822Id(accessToken, messageIdHeader));
      if (found) return { messageId: found.gmailId, threadId: found.threadId };
    }
    return sendGmailOnce(config, integration, input, subjectForReply, progress, messageIdHeader);
  })();
  const entry: ReplayEntry = { at: now, result, uncertain: false };
  recentSends.set(replayKey, entry);
  result.catch(() => {
    // A definite failure may be retried for real; an unknown one is checked first.
    if (progress.outcomeUnknown) entry.uncertain = true;
    else if (recentSends.get(replayKey) === entry) recentSends.delete(replayKey);
  });
  return result;
}

async function sendGmailOnce(
  config: ServerConfig,
  integration: ChannelIntegration,
  input: GmailSendInput,
  subjectForReply: (subject: string) => string,
  progress: SendProgress,
  messageIdHeader?: string,
): Promise<{ messageId: string; threadId: string }> {
  const fromEmail = integration.external_account_id;
  if (!fromEmail) throw new GmailLiveError('email_not_connected');
  if (input.threadId && !GMAIL_ID.test(input.threadId)) throw new GmailLiveError('email_thread_not_found');
  const fromName = await mailboxSenderName(config, integration);
  return withGmail(config, integration, async (ga, accessToken) => {
    let subject = input.subject;
    let inReplyTo: string | null = null;
    let references: string[] = [];
    if (input.threadId) {
      const raw = await ga.getThreadRaw(accessToken, input.threadId, 'metadata', ['Subject', 'Message-ID', 'References']);
      const messages = visibleMessages(raw);
      const last = messages[messages.length - 1];
      if (!last) throw new GmailLiveError('email_thread_not_found');
      subject = subjectForReply(messages[0].subject || input.subject);
      inReplyTo = last.messageIdHeader;
      references = [...last.references, ...(last.messageIdHeader ? [last.messageIdHeader] : [])];
    }
    const outbound = {
      from: { email: fromEmail, name: fromName },
      to: input.to.map((email) => ({ email })),
      cc: (input.cc ?? []).map((email) => ({ email })),
      bcc: (input.bcc ?? []).map((email) => ({ email })),
      subject,
      textBody: input.textBody,
      htmlBody: input.htmlBody ?? null,
      inReplyTo,
      references,
      attachments: input.attachments,
      messageId: messageIdHeader,
    };
    try {
      const sent = await ga.sendMessage(accessToken, outbound, input.threadId);
      return { messageId: sent.gmailId, threadId: sent.threadId };
    } catch (err) {
      if (mayHaveBeenSent(err)) {
        progress.outcomeUnknown = true;
        throw new GmailLiveError('send_outcome_unknown', (err as Error).message);
      }
      throw err;
    }
  });
}
