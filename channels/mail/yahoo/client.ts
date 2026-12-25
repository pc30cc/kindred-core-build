/**
 * YAHOO MAIL ADAPTER — OAuth2 + IMAP (receive) + SMTP (send), both via
 * XOAUTH2. The ONLY place in the codebase that talks to Yahoo's OAuth
 * endpoints and Yahoo Mail's IMAP/SMTP servers.
 *
 * Unlike Gmail (a REST API Core/Worker both call directly), Yahoo exposes no
 * equivalent REST mail API for third-party apps — the only supported access
 * is IMAP/SMTP with an OAuth2 access token used as the XOAUTH2 credential
 * (RFC 7628 SASL mechanism). `imapflow` and `nodemailer` both implement
 * XOAUTH2 natively (pass `accessToken` instead of a password), so this
 * module is much thinner than Gmail's hand-rolled REST client — it wires
 * those two libraries in rather than reimplementing SASL/MIME.
 *
 * Used from BOTH Core (server/services/channels/yahoo/oauth.ts, for the
 * connect-time token exchange) and the Channels Worker
 * (worker/channels/index.ts, for the poll/send jobs) — `server`, `worker`
 * and `channels` are one TypeScript project (tsconfig.server.json), so this
 * is a normal import on both sides.
 *
 * FIELD-MAPPING NOTE: written against Yahoo's documented OAuth 2.0 token
 * endpoint (HTTP Basic client authentication, per Yahoo's own developer
 * docs — unlike Google's fully form-based token exchange), the OpenID
 * Connect userinfo endpoint, and imapflow/nodemailer's own documented APIs.
 * Could not be verified against a live account from this sandboxed
 * environment (no network access to Yahoo, and no way to complete an
 * interactive OAuth consent flow here). Re-verify on first live test.
 */

import { ImapFlow, type FetchMessageObject, type MessageAddressObject, type MessageEnvelopeObject } from 'imapflow';
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser';
import nodemailer from 'nodemailer';
import { YahooError } from '../../../server/services/channels/yahoo/types.js';
import { SMTP_TIMEOUTS } from '../../../server/services/email/providers/smtp.js';
import { cutText } from '../../../shared/cutText.js';

export const YAHOO_TIMEOUT_MS = 20_000;
export const YAHOO_AUTH_URL = 'https://api.login.yahoo.com/oauth2/request_auth';
export const YAHOO_TOKEN_URL = 'https://api.login.yahoo.com/oauth2/get_token';
export const YAHOO_USERINFO_URL = 'https://api.login.yahoo.com/openid/v1/userinfo';
export const YAHOO_IMAP_HOST = 'imap.mail.yahoo.com';
export const YAHOO_IMAP_PORT = 993;
export const YAHOO_SMTP_HOST = 'smtp.mail.yahoo.com';
export const YAHOO_SMTP_PORT = 465;

// `mail-r`/`mail-w` are Yahoo Mail's documented read/write scopes; `openid`
// + `email` are requested so the userinfo endpoint returns the connected
// address (without `email` it answers with no `email` claim).
export const YAHOO_OAUTH_SCOPES = 'openid email mail-r mail-w';

export interface YahooOAuthConfig {
  clientId: string;
  clientSecret: string;
  redirectUri: string;
}

export interface YahooTokenResponse {
  accessToken: string;
  refreshToken: string | null;
  expiresInSeconds: number;
}

export function buildYahooAuthUrl(config: YahooOAuthConfig, state: string): string {
  const params = new URLSearchParams({
    client_id: config.clientId,
    redirect_uri: config.redirectUri,
    response_type: 'code',
    scope: YAHOO_OAUTH_SCOPES,
    state,
  });
  return `${YAHOO_AUTH_URL}?${params.toString()}`;
}

/** The token endpoint's own words for a grant that is over (RFC 6749 §5.2, sent with a 400; and Yahoo's). */
const GRANT_REFUSED = /^(invalid_grant|invalid_refresh_token)$/i;

async function requestJson(
  url: string,
  init: RequestInit,
  fetchImpl: typeof fetch,
  timeoutMs: number,
): Promise<unknown> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchImpl(url, { ...init, signal: controller.signal });
    // A token endpoint refuses a grant with 400 (RFC 6749, section 5.2); Yahoo has been seen to use 401.
    if (res.status === 400 || res.status === 401 || res.status === 403) {
      let body: { error?: unknown; error_description?: unknown } | null = null;
      try { body = await res.json(); } catch { /* ignore */ }
      const reason = typeof body?.error === 'string' ? body.error : '';
      const description = typeof body?.error_description === 'string' ? body.error_description : '';
      const detail = `Yahoo ${res.status} @ ${url.replace(/\?.*$/, '')} — ${[reason, description].filter(Boolean).join(': ') || '(no error detail)'}`;
      console.error(`[yahoo] ${url.replace(/\?.*$/, '')} returned ${res.status}: ${reason || description}`);
      if (GRANT_REFUSED.test(reason)) throw new YahooError('yahoo_token_revoked', undefined, detail);
      throw new YahooError(res.status === 400 ? 'yahoo_provider_error' : 'yahoo_auth_failed', undefined, detail);
    }
    if (!res.ok) {
      let bodyText = '';
      try { bodyText = (await res.text()).slice(0, 300); } catch { /* ignore */ }
      const endpoint = url.replace(/\?.*$/, '');
      console.error(`[yahoo] ${endpoint} returned ${res.status}: ${bodyText || '(empty body)'}`);
      const reason = /"error"\s*:\s*"([^"]*)"/.exec(bodyText)?.[1] ?? '';
      throw new YahooError(
        GRANT_REFUSED.test(reason) ? 'yahoo_token_revoked' : 'yahoo_provider_error',
        undefined,
        `Yahoo ${res.status} @ ${endpoint} — ${bodyText || '(empty body)'}`,
      );
    }
    try {
      return await res.json();
    } catch {
      throw new YahooError('yahoo_provider_error', undefined, 'Yahoo returned a response that could not be parsed as JSON');
    }
  } catch (err) {
    if (err instanceof YahooError) throw err;
    if ((err as { name?: string })?.name === 'AbortError') throw new YahooError('yahoo_timeout');
    throw new YahooError('yahoo_network_error', undefined, `Could not reach ${url.replace(/\?.*$/, '')}: ${(err as Error)?.message || 'unknown network error'}`);
  } finally {
    clearTimeout(timer);
  }
}

export interface YahooAdapterOptions {
  fetchImpl?: typeof fetch;
  timeoutMs?: number;
}

export function createYahooAdapter(config: YahooOAuthConfig, options: YahooAdapterOptions = {}) {
  const fetchImpl = options.fetchImpl ?? fetch;
  const timeoutMs = options.timeoutMs ?? YAHOO_TIMEOUT_MS;
  // Yahoo's token endpoint authenticates the CLIENT via HTTP Basic auth
  // (base64 client_id:client_secret), not a client_secret form field the
  // way Google's does — a deliberate difference from gmail/client.ts.
  const basicAuth = Buffer.from(`${config.clientId}:${config.clientSecret}`).toString('base64');

  async function exchangeCodeForTokens(code: string): Promise<YahooTokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'authorization_code',
      redirect_uri: config.redirectUri,
      code,
    });
    const json = (await requestJson(YAHOO_TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: `Basic ${basicAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }, fetchImpl, timeoutMs).catch((err: unknown) => {
      // The grant here is the code of a sign-in that is under way: it is
      // spent or late, and nobody has withdrawn anything.
      if (err instanceof YahooError && err.code === 'yahoo_token_revoked') throw new YahooError('yahoo_invalid_state', undefined, err.detail);
      throw err;
    })) as Record<string, unknown>;
    const accessToken = typeof json.access_token === 'string' ? json.access_token : null;
    if (!accessToken) throw new YahooError('yahoo_auth_failed');
    return {
      accessToken,
      refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
      expiresInSeconds: typeof json.expires_in === 'number' ? json.expires_in : 3600,
    };
  }

  async function refreshAccessToken(refreshToken: string): Promise<YahooTokenResponse> {
    const body = new URLSearchParams({
      grant_type: 'refresh_token',
      redirect_uri: config.redirectUri,
      refresh_token: refreshToken,
    });
    const json = (await requestJson(YAHOO_TOKEN_URL, {
      method: 'POST',
      headers: { Authorization: `Basic ${basicAuth}`, 'Content-Type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }, fetchImpl, timeoutMs)) as Record<string, unknown>;
    const accessToken = typeof json.access_token === 'string' ? json.access_token : null;
    if (!accessToken) throw new YahooError('yahoo_auth_failed');
    return {
      accessToken,
      // Yahoo does not always re-issue a refresh token on refresh — keep the
      // caller's existing one when it doesn't.
      refreshToken: typeof json.refresh_token === 'string' ? json.refresh_token : null,
      expiresInSeconds: typeof json.expires_in === 'number' ? json.expires_in : 3600,
    };
  }

  async function fetchAccountEmail(accessToken: string): Promise<string | null> {
    try {
      const json = (await requestJson(YAHOO_USERINFO_URL, {
        headers: { Authorization: `Bearer ${accessToken}` },
      }, fetchImpl, timeoutMs)) as Record<string, unknown>;
      return typeof json.email === 'string' ? json.email : null;
    } catch {
      return null;
    }
  }

  return { exchangeCodeForTokens, refreshAccessToken, fetchAccountEmail };
}

export type YahooAdapter = ReturnType<typeof createYahooAdapter>;

// ── IMAP polling (inbound) ────────────────────────────────────────────────

export interface YahooAttachmentRef {
  filename: string;
  contentType: string;
  sizeBytes: number;
  contentId: string | null;
  content: Buffer;
}

export interface YahooParsedMessage {
  uid: number;
  messageIdHeader: string | null;
  inReplyTo: string | null;
  references: string[];
  subject: string | null;
  fromAddress: string | null;
  /** Where the mail asks to be answered; empty without a Reply-To. */
  replyToAddresses: string[];
  toAddresses: string[];
  ccAddresses: string[];
  bccAddresses: string[];
  textBody: string | null;
  htmlBody: string | null;
  snippet: string | null;
  /**
   * When the mail arrived: the server's own time for it (INTERNALDATE), as
   * the Gmail inbox does. The Date header is the sender's clock, right or
   * wrong, and is used only when the server gives no time.
   */
  date: string | null;
  attachments: YahooAttachmentRef[];
  /** The parser refused the mail (its header is past any sane size, say): only who sent it and when is known. */
  unreadable?: boolean;
}

/** Some mailers leave NULs in a text (UTF-16 declared as something else): they say nothing, and no database keeps them. */
const withoutNul = (value: string | undefined): string => (value ?? '').split('\u0000').join('');

/** A message id a mail names. `<>` is none: every mail that says it would be the same message of the same thread. */
const namedId = (value: string | undefined): string | null => {
  const id = withoutNul(value);
  return /[^<>\s]/.test(id) ? id : null;
};

function flattenAddresses(addr: AddressObject | AddressObject[] | undefined): string[] {
  if (!addr) return [];
  const objects = Array.isArray(addr) ? addr : [addr];
  const emails: string[] = [];
  for (const obj of objects) {
    for (const entry of obj.value || []) {
      const address = withoutNul(entry.address);
      if (address) emails.push(address);
    }
  }
  return emails;
}

function toIsoDate(value: Date | string | null | undefined): string | null {
  const ms = value ? new Date(value).getTime() : NaN;
  return Number.isFinite(ms) ? new Date(ms).toISOString() : null;
}

export function toYahooParsedMessage(uid: number, parsed: ParsedMail, receivedAt?: Date | string): YahooParsedMessage {
  const referencesRaw = parsed.references;
  const text = withoutNul(parsed.text) || null;
  const references = (Array.isArray(referencesRaw) ? referencesRaw : [referencesRaw]).map(namedId).filter((id): id is string => !!id);
  return {
    uid,
    messageIdHeader: namedId(parsed.messageId),
    inReplyTo: namedId(Array.isArray(parsed.inReplyTo) ? parsed.inReplyTo[0] : parsed.inReplyTo),
    references,
    subject: withoutNul(parsed.subject) || null,
    fromAddress: flattenAddresses(parsed.from)[0] || null,
    replyToAddresses: flattenAddresses(parsed.replyTo),
    toAddresses: flattenAddresses(parsed.to),
    ccAddresses: flattenAddresses(parsed.cc),
    bccAddresses: flattenAddresses(parsed.bcc),
    textBody: text,
    htmlBody: typeof parsed.html === 'string' ? withoutNul(parsed.html) : null,
    snippet: cutText(text ?? '', 200) || null,
    date: toIsoDate(receivedAt) ?? toIsoDate(parsed.date),
    attachments: (parsed.attachments || []).map((att) => ({
      filename: att.filename || 'attachment',
      contentType: att.contentType || 'application/octet-stream',
      sizeBytes: att.size ?? att.content?.byteLength ?? 0,
      contentId: withoutNul(att.cid || att.contentId) || null,
      content: att.content,
    })),
  };
}

/** What is known of a mail without its content: the server's envelope of it. */
function unreadableMessage(uid: number, envelope: MessageEnvelopeObject | undefined, receivedAt?: Date | string): YahooParsedMessage {
  const addresses = (list: MessageAddressObject[] | undefined) => (list ?? []).map((a) => withoutNul(a.address)).filter(Boolean);
  return {
    uid,
    messageIdHeader: namedId(envelope?.messageId),
    inReplyTo: namedId(envelope?.inReplyTo),
    references: [],
    subject: withoutNul(envelope?.subject) || null,
    fromAddress: addresses(envelope?.from)[0] || null,
    replyToAddresses: addresses(envelope?.replyTo),
    toAddresses: addresses(envelope?.to),
    ccAddresses: [],
    bccAddresses: [],
    textBody: null,
    htmlBody: null,
    snippet: null,
    date: toIsoDate(receivedAt),
    attachments: [],
    unreadable: true,
  };
}

function classifyImapError(err: unknown): YahooError {
  const message = (err as Error)?.message || 'unknown IMAP error';
  if (/auth/i.test(message)) return new YahooError('yahoo_auth_failed', undefined, message);
  if (/timeout|timed out/i.test(message)) return new YahooError('yahoo_timeout', undefined, message);
  return new YahooError('yahoo_imap_error', undefined, message);
}

/** The UIDs of a selected folder to read: newer than `sinceUid`, or with no checkpoint yet its newest `maxMessages`. */
async function newUids(client: ImapFlow, sinceUid: number | null | undefined, maxMessages: number): Promise<number[]> {
  // imapflow types search() as `number[] | false` (false when the mailbox
  // is not selected) — normalise to an array before iterating.
  if (sinceUid) {
    const found = await client.search({ uid: `${sinceUid + 1}:*` }, { uid: true });
    // `n:*` always includes the highest UID, even one at or below n.
    return (Array.isArray(found) ? found : []).filter((uid) => uid > sinceUid);
  }
  const exists = client.mailbox && typeof client.mailbox === 'object' ? (client.mailbox as { exists?: number }).exists ?? 0 : 0;
  const startSeq = Math.max(1, exists - maxMessages + 1);
  const found = exists > 0 ? await client.search({ seq: `${startSeq}:*` }, { uid: true }) : [];
  return Array.isArray(found) ? found : [];
}

/**
 * The folder Yahoo files spam in: the one marked `\Junk` (RFC 6154), else
 * the one named "Bulk" or "Bulk Mail", as Yahoo calls it. Null when the
 * account has neither.
 */
export function findYahooSpamFolder(folders: Array<{ path: string; name?: string; specialUse?: string | null }>): string | null {
  const junk = folders.find((f) => f.specialUse === '\\Junk');
  if (junk) return junk.path;
  const bulk = folders.find((f) => /^bulk( mail)?$/i.test(f.name || f.path));
  return bulk ? bulk.path : null;
}

/** The new messages of one folder, past a UID watermark. */
export interface YahooFolderPoll {
  messages: YahooParsedMessage[];
  /** The last UID read or passed over: the next poll goes on after it. */
  lastUid: number | null;
  /** Newer mail is still waiting in the folder. */
  more: boolean;
  /** The numbering `lastUid` belongs to (UIDVALIDITY); null when the folder was not opened. Goes with the checkpoint. */
  uidValidity: number | null;
}

/** Where a folder's last poll stopped, and the numbering it was read under (null when never recorded). */
export interface YahooFolderCheckpoint {
  sinceUid?: number | null;
  uidValidity?: number | null;
}

/**
 * Mail one folder's poll holds in memory at most, in bytes on the server. The
 * worker is one process for every workspace's channels, and a poll keeps what
 * it read until it is stored. A single mail above this is read alone.
 */
export const YAHOO_POLL_MAX_BYTES = 40 * 1024 * 1024;

/** Spam headers looked at in one poll, for the few that are replies. */
const SPAM_HEADS_PER_POLL = 250;

/**
 * ImapFlow answers a read on a connection that has closed with nothing, just
 * as it does for a mail that is gone. Only the second may be passed over.
 */
function assertConnected(client: ImapFlow): void {
  if (!client.mailbox) throw new Error('Connection not available');
}

/**
 * Reads the folder's new mail into `result`, oldest first, at most
 * `maxMessages` and `YAHOO_POLL_MAX_BYTES` a poll. `lastUid` moves with every
 * mail read, one that cannot be parsed included, so whatever a poll leaves
 * waiting is the next poll's, and a failure half-way keeps what came before it.
 *
 * A UID means something only within one UIDVALIDITY (RFC 3501): when the
 * folder's is no longer the checkpoint's, the server has numbered it anew and
 * it is read as if for the first time. Mail read before is known to Core by
 * its Message-ID.
 */
async function readNewMail(
  client: ImapFlow,
  result: YahooFolderPoll,
  knownValidity: number | null | undefined,
  maxMessages: number,
  repliesOnly: boolean,
): Promise<void> {
  const validity = client.mailbox ? Number(client.mailbox.uidValidity) : 0;
  if (validity > 0) {
    result.uidValidity = validity;
    if (knownValidity && knownValidity !== validity) result.lastUid = null;
  }
  const uids = (await newUids(client, result.lastUid, maxMessages)).sort((a, b) => a - b);
  const batch = uids.slice(0, repliesOnly ? SPAM_HEADS_PER_POLL : maxMessages);
  if (!batch.length) return;
  // Size, arrival time and envelope first: what is read next is decided
  // before any of it is downloaded, and spam that answers nothing never is.
  const heads = new Map<number, FetchMessageObject>();
  const query = { uid: true, size: true, internalDate: true, envelope: repliesOnly };
  for (const head of await client.fetchAll(batch.join(','), query, { uid: true })) heads.set(head.uid, head);
  assertConnected(client);

  result.more = true;
  let bytes = 0;
  for (const uid of batch) {
    const head = heads.get(uid);
    // No head: deleted since the search.
    if (head && (!repliesOnly || head.envelope?.inReplyTo)) {
      const size = head.size ?? 0;
      if (result.messages.length >= maxMessages) return;
      if (result.messages.length && bytes + size > YAHOO_POLL_MAX_BYTES) return;
      const message = await client.fetchOne(String(uid), { source: true, uid: true }, { uid: true });
      const source = message ? message.source : undefined;
      if (source) {
        // The parser reads bytes already here: what it refuses is this mail
        // (a header block past its limit), never the connection.
        const parsed = await simpleParser(source).catch(() => null);
        if (parsed) {
          result.messages.push(toYahooParsedMessage(uid, parsed, head.internalDate));
        } else {
          // It would be refused again by every poll: the folder goes on past it.
          const envelope = head.envelope ?? (await client.fetchOne(String(uid), { envelope: true, uid: true }, { uid: true }) || undefined)?.envelope;
          result.messages.push(unreadableMessage(uid, envelope, head.internalDate));
        }
        bytes += size || source.byteLength;
      } else {
        assertConnected(client);
      }
    }
    result.lastUid = uid;
  }
  result.more = uids.length > batch.length;
}

/** Also read by tests. */
export const YAHOO_IMAP_TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 } as const;

/**
 * Fetches messages newer than `sinceUid` (or, with no checkpoint yet, the
 * most recent `maxMessages`) from the INBOX, oldest first and at most
 * `maxMessages` a poll. Returns the last UID read so the caller can persist
 * it as the next poll's checkpoint, and `more` when newer mail is still
 * waiting (the caller then polls again soon). IMAP UIDs are assigned in
 * strictly increasing order within a folder and never reused while its
 * UIDVALIDITY stays the same (RFC 3501), so the last UID and the
 * `uidValidity` it was read under are the whole checkpoint: the caller keeps
 * the two together and passes both back.
 *
 * With `spam`, the spam folder is read too, past its own checkpoint: Yahoo
 * files some customer replies there, and they would never reach the Email
 * Inbox. Only replies (an In-Reply-To header) are returned from it, at most
 * `maxMessages` a poll; Core keeps only those that answer one of the
 * mailbox's threads. A spam folder that cannot be read costs the inbox
 * nothing: `spam` comes back null and the next poll tries again from the same
 * checkpoint.
 *
 * A connection lost half-way returns what was read before it, to be stored.
 */
export async function pollYahooInbox(
  emailAddress: string,
  accessToken: string,
  opts: YahooFolderCheckpoint & { maxMessages?: number; spam?: YahooFolderCheckpoint } = {},
): Promise<YahooFolderPoll & { spam: YahooFolderPoll | null }> {
  const client = new ImapFlow({
    host: YAHOO_IMAP_HOST,
    port: YAHOO_IMAP_PORT,
    secure: true,
    auth: { user: emailAddress, accessToken },
    logger: false,
    // ImapFlow's defaults (90 s to connect, 5 min of socket silence) let one
    // stalled Yahoo server hold the Channels Worker, which runs one job at a
    // time, past the job's 120 s lease and every workspace's queue with it.
    ...YAHOO_IMAP_TIMEOUTS,
  });

  // A connection that breaks rejects the read under way, and the client emits
  // `error` as well: with no listener that ends the process, and with it
  // every workspace's channels. The event says why, the rejection does not.
  let lost: Error | null = null;
  client.on('error', (err: Error) => { lost ??= err; });

  const maxMessages = opts.maxMessages ?? 25;
  const inbox: YahooFolderPoll = { messages: [], lastUid: opts.sinceUid ?? null, more: false, uidValidity: null };
  let spam: YahooFolderPoll | null = null;

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      await readNewMail(client, inbox, opts.uidValidity, maxMessages, false);
    } finally {
      lock.release();
    }
    if (opts.spam) {
      try {
        spam = await pollSpamFolder(client, opts.spam, maxMessages);
      } catch (err) {
        console.error('[yahoo] spam folder poll failed:', (err as Error)?.message || err);
      }
    }
    await client.logout();
  } catch (err) {
    try { await client.close(); } catch { /* best-effort */ }
    const reason = classifyImapError(lost ?? err);
    if (!inbox.messages.length && !spam?.messages.length) throw reason;
    console.error('[yahoo] inbox poll ended early:', reason.detail);
  }

  return { ...inbox, spam };
}

async function pollSpamFolder(client: ImapFlow, since: YahooFolderCheckpoint, maxMessages: number): Promise<YahooFolderPoll | null> {
  const path = findYahooSpamFolder(await client.list());
  if (!path) return null;
  const result: YahooFolderPoll = { messages: [], lastUid: since.sinceUid ?? null, more: false, uidValidity: null };
  const lock = await client.getMailboxLock(path);
  try {
    await readNewMail(client, result, since.uidValidity, maxMessages, true);
  } finally {
    lock.release();
  }
  return result;
}

// ── SMTP send (outbound) ────────────────────────────────────────────────

export interface YahooOutboundMessage {
  fromEmail: string;
  fromName?: string | null;
  to: string[];
  cc?: string[];
  bcc?: string[];
  subject: string;
  text: string;
  html?: string | null;
  inReplyTo?: string | null;
  references?: string[];
  attachments?: Array<{ filename: string; contentType: string; content: Buffer }>;
  /**
   * Forces this exact Message-ID header instead of letting nodemailer
   * generate one — Core pre-generates and stores the id as
   * `email_messages.external_message_id` at compose time (before the
   * Worker ever runs), so the sent message must carry the SAME id rather
   * than whatever nodemailer would auto-assign.
   */
  messageId?: string;
}

/**
 * A failed SMTP send, and whether the mail may have gone out anyway. Until
 * the whole message has been written to Yahoo, a failure means it was not
 * sent, and it can be tried again. Once it has, a dropped connection or a
 * timeout leaves the answer unknown: Yahoo may have taken it before the
 * reply was lost, and sending it again could deliver it twice.
 */
export class YahooSmtpSendError extends YahooError {
  constructor(readonly maybeDelivered: boolean, detail: string) {
    super('yahoo_smtp_error', undefined, detail);
    this.name = 'YahooSmtpSendError';
  }
}

/** Test seam: where the SMTP session goes. Production uses Yahoo's server. */
export interface YahooSmtpTarget {
  host: string;
  port: number;
  secure: boolean;
}

const YAHOO_SMTP_TARGET: YahooSmtpTarget = { host: YAHOO_SMTP_HOST, port: YAHOO_SMTP_PORT, secure: true };

export async function sendViaYahooSmtp(
  accessToken: string,
  msg: YahooOutboundMessage,
  target: YahooSmtpTarget = YAHOO_SMTP_TARGET,
): Promise<{ messageId: string }> {
  // nodemailer logs one `tnx: 'message'` line when the message's last byte
  // (the closing dot) has been written: from then on, only Yahoo's answer is
  // missing.
  let messageWritten = false;
  const watch = (entry: unknown) => {
    if ((entry as { tnx?: unknown } | null)?.tnx === 'message') messageWritten = true;
  };
  const transporter = nodemailer.createTransport({
    host: target.host,
    port: target.port,
    secure: target.secure,
    auth: { type: 'OAuth2', user: msg.fromEmail, accessToken },
    // The platform relay's limits (server/services/email/providers/smtp.ts):
    // without them a Yahoo server that stalls holds the job past its lease.
    ...SMTP_TIMEOUTS,
    logger: { info: watch, debug: () => {}, trace: () => {}, warn: () => {}, error: () => {}, fatal: () => {} },
    disableFileAccess: true,
    disableUrlAccess: true,
  });
  try {
    const info = await transporter.sendMail({
      from: msg.fromName ? { name: msg.fromName, address: msg.fromEmail } : msg.fromEmail,
      to: msg.to,
      cc: msg.cc,
      bcc: msg.bcc,
      subject: msg.subject,
      text: msg.text,
      html: msg.html || undefined,
      inReplyTo: msg.inReplyTo || undefined,
      references: msg.references,
      attachments: msg.attachments,
      messageId: msg.messageId || undefined,
    });
    return { messageId: msg.messageId || info.messageId || '' };
  } catch (err) {
    // A refusal Yahoo answered with (a 4xx or 5xx reply) is definite: it did
    // not take the message.
    const answered = typeof (err as { responseCode?: unknown })?.responseCode === 'number';
    throw new YahooSmtpSendError(messageWritten && !answered, (err as Error)?.message || 'unknown SMTP error');
  } finally {
    transporter.close();
  }
}
