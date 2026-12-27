/**
 * THE INACTIVITY CLOSE (owner, 2026-10-23/24 and 2026-10-26; migrations 284,
 * 285 and 286): the bounds, the vocabulary and the reading of a close, shared
 * by the server, the panel and the reports. Pure: no I/O.
 *
 * A conversation of any chat channel (the website widget, Telegram, Bale,
 * WhatsApp, Instagram, X and platform support; the e-mail inbox keeps no
 * conversations) in which neither the customer nor the team (people or the
 * AI) has exchanged anything for N hours is closed by the system
 * (server/services/conversationIdleCloseTicker.ts), never while the team
 * still owes an answer and never the App Review account's (the SQL
 * conversation_idle_check). Only the widget's visitor is shown the end
 * («گفتگو به پایان رسید» and the rating card); the other channels' customers
 * are sent nothing, and platform support shows its own end from the status.
 * N is the conversation's workspace's widget_settings.inactivity_close_hours
 * (1–48), else the Super Admin's
 * widget_platform_settings.inactivity_close_default_hours (24 by default).
 * Only the Super Admin's switch (inactivity_close_enabled) turns it off, for
 * every workspace and channel at once.
 *
 * A close writes its markers into conversations.metadata (CLOSED_KEYS). They
 * describe the close the conversation is in, so they are read only while its
 * status is `closed`: a reopen clears them (the PATCH, reopenForOperator, the
 * race reopen), and a later close writes its own.
 */

export const INACTIVITY_CLOSE_MIN_HOURS = 1;
export const INACTIVITY_CLOSE_MAX_HOURS = 48;
export const INACTIVITY_CLOSE_DEFAULT_HOURS = 24;
/**
 * A visitor message within this many seconds of an inactivity close raced it
 * (the widget had not heard of the close yet): it reopens that conversation,
 * as it was (conversation_reopen_after_idle_close; the SQL caps it at 600).
 */
export const INACTIVITY_CLOSE_RACE_GRACE_SECONDS = 60;
/**
 * The same for a channel's customer message (Telegram, Bale, WhatsApp,
 * Instagram, X) and a platform-support requester's (migration 286), measured
 * when the server processes it: a channel message waits in a queue first (an
 * idle channels worker picks a job up within about 6 s, X is read every 65 s
 * to 10 minutes, a failed job is retried later), and a requester's file is
 * uploaded before its message is written, so one sent before the close can
 * arrive minutes after it. No more than the SQL's cap of 600.
 */
export const INACTIVITY_CLOSE_CHANNEL_RACE_GRACE_SECONDS = 600;
/**
 * The timer never closes a conversation untouched for longer (its updated_at):
 * that backlog is closed by hand, silently, after the owner saw the list
 * (database/backfill/284_inactivity_backlog_close.sql), which has no bound.
 */
export const INACTIVITY_CLOSE_MAX_UNTOUCHED_DAYS = 30;

/** Who closed it: the system after the quiet period, an operator (the Inbox's PATCH), or the widget's visitor ("End chat", migration 465). */
export type ClosedReason = 'inactivity' | 'operator' | 'visitor';
/** Which inactivity close: the timer (with the widget visitor's line when they wrote; silent on every other channel) or the hand-run backlog (always silent). */
export type ClosedSource = 'inactivity_timer' | 'inactivity_backlog';
/** What the conversation was when the timer closed it (reports). */
export type ClosedOutcome = 'no_visitor_message' | 'human' | 'ai_resolved' | 'ai_unresolved' | 'unanswered';

/**
 * The conversation metadata keys a close writes:
 *   closed_reason            'inactivity' (the timer, the backlog) | 'operator' (the PATCH) |
 *                            'visitor' (conversation_close_by_visitor, migration 465);
 *   closed_by                'system' | 'agent' | 'visitor';
 *   closed_at                the close time (DB now(), YYYY-MM-DDTHH:MM:SS.mmmZ);
 *   closed_from              open, pending or resolved;
 *   closed_source            'inactivity_timer' | 'inactivity_backlog'; null for an operator's and a visitor's close;
 *   closed_idle_hours        the window that applied;
 *   closed_last_exchange_at  the last exchange the decision found;
 *   closed_outcome           ClosedOutcome;
 *   closed_line_id           the visitor's closed line this close inserted, or null;
 *   closed_prev_stamps       {routing_thread_ended_at, ai_thread_reset_at} as they were
 *                            before the close (the race reopen puts them back).
 * An inactivity close writes these and the two thread-end stamps
 * (routing_thread_ended_at, ai_thread_reset_at), nothing else: never
 * updated_at, never the AI's hold (ai_state, the handoff, the takeover). A
 * visitor's close writes them too, with closed_outcome and closed_line_id;
 * no grace ever undoes it (conversation_reopen_after_idle_close acts on
 * 'inactivity' alone).
 */
export const CLOSED_KEYS = [
  'closed_reason',
  'closed_by',
  'closed_at',
  'closed_from',
  'closed_source',
  'closed_idle_hours',
  'closed_last_exchange_at',
  'closed_outcome',
  'closed_line_id',
  'closed_prev_stamps',
] as const;

export type ClosedKey = (typeof CLOSED_KEYS)[number];

/** Every close marker set to null: a reopen's metadata patch (the conversation is live again). */
export function clearedClosedMarkers(): Record<ClosedKey, null> {
  return Object.fromEntries(CLOSED_KEYS.map((k) => [k, null])) as Record<ClosedKey, null>;
}

/** The markers of an operator's close (the Inbox's PATCH to `closed` from `from`). */
export function operatorCloseMarkers(closedAt: string, from: string): Record<ClosedKey, unknown> {
  return {
    ...clearedClosedMarkers(),
    closed_reason: 'operator',
    closed_by: 'agent',
    closed_at: closedAt,
    closed_from: from,
  };
}

function integerOrNull(raw: unknown): number | null {
  if (raw === null || raw === undefined || raw === '' || typeof raw === 'boolean') return null;
  const n = Number(raw);
  return Number.isFinite(n) ? Math.trunc(n) : null;
}

function clampHours(n: number): number {
  return Math.min(INACTIVITY_CLOSE_MAX_HOURS, Math.max(INACTIVITY_CLOSE_MIN_HOURS, n));
}

/**
 * The window that applies to a workspace: its own value, else the platform's
 * default, else 24 h, clamped to 1–48 (as the SQL clamps it).
 */
export function effectiveInactivityCloseHours(own: number | null | undefined, platformDefault: number | undefined): number {
  const mine = integerOrNull(own);
  if (mine !== null) return clampHours(mine);
  const platform = integerOrNull(platformDefault);
  return clampHours(platform ?? INACTIVITY_CLOSE_DEFAULT_HOURS);
}

export type ConversationEnd =
  | 'resolved' | 'closed_operator' | 'closed_inactive' | 'closed_inactive_after_resolve' | 'closed_visitor' | 'closed_visitor_after_resolve';

/**
 * How a conversation ended, for the reports:
 *   resolved                       an operator resolved it;
 *   closed_operator                an operator closed it (or a close before 284, without markers);
 *   closed_inactive                the system closed it after the quiet period, from open or pending
 *                                  ("Closed automatically");
 *   closed_inactive_after_resolve  the system closed one an operator had resolved: still that
 *                                  operator's resolve;
 *   closed_visitor                 the visitor ended it from open or pending: nobody's resolve
 *                                  ("Ended by the visitor");
 *   closed_visitor_after_resolve   the visitor ended one an operator had resolved: still that
 *                                  operator's resolve;
 *   null                           it is open or pending.
 * The markers are read only while the status is `closed`.
 */
export function conversationEndOf(status: string, metadata: unknown): ConversationEnd | null {
  if (status === 'resolved') return 'resolved';
  if (status !== 'closed') return null;
  const meta = metadata && typeof metadata === 'object' && !Array.isArray(metadata)
    ? metadata as Record<string, unknown>
    : {};
  const resolved = meta.closed_from === 'resolved';
  if (meta.closed_reason === 'visitor') return resolved ? 'closed_visitor_after_resolve' : 'closed_visitor';
  if (meta.closed_reason !== 'inactivity') return 'closed_operator';
  return resolved ? 'closed_inactive_after_resolve' : 'closed_inactive';
}
/** An operator resolved it before it closed by itself or by its visitor: the reports keep it as that operator's. */
export const endedAfterResolve = (end: ConversationEnd | null): boolean =>
  end === 'closed_inactive_after_resolve' || end === 'closed_visitor_after_resolve';
