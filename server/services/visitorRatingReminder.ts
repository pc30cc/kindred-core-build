/**
 * "HOW WAS YOUR CHAT?": one e-mail, a day after a chat the AI solved, that
 * asks the visitor to rate it (docs/visitor-widget/P6.md §9.2; migration 465).
 *
 * It stands behind the platform's own switch (shared/visitorEmail.ts), which
 * is off: until the Super Admin's platform sends visitors such mail, nothing
 * is noted, looked at or sent, whatever a plan or a workspace says.
 *
 * As the reply mail (visitorReplyEmail.ts), it holds nothing a visitor typed
 * and nothing of the conversation: which site, that there was a chat, the
 * site's own address and the way out. Unlike it, it never goes to an address a
 * visitor only typed (claimedIdentity.ts).
 *
 * A chat is noted when it ends (noteRatingReminder, for its closed line) and
 * decided a day later (decide): asked only while the workspace has the
 * reminder, the chat still ends with that line and nobody rated it, and the
 * visitor may be mailed. What came of it is the row's `outcome`; `queued`
 * means the mail is in the queue, not that it arrived. The queue looks once
 * more before it sends (noLongerWanted).
 */
import type { ServerConfig } from '../config.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../shared/visitorEmail.js';
import { CONTROL_LIMITS } from '../../shared/widgetControls.js';
import { RATING_MAIL_WORDS, type RatingMailLocale } from '../../shared/ratingMailWords.js';
import { csatEnabledFor, csatState } from './conversationRatings.js';
import { registerDeliveryCheck } from './email/deliveryChecks.js';
import { resolveEmailScope, type EmailRequest } from './email/index.js';
import { enqueueEmail } from './email/outbox.js';
import { peekEmailQuota, takeEmailQuota } from './email/sendQuota.js';
import { isEmailSuppressed } from './email/suppressions.js';
import { onProcessShutdown } from './jobs/processShutdown.js';
import { escapeHtml, unsubscribeBaseUrl } from './notificationEmail/unsubscribe.js';
import { acquireTickerLease, releaseTickerLease } from './observability/tickerLease.js';
import { getPlatformAllowedLocales } from './platformRegion.js';
import { visitorMailFooter } from './visitorMailLanguage.js';
import {
  VISITOR_UNSUBSCRIBE_PATH, isMissing, mailLocale, mailable, nameForMail, rowsOf, signVisitorOptOut, visitorAddressHash, visitorSite, workspaceDomains,
} from './visitorReplyEmail.js';
import { isClaimOnly } from './widget/claimedIdentity.js';
import { workspaceChatTemplate } from './widget/configSnapshot.js';
import { controlPartNow } from './widget/controls/controlParts.js';
import { isWidgetConversation } from './widget/visitorConversations.js';

/** Mails to one address in a day, over every workspace of the platform. */
export const RATING_REMINDERS_PER_ADDRESS_DAY = 1;
/** Mails of one workspace in a day. */
export const RATING_REMINDERS_PER_WORKSPACE_DAY = 200;

const HOUR_MS = 60 * 60_000;
const DAY_SECONDS = 24 * 60 * 60;
/** Decided within minutes of the day being over: nobody waits for it. */
const TICK_MS = 5 * 60_000;
const FIRST_RUN_MS = 90_000;
const BATCH = 50;
/** One backend decides at a time, so that two never count one address's day at once. */
const LEASE_NAME = 'visitor_rating_reminder';
/** A pass takes no other chat after this: it is over before its lease is (tickerLease.ts). */
const PASS_MS = 60_000;
/** How long a chat stays taken by the backend that decides it; a failed one is looked at again after it. */
const HOLD_SECONDS = 5 * 60;
/** How long a stopping backend waits for the chat in hand. */
const STOP_WAIT_MS = 20_000;
/** One mail per closed line, ever: the queue's key is this and the line's id. */
const DEDUPE_PREFIX = 'rating_reminder:';
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export interface RatingReminderMail {
  workspaceId: string;
  /** The conversation's closed line: one mail for it, ever (the queue's dedupe key). */
  closedLineId: string;
  to: string;
  /** The workspace's name, fit for a mail; its site's name and address (visitorSite). */
  workspace: string;
  site: string;
  url: string;
  locale: RatingMailLocale;
  stopUrl: string;
  /** Not sent after this: by then the question is old. */
  until: Date;
}

function reminderRequest(mail: RatingReminderMail): EmailRequest {
  // Sent as it is only when the template (migration 465) is missing.
  const subject = RATING_MAIL_WORDS[mail.locale].subject.split('{site}').join(mail.site);
  return {
    workspaceId: mail.workspaceId,
    to: mail.to,
    subject,
    html: `<p>${escapeHtml(subject)}</p><p><a href="${escapeHtml(mail.url)}">${escapeHtml(mail.url)}</a></p>`,
    text: `${subject}\n\n${mail.url}`,
    templateSlug: 'visitor_rating_reminder',
    templateData: { workspace: mail.workspace, site: mail.site, action_url: mail.url },
    locale: mail.locale,
    category: 'notification',
    listUnsubscribe: { url: mail.stopUrl },
    footer: visitorMailFooter(mail.locale, mail.site, mail.stopUrl),
  };
}

/**
 * Hands the one mail of a closed chat to the queue. 'off' while the platform
 * sends visitors no such mail: this is the last gate, whoever calls. Throws
 * when the queue itself cannot take it just now (the caller looks again);
 * 'not_queued' is final (the address or the request was refused).
 */
export async function queueRatingReminder(config: ServerConfig, mail: RatingReminderMail): Promise<'queued' | 'off' | 'not_queued'> {
  if (!VISITOR_EMAIL_FEATURES_ENABLED) return 'off';
  const queued = await enqueueEmail(config, reminderRequest(mail), { dedupeKey: `${DEDUPE_PREFIX}${mail.closedLineId}`, expiresAt: mail.until });
  if (queued.queued) return 'queued';
  if (queued.error === 'outbox_unavailable') throw new Error('the mail could not be queued');
  console.warn('[visitor-rating-reminder] mail not queued:', queued.error);
  return 'not_queued';
}

// ─── A chat ended ─────────────────────────────────────────────────────────

/** One closed chat: its closed line is what is rated, and what is asked about once. */
interface ClosedChat {
  workspaceId: string;
  conversationId: string;
  closedLineId: string;
}

/**
 * Notes a chat the AI solved, to be asked about a day after its closed line
 * (visitor_rating_reminder_schedule, which reads the outcome itself).
 * Fire-and-forget: never throws, and does nothing unless the platform, the
 * plan and the workspace all have the reminder on.
 */
export async function noteRatingReminder(config: ServerConfig, chat: ClosedChat): Promise<void> {
  try {
    if (await controlPartNow(config, chat.workspaceId, 'reminder') !== 'on') return;
    const { error } = await getServiceClient(config).rpc('visitor_rating_reminder_schedule', {
      p_workspace_id: chat.workspaceId,
      p_conversation_id: chat.conversationId,
      p_closed_message_id: chat.closedLineId,
      p_after_seconds: CONTROL_LIMITS.reminderAfterHours * 60 * 60,
    });
    if (error && !isMissing(error)) console.warn('[visitor-rating-reminder] chat not noted:', error.message);
  } catch (err) {
    console.warn('[visitor-rating-reminder] chat not noted:', err instanceof Error ? err.message : String(err));
  }
}

// ─── A day later ──────────────────────────────────────────────────────────

export type RatingReminderOutcome =
  | 'queued' | 'off' | 'rated' | 'reopened' | 'not_widget' | 'no_email' | 'unverified' | 'opted_out' | 'suppressed'
  | 'no_site' | 'no_way_out' | 'capped' | 'expired' | 'not_queued' | 'already_asked';

/** Who is asked, or why nobody is. Throws when it cannot be read just now. */
async function whomToAsk(config: ServerConfig, chat: ClosedChat): Promise<{ to: string; addressHash: string; sessionId: string | null } | RatingReminderOutcome> {
  const { workspaceId, conversationId } = chat;
  const part = await controlPartNow(config, workspaceId, 'reminder');
  if (part === 'unread') throw new Error('the workspace\'s plan is not readable');
  if (part === 'off') return 'off';

  const sb = getServiceClient(config);
  const conv = rowsOf<{ status: string; contact_id: string | null; visitor_session_id: string | null; metadata: unknown }>(
    await sb.from('conversations').select('status, contact_id, visitor_session_id, metadata').eq('id', conversationId).eq('workspace_id', workspaceId).limit(1))[0];
  if (!conv || !isWidgetConversation(conv.metadata)) return 'not_widget';
  if (conv.status !== 'closed') return 'reopened';
  const card = await csatState(config, { workspaceId, conversationId, csatEnabled: csatEnabledFor(await workspaceChatTemplate(config, workspaceId)) });
  if (card.closed_id !== chat.closedLineId) return 'reopened';
  if (card.rating) return 'rated';
  // The visitor would open the site and find no question.
  if (!card.rateable) return 'off';

  const contact = conv.contact_id
    ? rowsOf<{ email: string | null; metadata: Record<string, unknown> | null }>(
      await sb.from('contacts').select('email, metadata').eq('workspace_id', workspaceId).eq('id', conv.contact_id).limit(1))[0]
    : null;
  if (contact && isClaimOnly(contact, 'email')) return 'unverified';
  const to = mailable(contact?.email);
  if (!to) return 'no_email';
  const addressHash = visitorAddressHash(to);
  const stopped = rowsOf(await sb.from('visitor_email_optouts').select('address_hash')
    .eq('workspace_id', workspaceId).eq('address_hash', addressHash).limit(1));
  if (stopped.length) return 'opted_out';
  if (await isEmailSuppressed(config, to)) return 'suppressed';
  return { to, addressHash, sessionId: conv.visitor_session_id };
}

/** One chat whose day is over. Throws only for a failed read, or when the queue cannot take its mail just now. */
async function decide(config: ServerConfig, chat: ClosedChat, dueAt: Date, now: number): Promise<RatingReminderOutcome> {
  const until = new Date(dueAt.getTime() + (CONTROL_LIMITS.reminderUntilHours - CONTROL_LIMITS.reminderAfterHours) * HOUR_MS);
  if (now >= until.getTime()) return 'expired';
  const asked = await whomToAsk(config, chat);
  if (typeof asked === 'string') return asked;

  const { workspaceId, conversationId } = chat;
  const sb = getServiceClient(config);
  // The mail says no other one comes about this chat: also after it was reopened and ended again.
  const earlier = rowsOf(await sb.from('visitor_rating_reminders').select('closed_message_id')
    .eq('conversation_id', conversationId).eq('outcome', 'queued').neq('closed_message_id', chat.closedLineId).limit(1));
  if (earlier.length) return 'already_asked';

  const session = asked.sessionId
    ? rowsOf<{ current_page: string | null; language?: string | null }>(
      await sb.from('visitor_sessions').select('current_page, language').eq('workspace_id', workspaceId).eq('id', asked.sessionId).limit(1))[0]
    : null;
  const where = visitorSite(session?.current_page, await workspaceDomains(config, workspaceId));
  if (!where) return 'no_site';

  const [settingsRead, workspaceRead, wroteRead] = await Promise.all([
    sb.from('widget_settings').select('brand_name, widget_language, locale').eq('workspace_id', workspaceId).limit(1),
    sb.from('workspaces').select('name').eq('id', workspaceId).limit(1),
    sb.from('conversation_messages').select('metadata').eq('conversation_id', conversationId).eq('sender_type', 'contact')
      .order('created_at', { ascending: false }).limit(1),
  ]);
  const settings = rowsOf<{ brand_name?: string | null; widget_language?: string | null; locale?: string | null }>(settingsRead)[0];
  const workspace = rowsOf<{ name: string | null }>(workspaceRead)[0];
  const spoken = rowsOf<{ metadata: { ui_language?: unknown } | null }>(wroteRead)[0]?.metadata?.ui_language;
  // As the reply mail reads it: what the widget spoke when they last wrote,
  // its fixed language, their browser's, the workspace's; the first the region has.
  const region = await getPlatformAllowedLocales(config);
  const wanted = [spoken, settings?.widget_language, session?.language, settings?.locale]
    .map((value) => String(value || '').toLowerCase().split(/[-_]/)[0]).find((value) => region.includes(value));
  const scope = await resolveEmailScope(config, wanted);
  if (!scope) throw new Error('the platform edition is not readable');
  const locale = mailLocale(scope.locales[0]);

  const base = await unsubscribeBaseUrl(config);
  const token = signVisitorOptOut({ workspaceId, addressHash: asked.addressHash, locale, about: 'rating' }, now);
  if (!base || !token) return 'no_way_out';

  for (const limit of limitsOf(workspaceId, asked.addressHash)) if (!(await peekEmailQuota(config, limit)).allowed) return 'capped';
  const queued = await queueRatingReminder(config, {
    workspaceId,
    closedLineId: chat.closedLineId,
    to: asked.to,
    workspace: nameForMail(settings?.brand_name) || nameForMail(workspace?.name) || where.site,
    ...where,
    locale,
    stopUrl: `${base}${VISITOR_UNSUBSCRIBE_PATH}/${token}`,
    until,
  });
  if (queued !== 'queued') return queued;
  // Recorded first: looked at again after a failure here, the mail is already
  // in the queue (its dedupe key), and is counted once.
  await settle(sb, chat, 'queued');
  for (const limit of limitsOf(workspaceId, asked.addressHash)) await takeEmailQuota(config, limit);
  return 'queued';
}

const limitsOf = (workspaceId: string, addressHash: string) => [
  { scope: 'visitor_rating_address', key: addressHash, max: RATING_REMINDERS_PER_ADDRESS_DAY, windowSeconds: DAY_SECONDS },
  { scope: 'visitor_rating_workspace', key: workspaceId, max: RATING_REMINDERS_PER_WORKSPACE_DAY, windowSeconds: DAY_SECONDS },
];

/** What came of a chat, for good. Throws when it cannot be written: the chat is looked at again when its hold runs out. */
async function settle(sb: ServiceClient, chat: ClosedChat, outcome: RatingReminderOutcome): Promise<void> {
  const { error } = await sb.from('visitor_rating_reminders')
    .update({ outcome, settled_at: new Date().toISOString(), claimed_until: null })
    .eq('closed_message_id', chat.closedLineId)
    .is('outcome', null);
  if (error) throw new Error(`what came of it could not be written: ${error.message}`);
}

/**
 * The queue's last look at a reminder that waited for the provider
 * (email/deliveryChecks.ts): the reason nobody is to be asked any longer, or
 * null. The same rules as a day after the chat, and the same address.
 */
async function noLongerWanted(config: ServerConfig, request: EmailRequest, queued: { dedupeKey: string | null }): Promise<string | null> {
  if (!VISITOR_EMAIL_FEATURES_ENABLED) return 'off';
  const closedLineId = queued.dedupeKey?.startsWith(DEDUPE_PREFIX) ? queued.dedupeKey.slice(DEDUPE_PREFIX.length) : '';
  if (!request.workspaceId || !UUID.test(closedLineId)) return null;
  const noted = rowsOf<{ conversation_id: string }>(await getServiceClient(config).from('visitor_rating_reminders').select('conversation_id')
    .eq('closed_message_id', closedLineId).eq('workspace_id', request.workspaceId).limit(1))[0];
  if (!noted) return 'gone';
  const asked = await whomToAsk(config, { workspaceId: request.workspaceId, conversationId: noted.conversation_id, closedLineId });
  if (typeof asked === 'string') return asked;
  return asked.addressHash === visitorAddressHash(request.to) ? null : 'address_changed';
}
registerDeliveryCheck('visitor_rating_reminder', noLongerWanted);

// ─── The passes ───────────────────────────────────────────────────────────

/** The next chat whose day is over, taken for HOLD_SECONDS. */
async function takeReminder(sb: ServiceClient): Promise<{ chat: ClosedChat; dueAt: Date } | null> {
  const { data, error } = await sb.rpc('visitor_rating_reminder_take', { p_limit: 1, p_hold_seconds: HOLD_SECONDS });
  if (error && !isMissing(error)) console.warn('[visitor-rating-reminder] due chats unreadable:', error.message);
  const row = (Array.isArray(data) ? data[0] : data) as { closed_message_id: string; workspace_id: string; conversation_id: string; due_at: string | Date } | null | undefined;
  return row ? { chat: { workspaceId: row.workspace_id, conversationId: row.conversation_id, closedLineId: row.closed_message_id }, dueAt: new Date(row.due_at) } : null;
}

/**
 * One pass over the chats whose day is over, by one backend at a time. Each
 * is taken, decided and settled; one that could not be read, queued or
 * settled is left as it is, and is due again when its hold runs out. Nothing
 * is taken while the platform sends visitors no such mail. Never throws.
 */
export async function runVisitorRatingReminderOnce(config: ServerConfig, clock: number | (() => number) = Date.now): Promise<Record<string, number>> {
  const outcomes: Record<string, number> = {};
  if (!VISITOR_EMAIL_FEATURES_ENABLED) return outcomes;
  let leased = false;
  try {
    leased = await acquireTickerLease(config, LEASE_NAME);
    const over = Date.now() + PASS_MS;
    for (let i = 0; leased && i < BATCH && !stopping && Date.now() < over; i++) {
      const sb = getServiceClient(config);
      const due = await takeReminder(sb);
      if (!due) break;
      let outcome: string;
      try {
        const decided = await decide(config, due.chat, due.dueAt, typeof clock === 'number' ? clock : clock());
        if (decided !== 'queued') await settle(sb, due.chat, decided);
        outcome = decided;
      } catch (err) {
        outcome = 'error';
        console.warn('[visitor-rating-reminder] left for later:', err instanceof Error ? err.message : String(err));
      }
      outcomes[outcome] = (outcomes[outcome] || 0) + 1;
    }
    if (Object.keys(outcomes).length) console.info(`[visitor-rating-reminder] pass ${JSON.stringify(outcomes)}`);
  } catch (err) {
    console.warn('[visitor-rating-reminder] pass failed:', err instanceof Error ? err.message : String(err));
  } finally {
    if (leased) await releaseTickerLease(config, LEASE_NAME);
  }
  return outcomes;
}

let timer: ReturnType<typeof setInterval> | null = null;
let inFlight: Promise<unknown> | null = null;
let stopping = false;

/** Not started while the platform sends visitors no such mail. */
export function startVisitorRatingReminderTicker(config: ServerConfig): void {
  if (!VISITOR_EMAIL_FEATURES_ENABLED || timer) return;
  stopping = false;
  const pass = () => {
    if (inFlight || stopping) return;
    inFlight = runVisitorRatingReminderOnce(config).finally(() => { inFlight = null; });
  };
  setTimeout(pass, FIRST_RUN_MS).unref?.();
  timer = setInterval(pass, TICK_MS);
  timer.unref?.();
  onProcessShutdown('visitor-rating-reminder', () => shutdownVisitorRatingReminderTicker());
}

/** Stops the timer and waits (bounded) for the chat in hand; a pass takes no other. */
export async function shutdownVisitorRatingReminderTicker(timeoutMs: number = STOP_WAIT_MS): Promise<void> {
  stopping = true;
  if (timer) clearInterval(timer);
  timer = null;
  if (!inFlight) return;
  let handle: NodeJS.Timeout | undefined;
  const bound = new Promise<'late'>((resolve) => {
    handle = setTimeout(() => resolve('late'), timeoutMs);
    handle.unref?.();
  });
  if (await Promise.race([inFlight, bound]) === 'late') console.warn('[visitor-rating-reminder] stopped with a chat still in hand');
  clearTimeout(handle);
}
