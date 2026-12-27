/**
 * "YOUR MESSAGE HAS A REPLY": the mail to a visitor who left the site before
 * the team answered (owner, 2026-12-24; migration 310).
 *
 * A reply that nobody comes back to read is lost, so when a person of the
 * team answers in a website widget conversation, the conversation is noted
 * (visitor_reply_notice_schedule) and looked at five minutes later. The
 * visitor is mailed only when all of this holds then:
 *
 *   - the workspace's switch is on (widget_settings.visitor_reply_email, on
 *     by default; Widget → Behavior), on every plan;
 *   - it is a widget conversation the visitor wrote in: a channel's customer
 *     gets the reply in the channel, and "your message" needs a message;
 *   - a person's reply (never the AI's) is newer than anything the visitor
 *     read (widget_conversation_reads) or wrote, and has itself waited the
 *     five minutes: in a chat that goes on, the look noted for an earlier
 *     reply, seen since, may come seconds after a new one, which is then
 *     looked at when its own five minutes are over. One nobody could be
 *     mailed about for a day is given up;
 *   - the visitor was not already mailed since they were last there; after a
 *     day a new reply may tell them again. A run of replies is one mail;
 *   - the contact has a real address (the one on it, else the one the visitor
 *     typed that another contact holds, claimedIdentity.ts), which has not
 *     pressed "stop" for this workspace, and the limits below have room;
 *   - the site is known: the workspace's registered website or its widget's
 *     allowed domains.
 *
 * A visitor's address is a claim, not verified: anybody may type somebody
 * else's. So the mail holds nothing a visitor typed (no name, no page
 * address) and nothing of the conversation: which site, that there is a
 * reply, the site's own address and the way out. The workspace's name is one
 * short line without a link in it. The page the visitor was on only picks
 * which of the workspace's own sites is named.
 *
 * A mail that waits for the provider is looked at once more when its turn
 * comes: one whose reply was read since, or whose reader pressed "stop", is
 * cancelled (noLongerWanted, email/deliveryChecks.ts).
 *
 * It is separate from VISITOR_EMAIL_FEATURES_ENABLED (shared/visitorEmail.ts),
 * which stays off: the transcript and the away thread's email step.
 */
import crypto from 'node:crypto';
import type { ServerConfig } from '../config.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { platformSigningSecret } from '../lib/platformSecret.js';
import { normalizeDomain } from '../utils/domain.js';
import { shownHost } from '../utils/shownHost.js';
import { parseEmailAddress } from '../../shared/emailProviders.js';
import { isPackLanguage, visitorLanguage } from '../../shared/visitorLanguages.js';
import { VISITOR_MAIL_WORDS } from '../../shared/visitorMailWords.js';
import { resolveEmailScope, type EmailRequest } from './email/index.js';
import { getPlatformAllowedLocales } from './platformRegion.js';
import { enqueueEmail } from './email/outbox.js';
import { registerDeliveryCheck } from './email/deliveryChecks.js';
import { peekEmailQuota, takeEmailQuota } from './email/sendQuota.js';
import { onProcessShutdown } from './jobs/processShutdown.js';
import { registeredWebsiteDomains } from './callCenter/callWidgetDomains.js';
import { getWorkspaceOriginRules } from './widget/public.js';
import { unverifiedKey } from './widget/claimedIdentity.js';
import { isWidgetConversation } from './widget/visitorConversations.js';
import { isVisitorVisibleMessageMeta } from '../routes/widgetAttachments.js';
import { escapeHtml, unsubscribeBaseUrl } from './notificationEmail/unsubscribe.js';
import { visitorMailFooter, visitorMailLanguage, visitorMailWords } from './visitorMailLanguage.js';

/** How long a reply may go unseen before the visitor is mailed. */
export const REPLY_NOTICE_DELAY_SECONDS = 5 * 60;
/** A visitor who has not come back is told again of a new reply only after this. */
export const REPLY_NOTICE_REPEAT_MS = 24 * 60 * 60_000;
/** Mails to one address in a day, over every workspace of the platform. */
export const REPLY_NOTICES_PER_ADDRESS_DAY = 5;
/** Mails of one workspace in a day. */
export const REPLY_NOTICES_PER_WORKSPACE_DAY = 300;

const DAY_SECONDS = 24 * 60 * 60;
const TICK_MS = 30_000;
const FIRST_RUN_MS = 60_000;
const BATCH = 50;
/** The newest replies looked through for one the visitor can see. */
const REPLY_ROWS = 20;
/** Of the workspace's name, so much goes into a mail to an address nobody verified. */
const NAME_MAX = 60;
/** A mail no provider took for this long is dropped: by then the visitor may have been back. */
const GIVE_UP_MS = 6 * 60 * 60 * 1000;
/** A reply that is older than this and still not mailed is news no more. */
const REPLY_AGE_MAX_MS = DAY_SECONDS * 1000;
/** How long a stopping backend waits for the conversation in hand. */
const STOP_WAIT_MS = 20_000;
/** One mail per reply: the queue's key is this and the reply's id. */
const DEDUPE_PREFIX = 'visitor_reply:';

export type VisitorMailLocale = 'fa' | 'en' | 'tr';

export function mailLocale(value: unknown): VisitorMailLocale {
  const base = String(value ?? '').toLowerCase().split(/[-_]/)[0];
  return base === 'fa' || base === 'tr' ? base : 'en';
}

// ─── The way out ──────────────────────────────────────────────────────────

export const VISITOR_UNSUBSCRIBE_PATH = '/api/visitor-email/unsubscribe';
const TOKEN_TTL_MS = 180 * DAY_SECONDS * 1000;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const HASH = /^[0-9a-f]{64}$/;

/** What the opt-out list and the per-address limit keep in place of the address. */
export function visitorAddressHash(address: string): string {
  return crypto.createHash('sha256').update(address.trim().toLowerCase()).digest('hex');
}

function signature(body: string): string | null {
  const root = platformSigningSecret(process.env);
  if (!root) return null;
  const key = crypto.createHash('sha256').update(`visitor-reply-email-unsubscribe:${root}`).digest();
  return crypto.createHmac('sha256', key).update(body).digest('base64url');
}

export interface VisitorOptOut {
  workspaceId: string;
  addressHash: string;
  /** The page's language: a registry id (shared/visitorLanguages.ts). */
  locale: string;
  /** The link of the rating's reminder (visitorRatingReminder.ts); without it, the reply mail's. The list is one. */
  about?: 'rating';
}

/** The link's token: the workspace, the address's hash (never the address) and the page's language. */
export function signVisitorOptOut(input: VisitorOptOut, now: number = Date.now()): string | null {
  const body = Buffer.from(JSON.stringify({
    v: 1, w: input.workspaceId, h: input.addressHash, l: input.locale, x: Math.floor((now + TOKEN_TTL_MS) / 1000),
    ...(input.about ? { a: input.about } : {}),
  })).toString('base64url');
  const sig = signature(body);
  return sig ? `${body}.${sig}` : null;
}

/** What a token says, or null when it is not ours or has expired. */
export function readVisitorOptOut(token: unknown, now: number = Date.now()): VisitorOptOut | null {
  if (typeof token !== 'string' || token.length > 512) return null;
  const [body, sig, extra] = token.split('.');
  if (!body || !sig || extra !== undefined) return null;
  const expected = Buffer.from(signature(body) ?? '');
  const given = Buffer.from(sig);
  if (!expected.length || expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null;
  try {
    const c = JSON.parse(Buffer.from(body, 'base64url').toString('utf8')) as Record<string, unknown>;
    if (c.v !== 1 || typeof c.w !== 'string' || !UUID.test(c.w) || typeof c.h !== 'string' || !HASH.test(c.h)) return null;
    if (typeof c.x !== 'number' || c.x * 1000 <= now) return null;
    return {
      workspaceId: c.w, addressHash: c.h, locale: visitorMailWords(c.l) ? visitorLanguage(c.l)!.id : mailLocale(c.l),
      ...(c.a === 'rating' ? { about: 'rating' as const } : {}),
    };
  } catch {
    return null;
  }
}

/** Remembers that this address wants no more reply emails from this workspace. */
export async function recordVisitorOptOut(config: ServerConfig, input: VisitorOptOut): Promise<boolean> {
  const { error } = await getServiceClient(config)
    .from('visitor_email_optouts')
    .upsert({ workspace_id: input.workspaceId, address_hash: input.addressHash }, { onConflict: 'workspace_id,address_hash' });
  // A workspace that no longer exists mails nobody: the outcome asked for.
  if (!error || String(error.code) === '23503') return true;
  console.error('[visitor-reply-email] opt-out not saved:', error.message);
  return false;
}

// ─── A reply was written ──────────────────────────────────────────────────

/** "Does not exist" (before migration 310): a function, a table, a column. */
export function isMissing(error: { code?: unknown } | null | undefined): boolean {
  return ['42883', 'PGRST202', '42P01', 'PGRST205', '42703', 'PGRST204'].includes(String(error?.code ?? ''));
}

/**
 * Notes a person's reply in a widget conversation, to be looked at in five
 * minutes. Fire-and-forget: never throws, and does nothing for another
 * channel or before migration 310. False when it could not be written.
 */
export async function noteReplyForVisitor(
  config: ServerConfig,
  input: { workspaceId: string; conversationId: string; channel?: string | null; delaySeconds?: number },
): Promise<boolean> {
  if (!isWidgetConversation({ channel: input.channel ?? null })) return true;
  try {
    const { error } = await getServiceClient(config).rpc('visitor_reply_notice_schedule', {
      p_workspace_id: input.workspaceId,
      p_conversation_id: input.conversationId,
      p_delay_seconds: input.delaySeconds ?? REPLY_NOTICE_DELAY_SECONDS,
    });
    if (!error || isMissing(error)) return true;
    console.warn('[visitor-reply-email] reply not noted:', error.message);
  } catch (err) {
    console.warn('[visitor-reply-email] reply not noted:', err instanceof Error ? err.message : String(err));
  }
  return false;
}

// ─── Five minutes later ───────────────────────────────────────────────────

export type ReplyNoticeOutcome =
  | 'queued' | 'off' | 'not_widget' | 'no_visitor_message' | 'seen' | 'given_up' | 'too_soon' | 'already_told'
  | 'no_email' | 'opted_out' | 'no_site' | 'no_way_out' | 'capped' | 'not_queued';

const timeOf = (value: unknown): number => {
  const t = value ? new Date(value as string | Date).getTime() : NaN;
  return Number.isFinite(t) ? t : 0;
};

/** A read's rows, or its error thrown: an outage is never read as "not seen". */
export function rowsOf<T>(res: { data: unknown; error: { message: string } | null }): T[] {
  if (res.error) throw new Error(res.error.message);
  return (Array.isArray(res.data) ? res.data : res.data ? [res.data] : []) as T[];
}

/** Names kept for documentation and tests (RFC 2606): nobody reads mail there. */
const RESERVED_DOMAIN = /(^|\.)(example\.(com|net|org)|example|test|invalid|localhost)$/i;

export function mailable(value: unknown): string | null {
  const address = parseEmailAddress(value);
  return address && !RESERVED_DOMAIN.test(address.slice(address.lastIndexOf('@') + 1)) ? address : null;
}

/** Characters nobody sees, some of which turn the rest of the line round. */
const UNSEEN = /\p{Default_Ignorable_Code_Point}/gu;
/** Of those, what Persian spelling (U+200C) and emoji need stays. */
const UNSEEN_TO_DROP = /(?!\u200c|\u200d|\ufe0e|\ufe0f)\p{Default_Ignorable_Code_Point}/gu;
/**
 * What a mail program makes a link of: an address with its scheme or www, a
 * name with an English ending ("t.me", "سایت.com"), one in any script with a
 * path after it, four numbers. "ام.دی.اف" and "Ltd.Şti." are none.
 */
const LINK = new RegExp([
  String.raw`:\/\/`,
  String.raw`www\.`,
  String.raw`[\p{L}\p{M}\p{N}_-]\.(?:[a-z]{2,}|xn--[a-z0-9-]+)(?![\p{Script=Latin}\p{N}])`,
  String.raw`[\p{L}\p{M}\p{N}_-]\.\p{L}[\p{L}\p{M}]+\/`,
  String.raw`\d{1,3}(?:\.\d{1,3}){3}`,
].join('|'), 'iu');

/**
 * The name a workspace gave itself, as the mail may carry it: one line, cut
 * short. Null for none, or for one a mail program would turn into a link.
 */
export function nameForMail(value: unknown): string | null {
  const name = String(value ?? '').replace(UNSEEN_TO_DROP, '').replace(/[\s\p{Cc}]+/gu, ' ').trim();
  // Read as such a program does: without the unseen, full-width forms as the plain ones.
  const read = name.replace(UNSEEN, '').normalize('NFKC');
  if (!read.trim() || LINK.test(read)) return null;
  const letters = [...name];
  return letters.length > NAME_MAX ? `${letters.slice(0, NAME_MAX - 1).join('').trimEnd()}…` : name;
}

/**
 * Which of the workspace's own sites the visitor wrote from, and its
 * address. The page is what a browser reported, so only its host is used,
 * and only when it is one of the workspace's domains or under one; else the
 * workspace's first domain. Null: the workspace has named no site.
 */
export function visitorSite(page: unknown, domains: readonly string[]): { site: string; url: string } | null {
  const own = [...new Set(domains.map((d) => normalizeDomain(String(d || '').replace(/^\*\./, ''))))]
    .filter((d) => /^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(d));
  if (!own.length) return null;
  try {
    const url = new URL(String(page ?? ''));
    const host = normalizeDomain(url.hostname);
    if (/^https?:$/.test(url.protocol) && own.some((d) => host === d || host.endsWith(`.${d}`))) {
      return { site: shownHost(host), url: `${url.origin}/` };
    }
  } catch { /* no page, or not an address */ }
  return { site: shownHost(own[0]), url: `https://${own[0]}/` };
}

export async function workspaceDomains(config: ServerConfig, workspaceId: string): Promise<string[]> {
  const [registered, rules] = await Promise.all([
    registeredWebsiteDomains(config, workspaceId),
    getWorkspaceOriginRules(config, workspaceId),
  ]);
  return [...registered, ...(rules.domains as string[])];
}

function replyRequest(input: {
  workspaceId: string; to: string; workspace: string; site: string; url: string; locale: VisitorMailLocale; visitorLanguage: string | null; stopUrl: string;
}): EmailRequest {
  const language = input.visitorLanguage ?? input.locale;
  // Sent as it is only when the template (migrations 310 and 449e) is missing.
  const subject = (visitorMailWords(language) ?? VISITOR_MAIL_WORDS.en).subject.split('{site}').join(input.site);
  return {
    workspaceId: input.workspaceId,
    to: input.to,
    subject,
    html: `<p>${escapeHtml(subject)}</p><p><a href="${escapeHtml(input.url)}">${escapeHtml(input.url)}</a></p>`,
    text: `${subject}\n\n${input.url}`,
    templateSlug: 'visitor_reply_notice',
    templateData: { workspace: input.workspace, site: input.site, action_url: input.url },
    locale: input.locale,
    // Left out, not null: without one the queued request is as it always was.
    ...(input.visitorLanguage ? { visitorLanguage: input.visitorLanguage } : {}),
    category: 'notification',
    listUnsubscribe: { url: input.stopUrl },
    footer: visitorMailFooter(language, input.site, input.stopUrl),
  };
}

interface NoticeRow { conversation_id: string; workspace_id: string; last_sent_at: unknown }

/** Is there a person's reply the visitor has not seen for five minutes, and may they be told? */
async function unseenReply(sb: ServiceClient, row: NoticeRow, now: number): Promise<{ id: string; waitMs: number; spoken: unknown } | ReplyNoticeOutcome> {
  const messages = (senderType: string, limit: number) => sb
    .from('conversation_messages')
    .select('id, created_at, metadata')
    .eq('conversation_id', row.conversation_id)
    .eq('sender_type', senderType)
    .order('created_at', { ascending: false })
    .limit(limit);
  const [wrote, replied, read] = await Promise.all([
    messages('contact', 1),
    messages('agent', REPLY_ROWS),
    sb.from('widget_conversation_reads').select('last_read_at, updated_at').eq('conversation_id', row.conversation_id)
      .order('last_read_at', { ascending: false }).limit(1),
  ]);
  const visitorMessage = rowsOf<{ created_at: unknown; metadata: { ui_language?: unknown } | null }>(wrote)[0];
  if (!visitorMessage) return 'no_visitor_message';
  const marker = rowsOf<{ last_read_at: unknown; updated_at: unknown }>(read)[0];
  // Up to where they have seen the thread, and when they were last in it
  // (the marker names the newest line shown; its `updated_at` is when).
  const seenUpTo = Math.max(timeOf(visitorMessage.created_at), timeOf(marker?.last_read_at));
  const lastThere = Math.max(seenUpTo, timeOf(marker?.updated_at));
  // Newest first.
  const unseen = rowsOf<{ id: string; created_at: unknown; metadata: unknown }>(replied)
    .filter((m) => isVisitorVisibleMessageMeta(m.metadata) && timeOf(m.created_at) > seenUpTo);
  if (!unseen.length) return 'seen';
  if (now - timeOf(unseen[0].created_at) > REPLY_AGE_MAX_MS) return 'given_up';
  const told = timeOf(row.last_sent_at);
  if (told > lastThere && now - told < REPLY_NOTICE_REPEAT_MS) return 'already_told';
  const waited = now - timeOf(unseen[unseen.length - 1].created_at);
  return { id: unseen[0].id, waitMs: Math.max(0, REPLY_NOTICE_DELAY_SECONDS * 1000 - waited), spoken: visitorMessage.metadata?.ui_language };
}

/** One conversation whose five minutes are over. Throws only for a failed read, or when what it decides cannot be written just now. */
async function processNotice(config: ServerConfig, row: NoticeRow, now: number): Promise<ReplyNoticeOutcome> {
  const sb = getServiceClient(config);
  const { workspace_id: workspaceId, conversation_id: conversationId } = row;

  const settings = rowsOf<{ visitor_reply_email?: boolean | null; brand_name?: string | null; widget_language?: string | null; locale?: string | null }>(
    await sb.from('widget_settings').select('visitor_reply_email, brand_name, widget_language, locale').eq('workspace_id', workspaceId).limit(1))[0];
  if (settings?.visitor_reply_email === false) return 'off';

  const conv = rowsOf<{ contact_id: string | null; visitor_session_id: string | null; metadata: unknown }>(
    await sb.from('conversations').select('contact_id, visitor_session_id, metadata').eq('id', conversationId).eq('workspace_id', workspaceId).limit(1))[0];
  if (!conv || !isWidgetConversation(conv.metadata)) return 'not_widget';

  const unseen = await unseenReply(sb, row, now);
  if (typeof unseen === 'string') return unseen;
  if (unseen.waitMs > 0) {
    if (!await noteReplyForVisitor(config, { workspaceId, conversationId, delaySeconds: Math.ceil(unseen.waitMs / 1000) })) throw new Error('its time could not be noted');
    return 'too_soon';
  }

  const contact = conv.contact_id
    ? rowsOf<{ email: string | null; metadata: Record<string, unknown> | null }>(
      await sb.from('contacts').select('email, metadata').eq('workspace_id', workspaceId).eq('id', conv.contact_id).limit(1))[0]
    : null;
  const to = mailable(contact?.email || contact?.metadata?.[unverifiedKey('email')]);
  if (!to) return 'no_email';
  const addressHash = visitorAddressHash(to);
  const stopped = rowsOf(await sb.from('visitor_email_optouts').select('address_hash')
    .eq('workspace_id', workspaceId).eq('address_hash', addressHash).limit(1));
  if (stopped.length) return 'opted_out';

  const session = conv.visitor_session_id
    ? rowsOf<{ current_page: string | null; language?: string | null }>(
      await sb.from('visitor_sessions').select('current_page, language').eq('workspace_id', workspaceId).eq('id', conv.visitor_session_id).limit(1))[0]
    : null;
  const where = visitorSite(session?.current_page, await workspaceDomains(config, workspaceId));
  if (!where) return 'no_site';

  const workspace = rowsOf<{ name: string | null }>(
    await sb.from('workspaces').select('name').eq('id', workspaceId).limit(1))[0];
  // The widget's one language when it has one, else the visitor's browser's,
  // else the workspace's; then as far as the platform's mail offers it.
  const fixed = settings?.widget_language && settings.widget_language !== 'auto' ? settings.widget_language : null;
  let wanted = fixed || session?.language || settings?.locale || undefined;
  // While the Super Admin has set visitor languages up, what the widget spoke
  // when they last wrote comes first (`ui_language`, kept on their message).
  // The mail has the region's languages only: a widget language it has not
  // (that one, or the one the workspace fixed) is passed over.
  if (unseen.spoken || isPackLanguage(fixed)) {
    const region = await getPlatformAllowedLocales(config);
    wanted = [unseen.spoken, fixed, session?.language, settings?.locale]
      .map((value) => String(value || '').toLowerCase().split(/[-_]/)[0]).find((value) => region.includes(value));
  }
  const scope = await resolveEmailScope(config, wanted);
  if (!scope) throw new Error('the platform edition is not readable');
  const locale = mailLocale(scope.locales[0]);
  // Beyond the region's languages, where the Super Admin turned that on
  // (docs/visitor-widget/P2E.md §8). Decided once, with the footer: a retry keeps it.
  // Not the workspace's own: that is not what this visitor reads, and its
  // column's default (English) would take the place of the region's in Iran.
  const theirs = await visitorMailLanguage(config, {
    workspaceId, slug: 'visitor_reply_notice', candidates: [unseen.spoken, fixed, session?.language],
  });

  const base = await unsubscribeBaseUrl(config);
  const token = signVisitorOptOut({ workspaceId, addressHash, locale: theirs ?? locale }, now);
  if (!base || !token) return 'no_way_out';

  // Counted once the mail is queued: one that could not be is tried again.
  const limits = [
    { scope: 'visitor_reply_address', key: addressHash, max: REPLY_NOTICES_PER_ADDRESS_DAY, windowSeconds: DAY_SECONDS },
    { scope: 'visitor_reply_workspace', key: workspaceId, max: REPLY_NOTICES_PER_WORKSPACE_DAY, windowSeconds: DAY_SECONDS },
  ];
  for (const limit of limits) if (!(await peekEmailQuota(config, limit)).allowed) return 'capped';

  const queued = await enqueueEmail(config, replyRequest({
    workspaceId,
    to,
    workspace: nameForMail(settings?.brand_name) || nameForMail(workspace?.name) || where.site,
    ...where,
    locale,
    visitorLanguage: theirs,
    stopUrl: `${base}${VISITOR_UNSUBSCRIBE_PATH}/${token}`,
  }), { dedupeKey: `${DEDUPE_PREFIX}${unseen.id}`, expiresAt: new Date(Date.now() + GIVE_UP_MS) });
  if (!queued.queued) {
    if (queued.error === 'outbox_unavailable') throw new Error('the mail could not be queued');
    console.warn('[visitor-reply-email] mail not queued:', queued.error);
    return 'not_queued';
  }
  // Recorded first: looked at again after a failure here, the mail is already
  // in the queue (its dedupe key), and is counted once.
  const { error } = await sb.from('visitor_reply_notices').update({ last_sent_at: new Date(now).toISOString() }).eq('conversation_id', conversationId);
  if (error) throw new Error(`the mail was queued but not recorded: ${error.message}`);
  for (const limit of limits) await takeEmailQuota(config, limit);
  return 'queued';
}

/**
 * The queue's last look at a mail that waited for the provider: the reason
 * nobody wants it any longer, or null. Its reply (the dedupe key names it) is
 * gone, or was read or answered since; or its reader pressed "stop".
 */
async function noLongerWanted(config: ServerConfig, request: EmailRequest, queued: { dedupeKey: string | null }): Promise<string | null> {
  const replyId = queued.dedupeKey?.startsWith(DEDUPE_PREFIX) ? queued.dedupeKey.slice(DEDUPE_PREFIX.length) : '';
  if (!request.workspaceId || !UUID.test(replyId)) return null;
  const sb = getServiceClient(config);
  const stopped = rowsOf(await sb.from('visitor_email_optouts').select('address_hash')
    .eq('workspace_id', request.workspaceId).eq('address_hash', visitorAddressHash(request.to)).limit(1));
  if (stopped.length) return 'opted_out';
  const reply = rowsOf<{ conversation_id: string; created_at: unknown; metadata: unknown }>(
    await sb.from('conversation_messages').select('conversation_id, created_at, metadata').eq('id', replyId).limit(1))[0];
  if (!reply || !isVisitorVisibleMessageMeta(reply.metadata)) return 'gone';
  const [wrote, read] = await Promise.all([
    sb.from('conversation_messages').select('created_at').eq('conversation_id', reply.conversation_id).eq('sender_type', 'contact')
      .order('created_at', { ascending: false }).limit(1),
    sb.from('widget_conversation_reads').select('last_read_at').eq('conversation_id', reply.conversation_id)
      .order('last_read_at', { ascending: false }).limit(1),
  ]);
  // unseenReply's rule: seen up to what they read last, or wrote last.
  const seenUpTo = Math.max(
    timeOf(rowsOf<{ created_at: unknown }>(wrote)[0]?.created_at),
    timeOf(rowsOf<{ last_read_at: unknown }>(read)[0]?.last_read_at),
  );
  return timeOf(reply.created_at) <= seenUpTo ? 'seen' : null;
}
registerDeliveryCheck('visitor_reply_notice', noLongerWanted);

/** The next due conversation, held for five minutes (migration 436; before it, 310's claim). */
async function takeNotice(sb: ServiceClient): Promise<NoticeRow | null> {
  let { data, error } = await sb.rpc('visitor_reply_notice_take', { p_limit: 1, p_hold_seconds: REPLY_NOTICE_DELAY_SECONDS });
  if (isMissing(error)) ({ data, error } = await sb.rpc('visitor_reply_notice_claim', { p_limit: 1 }));
  if (error && !isMissing(error)) console.warn('[visitor-reply-email] due replies unreadable:', error.message);
  return ((Array.isArray(data) ? data[0] : data) as NoticeRow | null | undefined) ?? null;
}

/** Lets go of a conversation nothing more is to be done for. Not written: it is looked at once more, to the same end. */
async function settleNotice(sb: ServiceClient, conversationId: string): Promise<void> {
  const { error } = await sb.from('visitor_reply_notices').update({ claimed_until: null }).eq('conversation_id', conversationId);
  if (error && !isMissing(error)) console.warn('[visitor-reply-email] looked at, but still held:', error.message);
}

/**
 * One pass over the conversations that are due, each measured with the time
 * its turn comes (`clock`). Each is taken once across the backends, and only
 * then: what a backend that is being replaced has not begun is left to the
 * next one. One that could not be read or queued is noted again for five
 * minutes later; when that cannot be written either, or the backend is gone,
 * its hold runs out and it is due again. Never throws.
 */
export async function runVisitorReplyEmailOnce(config: ServerConfig, clock: number | (() => number) = Date.now): Promise<Record<string, number>> {
  const outcomes: Record<string, number> = {};
  try {
    for (let i = 0; i < BATCH && !stopping; i++) {
      const sb = getServiceClient(config);
      const row = await takeNotice(sb);
      if (!row) break;
      let outcome: string;
      try {
        outcome = await processNotice(config, row, typeof clock === 'number' ? clock : clock());
        await settleNotice(sb, row.conversation_id);
      } catch (err) {
        outcome = 'error';
        console.warn('[visitor-reply-email] left for later:', err instanceof Error ? err.message : String(err));
        await noteReplyForVisitor(config, { workspaceId: row.workspace_id, conversationId: row.conversation_id });
      }
      outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    }
    if (Object.keys(outcomes).length) console.info(`[visitor-reply-email] pass ${JSON.stringify(outcomes)}`);
  } catch (err) {
    console.warn('[visitor-reply-email] pass failed:', err instanceof Error ? err.message : String(err));
  }
  return outcomes;
}

let timer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<unknown> | null = null;
let stopping = false;

export function startVisitorReplyEmailTicker(config: ServerConfig): void {
  if (timer) return;
  stopping = false;
  const pass = () => {
    if (inFlight || stopping) return;
    inFlight = runVisitorReplyEmailOnce(config).finally(() => { inFlight = null; });
  };
  setTimeout(pass, FIRST_RUN_MS).unref?.();
  timer = setInterval(pass, TICK_MS);
  timer.unref?.();
  onProcessShutdown('visitor-reply-email', () => shutdownVisitorReplyEmailTicker());
}

/**
 * Stops the timer and waits (bounded) for the conversation in hand; a pass
 * takes no other. One still in hand then is due again when its hold runs out,
 * and its mail's dedupe key keeps it one mail.
 */
export async function shutdownVisitorReplyEmailTicker(timeoutMs: number = STOP_WAIT_MS): Promise<void> {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = null;
  if (!inFlight) return;
  let handle: NodeJS.Timeout | undefined;
  const bound = new Promise<'late'>((resolve) => {
    handle = setTimeout(() => resolve('late'), timeoutMs);
    handle.unref?.();
  });
  if (await Promise.race([inFlight, bound]) === 'late') console.warn('[visitor-reply-email] stopped with a conversation still in hand');
  clearTimeout(handle);
}
