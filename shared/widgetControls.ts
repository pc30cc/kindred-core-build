/**
 * What a visitor can do with their chat (docs/visitor-widget/P6.md): the menu
 * of the chat's bar, the separate window, "End chat", the printout, the
 * transcript mail, how a rating is shown and the one reminder of it. What the
 * server, the panel and the widget say to each other about them.
 *
 * The two mails exist only while the platform's own switch is on
 * (shared/visitorEmail.ts): whoever asks here says whether it is.
 *
 * Pure: no I/O, no Node or browser API.
 */
import {
  WIDGET_CHAT_EXPORT_KEY, WIDGET_CHAT_MENU_KEY, WIDGET_CHAT_WINDOW_KEY, WIDGET_END_CHAT_KEY,
  WIDGET_RATING_REMINDER_KEY, WIDGET_RATING_STYLES_KEY, WIDGET_TRANSCRIPT_EMAIL_KEY,
} from './visitorWidgetPlanKeys.js';
import type { ControlWordKey } from './widgetControlsWords.js';

/** Before migration 453: a save of one of the columns below answers 409 with it. */
export const CONTROLS_MIGRATION_REQUIRED = { error: 'chat_controls_migration_required' } as const;

/** Each part's column of widget_settings (migration 453) and its plan key. */
export const CONTROL_SWITCHES = {
  /** The menu where a template had none (sound, past chats), and the language in every template's menu. */
  menu: { column: 'chat_menu_enabled', planKey: WIDGET_CHAT_MENU_KEY },
  /** The chat in a window of its own, and the visitor's tabs in step with each other. */
  window: { column: 'chat_window_enabled', planKey: WIDGET_CHAT_WINDOW_KEY },
  end: { column: 'end_chat_enabled', planKey: WIDGET_END_CHAT_KEY },
  export: { column: 'chat_export_enabled', planKey: WIDGET_CHAT_EXPORT_KEY },
  transcript: { column: 'transcript_email_enabled', planKey: WIDGET_TRANSCRIPT_EMAIL_KEY },
  reminder: { column: 'rating_reminder_enabled', planKey: WIDGET_RATING_REMINDER_KEY },
} as const;
export type ControlPart = keyof typeof CONTROL_SWITCHES;
/** The parts that send a mail: nothing of them exists while the platform's switch is off. */
export const CONTROL_MAIL_PARTS: readonly ControlPart[] = ['transcript', 'reminder'];
export const CONTROL_MAIL_COLUMNS: readonly string[] = CONTROL_MAIL_PARTS.map((part) => CONTROL_SWITCHES[part].column);

/** widget_settings.rating_style and its plan key; `auto` is the template's own look. */
export const RATING_STYLES = ['auto', 'stars', 'faces', 'numbers'] as const;
export type RatingStyle = (typeof RATING_STYLES)[number];
export const RATING_STYLE_SWITCH = { column: 'rating_style', planKey: WIDGET_RATING_STYLES_KEY } as const;

/** Every column of the parts above, for "is this save about them?". */
export const CONTROL_COLUMNS: readonly string[] = [...Object.values(CONTROL_SWITCHES).map(({ column }) => column), RATING_STYLE_SWITCH.column];

export type ControlParts = Readonly<Record<ControlPart, boolean>> & {
  /** The look the workspace chose, `auto` when it chose none or the plan does not give the choice. */
  readonly rating: RatingStyle;
};
export const CONTROL_PARTS_OFF: ControlParts = { menu: false, window: false, end: false, export: false, transcript: false, reminder: false, rating: 'auto' };

/**
 * What of it is on: the plan gives it AND the workspace turned it on, and for
 * a mail the platform's switch too (`mailOn`: VISITOR_EMAIL_FEATURES_ENABLED).
 */
export function controlParts(
  features: Readonly<Record<string, boolean>> | null | undefined,
  settings: Readonly<Record<string, unknown>> | null | undefined,
  mailOn: boolean,
): ControlParts {
  const on = (part: ControlPart) => features?.[CONTROL_SWITCHES[part].planKey] === true && settings?.[CONTROL_SWITCHES[part].column] === true;
  const style = features?.[RATING_STYLE_SWITCH.planKey] === true ? settings?.[RATING_STYLE_SWITCH.column] : null;
  return {
    menu: on('menu'),
    window: on('window'),
    end: on('end'),
    export: on('export'),
    transcript: mailOn && on('transcript'),
    reminder: mailOn && on('reminder'),
    rating: RATING_STYLES.find((id) => id === style) ?? 'auto',
  };
}

/** How each template shows a rating by itself: the style equal to it is no choice, and nothing is sent for it. */
const OWN_FACES: readonly string[] = ['t2', 't2-intl'];
export const templateRatingLook = (templateId: string): Exclude<RatingStyle, 'auto' | 'numbers'> => (OWN_FACES.includes(templateId) ? 'faces' : 'stars');

// ─── /config ──────────────────────────────────────────────────────────────

/** The transcript mail's own words: a visitor's widget has them only while the mail is on. */
export type TranscriptWordKey = Extract<ControlWordKey, `transcript${string}`>;
export type PublicControlWords = Readonly<Record<Exclude<ControlWordKey, TranscriptWordKey>, string> & Partial<Record<TranscriptWordKey, string>>>;
export const publicControlWords = (words: Readonly<Record<ControlWordKey, string>>, parts: Pick<ControlParts, 'transcript'>): PublicControlWords =>
  (parts.transcript ? words : Object.fromEntries(Object.entries(words).filter(([key]) => !key.startsWith('transcript'))) as PublicControlWords);

/** `config.controls`: only while something of it is on (or another feature's item needs the menu), so an answer without it is byte for byte the one before the work. */
export interface PublicControls {
  /** The menu in a template that draws none itself, and the language item in every template's. */
  menu: boolean;
  window: boolean;
  end: boolean;
  export: boolean;
  /** Absent unless the platform's visitor mail is on, too. Whether one can be sent NOW is GET …/csat's answer. */
  transcript?: true;
  /** Absent: the template's own look. */
  rating?: Exclude<RatingStyle, 'auto'>;
  /** The platform's words (shared/widgetControlsWords.ts), in the language the widget speaks. */
  words: PublicControlWords;
  /** runtime-menu.css, by its hashed name. */
  styleUrl: string | null;
  /** runtime-print.css, the printed document's own; only with `export`. */
  printStyleUrl?: string | null;
}

/** Whether a visitor's widget has anything of it (the reminder is the server's alone). */
export const controlsShown = (parts: ControlParts, templateId: string): boolean =>
  parts.menu || parts.window || parts.end || parts.export || parts.transcript || publicRatingStyle(parts, templateId) !== null;

/** The look to draw instead of the template's own, or null. */
export const publicRatingStyle = (parts: ControlParts, templateId: string): Exclude<RatingStyle, 'auto'> | null =>
  (parts.rating === 'auto' || parts.rating === templateRatingLook(templateId) ? null : parts.rating);

// ─── POST /api/widget/conversations/:id/close ─────────────────────────────

/** 200. `already`: it had ended before (another tab, the team, the quiet period), and nothing was written. */
export interface EndChatAnswer {
  ok: true;
  status: 'closed';
  /** The closed line of the thread; null while it is on its way or the template draws none. */
  closed_id: string | null;
  already: boolean;
}
/** What the route refuses with, each with its `code` (a 403 without one reads as an expired session). */
export const END_CHAT_REFUSALS = {
  disabled: { status: 403, body: { error: 'end_chat_disabled', code: 'END_CHAT_DISABLED' } },
  callActive: { status: 409, body: { error: 'call_active', code: 'CALL_ACTIVE' } },
  unavailable: { status: 503, body: { error: 'end_chat_unavailable', code: 'END_CHAT_UNAVAILABLE' } },
} as const;

// ─── GET /api/widget/conversations/:id/export ─────────────────────────────

export const EXPORT_REFUSALS = {
  disabled: { status: 403, body: { error: 'export_disabled', code: 'EXPORT_DISABLED' } },
  unavailable: { status: 503, body: { error: 'export_unavailable', code: 'EXPORT_UNAVAILABLE' } },
} as const;

/** The system rows a printout may carry: what the thread itself says to the visitor. */
export const EXPORT_SYSTEM_KINDS = ['routing_agent_joined', 'conversation_transferred', 'conversation_closed', 'call_ended'] as const;
export type ExportSystemKind = (typeof EXPORT_SYSTEM_KINDS)[number];

/** One row of the visitor's own thread, as text. No id, no address, no link of ours. */
export type ChatExportRow = {
  /** ISO 8601. */
  at: string;
} & ({
  who: 'visitor' | 'team' | 'ai';
  /** The name the thread shows; null for the visitor and for a person without one. */
  name: string | null;
  text: string;
  /** The name of the file sent with it, never its link. */
  file: string | null;
} | {
  who: 'system';
  kind: ExportSystemKind;
  /** What the sentence of the kind needs, as Core's systemRowText reads it; nothing else of the row. */
  meta: { agent_name?: string; duration_seconds?: number; end_reason?: 'failed'; ended_by?: 'operator' | 'visitor' };
});

export interface ChatExport {
  started_at: string;
  /** When it ended; null while it goes on. */
  ended_at: string | null;
  /** Older messages exist and are not in it; the document says so. */
  truncated: boolean;
  /** Oldest first. */
  rows: ChatExportRow[];
}

// ─── The transcript mail: GET …/csat `transcript`, POST …/transcript ──────

/** What GET …/csat says of it: as before the work, and `confirm` while one can be sent. */
export interface TranscriptOffer {
  available: boolean;
  /** The masked address. */
  to: string | null;
  /**
   * Sent back with the visitor's "yes": signed for this conversation, this
   * contact and the address behind `to`, for
   * CONTROL_LIMITS.transcriptConfirmMinutes. Opaque; the address is not in it.
   */
  confirm?: string;
}
/** 409: the address is another one now, or the "yes" came too late. Nothing was sent; the visitor is asked again about `to`. */
export interface TranscriptRecipientChanged {
  error: 'recipient_changed';
  code: 'RECIPIENT_CHANGED';
  to: string;
  confirm: string;
}

// ─── The visitor's tabs (BroadcastChannel `gs:chat:<workspace id>`) ───────

export const TAB_CHANNEL_PREFIX = 'gs:chat:';
/**
 * What one tab says to the others: that something is worth asking the server
 * for again, or a choice of the visitor's own. Never a text, a name, a token
 * or an address.
 *   hello    a tab has begun to listen: who has something to say, says it;
 *   read     the visitor read this conversation, up to a line the server
 *            wrote at `at` (ms; 0 when that is not known);
 *   quiet    this call invitation is answered, or over: no tab rings for it;
 *   changed  this conversation began, ended or was rated;
 *   sound    the notification sound was turned on or off;
 *   call     a call is live in the tab that says so (again every
 *            CONTROL_LIMITS.callBeatSeconds), or has ended there;
 *   win      the separate window: it is there now, still, or gone.
 */
export type TabMessage =
  | { v: 1; t: 'hello' }
  | { v: 1; t: 'read'; cid: string; at: number }
  | { v: 1; t: 'changed'; cid: string }
  | { v: 1; t: 'quiet'; id: string }
  | { v: 1; t: 'sound' | 'call'; on: boolean }
  | { v: 1; t: 'win'; s: 'open' | 'here' | 'closed' };

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
/** Exactly one of the messages above, with no key besides (runtime-window.js holds the same rule; a test compares the two). */
export function isTabMessage(value: unknown): value is TabMessage {
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false;
  const m = value as Record<string, unknown>;
  const keys = Object.keys(m).sort().join();
  if (m.v !== 1) return false;
  switch (m.t) {
    case 'hello': return keys === 't,v';
    case 'read': return keys === 'at,cid,t,v' && typeof m.cid === 'string' && UUID.test(m.cid) && typeof m.at === 'number' && m.at >= 0 && Number.isFinite(m.at);
    case 'changed': return keys === 'cid,t,v' && typeof m.cid === 'string' && UUID.test(m.cid);
    case 'quiet': return keys === 'id,t,v' && typeof m.id === 'string' && UUID.test(m.id);
    case 'sound': case 'call': return keys === 'on,t,v' && typeof m.on === 'boolean';
    case 'win': return keys === 's,t,v' && (m.s === 'open' || m.s === 'here' || m.s === 'closed');
    default: return false;
  }
}

// ─── Limits ───────────────────────────────────────────────────────────────

export const CONTROL_LIMITS = {
  /** The newest messages of a printout. */
  exportMessages: 500,
  exportText: 8000,
  exportName: 120,
  exportFileName: 160,
  /** How long a visitor may take to confirm the masked address they were shown. */
  transcriptConfirmMinutes: 15,
  /** The rating reminder: when, and until when it is still worth sending. */
  reminderAfterHours: 24,
  reminderUntilHours: 72,
  /** A call is said to be live this often, and believed for callStaleSeconds. */
  callBeatSeconds: 10,
  callStaleSeconds: 25,
} as const;
