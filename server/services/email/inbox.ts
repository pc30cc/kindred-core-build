/**
 * EMAIL INBOX — Core-side service backing `/api/email-inbox/*`.
 *
 * Reads/writes `email_threads` / `email_messages` / `email_attachments`
 * (163_email_inbox.sql) directly — Core owns every canonical write, same
 * rule as every other channel. Provider-specific work (talking to Gmail or
 * Yahoo Mail) never happens here: composing a reply enqueues a
 * `gmail_outbound_message` or `yahoo_outbound_message` channel_job and the
 * Channels Worker executes it, reporting back through
 * `server/routes/internalChannels.ts`'s `/gmail/outbound-result` or
 * `/yahoo/outbound-result`.
 *
 * Deliberately provider-generic where it can be: `listThreads`/`getThread`/
 * `setThreadRead`/`setThreadStarred` don't care whether a thread's messages
 * came from Gmail or Yahoo Mail — only `resolveConnectedIntegration` (which
 * of the two, if either, is connected for this workspace) and `composeReply`
 * (which job type/payload shape to enqueue) branch on `integration.provider`.
 *
 * A stored thread belongs to one mailbox (`email_threads.integration_id`), and
 * every read and write below names it: a workspace may hold rows of a mailbox
 * that is no longer connected (another Yahoo address, Gmail from before it went
 * live), and they are never shown or answered as this one's.
 *
 * GMAIL IS THE EXCEPTION: a connected Gmail mailbox is read live from Gmail
 * and nothing of its content is stored here (./gmailLive.ts,
 * docs/EMAIL_INBOX_ARCHITECTURE.md). Every exported function below routes a
 * Gmail workspace there first; the table-backed path serves Yahoo only.
 */
import { createHash, randomBytes } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { isProviderStopped } from '../billing/planStops.js';
import { getInstallation } from '../plugins/state.js';
import { getIntegrationForInstallation, type ChannelIntegration } from '../channels/integrations.js';
import { enqueueChannelJob } from '../channels/jobs.js';
import { uploadFile, getFileUrl, downloadFile } from '../storage/index.js';
import { cleanFileName } from '../attachmentFileName.js';
import { assertSafeStorageKey, emailAttachmentKey, workspaceRoot } from '../storage/keys.js';
import { mailboxSenderName } from './mailboxSender.js';
import { GMAIL_PLUGIN_ID } from '../channels/gmail/oauth.js';
import { YAHOO_PLUGIN_ID } from '../../../shared/channels/yahooKeys.js';
import {
  GmailLiveError,
  listGmailThreads,
  getGmailThread,
  getGmailAttachment,
  setGmailThreadRead,
  setGmailThreadStarred,
  listGmailChanges,
  mailFingerprint,
  sendGmail,
  countGmailUnreadThreads,
  listGmailFolders,
} from './gmailLive.js';
import { TABLE_FOLDERS, type EmailFolder, type MailFolderSummary, type SystemFolder } from './folders.js';
import { cutText } from '../../../shared/cutText.js';
import { operatorLocale, type OperatorLocale } from '../operatorLocale.js';

/** A mailbox provider the inbox can serve; `?provider=` on every `/api/email-inbox` route. */
export type EmailProvider = 'gmail' | 'yahoo';
/** In default order: with no provider named, the first connected one is the inbox. */
export const EMAIL_PROVIDERS: readonly EmailProvider[] = ['gmail', 'yahoo'];
const PLUGIN_ID_OF: Record<EmailProvider, string> = { gmail: GMAIL_PLUGIN_ID, yahoo: YAHOO_PLUGIN_ID };

export class EmailInboxError extends Error {
  constructor(readonly code: string, message?: string) {
    super(message || code);
    this.name = 'EmailInboxError';
  }
}

export interface EmailThreadSummary {
  id: string;
  provider: string;
  subject: string | null;
  participants: unknown;
  lastMessageAt: string | null;
  isRead: boolean;
  isStarred: boolean;
  labels: string[];
  lastMessageSnippet: string | null;
}

export interface EmailAttachmentView {
  id: string;
  filename: string;
  contentType: string | null;
  sizeBytes: number | null;
  contentId: string | null;
  url: string | null;
  /**
   * The same file through this API (signed-in, `/api/...`), read from whichever
   * storage provider is primary at the moment of the download. Apps use it in
   * preference to `url`: it works for providers with no public URL, private
   * buckets, and survives a provider or CDN change without anything stored.
   */
  downloadPath: string;
  /** The mail had this file and it could not be stored: `filename` says so, and there is nothing to download. */
  missing?: boolean;
}

interface EmailThreadRow {
  id: string;
  provider: string;
  subject: string | null;
  participants: unknown;
  last_message_at: string | null;
  is_read: boolean;
  is_starred: boolean;
  labels: string[] | null;
}

interface EmailMessageSnippetRow {
  thread_id: string;
  snippet: string | null;
  sent_at: string;
}

interface EmailAttachmentRow {
  id: string;
  message_id: string;
  filename: string;
  content_type: string | null;
  size_bytes: number | null;
  /** Null since migration 414 for a file of the mail that could not be stored. */
  storage_key: string | null;
  content_id: string | null;
}

/** `delivery_error` of a received mail whose content could not be stored: the row stands for it. */
export const CONTENT_NOT_STORED = 'content_not_stored';

/**
 * What the thread says where something of a received mail is missing. The
 * server writes it, in the reader's language, because every app prints a
 * message's text and a file's name as they come.
 */
const MISSING_TEXT: Record<OperatorLocale, { mail: string; file: (name: string) => string }> = {
  fa: {
    mail: 'این ایمیل ذخیره نشد. برای خواندن آن صندوق یاهو میل را باز کنید.',
    file: (name) => `${name} (ذخیره نشد)`,
  },
  en: {
    mail: 'This email could not be saved here. Open the Yahoo mailbox to read it.',
    file: (name) => `${name} (not saved)`,
  },
  tr: {
    mail: 'Bu e-posta buraya kaydedilemedi. Okumak için Yahoo posta kutusunu açın.',
    file: (name) => `${name} (kaydedilemedi)`,
  },
};

interface EmailMessageRow {
  id: string;
  external_message_id: string;
  direction: 'inbound' | 'outbound';
  from_address: string;
  /** Since migration 383; absent before it. */
  reply_to_addresses?: unknown;
  to_addresses: unknown;
  cc_addresses: unknown;
  bcc_addresses: unknown;
  text_body: string | null;
  html_body: string | null;
  snippet: string | null;
  is_read: boolean;
  delivery_status: 'queued' | 'sent' | 'failed';
  delivery_error: string | null;
  sent_at: string;
}

export interface EmailMessageView {
  id: string;
  externalMessageId: string;
  direction: 'inbound' | 'outbound';
  fromAddress: string;
  /** Where the mail asks to be answered (Reply-To); empty when it names nowhere else. */
  replyToAddresses: unknown;
  toAddresses: unknown;
  ccAddresses: unknown;
  bccAddresses: unknown;
  textBody: string | null;
  htmlBody: string | null;
  snippet: string | null;
  isRead: boolean;
  /** `draft` only for a live (Gmail) draft, read from the Drafts folder. */
  deliveryStatus: 'queued' | 'sent' | 'failed' | 'draft';
  deliveryError: string | null;
  sentAt: string;
  attachments: EmailAttachmentView[];
}

/**
 * This provider's mailbox for the workspace, when it is connected, switched
 * on in Plugins and in the plan (one that is off or stopped is neither read
 * nor sent from; its connection stays).
 */
async function connectedIntegrationFor(config: ServerConfig, workspaceId: string, provider: EmailProvider): Promise<ChannelIntegration | null> {
  const installation = await getInstallation(config, workspaceId, PLUGIN_ID_OF[provider]);
  if (!installation || installation.status === 'disabled') return null;
  const integration = await getIntegrationForInstallation(config, installation.id);
  if (integration?.status !== 'connected') return null;
  return (await isProviderStopped(config, workspaceId, PLUGIN_ID_OF[provider])) ? null : integration;
}

/**
 * The mailbox a request is about. A workspace may have both Gmail and Yahoo
 * connected: a client that names one (`provider`) gets only that one, or
 * `email_not_connected` when it is not connected. Without a name, Gmail is
 * checked first — an arbitrary but stable tie-break, which is what clients
 * built before mailboxes could be picked keep getting.
 */
async function resolveConnectedIntegration(config: ServerConfig, workspaceId: string, provider?: EmailProvider): Promise<ChannelIntegration> {
  for (const candidate of provider ? [provider] : EMAIL_PROVIDERS) {
    const integration = await connectedIntegrationFor(config, workspaceId, candidate);
    if (integration) return integration;
  }
  throw new EmailInboxError('email_not_connected');
}

async function connectedIntegrationOrNull(config: ServerConfig, workspaceId: string, provider?: EmailProvider): Promise<ChannelIntegration | null> {
  try {
    return await resolveConnectedIntegration(config, workspaceId, provider);
  } catch (err) {
    if (err instanceof EmailInboxError && err.code === 'email_not_connected') return null;
    throw err;
  }
}

function rethrowLive(err: unknown): never {
  if (err instanceof GmailLiveError) throw new EmailInboxError(err.code, err.message);
  throw err;
}

/**
 * Gmail's live integration for this workspace, or null when the inbox is
 * table-backed (Yahoo connected). With no mailbox connected — including a
 * Gmail grant marked errored — nothing is served: rows imported from Gmail
 * before it went live are never an inbox.
 */
async function liveGmail(config: ServerConfig, workspaceId: string, provider?: EmailProvider): Promise<ChannelIntegration | null> {
  const integration = await connectedIntegrationOrNull(config, workspaceId, provider);
  if (!integration) throw new EmailInboxError('email_not_connected');
  return integration.provider === 'gmail' ? integration : null;
}

/** Outbound messages read to find a table-backed mailbox's Sent threads. */
const SENT_THREAD_SCAN = 500;

export async function listThreads(
  config: ServerConfig,
  workspaceId: string,
  opts: { limit?: number; before?: string | null; pageToken?: string | null; unreadOnly?: boolean; starredOnly?: boolean; search?: string; folder?: EmailFolder } = {},
  provider?: EmailProvider,
): Promise<{ threads: EmailThreadSummary[]; nextBefore: string | null; nextPageToken?: string | null; historyId?: string | null; syncing: boolean; connected?: false }> {
  let integration: ChannelIntegration;
  try {
    integration = await resolveConnectedIntegration(config, workspaceId, provider);
  } catch (err) {
    // No mailbox at all: an empty inbox, for the Mac and Windows apps, which
    // name none and take an error here for a failure (`connected: false` tells
    // it from a mailbox without mail). Who asks for one mailbox is told that it
    // is not open (any more), not that it is empty.
    if (!provider && err instanceof EmailInboxError && err.code === 'email_not_connected') {
      return { threads: [], nextBefore: null, syncing: false, connected: false };
    }
    throw err;
  }
  const gmail = integration.provider === 'gmail' ? integration : null;
  if (gmail) {
    try {
      // Apps built before Gmail went live page with `before`/`nextBefore`:
      // carry Gmail's page token through those fields too. A timestamp from
      // the old table-backed paging is not a token, so it means page one.
      const legacyToken = opts.before && !/^\d{4}-\d{2}-\d{2}T/.test(opts.before) ? opts.before : null;
      const page = await listGmailThreads(config, gmail, { ...opts, pageToken: opts.pageToken || legacyToken });
      return { threads: page.threads, nextBefore: page.nextPageToken, nextPageToken: page.nextPageToken, historyId: page.historyId, syncing: false };
    } catch (err) {
      rethrowLive(err);
    }
  }
  const folder = opts.folder ?? 'inbox';
  if (!TABLE_FOLDERS.includes(folder as SystemFolder)) throw new EmailInboxError('unsupported_folder');
  const sb = getServiceClient(config);
  const limit = Math.min(Math.max(opts.limit ?? 30, 1), 100);

  // Sent: the threads this mailbox has written in. A thread row does not say
  // so itself, its outbound messages do (the newest few hundred are enough
  // for a list that pages by date).
  let sentThreadIds: string[] | null = null;
  if (folder === 'sent') {
    const { data: outbound, error: outboundError } = await sb
      .from('email_messages')
      .select('thread_id')
      .eq('workspace_id', workspaceId)
      .eq('direction', 'outbound')
      .order('sent_at', { ascending: false })
      .limit(SENT_THREAD_SCAN);
    if (outboundError) throw new EmailInboxError('email_provider_error', outboundError.message);
    sentThreadIds = Array.from(new Set(((outbound ?? []) as Array<{ thread_id: string }>).map((m) => m.thread_id)));
    if (!sentThreadIds.length) return { threads: [], nextBefore: null, syncing: false };
  }

  let query = sb
    .from('email_threads')
    .select('id, provider, subject, participants, last_message_at, is_read, is_starred, labels')
    .eq('workspace_id', workspaceId)
    .eq('integration_id', integration.id)
    .order('last_message_at', { ascending: false, nullsFirst: false })
    .limit(limit + 1);

  if (opts.before) query = query.lt('last_message_at', opts.before);
  if (sentThreadIds) query = query.in('id', sentThreadIds);
  if (opts.unreadOnly) query = query.eq('is_read', false);
  if (opts.starredOnly || folder === 'starred') query = query.eq('is_starred', true);
  if (opts.search?.trim()) query = query.ilike('subject', `%${opts.search.trim().slice(0, 200)}%`);

  const { data, error } = await query;
  if (error) throw new EmailInboxError('email_provider_error', error.message);

  const rows = (data ?? []) as EmailThreadRow[];
  const hasMore = rows.length > limit;
  const page = hasMore ? rows.slice(0, limit) : rows;

  const threadIds = page.map((r) => r.id);
  const snippetByThread = new Map<string, string | null>();
  if (threadIds.length) {
    const { data: lastMessages } = await sb
      .from('email_messages')
      .select('thread_id, snippet, sent_at')
      .in('thread_id', threadIds)
      .order('sent_at', { ascending: false });
    for (const m of (lastMessages ?? []) as EmailMessageSnippetRow[]) {
      if (!snippetByThread.has(m.thread_id)) snippetByThread.set(m.thread_id, m.snippet ?? null);
    }
  }

  const threads: EmailThreadSummary[] = page.map((r) => ({
    id: r.id,
    provider: r.provider,
    subject: r.subject,
    participants: r.participants,
    lastMessageAt: r.last_message_at,
    isRead: r.is_read,
    isStarred: r.is_starred,
    labels: r.labels ?? [],
    lastMessageSnippet: snippetByThread.get(r.id) ?? null,
  }));

  return { threads, nextBefore: hasMore ? page[page.length - 1].last_message_at : null, syncing: false };
}

async function resolveAttachmentUrls(
  config: ServerConfig,
  workspaceId: string,
  attachments: EmailAttachmentRow[],
  missing: (typeof MISSING_TEXT)[OperatorLocale],
): Promise<EmailAttachmentView[]> {
  return Promise.all(
    attachments.map(async (a) => ({
      id: a.id,
      filename: a.storage_key ? a.filename : missing.file(a.filename),
      ...(a.storage_key ? {} : { missing: true }),
      contentType: a.content_type,
      sizeBytes: a.size_bytes,
      contentId: a.content_id,
      // Rows written before the email-attachments/ -> canonical
      // workspace/<id>/attachments/email/ migration may still carry the old
      // key shape until backfilled — the storage service recognizes that
      // legacy shape automatically (see server/services/storage/keys.ts).
      url: a.storage_key ? await getFileUrl(config, workspaceId, a.storage_key).catch(() => null) : null,
      downloadPath: `/api/email-inbox/${encodeURIComponent(workspaceId)}/attachments/${encodeURIComponent(a.id)}/file`,
    })),
  );
}

/** Whether a stored message is in one of this mailbox's threads. */
async function isMailboxMessage(
  sb: ReturnType<typeof getServiceClient>,
  mailbox: ChannelIntegration,
  messageId: string,
): Promise<boolean> {
  const { data: message, error } = await sb.from('email_messages').select('thread_id').eq('id', messageId).maybeSingle();
  if (error) throw new EmailInboxError('email_provider_error', error.message);
  if (!message) return false;
  const { data: thread, error: threadError } = await sb
    .from('email_threads')
    .select('id')
    .eq('id', (message as { thread_id: string }).thread_id)
    .eq('integration_id', mailbox.id)
    .maybeSingle();
  if (threadError) throw new EmailInboxError('email_provider_error', threadError.message);
  return !!thread;
}

/**
 * One mailbox attachment's bytes, for the signed-in download route: looked up
 * by id within the mailbox, read by key from the current provider.
 */
export async function getAttachmentFile(
  config: ServerConfig,
  workspaceId: string,
  attachmentId: string,
  provider?: EmailProvider,
): Promise<{ data: Buffer; filename: string; contentType: string } | null> {
  const mailbox = await resolveConnectedIntegration(config, workspaceId, provider);
  if (mailbox.provider === 'gmail') {
    try {
      return await getGmailAttachment(config, mailbox, attachmentId);
    } catch (err) {
      rethrowLive(err);
    }
  }
  const sb = getServiceClient(config);
  const { data: row } = await sb
    .from('email_attachments')
    .select('id, message_id, filename, content_type, storage_key')
    .eq('id', attachmentId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  const found = row as Pick<EmailAttachmentRow, 'id' | 'message_id' | 'filename' | 'content_type' | 'storage_key'> | null;
  if (!found?.storage_key || !(await isMailboxMessage(sb, mailbox, found.message_id))) return null;
  // Only this workspace's own pre-migration keys need the legacy allowance;
  // every other key is held to the workspace's scope.
  const file = await downloadFile(config, workspaceId, found.storage_key, {
    allowLegacyKey: isOwnLegacyEmailAttachmentKey(workspaceId, found.storage_key),
  });
  if (!file.success || !file.data) return null;
  return {
    data: file.data,
    filename: found.filename || 'attachment',
    contentType: found.content_type || 'application/octet-stream',
  };
}

export async function getThread(
  config: ServerConfig,
  workspaceId: string,
  threadId: string,
  provider?: EmailProvider,
  /** The folder it was opened from (Gmail): Spam, Trash and Drafts show their own messages. */
  folder?: EmailFolder,
  /** Whose language the server's own words in the thread are in. */
  readerId?: string | null,
): Promise<{ thread: EmailThreadSummary; messages: EmailMessageView[] }> {
  const mailbox = await resolveConnectedIntegration(config, workspaceId, provider);
  if (mailbox.provider === 'gmail') {
    try {
      return await getGmailThread(config, workspaceId, mailbox, threadId, folder);
    } catch (err) {
      rethrowLive(err);
    }
  }
  const sb = getServiceClient(config);
  const { data: thread, error: threadError } = await sb
    .from('email_threads')
    .select('id, provider, subject, participants, last_message_at, is_read, is_starred, labels')
    .eq('id', threadId)
    .eq('workspace_id', workspaceId)
    .eq('integration_id', mailbox.id)
    .maybeSingle();
  if (threadError) throw new EmailInboxError('email_provider_error', threadError.message);
  if (!thread) throw new EmailInboxError('email_thread_not_found');

  const { data: messages, error: messagesError } = await sb
    .from('email_messages')
    // Every column, so a database without 383's reply_to_addresses still answers.
    .select('*')
    .eq('thread_id', threadId)
    .order('sent_at', { ascending: true });
  if (messagesError) throw new EmailInboxError('email_provider_error', messagesError.message);

  const messageRows = (messages ?? []) as EmailMessageRow[];
  const messageIds = messageRows.map((m) => m.id);
  const attachmentsByMessage = new Map<string, EmailAttachmentRow[]>();
  if (messageIds.length) {
    const { data: attachments } = await sb
      .from('email_attachments')
      .select('id, message_id, filename, content_type, size_bytes, storage_key, content_id')
      .in('message_id', messageIds);
    for (const a of (attachments ?? []) as EmailAttachmentRow[]) {
      const list = attachmentsByMessage.get(a.message_id) ?? [];
      list.push(a);
      attachmentsByMessage.set(a.message_id, list);
    }
  }

  const incomplete = messageRows.some((m) => m.delivery_error === CONTENT_NOT_STORED)
    || [...attachmentsByMessage.values()].flat().some((a) => !a.storage_key);
  const missing = MISSING_TEXT[incomplete ? await operatorLocale(config, readerId) : 'en'];
  const views: EmailMessageView[] = await Promise.all(
    messageRows.map(async (m) => ({
      id: m.id,
      externalMessageId: m.external_message_id,
      direction: m.direction,
      fromAddress: m.from_address,
      replyToAddresses: m.reply_to_addresses ?? [],
      toAddresses: m.to_addresses,
      ccAddresses: m.cc_addresses,
      bccAddresses: m.bcc_addresses,
      textBody: m.delivery_error === CONTENT_NOT_STORED ? missing.mail : m.text_body,
      htmlBody: m.html_body,
      snippet: m.snippet,
      isRead: m.is_read,
      deliveryStatus: m.delivery_status,
      deliveryError: m.delivery_error === CONTENT_NOT_STORED ? null : m.delivery_error,
      sentAt: m.sent_at,
      attachments: await resolveAttachmentUrls(config, workspaceId, attachmentsByMessage.get(m.id) ?? [], missing),
    })),
  );

  return {
    thread: {
      id: thread.id,
      provider: thread.provider,
      subject: thread.subject,
      participants: thread.participants,
      lastMessageAt: thread.last_message_at,
      isRead: thread.is_read,
      isStarred: thread.is_starred,
      labels: thread.labels ?? [],
      lastMessageSnippet: null,
    },
    messages: views,
  };
}

export async function setThreadRead(config: ServerConfig, workspaceId: string, threadId: string, isRead: boolean, provider?: EmailProvider): Promise<void> {
  const mailbox = await resolveConnectedIntegration(config, workspaceId, provider);
  if (mailbox.provider === 'gmail') {
    try {
      return await setGmailThreadRead(config, mailbox, threadId, isRead);
    } catch (err) {
      rethrowLive(err);
    }
  }
  const sb = getServiceClient(config);
  const { data: marked, error } = await sb
    .from('email_threads')
    .update({ is_read: isRead })
    .eq('id', threadId)
    .eq('workspace_id', workspaceId)
    .eq('integration_id', mailbox.id)
    .select('id');
  if (error) throw new EmailInboxError('email_provider_error', error.message);
  if (isRead && marked?.length) {
    await sb.from('email_messages').update({ is_read: true }).eq('thread_id', threadId).eq('workspace_id', workspaceId);
  }
}

export async function setThreadStarred(config: ServerConfig, workspaceId: string, threadId: string, starred: boolean, provider?: EmailProvider): Promise<void> {
  const mailbox = await resolveConnectedIntegration(config, workspaceId, provider);
  if (mailbox.provider === 'gmail') {
    try {
      return await setGmailThreadStarred(config, mailbox, threadId, starred);
    } catch (err) {
      rethrowLive(err);
    }
  }
  const sb = getServiceClient(config);
  const { error } = await sb
    .from('email_threads')
    .update({ is_starred: starred })
    .eq('id', threadId)
    .eq('workspace_id', workspaceId)
    .eq('integration_id', mailbox.id);
  if (error) throw new EmailInboxError('email_provider_error', error.message);
}

/**
 * Incremental changes since a client's cursor (Gmail only). Yahoo answers
 * `reset` so its clients simply reload the first page.
 */
export async function listChanges(
  config: ServerConfig,
  workspaceId: string,
  sinceHistoryId: string,
  provider?: EmailProvider,
): Promise<{ historyId: string | null; threadIds: string[]; contentThreadIds: string[]; reset: boolean }> {
  const gmail = await liveGmail(config, workspaceId, provider);
  if (!gmail) return { historyId: null, threadIds: [], contentThreadIds: [], reset: true };
  try {
    return await listGmailChanges(config, gmail, sinceHistoryId);
  } catch (err) {
    rethrowLive(err);
  }
}

/** Whether this workspace's inbox is read live (no staged uploads, inline attachments on send). */
export async function isLiveInbox(config: ServerConfig, workspaceId: string, provider?: EmailProvider): Promise<boolean> {
  return !!(await liveGmail(config, workspaceId, provider));
}

export interface MailboxSummary {
  provider: EmailProvider;
  /** The connected address, as the plugin's connection endpoint reports it. */
  address: string | null;
  status: 'connected';
  /** Unread INBOX threads; null when it could not be read just now. */
  unread: number | null;
}

/** Unread threads of a table-backed (Yahoo) mailbox: the rows its thread list shows with `unread=true`. */
async function countTableUnreadThreads(config: ServerConfig, workspaceId: string, integration: ChannelIntegration): Promise<number> {
  const { count, error } = await getServiceClient(config)
    .from('email_threads')
    .select('id', { count: 'exact', head: true })
    .eq('workspace_id', workspaceId)
    .eq('integration_id', integration.id)
    .eq('is_read', false);
  if (error) throw new EmailInboxError('email_provider_error', error.message);
  return count ?? 0;
}

/**
 * The workspace's connected mailboxes (Gmail first), each with its address
 * and unread count — no mail content. An unread count that cannot be read is
 * null rather than failing the list; a Gmail grant found revoked while
 * counting is marked errored (withGmail) and its mailbox left out.
 */
export async function listMailboxes(config: ServerConfig, workspaceId: string, only?: EmailProvider): Promise<MailboxSummary[]> {
  const mailboxes = await Promise.all((only ? [only] : EMAIL_PROVIDERS).map(async (provider): Promise<MailboxSummary | null> => {
    const integration = await connectedIntegrationFor(config, workspaceId, provider);
    if (!integration) return null;
    let unread: number | null;
    try {
      unread = integration.provider === 'gmail'
        ? await countGmailUnreadThreads(config, integration)
        : await countTableUnreadThreads(config, workspaceId, integration);
    } catch (err) {
      if (err instanceof GmailLiveError && err.code === 'email_not_connected') return null;
      console.warn(`[email-inbox] ${provider} unread count unavailable: ${(err as { code?: string })?.code ?? 'error'}`);
      unread = null;
    }
    return { provider, address: integration.external_account_id, status: 'connected', unread };
  }));
  return mailboxes.filter((m): m is MailboxSummary => !!m);
}

/**
 * The folder menu of one mailbox (see ./folders.ts): Gmail's system folders
 * and labels with Gmail's own counters, or a table-backed mailbox's Inbox,
 * Starred and Sent. Counts only; `email_not_connected` when the mailbox is
 * not connected.
 */
export async function listFolders(config: ServerConfig, workspaceId: string, provider?: EmailProvider): Promise<MailFolderSummary[]> {
  const integration = await resolveConnectedIntegration(config, workspaceId, provider);
  if (integration.provider === 'gmail') {
    try {
      return await listGmailFolders(config, integration);
    } catch (err) {
      rethrowLive(err);
    }
  }
  const unread = await countTableUnreadThreads(config, workspaceId, integration).catch(() => null);
  return TABLE_FOLDERS.map((id) => ({ id, kind: 'system' as const, name: null, unread: id === 'inbox' ? unread : null, total: null }));
}

export interface InlineAttachment {
  filename: string;
  contentType: string;
  bytes: Buffer;
}

/** Gmail: send now, in this request. Nothing of the reply is written on our side. */
export async function sendLiveGmail(
  config: ServerConfig,
  workspaceId: string,
  input: Omit<ComposeReplyInput, 'attachments'> & { attachments?: InlineAttachment[]; clientRequestId?: string | null },
  provider?: EmailProvider,
): Promise<{ messageId: string; threadId: string }> {
  if (!input.to.length) throw new EmailInboxError('email_missing_recipient');
  const gmail = await liveGmail(config, workspaceId, provider);
  if (!gmail) throw new EmailInboxError('email_not_connected');
  try {
    return await sendGmail(config, gmail, {
      clientRequestId: input.clientRequestId,
      threadId: input.threadId,
      to: input.to,
      cc: input.cc,
      bcc: input.bcc,
      subject: sanitizeEmailSubject(input.subject),
      textBody: input.textBody,
      htmlBody: input.htmlBody,
      attachments: input.attachments,
    }, subjectWithReplyPrefix);
  } catch (err) {
    rethrowLive(err);
  }
}

// ─── Attachment staging (compose) ──────────────────────────────────────

export interface StagedAttachment {
  storageKey: string;
  filename: string;
  contentType: string;
  sizeBytes: number;
}

/** What a file sent with a mail is called: its own name, in any language (its storage key is ASCII, keys.ts). */
export function composeAttachmentName(filename: string): string {
  return [...cleanFileName(filename)].slice(0, 150).join('') || 'attachment';
}

export async function stageComposeAttachment(
  config: ServerConfig,
  workspaceId: string,
  filename: string,
  contentType: string,
  bytes: Buffer,
): Promise<StagedAttachment> {
  const name = composeAttachmentName(filename);
  const fileKey = emailAttachmentKey({ workspaceId, fileName: name });
  const result = await uploadFile(config, { workspaceId, fileKey, data: bytes, contentType, anyFileType: true });
  if (!result.success || !result.fileKey) throw new EmailInboxError('email_attachment_upload_failed', result.error);
  return { storageKey: result.fileKey, filename: name, contentType, sizeBytes: bytes.byteLength };
}

/** A key stageComposeAttachment (or inbound ingest) writes for this workspace. */
export function isComposeAttachmentKey(workspaceId: string, key: string): boolean {
  try {
    assertSafeStorageKey(key);
  } catch {
    return false;
  }
  return key.startsWith(`${workspaceRoot(workspaceId)}/attachments/email/`);
}

/** A row written before the canonical layout, under this workspace's own legacy prefix. */
export function isOwnLegacyEmailAttachmentKey(workspaceId: string, key: string): boolean {
  try {
    assertSafeStorageKey(key);
  } catch {
    return false;
  }
  return key.toLowerCase().startsWith(`email-attachments/${workspaceId.toLowerCase()}/`);
}

/**
 * The files a reply names must be ones this workspace staged, or files of the
 * same conversation or of the same request (a new mail changed since its first
 * try) being sent on again. The key comes from the client, and it decides what
 * the Worker reads from storage and mails out, and what the download route
 * serves: any other key would let a member mail or download a file they were
 * never given.
 */
async function assertComposeAttachments(
  sb: ReturnType<typeof getServiceClient>,
  workspaceId: string,
  threadId: string | null,
  attachments: StagedAttachment[],
  requestKey: string | null,
): Promise<void> {
  if (!attachments.length) return;
  if (attachments.some((a) => !isComposeAttachmentKey(workspaceId, a.storageKey))) {
    throw new EmailInboxError('invalid_attachment');
  }
  const keys = Array.from(new Set(attachments.map((a) => a.storageKey)));
  const { data: known, error } = await sb
    .from('email_attachments')
    .select('message_id')
    .eq('workspace_id', workspaceId)
    .in('storage_key', keys);
  if (error) throw new EmailInboxError('email_provider_error', error.message);
  const messageIds = Array.from(new Set(((known ?? []) as Array<{ message_id: string }>).map((r) => r.message_id)));
  if (!messageIds.length) return;
  if (!threadId && !requestKey) throw new EmailInboxError('invalid_attachment');
  const { data: messages, error: messagesError } = await sb
    .from('email_messages')
    .select(requestKey ? 'thread_id, client_request_id' : 'thread_id')
    .in('id', messageIds);
  if (messagesError) throw new EmailInboxError('email_provider_error', messagesError.message);
  const sameRequest = requestKey ? requestKey.slice(0, requestKey.indexOf(':') + 1) : null;
  const carriers = (messages ?? []) as unknown as Array<{ thread_id: string; client_request_id?: string | null }>;
  if (carriers.some((m) => m.thread_id !== threadId && !(sameRequest && m.client_request_id?.startsWith(sameRequest)))) {
    throw new EmailInboxError('invalid_attachment');
  }
}

// ─── Compose / reply ────────────────────────────────────────────────────

export interface ComposeReplyInput {
  threadId: string | null; // null = new thread
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  textBody: string;
  htmlBody?: string | null;
  attachments?: StagedAttachment[];
  /**
   * Client-chosen key for this reply (the web keeps one per reply across
   * retries): a retry after a timeout or an error returns the reply already
   * queued instead of queueing it again. A reply changed in between is a new
   * one, whatever its key.
   */
  clientRequestId?: string | null;
}

/**
 * A subject is a single header line: CR/LF/NUL (from operator input or an
 * inbound thread subject) would let it inject extra mail headers.
 */
export function sanitizeEmailSubject(subject: string): string {
  return String(subject ?? '').replace(/[\r\n\0]+/g, ' ');
}

/** The answer's subject. A mail without a subject is answered without one. */
export function subjectWithReplyPrefix(subject: string): string {
  const clean = sanitizeEmailSubject(subject);
  if (!clean.trim()) return '';
  return /^re:/i.test(clean.trim()) ? clean : `Re: ${clean}`;
}

/**
 * Generates the Message-ID Core will store as `external_message_id` BEFORE
 * the Worker ever runs — both providers' outbound job payload carries this
 * exact value so the sent message's real header matches the stored row
 * (Gmail's raw MIME sets it explicitly; Yahoo's nodemailer send is told to
 * force it via `messageId` rather than auto-generating its own).
 */
function generateEmailMessageId(fromEmail: string): string {
  const domain = fromEmail.split('@')[1] || 'localhost';
  return `<${randomBytes(16).toString('hex')}.${Date.now()}@${domain}>`;
}

/** Before migration 289f the column is not there: replies are then queued without it, as before. */
function isMissingRequestIdColumn(error: { code?: string; message?: string } | null | undefined): boolean {
  return !!error && error.code !== '23505' && /client_request_id/.test(error.message ?? '');
}

/**
 * How a reply is kept in `client_request_id`: the app's request id with what
 * the mail says (`<request id>:<fingerprint>`; a request id has no colon). A
 * retry finds its reply by it, and a reply changed since the first try is a
 * mail of its own. Replies queued before this carry the bare request id.
 */
function replyKey(clientRequestId: string, integration: ChannelIntegration, input: ComposeReplyInput): string {
  const said = mailFingerprint(input, input.attachments ?? []);
  return `${clientRequestId}:${createHash('sha256').update(`${integration.id}:${said}`).digest('hex').slice(0, 40)}`;
}

/** The reply already queued under this key; `undefined` when the database cannot tell (no 289f yet). */
async function messageForRequest(
  sb: ReturnType<typeof getServiceClient>,
  workspaceId: string,
  key: string,
): Promise<{ id: string } | null | undefined> {
  const { data, error } = await sb
    .from('email_messages')
    .select('id')
    .eq('workspace_id', workspaceId)
    .in('client_request_id', [key, key.split(':')[0]])
    .limit(1)
    .maybeSingle();
  if (isMissingRequestIdColumn(error)) return undefined;
  if (error) throw new EmailInboxError('email_provider_error', error.message);
  return (data as { id: string } | null) ?? null;
}

export async function composeReply(
  config: ServerConfig,
  workspaceId: string,
  userId: string,
  input: ComposeReplyInput,
  provider?: EmailProvider,
): Promise<{ messageId: string }> {
  if (!input.to.length) throw new EmailInboxError('email_missing_recipient');
  const integration = await resolveConnectedIntegration(config, workspaceId, provider);
  const fromEmail = integration.external_account_id;
  if (!fromEmail) throw new EmailInboxError('email_not_connected');

  const sb = getServiceClient(config);
  let requestKey = input.clientRequestId ? replyKey(input.clientRequestId, integration, input) : null;
  if (requestKey) {
    const earlier = await messageForRequest(sb, workspaceId, requestKey);
    if (earlier) return { messageId: earlier.id };
    if (earlier === undefined) requestKey = null;
  }

  let threadId = input.threadId;
  let externalThreadId: string | null = null;
  let inReplyTo: string | null = null;
  let references: string[] = [];
  let subject = sanitizeEmailSubject(input.subject);

  if (threadId) {
    const { data: thread } = await sb
      .from('email_threads')
      .select('id, external_thread_id, subject')
      .eq('id', threadId)
      .eq('workspace_id', workspaceId)
      .eq('integration_id', integration.id)
      .maybeSingle();
    if (!thread) throw new EmailInboxError('email_thread_not_found');
    externalThreadId = thread.external_thread_id;
    subject = subjectWithReplyPrefix(thread.subject || input.subject);

    const { data: lastMessage } = await sb
      .from('email_messages')
      .select('external_message_id, message_references')
      .eq('thread_id', threadId)
      .order('sent_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    if (lastMessage) {
      inReplyTo = lastMessage.external_message_id;
      references = [...(lastMessage.message_references ?? []), lastMessage.external_message_id];
    }
  }

  await assertComposeAttachments(sb, workspaceId, threadId, input.attachments ?? [], requestKey);

  const messageId = generateEmailMessageId(fromEmail);
  const sentAt = new Date().toISOString();
  const isGmail = integration.provider === 'gmail';
  const fromName = await mailboxSenderName(config, integration);

  // What this request has written so far. A reply that does not reach the
  // queue is taken out again: a 'queued' row nothing will ever send would
  // show as pending forever, and the client's retry writes it afresh.
  let createdThreadId: string | null = null;
  let messageRowId: string | null = null;
  const undo = async () => {
    if (messageRowId) await sb.from('email_messages').delete().eq('id', messageRowId);
    if (createdThreadId) await sb.from('email_threads').delete().eq('id', createdThreadId);
  };

  try {
    // A brand-new (non-reply) thread has no server-side row yet — one is
    // created here so the outbound message always has a thread_id to attach
    // to. Gmail assigns its OWN thread id only once the message is actually
    // sent, so its external_thread_id starts as a `pending-` placeholder the
    // Worker's send response patches (see /gmail/outbound-result). Yahoo has
    // no provider-side thread id at all — Core derives one from headers the
    // same way inbound sync does (deriveYahooThreadId in
    // internalChannels.ts): a message with no References/In-Reply-To yet is
    // the root of its own thread, so its own Message-ID IS the thread id,
    // final from the start — no patch-up needed.
    if (!threadId) {
      const { data: newThread, error: threadError } = await sb
        .from('email_threads')
        .insert({
          workspace_id: workspaceId,
          integration_id: integration.id,
          provider: integration.provider,
          external_thread_id: isGmail ? `pending-${messageId}` : messageId,
          // Null when there is none, as a received mail's is kept.
          subject: subject.trim() ? subject : null,
          participants: input.to.map((email) => ({ email })),
          last_message_at: sentAt,
          is_read: true,
        })
        .select('id')
        .single();
      if (threadError || !newThread) throw new EmailInboxError('email_provider_error', threadError?.message);
      threadId = newThread.id;
      createdThreadId = newThread.id;
    } else {
      await sb.from('email_threads').update({ last_message_at: sentAt, is_read: true }).eq('id', threadId);
    }

    const { data: messageRow, error: messageError } = await sb
      .from('email_messages')
      .insert({
        thread_id: threadId,
        workspace_id: workspaceId,
        external_message_id: messageId,
        in_reply_to: inReplyTo,
        message_references: references,
        direction: 'outbound',
        from_address: fromEmail,
        to_addresses: input.to.map((email) => ({ email })),
        cc_addresses: (input.cc ?? []).map((email) => ({ email })),
        bcc_addresses: (input.bcc ?? []).map((email) => ({ email })),
        text_body: input.textBody,
        html_body: input.htmlBody ?? null,
        snippet: cutText(input.textBody, 200),
        is_read: true,
        sent_by: userId,
        sent_at: sentAt,
        delivery_status: 'queued',
        ...(requestKey ? { client_request_id: requestKey } : {}),
      })
      .select('id')
      .single();
    if (messageError?.code === '23505' && requestKey) {
      // The same request, in flight twice at once: the other one queued it.
      const earlier = await messageForRequest(sb, workspaceId, requestKey);
      if (earlier) {
        await undo();
        return { messageId: earlier.id };
      }
    }
    if (messageError || !messageRow) throw new EmailInboxError('email_provider_error', messageError?.message);
    messageRowId = messageRow.id;

    // Each file goes by its row id: the Worker asks Core for its bytes
    // (/internal/channels/mail/outbound-attachment). `url` is for a Worker
    // that predates that route, during a rollout.
    const attachmentRefs: Array<{ attachment_id: string; filename: string; content_type: string; url: string | null }> = [];
    for (const att of input.attachments ?? []) {
      const { data: attRow, error: attError } = await sb.from('email_attachments').insert({
        message_id: messageRow.id,
        workspace_id: workspaceId,
        filename: att.filename,
        content_type: att.contentType,
        size_bytes: att.sizeBytes,
        storage_key: att.storageKey,
      }).select('id').single();
      if (attError || !attRow) throw new EmailInboxError('email_provider_error', attError?.message);
      attachmentRefs.push({
        attachment_id: (attRow as { id: string }).id,
        filename: att.filename,
        content_type: att.contentType,
        url: await getFileUrl(config, workspaceId, att.storageKey).catch(() => null),
      });
    }

    const commonOutboundPayload = {
      email_message_id: messageRow.id,
      message_id: messageId,
      from_email: fromEmail,
      from_name: fromName,
      to: input.to,
      cc: input.cc ?? [],
      bcc: input.bcc ?? [],
      subject,
      text_body: input.textBody,
      html_body: input.htmlBody ?? null,
      in_reply_to: inReplyTo,
      references,
      attachments: attachmentRefs,
    };

    await enqueueChannelJob(sb, isGmail
      ? {
          provider: 'gmail',
          jobType: 'gmail_outbound_message',
          workspaceId,
          integrationId: integration.id,
          payload: {
            ...commonOutboundPayload,
            local_thread_id: threadId,
            gmail_thread_id: externalThreadId,
          },
        }
      : {
          provider: 'yahoo',
          jobType: 'yahoo_outbound_message',
          workspaceId,
          integrationId: integration.id,
          payload: commonOutboundPayload,
        });

    return { messageId: messageRow.id };
  } catch (err) {
    await undo().catch((undoErr) => console.error('[email-inbox] could not take back an unqueued reply:', undoErr));
    if (err instanceof EmailInboxError) throw err;
    throw new EmailInboxError('email_provider_error', (err as Error)?.message);
  }
}
