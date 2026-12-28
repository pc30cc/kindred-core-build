/**
 * The languages the AI answers visitors in beyond the region's (owner decision
 * 8; docs/visitor-widget/P2E.md): one rule for the turn, the greeting, "say
 * now", the operator's draft, the playground, the route and the panel's card.
 *
 * A plan feature: the Super Admin turns `ai_multilingual_answers` on per plan
 * (off by default, so off on every plan; no migration names it), and the
 * workspace turns it on for itself (`ai_agent_settings.multilingual_answers`,
 * migration 461e). Its languages are those the Super Admin has Published for
 * visitors, narrowed by the workspace's own list (`answer_languages`, null =
 * all of them). It needs neither the widget's language choice nor the
 * operators' translation, and turns neither on.
 *
 * What the AI answers in today stays: turning it on never takes a language
 * away, and turned off it is today's list, the same array.
 *
 * Pure: no I/O.
 */
import { canManageWorkspaceAi } from './aiAdvancedTools.js';
import { VISITOR_LANGUAGE_IDS, visitorLanguage, type VisitorLanguage } from './visitorLanguages.js';

/** The plan key (server/services/billing/capabilityRegistry.ts). */
export const AI_MULTILINGUAL_ANSWERS_KEY = 'ai_multilingual_answers';

/** Whether the plan's effective value turns it on: exactly `true`. */
export function aiMultilingualPlanAllows(planValue: unknown): boolean {
  return planValue === true;
}

export interface AiAnswerLanguagesInput {
  /** The plan's effective `ai_multilingual_answers`; anything but `true` is off. */
  planValue: unknown;
  /** `ai_agent_settings.multilingual_answers`; undefined before migration 461e. */
  switchOn: unknown;
  /** `ai_agent_settings.answer_languages`; null = every published one. */
  chosen: readonly unknown[] | null | undefined;
  /** The languages the Super Admin has Published and this build has. */
  published: readonly string[];
  /** What the AI answers in without it (replyLanguage.ts visitorAllowList). */
  today: readonly string[];
}

/** The languages of an answer. Off, or nothing published beyond today's: `today` itself. */
export function aiAnswerLanguages(input: AiAnswerLanguagesInput): readonly string[] {
  const { today } = input;
  if (!aiMultilingualPlanAllows(input.planValue) || input.switchOn !== true) return today;
  const chosen = Array.isArray(input.chosen) ? input.chosen : null;
  const added = VISITOR_LANGUAGE_IDS.filter((id) => input.published.includes(id) && !today.includes(id) && (!chosen || chosen.includes(id)));
  if (!added.length) return today;
  // The registry's order; a language of today's it does not know keeps its place in front.
  return [...today.filter((id) => !VISITOR_LANGUAGE_IDS.includes(id)), ...VISITOR_LANGUAGE_IDS.filter((id) => today.includes(id) || added.includes(id))];
}

/** Whether the feature does anything: the list holds a language today's does not. Every new behaviour asks this and nothing else. */
export function aiMultilingualEffective(answerLanguages: readonly string[], today: readonly string[]): boolean {
  return answerLanguages.some((id) => !today.includes(id));
}

// ─── The card and its route (/api/ai-agent/answer-languages) ──────────────

export type AnswerLanguageRow = Pick<VisitorLanguage, 'id' | 'name' | 'english' | 'dir'>;

/** GET and PUT answer this. */
export interface AnswerLanguagesView {
  /** False before migration 461e: nothing can be saved. */
  ready: boolean;
  /** The plan has the key. Without it `published`, `chosen` and `effective` are empty (null). */
  available: boolean;
  /** Something beyond today's is Published. Without the plan key it is all that is said of it: a plan is not offered for what would do nothing. */
  offered?: boolean;
  enabled: boolean;
  /** The workspace's list as saved; null = every published language. */
  chosen: string[] | null;
  /** What may be chosen: Published by the Super Admin, today's included. */
  published: AnswerLanguageRow[];
  /** Today's languages: always answered in, not to be taken off. */
  always: string[];
  /** What the AI answers in now. */
  effective: string[];
  /** `instructions.reply_language` is `workspace_default`: every answer is in this language, whatever is chosen here. */
  pinned: string | null;
}

export type AnswerLanguagesError =
  | 'feature_not_available' | 'owner_or_admin_required' | 'answer_language_not_published' | 'ai_languages_migration_required';

/** `hidden`: nothing beyond today's is published, so there is nothing to choose; `locked`: the plan has no key. */
export type AnswerLanguagesAccess = 'hidden' | 'locked' | 'view' | 'edit';

export function answerLanguagesAccess(input: {
  view: Pick<AnswerLanguagesView, 'available' | 'offered' | 'published' | 'always' | 'enabled'>;
  role: string | null | undefined;
  isPlatformAdmin?: boolean;
}): AnswerLanguagesAccess {
  const { view } = input;
  if (!view.available) return view.offered === false ? 'hidden' : 'locked';
  // Switched on while the published list became empty: still shown, so that it can be turned off.
  if (!view.enabled && !view.published.some((l) => !view.always.includes(l.id))) return 'hidden';
  return input.isPlatformAdmin || canManageWorkspaceAi(input.role) ? 'edit' : 'view';
}

/** What a save asks for, checked: ids of the registry, each once, in its order. A list of none is an error; "all" is null. */
export function parseAnswerLanguages(value: unknown): { ok: true; languages: string[] | null } | { ok: false } {
  if (value === null) return { ok: true, languages: null };
  if (!Array.isArray(value) || !value.length || value.length > VISITOR_LANGUAGE_IDS.length) return { ok: false };
  if (value.some((id) => !visitorLanguage(id)) || new Set(value).size !== value.length) return { ok: false };
  return { ok: true, languages: VISITOR_LANGUAGE_IDS.filter((id) => value.includes(id)) };
}
