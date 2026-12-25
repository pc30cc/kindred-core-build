/**
 * Why a mail written in the Email inbox did not go out, in the few kinds a
 * person can act on.
 *
 * `email_messages.delivery_error` keeps what the Channels Worker reported: the
 * mailbox's code and what was said (an older row has the sentence alone, one of
 * YAHOO_ERROR_MESSAGES or GMAIL_ERROR_MESSAGES), or the worker's own words. It is for support; the
 * panel words the kind and never shows the text. Text it does not know, or
 * none at all, is `other`.
 */
export type MailFailureReason = 'disconnected' | 'unknown' | 'file' | 'unanswered' | 'refused' | 'paused' | 'plan' | 'other';

const REASONS: ReadonlyArray<[RegExp, MailFailureReason]> = [
  // Handed over without an answer: it may have gone out.
  [/^send_outcome_unknown\b/, 'unknown'],
  [/^attachment_unreadable\b/, 'file'],
  // Switched off in Plugins, or not in the plan, while the mail waited.
  [/^plugin_paused$/, 'paused'],
  [/^plan_locked$/, 'plan'],
  // The mailboxes' own codes, which the worker puts before what was said.
  [/^(gmail|yahoo)_(token_revoked|auth_failed|not_connected|insufficient_scope)\b/, 'disconnected'],
  [/^(gmail|yahoo)_(timeout|network_error|rate_limited)\b/, 'unanswered'],
  [/^yahoo_smtp_error\b/, 'refused'],
  // The mailbox was disconnected, or its access is refused.
  [/^(integration disconnected|integration not found|credential missing)$/, 'disconnected'],
  [/^Access to this (Yahoo|Gmail) account was revoked|^Authentication with (Yahoo Mail|Gmail) failed|^No (Yahoo Mail|Gmail) account is connected|did not grant Gmail permission/, 'disconnected'],
  [/^(Yahoo Mail|Gmail) request timed out|^Could not reach (Yahoo Mail|Gmail)|^Gmail API rate limit exceeded/, 'unanswered'],
  [/^Yahoo Mail returned an SMTP error/, 'refused'],
];

export function mailFailureReason(stored: string | null | undefined): MailFailureReason {
  return REASONS.find(([pattern]) => pattern.test(stored ?? ''))?.[1] ?? 'other';
}
