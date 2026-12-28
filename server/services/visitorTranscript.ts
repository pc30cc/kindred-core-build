/**
 * THE TRANSCRIPT BY EMAIL (issue #340 g1; migrations 276 and 465).
 *
 * A visitor asks, from the rating card or the chat's menu, for their
 * conversation to be mailed to them. Rules (owner, 2026-10-17;
 * docs/visitor-widget/P6.md §9.1):
 *
 *   - Only to the address of the conversation's own contact, and never to one
 *     a visitor only typed: that is a claim, anybody may type somebody else's
 *     (claimedIdentity.ts). Never one that bounced, complained or pressed
 *     "stop". The request never names an address; it is shown back masked
 *     (a•••@example.com).
 *   - Only after the visitor said yes to that address: `confirm`, good for
 *     this conversation, contact and address and a few minutes. When any of
 *     them is another one now, nothing is sent and the visitor is asked again
 *     (409 recipient_changed). Everything is read once more before the send.
 *   - Only once a human operator answered in the conversation.
 *   - Only while visitor email is switched on (shared/visitorEmail.ts; off
 *     since 2026-10-21, owner), the plan and the workspace have the
 *     transcript (controlParts.ts), the template's own `transcriptEmail`
 *     option is not off, and the platform has an email provider.
 *   - At most 3 sent per conversation, one per 10 minutes, and 100 attempts
 *     per workspace per 24 hours: taken before the send, for every backend at
 *     once (visitor_transcript_claim), in the ledger
 *     `conversation_transcript_emails` (a failed one does not use up the
 *     conversation's 3; one a crash left `sending` does), plus the widget's
 *     per-visitor burst limit (security.ts, category `transcript`).
 *   - The platform's default provider (platform mail on the visitor's
 *     request, like the offline-message notice).
 *
 * The mail is the running edition's Super Admin template
 * `visitor_conversation_transcript` in the visitor's language
 * (resolveEmailScope clamps it: Iran, Persian only), filled with HTML-escaped
 * values. Visitor and operator text is never put through placeholder
 * expansion: email/index.ts interpolates in one pass and never looks at an
 * inserted value again, and the transcript keys come last.
 *
 * Lives here, not in server/services/widget or server/routes: the widget's
 * code never names an email template (src/test/widget/noTemplateSystem.test.ts).
 */

import crypto from 'node:crypto';
import { z } from 'zod';
import type { ServerConfig } from '../config.js';
import { getServiceClient, type ServiceClient } from '../supabase.js';
import { platformSigningSecret } from '../lib/platformSecret.js';
import { isEmailProviderConfigured, resolveEmailScope, sendEmail, type SendResult } from './email/index.js';
import { isEmailSuppressed } from './email/suppressions.js';
import { recordConversationEvent } from './conversationEvents.js';
import { humanOperatorAnswered } from './conversationRatings.js';
import { isRelationMissing } from './billing/entitlementParse.js';
import { isMissing, rowsOf, visitorAddressHash } from './visitorReplyEmail.js';
import { isClaimOnly } from './widget/claimedIdentity.js';
import { getWorkspaceWidgetSnapshot, workspaceChatTemplate } from './widget/configSnapshot.js';
import { controlPartNow } from './widget/controls/controlParts.js';
import { enrichMessagesWithSender } from './widget/senderIdentity.js';
import { enrichMessagesWithAttachments, isVisitorVisibleMessageMeta } from '../routes/widgetAttachments.js';
import { chatTemplateOptionKeys } from '../../shared/chatTemplateCatalog.js';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../shared/visitorEmail.js';
import { CONTROL_LIMITS } from '../../shared/widgetControls.js';
import type { Edition } from '../../shared/edition.js';
import { escapeTranscriptText, keptRowsFrom, transcriptRow } from './transcriptEmailRows.js';

export const TRANSCRIPT_TEMPLATE_SLUG = 'visitor_conversation_transcript';
/** Sent transcripts per conversation, ever. */
export const TRANSCRIPTS_PER_CONVERSATION = 3;
/** The pause between two sent transcripts of one conversation. */
export const TRANSCRIPT_COOLDOWN_MS = 10 * 60 * 1000;
/** Attempts (sent or failed) per workspace in 24 hours. */
export const TRANSCRIPTS_PER_WORKSPACE_DAY = 100;
/** The newest messages read for a transcript (the mail keeps fewer: transcriptEmailRows.ts). */
const MAX_MESSAGES = 200;
/** Characters of one message's text. */
const MAX_MESSAGE_CHARS = 4000;

const LEDGER = 'conversation_transcript_emails';
const emailSchema = z.string().trim().email().max(254);

/** 'ali.r@example.com' → 'a•••@example.com' (the domain stays readable). */
export function maskEmail(email: string): string {
  const at = email.lastIndexOf('@');
  if (at <= 0) return '•••';
  return `${[...email.slice(0, at)][0]}•••${email.slice(at)}`;
}

type TranscriptLocale = 'fa' | 'en' | 'tr';

/**
 * The transcript's own words: the visitor's name for themselves, the line
 * that says older messages were left out, and the fallback mail.
 */
const COPY: Record<TranscriptLocale, { you: string; earlier: string; subject: (ws: string) => string; intro: (ws: string, date: string) => string }> = {
  fa: {
    you: 'شما',
    earlier: 'پیام‌های قدیمی‌تر این گفتگو در این ایمیل نیامده است.',
    subject: (ws) => `متن گفتگوی شما با ${ws}`,
    intro: (ws, date) => `این متن گفتگوی شما با ${ws} است (${date})، همان‌طور که از پنجره‌ی گفتگو خواستید.`,
  },
  en: {
    you: 'You',
    earlier: 'Earlier messages of this conversation are not in this email.',
    subject: (ws) => `Your conversation with ${ws}`,
    intro: (ws, date) => `Here is your conversation with ${ws} (${date}), as you asked from the chat window.`,
  },
  tr: {
    you: 'Siz',
    earlier: 'Bu sohbetin önceki mesajları bu e-postada yok.',
    subject: (ws) => `${ws} ile sohbetiniz`,
    intro: (ws, date) => `Sohbet penceresinden istediğiniz üzere ${ws} ile sohbetiniz (${date}):`,
  },
};

function transcriptLocale(locale: string | undefined): TranscriptLocale {
  const base = String(locale || '').toLowerCase().split('-')[0];
  return base === 'fa' || base === 'tr' ? base : 'en';
}

/**
 * The zone the times are written in: the visitor's (as the widget reports
 * it) when it is a real one, else the edition's (Tehran for Iran, UTC
 * otherwise).
 */
export function transcriptTimeZone(tz: unknown, edition: Edition | null): string {
  if (typeof tz === 'string' && tz.length > 0 && tz.length <= 64) {
    try {
      new Intl.DateTimeFormat('en-US', { timeZone: tz });
      return tz;
    } catch { /* not a zone */ }
  }
  return (edition ?? 'iran') === 'iran' ? 'Asia/Tehran' : 'UTC';
}

/** Persian in the Iranian edition is Jalali; elsewhere Persian is Gregorian with Persian digits. */
function intlLocale(locale: TranscriptLocale, edition: Edition | null): string {
  if (locale === 'fa') return (edition ?? 'iran') === 'iran' ? 'fa-IR-u-ca-persian' : 'fa-IR-u-ca-gregory';
  return locale === 'tr' ? 'tr-TR' : 'en-US';
}

/** Why nobody is mailed. `no_email`: no address, one a visitor only typed, or one that may not be mailed. */
type NotNow = 'disabled' | 'no_provider' | 'no_email' | 'no_human_reply' | 'unavailable';

export interface TranscriptAvailability {
  available: boolean;
  /** The masked address, when available. */
  to: string | null;
  /** The visitor's "yes" to that address, when available. */
  confirm?: string;
  reason?: NotNow | 'limit_reached';
}

interface OwnedConversation {
  id: string;
  contact_id?: string | null;
}

/**
 * Whether the platform sends visitors such mail (shared/visitorEmail.ts) and
 * the workspace's effective template, where it has the option, has it on.
 */
async function transcriptOptionOn(config: ServerConfig, workspaceId: string): Promise<boolean> {
  if (!VISITOR_EMAIL_FEATURES_ENABLED) return false;
  const template = await workspaceChatTemplate(config, workspaceId);
  return !chatTemplateOptionKeys(template.id).includes('transcriptEmail') || template.options.transcriptEmail !== false;
}

interface Recipient {
  to: string;
  contactId: string;
  addressHash: string;
}

/**
 * Where the transcript of this conversation goes now, or why nowhere. Asked
 * for the offer, for the request and once more before the send. Throws for a
 * failed read. `humanAnswered`: what the caller already counted.
 */
async function recipientNow(
  config: ServerConfig,
  input: { workspaceId: string; conversation: OwnedConversation; humanAnswered?: boolean },
): Promise<Recipient | { reason: NotNow }> {
  const { workspaceId, conversation } = input;
  if (!(await transcriptOptionOn(config, workspaceId))) return { reason: 'disabled' };
  const part = await controlPartNow(config, workspaceId, 'transcript');
  if (part !== 'on') return { reason: part === 'off' ? 'disabled' : 'unavailable' };
  if (!(await isEmailProviderConfigured(config))) return { reason: 'no_provider' };

  const contactId = conversation.contact_id;
  if (!contactId) return { reason: 'no_email' };
  const sb = getServiceClient(config);
  const contact = rowsOf<{ email: unknown; metadata: Record<string, unknown> | null }>(
    await sb.from('contacts').select('email, metadata').eq('workspace_id', workspaceId).eq('id', contactId).limit(1))[0];
  const address = emailSchema.safeParse(contact?.email);
  if (!address.success || isClaimOnly(contact, 'email')) return { reason: 'no_email' };
  const to = address.data;
  const addressHash = visitorAddressHash(to);
  const stopped = rowsOf(await sb.from('visitor_email_optouts').select('address_hash')
    .eq('workspace_id', workspaceId).eq('address_hash', addressHash).limit(1));
  if (stopped.length || await isEmailSuppressed(config, to)) return { reason: 'no_email' };

  if (!(input.humanAnswered ?? await humanOperatorAnswered(sb, conversation.id))) return { reason: 'no_human_reply' };
  return { to, contactId, addressHash };
}

function confirmSignature(until: number, conversationId: string, who: Recipient): string | null {
  const root = platformSigningSecret(process.env);
  if (!root) return null;
  const key = crypto.createHash('sha256').update(`visitor-transcript-confirm:${root}`).digest();
  return crypto.createHmac('sha256', key).update(JSON.stringify([until, conversationId, who.contactId, who.addressHash])).digest('base64url');
}

/** The visitor's "yes, to this address", for this conversation and a few minutes. The address is not in it. */
function signConfirm(conversationId: string, who: Recipient, now: number): string | null {
  const until = Math.floor(now / 1000) + CONTROL_LIMITS.transcriptConfirmMinutes * 60;
  const signature = confirmSignature(until, conversationId, who);
  return signature ? `${until}.${signature}` : null;
}

function isConfirmed(confirm: unknown, conversationId: string, who: Recipient, now: number): boolean {
  if (typeof confirm !== 'string' || confirm.length > 128) return false;
  const [until, signature, extra] = confirm.split('.');
  if (!/^\d{1,12}$/.test(until) || !signature || extra !== undefined || Number(until) * 1000 <= now) return false;
  const expected = Buffer.from(confirmSignature(Number(until), conversationId, who) ?? '');
  const given = Buffer.from(signature);
  return expected.length > 0 && expected.length === given.length && crypto.timingSafeEqual(expected, given);
}

/** The conversation's transcripts that went or are on their way (up to the limit); null before migration 276. */
async function transcriptsSent(sb: ServiceClient, conversationId: string): Promise<number | null> {
  const { data, error } = await sb
    .from(LEDGER)
    .select('id')
    .eq('conversation_id', conversationId)
    .in('status', ['sent', 'sending'])
    .limit(TRANSCRIPTS_PER_CONVERSATION);
  if (error) {
    if (isRelationMissing(error, LEDGER)) return null;
    throw error;
  }
  return (data || []).length;
}

/**
 * Whether the visitor may ask for the transcript now, where it would go
 * (masked), and their "yes" to it. For GET …/csat (the card's link and the
 * menu item are drawn only when available). `humanAnswered` may be passed
 * when the caller already counted it.
 */
export async function transcriptAvailability(
  config: ServerConfig,
  input: { workspaceId: string; conversation: OwnedConversation; humanAnswered?: boolean },
  now: number = Date.now(),
): Promise<TranscriptAvailability> {
  const off = (reason: TranscriptAvailability['reason']): TranscriptAvailability => ({ available: false, to: null, reason });
  const who = await recipientNow(config, input);
  if ('reason' in who) return off(who.reason);
  const sent = await transcriptsSent(getServiceClient(config), input.conversation.id);
  if (sent !== null && sent >= TRANSCRIPTS_PER_CONVERSATION) return off('limit_reached');
  const confirm = signConfirm(input.conversation.id, who, now);
  if (sent === null || !confirm) return off('unavailable');
  return { available: true, to: maskEmail(who.to), confirm };
}

interface TranscriptMessage {
  sender_type: string;
  text: string;
  time: string;
  sender_name?: string | null;
  attachment?: { file_name?: string } | null;
}

/**
 * The conversation as the visitor saw it: the rows the template's
 * div.transcript takes (transcriptEmailRows.ts; the newest that fit the
 * mail's caps, after a line saying older ones were left out when some were),
 * the same as plain text for {transcript_text}, and the date it started.
 * Inbox-only and system rows are left out; an attachment shows its file
 * name, never a link. `count` is the messages the mail holds.
 */
export async function buildVisitorTranscript(
  config: ServerConfig,
  input: {
    workspaceId: string;
    conversationId: string;
    workspaceName: string;
    locale: TranscriptLocale;
    timeZone: string;
    edition: Edition | null;
  },
): Promise<{ html: string; text: string; date: string; count: number }> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('conversation_messages')
    .select('id, body, sender_type, sender_id, created_at, metadata')
    .eq('conversation_id', input.conversationId)
    .order('created_at', { ascending: false })
    .limit(MAX_MESSAGES);
  if (error) throw error;
  const base = ((data || []) as Array<Record<string, unknown>>)
    .slice()
    .reverse()
    .filter((m) => m.sender_type !== 'system' && isVisitorVisibleMessageMeta(m.metadata))
    .map((m) => ({
      id: m.id as string,
      role: m.sender_type === 'contact' ? 'visitor' : 'agent',
      sender_type: String(m.sender_type || ''),
      _sender_id: (m.sender_id as string | null) || null,
      text: String(m.body ?? ''),
      time: String(m.created_at),
      metadata: m.metadata,
    }));
  // Scoped to this conversation: a message naming another conversation's
  // file never describes it in the visitor's transcript.
  const withFiles = await enrichMessagesWithAttachments(config, input.workspaceId, base, { conversationId: input.conversationId });
  const messages = (await enrichMessagesWithSender(config, sb, withFiles, input.workspaceId)) as TranscriptMessage[];

  const fmt = intlLocale(input.locale, input.edition);
  const dayOf = new Intl.DateTimeFormat('en-CA', { timeZone: input.timeZone, year: 'numeric', month: '2-digit', day: '2-digit' });
  const days = new Set(messages.map((m) => dayOf.format(new Date(m.time))));
  // Times only for a conversation of one day; with the date when it spans more.
  const stamp = new Intl.DateTimeFormat(fmt, days.size > 1
    ? { dateStyle: 'short', timeStyle: 'short', timeZone: input.timeZone }
    : { timeStyle: 'short', timeZone: input.timeZone });
  const longDate = new Intl.DateTimeFormat(fmt, { dateStyle: 'long', timeZone: input.timeZone });
  const you = COPY[input.locale].you;

  const rows: string[] = [];
  const texts: string[] = [];
  for (const m of messages) {
    const who = m.sender_type === 'contact' ? you : (m.sender_name || input.workspaceName);
    const time = stamp.format(new Date(m.time));
    const body = [...m.text.trim()].slice(0, MAX_MESSAGE_CHARS).join('');
    const file = m.attachment?.file_name ? `📎 ${m.attachment.file_name}` : '';
    if (!body && !file) continue;
    const lines = [body, file].filter(Boolean).join('\n');
    rows.push(transcriptRow(m.sender_type === 'contact' ? 'visitor' : 'agent', `${who} · ${time}`, lines));
    texts.push(`${who} · ${time}\n${lines}`);
  }
  // The newest rows that fit the mail; a line says when older ones were left out.
  const from = keptRowsFrom(rows);
  const earlier = from > 0 ? COPY[input.locale].earlier : null;
  const first = messages.find((m) => m.text.trim() || m.attachment?.file_name);
  return {
    html: (earlier ? transcriptRow('agent', earlier) : '') + rows.slice(from).join(''),
    text: [...(earlier ? [earlier] : []), ...texts.slice(from)].join('\n\n'),
    date: longDate.format(first ? new Date(first.time) : new Date()),
    count: rows.length - from,
  };
}

type TranscriptRefusal = {
  ok: false;
  status: number;
  error: 'transcript_disabled' | 'no_email' | 'nothing_to_send' | 'limit_reached' | 'workspace_limit'
    | 'rate_limited' | 'send_failed' | 'email_unavailable';
  retryAfter?: number;
};

export type TranscriptSendResult =
  | { ok: true; to: string }
  | TranscriptRefusal
  /** Nothing was sent: the visitor is asked again, about `to`. */
  | { ok: false; status: 409; error: 'recipient_changed'; to: string; confirm: string };

const REFUSALS: Record<NotNow, TranscriptRefusal> = {
  disabled: { ok: false, status: 403, error: 'transcript_disabled' },
  no_provider: { ok: false, status: 503, error: 'email_unavailable' },
  unavailable: { ok: false, status: 503, error: 'email_unavailable' },
  no_email: { ok: false, status: 409, error: 'no_email' },
  no_human_reply: { ok: false, status: 409, error: 'nothing_to_send' },
};

function recipientChanged(conversationId: string, who: Recipient, now: number): TranscriptSendResult {
  const confirm = signConfirm(conversationId, who, now);
  return confirm ? { ok: false, status: 409, error: 'recipient_changed', to: maskEmail(who.to), confirm } : REFUSALS.unavailable;
}

/** The right to one mail (visitor_transcript_claim), or the limit that refuses it. */
async function claimTranscript(sb: ServiceClient, workspaceId: string, conversationId: string): Promise<{ id: string } | TranscriptRefusal> {
  const { data, error } = await sb.rpc('visitor_transcript_claim', {
    p_workspace_id: workspaceId,
    p_conversation_id: conversationId,
    p_per_conversation: TRANSCRIPTS_PER_CONVERSATION,
    p_cooldown_seconds: TRANSCRIPT_COOLDOWN_MS / 1000,
    p_per_workspace_day: TRANSCRIPTS_PER_WORKSPACE_DAY,
  });
  if (error) {
    if (isMissing(error)) return REFUSALS.unavailable;
    throw error;
  }
  const claim = (Array.isArray(data) ? data[0] : data) as { outcome: string; claim_id: string | null; retry_after: number | null } | null;
  if (claim?.outcome === 'claimed' && claim.claim_id) return { id: claim.claim_id };
  switch (claim?.outcome) {
    case 'rate_limited': return { ok: false, status: 429, error: 'rate_limited', retryAfter: Math.max(1, claim.retry_after ?? 1) };
    case 'limit_reached': return { ok: false, status: 429, error: 'limit_reached' };
    case 'workspace_limit': return { ok: false, status: 429, error: 'workspace_limit' };
    default: return REFUSALS.no_human_reply;
  }
}

/** What became of a claim. Not written, it stays `sending`, which counts as sent. */
async function settleClaim(sb: ServiceClient, claimId: string, status: 'sent' | 'failed'): Promise<void> {
  const { error } = await sb.from(LEDGER).update({ status }).eq('id', claimId);
  if (error) console.warn('[visitorTranscript] outcome not recorded:', error.message);
}

/**
 * POST …/transcript: checks every rule above, builds the transcript and mails
 * it to the contact's address. The caller has verified the visitor owns the
 * conversation.
 */
export async function emailVisitorTranscript(
  config: ServerConfig,
  input: {
    workspaceId: string;
    conversation: OwnedConversation;
    /** What GET …/csat (or the last 409) gave with the address the visitor said yes to. */
    confirm?: unknown;
    locale?: string;
    tz?: string;
  },
  now: number = Date.now(),
): Promise<TranscriptSendResult> {
  const { workspaceId } = input;
  const conversationId = input.conversation.id;
  const who = await recipientNow(config, { workspaceId, conversation: input.conversation });
  if ('reason' in who) return REFUSALS[who.reason];
  if (!isConfirmed(input.confirm, conversationId, who, now)) return recipientChanged(conversationId, who, now);

  const sb = getServiceClient(config);
  const claim = await claimTranscript(sb, workspaceId, conversationId);
  if ('error' in claim) return claim;
  let outcome: 'sent' | 'failed' = 'failed';
  try {
    const scope = await resolveEmailScope(config, input.locale);
    if (!scope) return REFUSALS.unavailable;
    const locale = transcriptLocale(scope.locales[0]);
    const snap = await getWorkspaceWidgetSnapshot(config, workspaceId);
    const brandName = typeof snap.settings?.brand_name === 'string' ? snap.settings.brand_name.trim() : '';
    const workspaceName = brandName || snap.workspace?.name || '';
    const transcript = await buildVisitorTranscript(config, {
      workspaceId,
      conversationId,
      workspaceName,
      locale,
      timeZone: transcriptTimeZone(input.tz, scope.edition),
      edition: scope.edition,
    });
    if (!transcript.count) return REFUSALS.no_human_reply;

    // Once more, from the conversation's row on: its contact, that contact's
    // address and every switch, as they are now.
    const conversation = rowsOf<OwnedConversation>(
      await sb.from('conversations').select('id, contact_id').eq('id', conversationId).eq('workspace_id', workspaceId).limit(1))[0];
    const again = await recipientNow(config, { workspaceId, conversation: conversation ?? { id: conversationId } });
    if ('reason' in again) return REFUSALS[again.reason];
    if (again.contactId !== who.contactId || again.addressHash !== who.addressHash) return recipientChanged(conversationId, again, now);

    const copy = COPY[locale];
    // A provider that throws (a network error) has failed like one that
    // says so: a 502, a 'failed' row the workspace's daily cap counts.
    const result = await sendEmail(config, {
      workspaceId,
      to: again.to,
      templateSlug: TRANSCRIPT_TEMPLATE_SLUG,
      locale,
      // Sent as it is only when the template is missing.
      subject: copy.subject(workspaceName),
      html: `<p>${escapeTranscriptText(copy.intro(workspaceName, transcript.date))}</p><div class="transcript">${transcript.html}</div>`,
      text: `${copy.intro(workspaceName, transcript.date)}\n\n${transcript.text}`,
      // As typed for the subject and the text part; the email core escapes
      // them for the HTML part, where the transcript goes as its own rows
      // (htmlData, already escaped line by line).
      templateData: {
        workspace: workspaceName,
        workspace_name: workspaceName,
        date: transcript.date,
        transcript: transcript.text,
        transcript_text: transcript.text,
      },
      htmlData: { transcript: transcript.html },
    }).catch((err: unknown): SendResult => ({
      success: false,
      provider: 'unknown',
      error: (err as { message?: string } | null)?.message || String(err),
    }));

    if (result.success) outcome = 'sent';
    const to = maskEmail(again.to);
    void recordConversationEvent(config, {
      workspaceId,
      conversationId,
      eventType: 'transcript_emailed',
      actorType: 'visitor',
      actorId: null,
      payload: { status: outcome, to, messages: transcript.count, source: 'widget' },
    });
    if (!result.success) {
      console.warn('[visitorTranscript] send failed:', result.provider, result.error);
      return { ok: false, status: 502, error: 'send_failed' };
    }
    return { ok: true, to };
  } finally {
    await settleClaim(sb, claim.id, outcome);
  }
}
