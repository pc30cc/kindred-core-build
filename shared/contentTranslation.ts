/**
 * The workspace's own texts in several languages (owner decision 6;
 * docs/visitor-widget/P2D.md): which kinds of text there are, what state one
 * is in, its limits, and the shapes the server and the panel exchange.
 *
 * A plan feature: the Super Admin turns `content_translation` on per plan (off
 * by default, so off on every plan; no migration names it). Writing a
 * translation by hand needs nothing else; the AI Translate button also needs
 * the AI Assistant module, writes drafts only, and runs only when a person
 * pressed it after reading what it uses.
 *
 * The original stays in its own column and is never changed from here. A
 * translation is a row of `workspace_content_translations` (migration 449d)
 * with a draft half and a published half; a visitor gets the published half of
 * the language they read, else the original. A per-language map a screen
 * already has (home cards, availability labels, smart engagement, call texts)
 * stays where it is and wins for its languages: those are the owner's words.
 *
 * Pure: no I/O. Hashing is the server's (services/contentTranslation/hash.ts).
 */
import { textLength } from './chatTemplateCatalog.js';
import type { TranslationFailure } from './messageTranslation.js';

/** The plan key (server/services/billing/capabilityRegistry.ts). */
export const CONTENT_TRANSLATION_KEY = 'content_translation';

/** `billing.entryPoint` of an AI Translate run (`aiBilling.entryPoints` names it in the panel). */
export const CONTENT_TRANSLATION_ENTRY_POINT = 'content_translation';

/** Whether the plan's effective value turns it on: exactly `true`. */
export function contentTranslationPlanAllows(planValue: unknown): boolean {
  return planValue === true;
}

export const CONTENT_TRANSLATION_LIMITS = {
  /** The longest translation the table keeps, whatever the original's own limit. */
  storedChars: 600_000,
  /** Texts one page of GET …/texts holds. */
  page: 100,
  /** Rows one review, publish or unpublish names. */
  batch: 200,
  /** Texts and characters one AI Translate request takes; the panel sends the next ones after. */
  aiTexts: 20,
  aiChars: 60_000,
  /** What one unit sent to the model holds (shared/contentUnits.ts). */
  unitChars: 3_500,
  /** A passage that cannot be cut and is longer than this is not sent. */
  unitMaxChars: 4_000,
  /** Units translated at the same time in one request. */
  aiConcurrency: 3,
  /** After this long a request takes no new unit and answers `more`. */
  aiSeconds: 45,
  /** Tries of one unit, the first included. */
  attempts: 20,
  /** AI Translate requests of one person per minute. */
  aiPerMinute: 30,
  /** Estimates of one person per minute: free, but an article is cut up for each. */
  estimatesPerMinute: 30,
} as const;

// ─── The kinds ────────────────────────────────────────────────────────────

export type ContentGroup = 'chat' | 'call' | 'team' | 'ai' | 'help' | 'forms' | 'store' | 'tickets';

/**
 * label     one short line that has to fit where the original does: same limit
 * text      a sentence or a paragraph
 * template  a text with `{{…}}` placeholders
 * html      an article's body
 * name      a name (the brand, a department): translated by hand, and by the AI
 *           only when a person picks it by itself
 */
export type ContentFormat = 'label' | 'text' | 'template' | 'html' | 'name';

export interface ContentKindInfo {
  /** `^[a-z][a-z0-9_]{0,39}$`, stored in every row: never renamed. */
  readonly id: string;
  readonly group: ContentGroup;
  /** `manage`: owner and admins; `knowledge_base`: who may edit, and publish, the help center. */
  readonly permission: 'manage' | 'knowledge_base';
  /**
   * How visitors get it: `snapshot` with the widget's settings (cached per
   * language by contentTextsFor), `request` read by its own route each time.
   */
  readonly served: 'snapshot' | 'request';
  /**
   * A published translation whose original changed since: `serve` keeps it, with
   * a mark for the owner, as long as the original still states the same numbers,
   * prices, dates, codes and links (contentTranslation/facts.ts); `original` gives
   * visitors the original until it is published again (consent texts and flows,
   * where an old text may be wrong in its words too).
   */
  readonly whenOutdated?: 'serve' | 'original';
  /** Fields of a `serve` kind that are treated as `original`. */
  readonly strictFields?: readonly string[];
  /** All texts of an item are published together, so that no page is half translated. */
  readonly wholeItem?: boolean;
  /** Another plan key the texts belong to: without it the kind is not listed. */
  readonly planKey?: string;
}

/**
 * Every kind, in the order the panel lists them. A later phase adds its line
 * here and its texts in server/services/contentTranslation/kinds/ (P2D.md §6).
 */
export const CONTENT_KINDS = [
  /** welcome, reply_time, placeholder, launcher_label, offline, label_online, label_offline. */
  { id: 'widget_text', group: 'chat', permission: 'manage', served: 'snapshot' },
  /** item = the card's id; title, text, alt. */
  { id: 'home_card', group: 'chat', permission: 'manage', served: 'snapshot', planKey: 'widget_home_cards' },
  /** item = contentLabelItemId(label); label (what is shown and sent), fallback. */
  { id: 'topic', group: 'chat', permission: 'manage', served: 'snapshot' },
  /** item = contentLabelItemId(text); text. */
  { id: 'ask_example', group: 'chat', permission: 'manage', served: 'snapshot' },
  /** item = the rule's id; title, body, cta. */
  { id: 'smart_rule', group: 'chat', permission: 'manage', served: 'snapshot', planKey: 'widget_smart_engagement' },
  /** handoff_prechat. */
  { id: 'ai_text', group: 'ai', permission: 'manage', served: 'snapshot' },
  /** item = the message trigger's id; message. */
  { id: 'ai_trigger', group: 'ai', permission: 'manage', served: 'snapshot' },
  /** item = the workflow's id; `s.` + the step's id: its message or question. */
  { id: 'ai_workflow', group: 'ai', permission: 'manage', served: 'snapshot' },
  /** item = the Q&A pair's id; question: what a visitor is offered to ask, and sends. */
  { id: 'ai_question', group: 'ai', permission: 'manage', served: 'snapshot' },
  /** item = the department's id; name. */
  { id: 'department', group: 'team', permission: 'manage', served: 'snapshot' },
  /** item = the field's id; label, placeholder, `o.` + contentOptionField(value). */
  { id: 'call_form', group: 'call', permission: 'manage', served: 'snapshot' },
  /** field = the widget's own key of the text. The consent sentence never outlives its original. */
  { id: 'call_text', group: 'call', permission: 'manage', served: 'snapshot', strictFields: ['consent_required'] },
  /** display_name. */
  { id: 'call_name', group: 'call', permission: 'manage', served: 'snapshot' },
  /** item = the article's id; title, excerpt, content. */
  { id: 'kb_article', group: 'help', permission: 'knowledge_base', served: 'request', wholeItem: true },
  /** item = the category's id; name, description. */
  { id: 'kb_category', group: 'help', permission: 'knowledge_base', served: 'request', wholeItem: true },
  /** item = the form's id: title, intro; item = formFieldItemId(form, field): label or agreement, help, placeholder, `o.` + the option's id. A sentence agreed to never outlives its original. */
  { id: 'widget_form', group: 'forms', permission: 'manage', served: 'snapshot', planKey: 'advanced_forms', strictFields: ['agreement'] },
  /** item = flowStepItemId(flow, step): text, `c.` + a choice's id (label), `t.`, `b.`, `a.` + a card's id (title, line, picture's description). A step in old words may lead elsewhere, so none outlives its original. */
  { id: 'widget_flow', group: 'chat', permission: 'manage', served: 'request', planKey: 'visitor_flows', whenOutdated: 'original' },
  /** item = the coupon's id; title, terms, success. Terms in old words may promise what the coupon no longer gives, so none outlives its original. */
  { id: 'shop_coupon', group: 'store', permission: 'manage', served: 'request', planKey: 'widget_coupons', whenOutdated: 'original' },
  /** The ticket form's own title, intro and what is said once it was sent. */
  { id: 'widget_ticket_form', group: 'tickets', permission: 'manage', served: 'request', planKey: 'widget_tickets' },
] as const satisfies readonly ContentKindInfo[];

export type ContentKindId = (typeof CONTENT_KINDS)[number]['id'];

const KIND_BY_ID: ReadonlyMap<string, ContentKindInfo> = new Map(CONTENT_KINDS.map((k) => [k.id, k as ContentKindInfo]));

export function contentKindInfo(id: unknown): ContentKindInfo | null {
  return typeof id === 'string' ? KIND_BY_ID.get(id) ?? null : null;
}

/** Whether a published translation is given up once its original changed. */
export function contentFallsBackWhenOutdated(kind: string, field: string): boolean {
  const info = contentKindInfo(kind);
  return info?.whenOutdated === 'original' || info?.strictFields?.includes(field) === true;
}

/** The table's CHECKs, for a request's keys. */
export const CONTENT_ITEM_ID = /^[A-Za-z0-9_.:-]{0,120}$/;
export const CONTENT_FIELD = /^[A-Za-z0-9_.:-]{1,160}$/;

/** The item id of a text that has no id of its own (a topic, an example question), from the SHA-256 of its label. */
export function contentLabelItemId(labelHash: string): string {
  return `t${labelHash.slice(0, 16)}`;
}

/** The field of a form option's label, from the SHA-256 of its value (which is submitted, and never translated). */
export function contentOptionField(valueHash: string): string {
  return `o.${valueHash.slice(0, 16)}`;
}

/** How long a translation may be: a label has to fit where the original does; other texts may grow by half. */
export function contentTranslationMax(format: ContentFormat, originalMax: number): number {
  if (format === 'label' || format === 'name') return originalMax;
  return Math.min(CONTENT_TRANSLATION_LIMITS.storedChars, Math.ceil(originalMax * 1.5));
}

/** The length `max` is held to, on the server and in the panel: characters as a person counts them; an article's HTML by its length. */
export function contentTextLength(text: string, format: ContentFormat): number {
  return format === 'html' ? text.length : textLength(text);
}

/**
 * Labels that were edited in place, as [before, after]: the same number of
 * items, and at one place an old label that is gone and a new one that was not
 * there. Anything else (added, removed, moved) is not an edit. Their
 * translations go along (content_translation_move), as drafts to check: one
 * topic written over another looks the same as one said in other words.
 */
export function renamedLabels(before: readonly string[], after: readonly string[]): Array<[string, string]> {
  if (before.length !== after.length) return [];
  const was = new Set(before);
  const is = new Set(after);
  return before.flatMap((label, i): Array<[string, string]> =>
    label && after[i] && !is.has(label) && !was.has(after[i]) ? [[label, after[i]]] : []);
}

// ─── The state of a text in a language ────────────────────────────────────

/**
 * own              written on the text's own screen in this language
 * original         the text is in this language itself
 * missing          no translation
 * outdated         the original changed since it was translated
 * draft_generated  written by the AI, read by nobody yet
 * draft_reviewed   ready to publish
 * published        what visitors read, and current
 */
export const CONTENT_STATUSES = ['own', 'original', 'missing', 'outdated', 'draft_generated', 'draft_reviewed', 'published'] as const;
export type ContentTranslationStatus = (typeof CONTENT_STATUSES)[number];

/** A row of `workspace_content_translations`, of what the state depends on. */
export interface ContentTranslationHalves {
  draft_text: string | null;
  draft_state: 'generated' | 'reviewed' | null;
  draft_source_hash: string | null;
  published_text: string | null;
  published_source_hash: string | null;
}

export function contentTranslationStatus(input: {
  row: ContentTranslationHalves | null | undefined;
  /** The hash of the original as it is now. */
  sourceHash: string;
  language: string;
  /** The text's own language, when it is known. */
  sourceLanguage?: string | null;
  /** The text's own screen has words in this language. */
  own?: boolean;
}): ContentTranslationStatus {
  const { row, sourceHash } = input;
  if (input.own) return 'own';
  if (!row || (row.draft_text === null && row.published_text === null)) return input.sourceLanguage === input.language ? 'original' : 'missing';
  if (row.draft_text !== null && row.draft_source_hash === sourceHash) return row.draft_state === 'reviewed' ? 'draft_reviewed' : 'draft_generated';
  return row.published_text !== null && row.published_source_hash === sourceHash ? 'published' : 'outdated';
}

/** What has no translation of the text as it is now. */
export function contentNeedsTranslation(status: ContentTranslationStatus): boolean {
  return status === 'missing' || status === 'outdated';
}

/**
 * Whether a press of AI Translate takes a text by itself. A draft somebody
 * wrote, whose original changed meanwhile, is not written over: it is taken
 * only when it is asked for again by name.
 */
export function contentTakenByAi(status: ContentTranslationStatus, draftOrigin: 'manual' | 'ai' | null | undefined): boolean {
  return contentNeedsTranslation(status) && draftOrigin !== 'manual';
}

// ─── The AI's units ───────────────────────────────────────────────────────

/**
 * What makes two units the same work, whatever text they stand in: the text
 * whose SHA-256 is `content_translation_units.unit_hash` (with the workspace
 * and the target language beside it). `v` changes when the instructions do, on
 * purpose: every unit is then new.
 */
export function contentUnitIdentity(unit: { format: ContentFormat; max: number | null; source: string | null; text: string }): string {
  return JSON.stringify(['v2', unit.format, unit.max, unit.source, unit.text]);
}

/**
 * The billing run's operation key of one try of one unit; the same words as
 * content_translation_claim() in 449d, which reads the run of a try whose
 * worker went away.
 */
export function contentUnitRunKey(unitId: string, attempt: number): string {
  return `content_translation:${unitId}:${attempt}`;
}

/** Why one text was not translated by the AI. */
export type ContentTranslationFailure =
  | TranslationFailure
  /** The original was changed while it was being translated. */
  | 'source_changed'
  /** One passage is too long to send and cannot be cut. */
  | 'content_too_long'
  /** This text was tried too often. */
  | 'attempts_used'
  /** Nothing in it is a word (a number, a link, an emoji). */
  | 'nothing_to_translate';

/** Every code of the type above, for the panel's words. */
export const CONTENT_TRANSLATION_FAILURES = [
  'ai_unavailable', 'ai_allowance_exhausted', 'billing_rate_not_configured', 'invalid_answer', 'protected_text_changed', 'answer_lost',
  'source_changed', 'content_too_long', 'attempts_used', 'nothing_to_translate',
] as const satisfies readonly ContentTranslationFailure[];

/** What a route of /api/content-translations refuses with (`error` and `code`). */
export const CONTENT_TRANSLATION_REFUSALS = [
  'content_translation_migration_required', 'feature_not_available', 'entitlements_unavailable', 'content_permission_required',
  'invalid_request', 'invalid_language', 'content_not_found', 'content_has_own_words', 'translation_empty', 'translation_too_long',
  'source_changed', 'translation_changed', 'not_reviewed', 'item_incomplete', 'still_published',
  'consumption_not_accepted', 'ai_not_available', 'rate_limited', 'content_translation_unavailable',
] as const;
export type ContentTranslationRefusal = (typeof CONTENT_TRANSLATION_REFUSALS)[number];

// ─── What the server and the panel exchange ───────────────────────────────

export interface ContentTextKey {
  kind: string;
  /** '' = the workspace itself. */
  item_id: string;
  field: string;
}

/** One text in one language, as an editor sees it (GET …/texts). */
export interface ContentTextView extends ContentTextKey {
  format: ContentFormat;
  /** The longest translation taken. */
  max: number;
  /** An i18n key of the panel (`contentTranslation.fields.*`) and what goes into it. */
  label: { key: string; params?: Record<string, string> };
  /** The panel path of the original's own screen, below the workspace. */
  screen: string;
  /** Null in a list for an `html` text: asked for with its item. */
  source: string | null;
  source_hash: string;
  source_language: string | null;
  /** The language's words on the text's own screen; read-only here. */
  own: string | null;
  status: ContentTranslationStatus;
  /** The row's id and revision, which every change names; null = no row. */
  id: string | null;
  revision: number;
  draft: { text: string | null; state: 'generated' | 'reviewed'; origin: 'manual' | 'ai'; outdated: boolean; too_long: boolean } | null;
  /** What visitors read now. `served` is false when an outdated text gives way to the original: always in some kinds, in the others once a number, price, date, code or link changed (not known, and true, for an article's text in a list). */
  published: { text: string | null; origin: 'manual' | 'ai'; at: string; outdated: boolean; served: boolean } | null;
}

export interface ContentTranslationsOverview {
  /** False before 449d: nothing can be saved yet. */
  ready: boolean;
  /** The plan has it. Without it the page is a locked view with the counts. */
  allowed: boolean;
  /** AI Translate: the plan and the AI Assistant module. */
  ai: boolean;
  /** The languages the widget offers now, in the platform's order. */
  languages: string[];
  /** The workspace's own language, when it is known. */
  source_language: string | null;
  /** The kinds this person may edit that have a text, with the number of texts per language and state. */
  kinds: Array<{ id: string; group: ContentGroup; can_publish: boolean; total: number; counts: Record<string, Partial<Record<ContentTranslationStatus, number>>> }>;
}

/** What pressing AI Translate would do, for one language. Costs nothing and asks nobody. */
export interface ContentTranslationEstimate {
  /** The texts it would take, to be sent in turns of `aiTexts`. */
  keys: ContentTextKey[];
  characters: number;
  /** Of `keys`: what is not asked again because the answer is there, and what has no words. */
  paid_before: number;
  skipped: number;
  /** About what it uses, in the account's currency, rounded up; null = no price, and then nothing can be started. */
  cost: { amount: number; currency: string } | null;
}

/** One entry of POST …/ai/translate's answer. */
export interface ContentTranslationResult extends ContentTextKey {
  /**
   * draft   saved as a draft to read; kept  somebody wrote it meanwhile, theirs
   * stays; failed  see `error`; more  not finished: ask again with the same request_id
   */
  status: 'draft' | 'kept' | 'failed' | 'more';
  error?: ContentTranslationFailure;
  text?: ContentTextView;
}
