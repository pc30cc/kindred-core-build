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

import { ImapFlow } from 'imapflow';
import { simpleParser, type ParsedMail, type AddressObject } from 'mailparser';
import nodemailer from 'nodemailer';
import { YahooError } from '../../../server/services/channels/yahoo/types.js';
import { SMTP_TIMEOUTS } from '../../../server/services/email/providers/smtp.js';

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
      if (reason === 'invalid_grant') throw new YahooError('yahoo_token_revoked', undefined, detail);
      throw new YahooError(res.status === 400 ? 'yahoo_provider_error' : 'yahoo_auth_failed', undefined, detail);
    }
    if (!res.ok) {
      let bodyText = '';
      try { bodyText = (await res.text()).slice(0, 300); } catch { /* ignore */ }
      const endpoint = url.replace(/\?.*$/, '');
      console.error(`[yahoo] ${endpoint} returned ${res.status}: ${bodyText || '(empty body)'}`);
      throw new YahooError('yahoo_provider_error', undefined, `Yahoo ${res.status} @ ${endpoint} — ${bodyText || '(empty body)'}`);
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
  toAddresses: string[];
  ccAddresses: string[];
  bccAddresses: string[];
  textBody: string | null;
  htmlBody: string | null;
  snippet: string | null;
  date: string | null;
  attachments: YahooAttachmentRef[];
}

function flattenAddresses(addr: AddressObject | AddressObject[] | undefined): string[] {
  if (!addr) return [];
  const objects = Array.isArray(addr) ? addr : [addr];
  const emails: string[] = [];
  for (const obj of objects) {
    for (const entry of obj.value || []) {
      if (entry.address) emails.push(entry.address);
    }
  }
  return emails;
}

function toYahooParsedMessage(uid: number, parsed: ParsedMail): YahooParsedMessage {
  const referencesRaw = parsed.references;
  const references = Array.isArray(referencesRaw) ? referencesRaw : referencesRaw ? [referencesRaw] : [];
  return {
    uid,
    messageIdHeader: parsed.messageId || null,
    inReplyTo: Array.isArray(parsed.inReplyTo) ? parsed.inReplyTo[0] || null : parsed.inReplyTo || null,
    references,
    subject: parsed.subject || null,
    fromAddress: flattenAddresses(parsed.from)[0] || null,
    toAddresses: flattenAddresses(parsed.to),
    ccAddresses: flattenAddresses(parsed.cc),
    bccAddresses: flattenAddresses(parsed.bcc),
    textBody: parsed.text || null,
    htmlBody: typeof parsed.html === 'string' ? parsed.html : null,
    snippet: (parsed.text || '').slice(0, 200) || null,
    date: parsed.date ? parsed.date.toISOString() : null,
    attachments: (parsed.attachments || []).map((att) => ({
      filename: att.filename || 'attachment',
      contentType: att.contentType || 'application/octet-stream',
      sizeBytes: att.size ?? att.content?.byteLength ?? 0,
      contentId: att.cid || att.contentId || null,
      content: att.content,
    })),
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
  lastUid: number | null;
}

/**
 * Fetches messages newer than `sinceUid` (or, with no checkpoint yet, the
 * most recent `maxMessages`) from the INBOX. Returns the highest UID seen so
 * the caller can persist it as the next poll's checkpoint — IMAP UIDs are
 * assigned in strictly increasing order within a mailbox (RFC 3501), so a
 * simple watermark is sufficient (no UID ever reused while the mailbox's
 * UIDVALIDITY stays the same, which this adapter does not currently track —
 * a UIDVALIDITY change is rare, and the worst case is a handful of
 * messages re-synced, harmless given the idempotent upsert on
 * (thread_id, external_message_id)).
 *
 * With `spam`, the spam folder is read too, past its own watermark
 * (`spam.sinceUid`): Yahoo files some customer replies there, and they would
 * never reach the Email Inbox. Only replies (an In-Reply-To header) are
 * returned from it, at most `maxMessages` a poll; Core keeps only those that
 * answer one of the mailbox's threads. A spam folder that cannot be read
 * costs the inbox nothing: `spam` comes back null and the next poll tries
 * again from the same watermark.
 */
/** Also read by tests. */
export const YAHOO_IMAP_TIMEOUTS = { connectionTimeout: 15_000, greetingTimeout: 15_000, socketTimeout: 60_000 } as const;

export async function pollYahooInbox(
  emailAddress: string,
  accessToken: string,
  opts: { sinceUid?: number | null; maxMessages?: number; spam?: { sinceUid: number | null } } = {},
): Promise<{ messages: YahooParsedMessage[]; lastUid: number | null; spam: YahooFolderPoll | null }> {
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

  const maxMessages = opts.maxMessages ?? 25;
  const messages: YahooParsedMessage[] = [];
  let lastUid: number | null = opts.sinceUid ?? null;
  let spam: YahooFolderPoll | null = null;

  try {
    await client.connect();
    const lock = await client.getMailboxLock('INBOX');
    try {
      // Oldest first and no more than `maxMessages`: after a long break (the
      // mailbox was switched off, the worker was down) the backlog comes in
      // over several polls, each from where the last one stopped.
      const uids = (await newUids(client, opts.sinceUid, maxMessages)).sort((a, b) => a - b);
      for (const uid of uids.slice(0, maxMessages)) {
        if (lastUid === null || uid > lastUid) lastUid = uid;
        const message = await client.fetchOne(String(uid), { source: true, uid: true }, { uid: true });
        const source = message ? (message as { source?: Buffer }).source : undefined;
        if (!source) continue;
        const parsed = await parsedMail(uid, source);
        if (parsed) messages.push(parsed);
      }
    } finally {
      lock.release();
    }
    if (opts.spam) {
      try {
        spam = await pollSpamFolder(client, opts.spam.sinceUid, maxMessages);
      } catch (err) {
        console.error('[yahoo] spam folder poll failed:', (err as Error)?.message || err);
      }
    }
    await client.logout();
  } catch (err) {
    try { await client.close(); } catch { /* best-effort */ }
    throw classifyImapError(err);
  }

  return { messages, lastUid, spam };
}

/** Null for a mail the parser breaks on: thrown, it would hold back every mail behind it, at each poll. */
async function parsedMail(uid: number, source: Buffer): Promise<YahooParsedMessage | null> {
  try {
    return toYahooParsedMessage(uid, await simpleParser(source));
  } catch (err) {
    console.error(`[yahoo] mail ${uid} could not be read and is left out:`, (err as Error)?.message || err);
    return null;
  }
}

async function pollSpamFolder(client: ImapFlow, sinceUid: number | null, maxMessages: number): Promise<YahooFolderPoll | null> {
  const path = findYahooSpamFolder(await client.list());
  if (!path) return null;
  const result: YahooFolderPoll = { messages: [], lastUid: sinceUid };
  const lock = await client.getMailboxLock(path);
  try {
    // A flood of spam since the last poll: only the newest few are read, and
    // the watermark moves past the rest.
    const uids = (await newUids(client, sinceUid, maxMessages)).sort((a, b) => a - b);
    for (const uid of uids) if (result.lastUid === null || uid > result.lastUid) result.lastUid = uid;
    for (const uid of uids.slice(-maxMessages)) {
      // The envelope first: spam that answers nothing is never downloaded.
      const head = await client.fetchOne(String(uid), { envelope: true, uid: true }, { uid: true });
      const inReplyTo = head ? (head as { envelope?: { inReplyTo?: string } }).envelope?.inReplyTo : undefined;
      if (!inReplyTo) continue;
      const message = await client.fetchOne(String(uid), { source: true, uid: true }, { uid: true });
      const source = message ? (message as { source?: Buffer }).source : undefined;
      if (!source) continue;
      const parsed = await parsedMail(uid, source);
      if (parsed) result.messages.push(parsed);
    }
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
