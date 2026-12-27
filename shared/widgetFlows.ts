/**
 * The guided flows a workspace writes for its chat widget
 * (docs/visitor-widget/P3B.md): steps with choices, cards, forms and
 * departments that lead a visitor to an answer or to the team. One model and
 * one rule for the panel's editor, the server's save, publish and every step
 * of a visitor, and the readable line of what they chose.
 *
 *   document   what the workspace wrote: FlowDocument. A draft may still lack
 *              words and targets (cleanFlowDocument); a published one lacks
 *              nothing (validateFlow)
 *   path       what one visitor answered, step by step, by id. Where they
 *              stand and what they have seen follow from it (flowBlocks)
 *   act        the only things a visitor can do (applyFlowAct). A page opens
 *              by its own link and an article in the widget: neither moves
 *              the run, and no other kind of action exists
 *
 * Pure: no I/O.
 */
import { cleanTemplateText, textLength } from './chatTemplateCatalog.js';
import { publicHttpsUrl } from './publicLink.js';
import { formAnswerLine, type FormOption, type PublicForm } from './widgetForms.js';

/** The answer a panel save gives while migration 450b is not applied (409). */
export const FLOWS_MIGRATION_REQUIRED = { error: 'flows_migration_required' } as const;

/** `metadata.kind` of the one row that says what a visitor chose: the server's alone. */
export const FLOW_SUMMARY_KIND = 'flow_summary';
export interface FlowSummaryMeta { kind: typeof FLOW_SUMMARY_KIND; v: 1; run_id: string }

export const FLOW_LIMITS = {
  /** Flows of a workspace. */
  flows: 20,
  steps: 60,
  /** Answers between the first step and the farthest one, on the shortest way. */
  depth: 25,
  choices: 20,
  /** Choices shown before "show more". */
  choicesShown: 6,
  cards: 10,
  cardActions: 3,
  /** Answers of one run; past them the team takes over. */
  path: 60,
  /** Characters. */
  name: 60, text: 1_000, label: 80, cardTitle: 80, cardBody: 200, imageAlt: 120, slug: 200,
  /** Bytes of a document as JSON (the table's CHECK is 131072). */
  bytes: 64_000,
  /** Hours after which an untouched run is not taken up again. */
  idleHours: 24,
  /** Bytes of an uploaded card picture. */
  imageBytes: 2 * 1024 * 1024,
} as const;

/** Set once by the panel (newFormId) and kept: paths and translations name it. */
export const FLOW_ITEM_ID = /^[a-z0-9]{6,20}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;
export const isFlowId = (value: unknown): value is string => typeof value === 'string' && UUID.test(value);

export const FLOW_STEP_TYPES = ['message', 'choices', 'cards', 'form', 'department', 'ai', 'ticket', 'handoff', 'finish'] as const;
export type FlowStepType = (typeof FLOW_STEP_TYPES)[number];
export const FLOW_ACTIONS = ['goto', 'open_url', 'open_article', 'handoff', 'restart'] as const;
export type FlowActionType = (typeof FLOW_ACTIONS)[number];
/** quick: chips that go once one is chosen. buttons: stay, so that a link in a passed step still opens. */
export const FLOW_CHOICE_STYLES = ['quick', 'buttons'] as const;
export type FlowChoiceStyle = (typeof FLOW_CHOICE_STYLES)[number];

/** `step`, `url` and `slug` may be '' in a draft. */
export type FlowAction =
  | { type: 'goto'; step: string }
  | { type: 'open_url'; url: string }
  | { type: 'open_article'; slug: string }
  | { type: 'handoff' }
  | { type: 'restart' };

/** Its id is unique within its step, cards included: it is what a visitor sends. */
export interface FlowChoice { id: string; label: string; action: FlowAction }
/** `image_key`: a picture of the workspace's own storage (isFlowImageKey), never a link. */
export interface FlowCard { id: string; title: string; body?: string; image_key?: string; image_alt?: string; actions: FlowChoice[] }

interface StepBase { id: string; text: string }
export type FlowStep =
  /** Said, and gone on from at once. */
  | (StepBase & { type: 'message'; next: string })
  | (StepBase & { type: 'choices'; style: FlowChoiceStyle; choices: FlowChoice[] })
  | (StepBase & { type: 'cards'; cards: FlowCard[] })
  /** A form of placement `chat` (shared/widgetForms.ts). */
  | (StepBase & { type: 'form'; form_id: string; next: string })
  /** `departments`: those offered, none = all a visitor may choose from. With one or none to choose it is passed. */
  | (StepBase & { type: 'department'; departments: string[]; next: string })
  /** What the visitor types next goes to the AI. */
  | (StepBase & { type: 'ai' })
  /** A button that opens the ticket form (shared/visitorTickets.ts). `department_id`: as in a hand-over; the form has it chosen. */
  | (StepBase & { type: 'ticket'; department_id: string })
  /** `department_id`: '' = the one chosen on the way, if any. */
  | (StepBase & { type: 'handoff'; department_id: string })
  | (StepBase & { type: 'finish' });

/** `steps` in the order the editor lists them; `start` the first one a visitor sees ('' in an empty draft). */
export interface FlowDocument { v: 1; start: string; steps: FlowStep[] }
export const EMPTY_FLOW_DOCUMENT: Readonly<FlowDocument> = Object.freeze({ v: 1, start: '', steps: [] }) as Readonly<FlowDocument>;

// ─── A save ───────────────────────────────────────────────────────────────

/** One key per problem: the panel has words for each (`widgetFlows.problems.*`). The first group refuses a save, all refuse a publish. */
export const FLOW_DOCUMENT_PROBLEMS = [
  'invalid', 'too_large', 'too_many_steps', 'too_many_choices', 'too_many_cards', 'too_many_actions', 'duplicate_id', 'too_long', 'url_invalid', 'image_invalid',
] as const;
export const FLOW_PUBLISH_PROBLEMS = [
  'no_steps', 'start_missing', 'text_required', 'label_required', 'title_required', 'choices_required', 'cards_required', 'actions_required',
  'target_missing', 'url_required', 'alt_required', 'article_missing', 'form_missing', 'form_off', 'forms_not_in_plan', 'department_missing', 'ai_not_in_plan', 'tickets_not_in_plan',
  'auto_cycle', 'no_way_out', 'too_deep',
] as const;
/** Said, but no reason to refuse. */
export const FLOW_WARNINGS = ['unreachable', 'ai_off', 'ai_after_form', 'tickets_off', 'duplicate_label'] as const;
export type FlowDocumentProblem = (typeof FLOW_DOCUMENT_PROBLEMS)[number];
export type FlowPublishProblem = (typeof FLOW_PUBLISH_PROBLEMS)[number];
export type FlowWarning = (typeof FLOW_WARNINGS)[number];
/** `step` is a step's id; `at` what of it: `text`, `next`, `choices.<id>`, `cards.<id>`, `cards.<id>.image`, `cards.<id>.<actionId>`… */
export interface FlowIssue { problem: FlowDocumentProblem | FlowPublishProblem | FlowWarning; step?: string; at?: string }
export type FlowDocumentResult = { ok: true; value: FlowDocument } | ({ ok: false } & FlowIssue & { problem: FlowDocumentProblem });

const isRecord = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v);
const has = <T extends string>(list: readonly T[], v: unknown): v is T => (list as readonly unknown[]).includes(v);

/** Whether `key` names a card picture of `workspaceId` (server/services/storage/keys.ts, category `flow`). */
export function isFlowImageKey(key: unknown, workspaceId: string): key is string {
  const id = workspaceId.toLowerCase();
  if (typeof key !== 'string' || key.length > 300 || !isFlowId(id)) return false;
  const prefix = `workspace/${id}/widget/flow/`;
  const name = key.startsWith(prefix) ? key.slice(prefix.length) : '';
  return UUID.test(name.slice(0, 36)) && /^-[A-Za-z0-9._-]+$/.test(name.slice(36)) && !name.includes('..');
}

class Refused extends Error {
  constructor(readonly issue: FlowIssue & { problem: FlowDocumentProblem }) { super(issue.problem); }
}
const refuse = (problem: FlowDocumentProblem, step?: string, at?: string): never => {
  throw new Refused({ problem, ...(step ? { step } : {}), ...(at ? { at } : {}) });
};

/** A text of several lines, without what cannot be seen; one that is far too long is not walked. */
function words(value: unknown, max: number, lines: boolean, step: string, at: string): string {
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') return refuse('invalid', step, at);
  if (value.length > max * 4) return refuse('too_long', step, at);
  const text = lines
    ? value.replace(/\r\n?/g, '\n').split('\n').map(cleanTemplateText).join('\n').replace(/\n{3,}/g, '\n\n').trim()
    : cleanTemplateText(value);
  return textLength(text) > max ? refuse('too_long', step, at) : text;
}
const itemId = (value: unknown, step?: string, at?: string): string =>
  (typeof value === 'string' && FLOW_ITEM_ID.test(value) ? value : refuse('invalid', step, at));
/** A step's id, or '' while the owner has chosen none. */
const target = (value: unknown, step: string, at: string): string => (value === undefined || value === null || value === '' ? '' : itemId(value, step, at));
const optionalUuid = (value: unknown, step: string, at: string): string => {
  if (value === undefined || value === null || value === '') return '';
  const id = typeof value === 'string' ? value.toLowerCase() : '';
  return isFlowId(id) ? id : refuse('invalid', step, at);
};

function readAction(raw: unknown, step: string, at: string): FlowAction {
  if (!isRecord(raw) || !has(FLOW_ACTIONS, raw.type)) return refuse('invalid', step, at);
  switch (raw.type) {
    case 'goto': return { type: 'goto', step: target(raw.step, step, at) };
    case 'open_url': {
      const given = typeof raw.url === 'string' ? raw.url.trim() : '';
      return { type: 'open_url', url: given ? publicHttpsUrl(given) ?? refuse('url_invalid', step, at) : '' };
    }
    case 'open_article': {
      const slug = words(raw.slug, FLOW_LIMITS.slug, false, step, at);
      return /[\s,/?#\\]/.test(slug) ? refuse('invalid', step, at) : { type: 'open_article', slug };
    }
    default: return { type: raw.type };
  }
}

function readChoices(raw: unknown, max: number, tooMany: FlowDocumentProblem, step: string, at: string, used: Set<string>): FlowChoice[] {
  if (!Array.isArray(raw)) return refuse('invalid', step, at);
  if (raw.length > max) return refuse(tooMany, step, at);
  return raw.map((item) => {
    if (!isRecord(item)) return refuse('invalid', step, at);
    const id = itemId(item.id, step, at);
    const place = `${at}.${id}`;
    if (used.has(id)) return refuse('duplicate_id', step, place);
    used.add(id);
    return { id, label: words(item.label, FLOW_LIMITS.label, false, step, place), action: readAction(item.action, step, place) };
  });
}

function readStep(raw: unknown, workspaceId: string): FlowStep {
  if (!isRecord(raw)) return refuse('invalid');
  const id = itemId(raw.id);
  if (!has(FLOW_STEP_TYPES, raw.type)) return refuse('invalid', id, 'type');
  const base = { id, text: words(raw.text, FLOW_LIMITS.text, true, id, 'text') };
  switch (raw.type) {
    case 'message': return { ...base, type: 'message', next: target(raw.next, id, 'next') };
    case 'choices': return {
      ...base, type: 'choices', style: has(FLOW_CHOICE_STYLES, raw.style) ? raw.style : 'quick',
      choices: readChoices(raw.choices, FLOW_LIMITS.choices, 'too_many_choices', id, 'choices', new Set()),
    };
    case 'cards': {
      if (!Array.isArray(raw.cards)) return refuse('invalid', id, 'cards');
      if (raw.cards.length > FLOW_LIMITS.cards) return refuse('too_many_cards', id, 'cards');
      const cards = new Set<string>();
      const actions = new Set<string>();
      return {
        ...base, type: 'cards', cards: raw.cards.map((card): FlowCard => {
          if (!isRecord(card)) return refuse('invalid', id, 'cards');
          const cardId = itemId(card.id, id, 'cards');
          const at = `cards.${cardId}`;
          if (cards.has(cardId)) return refuse('duplicate_id', id, at);
          cards.add(cardId);
          const body = words(card.body, FLOW_LIMITS.cardBody, true, id, at);
          const pictured = card.image_key !== undefined && card.image_key !== null && card.image_key !== '';
          if (pictured && !isFlowImageKey(card.image_key, workspaceId)) return refuse('image_invalid', id, `${at}.image`);
          const alt = pictured ? words(card.image_alt, FLOW_LIMITS.imageAlt, false, id, `${at}.image`) : '';
          return {
            id: cardId, title: words(card.title, FLOW_LIMITS.cardTitle, false, id, at), ...(body ? { body } : {}),
            ...(pictured ? { image_key: card.image_key as string } : {}), ...(alt ? { image_alt: alt } : {}),
            actions: readChoices(card.actions, FLOW_LIMITS.cardActions, 'too_many_actions', id, at, actions),
          };
        }),
      };
    }
    case 'form': return { ...base, type: 'form', form_id: optionalUuid(raw.form_id, id, 'form'), next: target(raw.next, id, 'next') };
    case 'department': {
      const listed = raw.departments ?? [];
      if (!Array.isArray(listed) || listed.length > 100) return refuse('invalid', id, 'departments');
      return {
        ...base, type: 'department', departments: [...new Set(listed.map((d) => optionalUuid(d, id, 'departments')).filter(Boolean))],
        next: target(raw.next, id, 'next'),
      };
    }
    case 'ticket':
    case 'handoff': return { ...base, type: raw.type, department_id: optionalUuid(raw.department_id, id, 'department') };
    default: return { ...base, type: raw.type };
  }
}

const bytesOf = (text: string): number => {
  let n = 0;
  for (const ch of text) { const cp = ch.codePointAt(0) ?? 0; n += cp < 0x80 ? 1 : cp < 0x800 ? 2 : cp < 0x10000 ? 3 : 4; }
  return n;
};

/** A document as a draft may be saved, or its first problem: every shape and size is held, words and targets may still be missing. */
export function cleanFlowDocument(input: unknown, workspaceId: string): FlowDocumentResult {
  try {
    if (!isRecord(input) || !Array.isArray(input.steps)) return refuse('invalid');
    if (input.steps.length > FLOW_LIMITS.steps) return refuse('too_many_steps');
    const steps: FlowStep[] = [];
    const ids = new Set<string>();
    for (const raw of input.steps) {
      const step = readStep(raw, workspaceId);
      if (ids.has(step.id)) return refuse('duplicate_id', step.id);
      ids.add(step.id);
      steps.push(step);
    }
    const value: FlowDocument = { v: 1, start: input.start ? itemId(input.start) : '', steps };
    return bytesOf(JSON.stringify(value)) > FLOW_LIMITS.bytes ? refuse('too_large') : { ok: true, value };
  } catch (err) {
    if (err instanceof Refused) return { ok: false, ...err.issue };
    throw err;
  }
}

/** A stored document, or null: one written by hand is never more than what the editor could save. */
export function readFlowDocument(stored: unknown, workspaceId: string): FlowDocument | null {
  const read = cleanFlowDocument(stored, workspaceId);
  return read.ok ? read.value : null;
}

export const flowStep = (doc: FlowDocument, id: string): FlowStep | undefined => doc.steps.find((s) => s.id === id);
/** Every choice of a step, a card's actions included. */
export const flowChoices = (step: FlowStep): FlowChoice[] =>
  (step.type === 'choices' ? step.choices : step.type === 'cards' ? step.cards.flatMap((c) => c.actions) : []);
export const flowImageKeys = (doc: FlowDocument): string[] =>
  [...new Set(doc.steps.flatMap((s) => (s.type === 'cards' ? s.cards.flatMap((c) => c.image_key ?? []) : [])))];
export const flowFormIds = (doc: FlowDocument): string[] => [...new Set(doc.steps.flatMap((s) => (s.type === 'form' && s.form_id ? [s.form_id] : [])))];
export const flowArticleSlugs = (doc: FlowDocument): string[] =>
  [...new Set(doc.steps.flatMap(flowChoices).flatMap((c) => (c.action.type === 'open_article' && c.action.slug ? [c.action.slug] : [])))];

// ─── A publish ────────────────────────────────────────────────────────────

/** What the flow leans on, as it is now. */
export interface FlowReferences {
  /** `advanced_forms` is in the plan. */
  formsPlanned: boolean;
  /** The workspace's forms of placement `chat`. */
  forms: ReadonlyArray<{ id: string; enabled: boolean }>;
  /** Slugs of published articles. */
  articles: ReadonlySet<string>;
  /** Departments a visitor may choose from. */
  departments: ReadonlySet<string>;
  /** out: the plan has no AI. off: it has, but it does not answer visitors now. */
  ai: 'on' | 'off' | 'out';
  /** Likewise for tickets. */
  tickets: 'on' | 'off' | 'out';
}
export interface FlowValidation { problems: FlowIssue[]; warnings: FlowIssue[] }

/** A step's ways on, each with its place. */
function waysOf(step: FlowStep): Array<{ to: string; at: string }> {
  if ('next' in step) return [{ to: step.next, at: 'next' }];
  const place = (id: string) => (step.type === 'cards' ? `cards.${step.cards.find((c) => c.actions.some((a) => a.id === id))!.id}.${id}` : `choices.${id}`);
  return flowChoices(step).flatMap((c) => (c.action.type === 'goto' ? [{ to: c.action.step, at: place(c.id) }] : []));
}
/** Passed without the visitor doing anything; a department step is, while there is nothing to choose. */
const passes = (step: FlowStep): boolean => step.type === 'message' || step.type === 'department';
const ends = (step: FlowStep): boolean => step.type === 'ai' || step.type === 'ticket' || step.type === 'handoff' || step.type === 'finish';

/** Everything that keeps the flow from visitors, in the order of its steps. Empty `problems` = it may be published. */
export function validateFlow(doc: FlowDocument, refs: FlowReferences): FlowValidation {
  const problems: FlowIssue[] = [];
  const warnings: FlowIssue[] = [];
  const byId = new Map(doc.steps.map((s) => [s.id, s]));
  if (!doc.steps.length) return { problems: [{ problem: 'no_steps' }], warnings };
  if (!byId.has(doc.start)) problems.push({ problem: 'start_missing' });

  const forms = new Map(refs.forms.map((f) => [f.id, f.enabled]));
  const depth = new Map<string, number>();
  const queue = byId.has(doc.start) ? [doc.start] : [];
  if (queue.length) depth.set(doc.start, 0);
  for (let i = 0; i < queue.length; i += 1) {
    for (const { to } of waysOf(byId.get(queue[i])!)) {
      if (byId.has(to) && !depth.has(to)) { depth.set(to, depth.get(queue[i])! + 1); queue.push(to); }
    }
  }
  // Steps some way leads out of: backwards from those that end.
  const out = new Set(doc.steps.filter((s) => ends(s) || flowChoices(s).some((c) => c.action.type === 'handoff')).map((s) => s.id));
  for (let grew = true; grew;) {
    grew = false;
    for (const s of doc.steps) if (!out.has(s.id) && waysOf(s).some(({ to }) => out.has(to))) { out.add(s.id); grew = true; }
  }
  const afterForm = new Set<string>();
  const spread = doc.steps.flatMap((s) => (s.type === 'form' ? [s.next] : []));
  while (spread.length) {
    const id = spread.pop()!;
    if (afterForm.has(id) || !byId.has(id)) continue;
    afterForm.add(id);
    spread.push(...waysOf(byId.get(id)!).map((w) => w.to));
  }

  for (const step of doc.steps) {
    const say = (problem: FlowPublishProblem | FlowDocumentProblem, at?: string) => problems.push({ problem, step: step.id, ...(at ? { at } : {}) });
    const warn = (problem: FlowWarning, at?: string) => warnings.push({ problem, step: step.id, ...(at ? { at } : {}) });
    const optionalText = step.type === 'cards' || step.type === 'form' || step.type === 'ticket' || step.type === 'handoff';
    if (!step.text && !optionalText) say('text_required', 'text');
    const checkChoices = (choices: FlowChoice[], at: string) => {
      const labels = new Set<string>();
      for (const c of choices) {
        const place = `${at}.${c.id}`;
        if (!c.label) say('label_required', place);
        else if (labels.has(c.label)) warn('duplicate_label', place);
        labels.add(c.label);
        if (c.action.type === 'open_url' && !c.action.url) say('url_required', place);
        if (c.action.type === 'open_article' && !refs.articles.has(c.action.slug)) say('article_missing', place);
      }
    };
    if (step.type === 'choices') {
      if (!step.choices.length) say('choices_required', 'choices');
      checkChoices(step.choices, 'choices');
    }
    if (step.type === 'cards') {
      if (!step.cards.length) say('cards_required', 'cards');
      for (const card of step.cards) {
        const at = `cards.${card.id}`;
        if (!card.title) say('title_required', at);
        if (card.image_key && !card.image_alt) say('alt_required', `${at}.image`);
        if (!card.actions.length) say('actions_required', at);
        checkChoices(card.actions, at);
      }
    }
    if (step.type === 'form') {
      if (!refs.formsPlanned) say('forms_not_in_plan', 'form');
      else if (!forms.has(step.form_id)) say('form_missing', 'form');
      else if (!forms.get(step.form_id)) say('form_off', 'form');
    }
    if (step.type === 'department' && step.departments.some((d) => !refs.departments.has(d))) say('department_missing', 'departments');
    if ((step.type === 'handoff' || step.type === 'ticket') && step.department_id && !refs.departments.has(step.department_id)) say('department_missing', 'department');
    if (step.type === 'ai') {
      if (refs.ai === 'out') say('ai_not_in_plan');
      else if (refs.ai === 'off') warn('ai_off');
      if (afterForm.has(step.id)) warn('ai_after_form');
    }
    if (step.type === 'ticket') {
      if (refs.tickets === 'out') say('tickets_not_in_plan');
      else if (refs.tickets === 'off') warn('tickets_off');
    }
    for (const { to, at } of waysOf(step)) if (!byId.has(to)) say('target_missing', at);
    // Round and round without the visitor: every step of such a circle is named.
    if (passes(step)) {
      let at: FlowStep | undefined = step;
      for (let i = 0; i <= doc.steps.length && at && passes(at); i += 1) {
        at = byId.get((at as { next: string }).next);
        if (at === step) { say('auto_cycle', 'next'); break; }
      }
    }
    if (!depth.has(step.id)) { if (byId.has(doc.start)) warn('unreachable'); }
    else if (depth.get(step.id)! > FLOW_LIMITS.depth) say('too_deep');
    // A missing target is said already; without one the way would only be repeated.
    if (!out.has(step.id) && waysOf(step).every(({ to }) => byId.has(to))) say('no_way_out');
  }
  return { problems, warnings };
}

// ─── A visitor's run ──────────────────────────────────────────────────────

/** One answered step. Labels are read from the revision the run is on, but a department's, which is not in it. */
export type FlowPathEntry =
  | { step: string; choice: string }
  /** `auto`: there was nothing to choose. */
  | { step: string; department: string | null; name?: string; auto?: true }
  | { step: string; submission: string }
  /** They asked for a person here. No answer: only ever the last entry, and what "Back" takes away first. */
  | { step: string; human: true };
export type FlowPath = FlowPathEntry[];
/** The path without the wish for a person at its end. */
export function answeredPath(path: FlowPath): FlowPath {
  const last = path[path.length - 1];
  return last && 'human' in last ? path.slice(0, -1) : path;
}

/** What a run ended as; `offline` stands while the leave-a-message form is open, and stays once it is sent. */
export const FLOW_OUTCOMES = ['finished', 'human', 'offline', 'ai', 'message', 'replaced', 'ticket'] as const;
export type FlowOutcome = (typeof FLOW_OUTCOMES)[number];

/** Where a step really leads, now. */
export interface FlowWorld {
  /** The step's departments a visitor can choose from now, with their names. */
  departments(step: Extract<FlowStep, { type: 'department' }>): readonly FormOption[];
  /** The form is on, in the plan, and asks something now. */
  formAsks(formId: string): boolean;
  /** The AI answers this visitor now. */
  aiAnswers: boolean;
  /** A ticket of theirs can be opened now. */
  tickets: boolean;
}
/** `leads: 'human'`: the team is what comes next, whether anybody is there or not. */
export interface FlowPlace { step: string; path: FlowPath; leads: 'stay' | 'human' | 'finished' }

/** From `id` on, past everything that needs no visitor. What cannot be asked now leads to the team. */
function arrive(doc: FlowDocument, id: string, path: FlowPath, world: FlowWorld, from: string): FlowPlace {
  let at = id;
  let last = from;
  let walked = path;
  for (let i = 0; i <= doc.steps.length; i += 1) {
    const step = flowStep(doc, at);
    if (!step) break;
    last = step.id;
    if (step.type === 'message') { at = step.next; continue; }
    if (step.type === 'department') {
      const open = world.departments(step);
      if (open.length > 1) return { step: step.id, path: walked, leads: 'stay' };
      walked = [...walked, { step: step.id, department: open[0]?.id ?? null, ...(open[0] ? { name: open[0].label } : {}), auto: true }];
      at = step.next;
      continue;
    }
    if (step.type === 'finish') return { step: step.id, path: walked, leads: 'finished' };
    const human = step.type === 'handoff' || (step.type === 'form' && !world.formAsks(step.form_id)) || (step.type === 'ai' && !world.aiAnswers)
      || (step.type === 'ticket' && !world.tickets);
    return { step: step.id, path: walked, leads: human ? 'human' : 'stay' };
  }
  return { step: last, path: walked, leads: 'human' };
}

export const flowStart = (doc: FlowDocument, world: FlowWorld): FlowPlace => arrive(doc, doc.start, [], world, doc.start);

export type FlowAct =
  | { do: 'choose'; choice: string }
  | { do: 'department'; department_id: string }
  /** The form's answers are checked and kept by the server first; this is their row. */
  | { do: 'form'; submission: string }
  | { do: 'back' }
  | { do: 'restart' }
  | { do: 'human' };

/** Whether "Back" does something: not past a form that was sent, and not before the first answer. */
export function canGoBack(path: FlowPath): boolean {
  for (let i = path.length - 1; i >= 0; i -= 1) {
    if ('submission' in path[i]) return false;
    if (!('auto' in path[i])) return true;
  }
  return false;
}

/** Standing on a step that was reached before: a flow that had finished there still has. */
export const flowStands = (doc: FlowDocument, now: { step: string; path: FlowPath }): FlowPlace =>
  ({ step: now.step, path: now.path, leads: flowStep(doc, now.step)?.type === 'finish' ? 'finished' : 'stay' });

/** Whether an act begins the flow again. */
export const flowRestarts = (doc: FlowDocument, step: string, act: { do: string; choice?: string }): boolean =>
  act.do === 'restart' || (act.do === 'choose' && flowChoices(flowStep(doc, step) ?? { id: '', text: '', type: 'finish' }).some((c) => c.id === act.choice && c.action.type === 'restart'));

/**
 * What the team keeps reading once the flow began again: the answers that led
 * to a form that was sent, after those of earlier rounds. The rest was only
 * looked at. The oldest go first when there are too many.
 */
export function flowEarlier(earlier: FlowPath, path: FlowPath): FlowPath {
  let sent = path.length;
  while (sent && !('submission' in path[sent - 1])) sent -= 1;
  return sent ? [...earlier, ...path.slice(0, sent)].slice(-(FLOW_LIMITS.path + FLOW_LIMITS.steps)) : earlier;
}

/** Where an act leads, or null when it is not one of the step's. */
export function applyFlowAct(doc: FlowDocument, now: { step: string; path: FlowPath }, act: FlowAct, world: FlowWorld): FlowPlace | null {
  if (act.do === 'restart') return flowStart(doc, world);
  const answered = answeredPath(now.path);
  if (act.do === 'human') return { step: now.step, path: [...answered, { step: now.step, human: true }], leads: 'human' };
  if (act.do === 'back') {
    if (!canGoBack(now.path)) return null;
    const path = [...now.path];
    while (path.length && 'auto' in path[path.length - 1]) path.pop();
    const { step } = path.pop()!;
    return flowStands(doc, { step, path });
  }
  const step = flowStep(doc, now.step);
  if (!step) return null;
  const go = (entry: FlowPathEntry, to: string): FlowPlace => {
    const path = [...answered, entry];
    return path.length >= FLOW_LIMITS.path ? { step: step.id, path, leads: 'human' } : arrive(doc, to, path, world, step.id);
  };
  if (act.do === 'choose') {
    const choice = flowChoices(step).find((c) => c.id === act.choice);
    if (!choice) return null;
    switch (choice.action.type) {
      case 'goto': return go({ step: step.id, choice: choice.id }, choice.action.step);
      case 'handoff': return { step: step.id, path: [...answered, { step: step.id, choice: choice.id }], leads: 'human' };
      case 'restart': return flowStart(doc, world);
      default: return null;
    }
  }
  if (act.do === 'department') {
    const chosen = step.type === 'department' ? world.departments(step).find((d) => d.id === act.department_id) : undefined;
    return chosen && step.type === 'department' ? go({ step: step.id, department: chosen.id, name: chosen.label }, step.next) : null;
  }
  return step.type === 'form' ? go({ step: step.id, submission: act.submission }, step.next) : null;
}

/** The department a run's conversation goes to: the step's own (a hand-over's, a ticket's), else the last one chosen. */
export function flowDepartment(doc: FlowDocument, now: { step: string; path: FlowPath }): string | null {
  const step = flowStep(doc, now.step);
  if ((step?.type === 'handoff' || step?.type === 'ticket') && step.department_id) return step.department_id;
  for (let i = now.path.length - 1; i >= 0; i -= 1) { const entry = now.path[i]; if ('department' in entry && entry.department) return entry.department; }
  return null;
}

/** A path as it was stored; one that is not whole is none. */
export function readFlowPath(stored: unknown): FlowPath {
  // The departments that were passed come on top of the answers.
  if (!Array.isArray(stored) || stored.length > FLOW_LIMITS.path + FLOW_LIMITS.steps) return [];
  const out: FlowPath = [];
  for (const raw of stored) {
    if (!isRecord(raw) || typeof raw.step !== 'string') return [];
    if (typeof raw.choice === 'string') out.push({ step: raw.step, choice: raw.choice });
    else if (typeof raw.submission === 'string') out.push({ step: raw.step, submission: raw.submission });
    else if (raw.human === true) out.push({ step: raw.step, human: true });
    else if (typeof raw.department === 'string' || raw.department === null) {
      out.push({ step: raw.step, department: raw.department as string | null, ...(typeof raw.name === 'string' ? { name: raw.name } : {}), ...(raw.auto === true ? { auto: true as const } : {}) });
    } else return [];
  }
  return out;
}

// ─── What a visitor gets ──────────────────────────────────────────────────

/** `url`: a page the widget opens; `article`: one it shows. Neither is sent to the server. */
export interface PublicFlowChoice { id: string; label: string; url?: string; article?: string }
export interface PublicFlowCard { id: string; title: string; body?: string; image?: { src: string; alt: string }; actions: PublicFlowChoice[] }
/** `chosen`: the label of what was picked; only the last block, without one, can still be answered. */
export type FlowBlock = { step: string; text: string } & (
  | { type: 'message' | 'ai' | 'ticket' | 'handoff' | 'finish' }
  | { type: 'choices'; style: FlowChoiceStyle; choices: PublicFlowChoice[]; chosen?: string }
  | { type: 'cards'; cards: PublicFlowCard[]; chosen?: string }
  | { type: 'form'; form?: PublicForm; sent?: true }
  | { type: 'department'; departments: FormOption[]; chosen?: string }
);

export interface FlowState {
  run_id: string;
  flow_id: string;
  /** Counts every move; an act names the one it was made on. */
  step: number;
  /** The step's id the run stands on; an act names it too. */
  node: string;
  status: 'active' | 'ended';
  outcome: FlowOutcome | null;
  blocks: FlowBlock[];
  can_back: boolean;
  conversation_id: string | null;
  department_id: string | null;
}

export interface FlowViewContext {
  text?: (itemId: string, field: string, original: string) => string;
  /** An uploaded picture's address, or none. */
  imageUrl(key: string): string | null | undefined;
  /** An article is published now. */
  article(slug: string): boolean;
  departments: FlowWorld['departments'];
  /** The form as this visitor is asked it now, only for the step they stand on. */
  form?: PublicForm | null;
}

/** The registry's item of a step's texts (kind `widget_flow`): fields `text`, `c.<choice>`, `t.<card>`, `b.<card>`, `a.<card>`. */
export const flowStepItemId = (flowId: string, stepId: string): string => `${flowId}.${stepId}`;

/** Everything the visitor has seen, in order; the last one is where they stand. */
export function flowBlocks(flowId: string, doc: FlowDocument, now: { step: string; path: FlowPath }, context: FlowViewContext): FlowBlock[] {
  const text = (step: string, field: string, original: string) =>
    (original && context.text ? context.text(flowStepItemId(flowId, step), field, original) : original);
  const block = (step: FlowStep, entry?: FlowPathEntry): FlowBlock => {
    const base = { step: step.id, text: text(step.id, 'text', step.text) };
    const choice = (c: FlowChoice): PublicFlowChoice[] => {
      if (c.action.type === 'open_article' && !context.article(c.action.slug)) return [];
      return [{
        id: c.id, label: text(step.id, `c.${c.id}`, c.label),
        ...(c.action.type === 'open_url' ? { url: c.action.url } : {}), ...(c.action.type === 'open_article' ? { article: c.action.slug } : {}),
      }];
    };
    const picked = entry && 'choice' in entry ? flowChoices(step).find((c) => c.id === entry.choice) : undefined;
    const chosen = picked ? { chosen: text(step.id, `c.${picked.id}`, picked.label) } : {};
    switch (step.type) {
      case 'choices': return { ...base, type: 'choices', style: step.style, choices: step.choices.flatMap(choice), ...chosen };
      case 'cards': return {
        ...base, type: 'cards', ...chosen, cards: step.cards.map((card) => {
          const src = card.image_key ? context.imageUrl(card.image_key) : null;
          return {
            id: card.id, title: text(step.id, `t.${card.id}`, card.title), ...(card.body ? { body: text(step.id, `b.${card.id}`, card.body) } : {}),
            ...(src ? { image: { src, alt: text(step.id, `a.${card.id}`, card.image_alt ?? '') } } : {}), actions: card.actions.flatMap(choice),
          };
        }),
      };
      case 'form': return { ...base, type: 'form', ...(entry ? { sent: true as const } : context.form ? { form: context.form } : {}) };
      case 'department': return {
        ...base, type: 'department', departments: entry ? [] : context.departments(step).map((d) => ({ id: d.id, label: d.label })),
        ...(entry && 'department' in entry && entry.name ? { chosen: entry.name } : {}),
      };
      default: return { ...base, type: step.type };
    }
  };
  const out: FlowBlock[] = [];
  const path = answeredPath(now.path);
  let at = doc.start;
  let read = 0;
  // Every turn passes a message (never twice without an answer: auto_cycle) or uses an entry.
  for (let i = 0; i <= (doc.steps.length + 1) * (path.length + 1); i += 1) {
    const step = flowStep(doc, at);
    if (!step) break;
    const entry = path[read];
    if (entry && entry.step === step.id) {
      read += 1;
      if (!('auto' in entry)) out.push(block(step, entry));
      const action = 'choice' in entry ? flowChoices(step).find((c) => c.id === entry.choice)?.action : undefined;
      const next = action ? (action.type === 'goto' ? action.step : '') : 'next' in step ? step.next : '';
      if (!next || (read === path.length && now.step === step.id && (read >= FLOW_LIMITS.path || !flowRepeats(doc, next, step.id)))) break;
      at = next;
      continue;
    }
    out.push(block(step));
    if (step.id === now.step && read === path.length) break;
    if (step.type !== 'message') break;
    at = step.next;
  }
  return out;
}
/** Whether messages alone lead from `from` back to `step` (a menu that is shown again after its answer). */
function flowRepeats(doc: FlowDocument, from: string, step: string): boolean {
  let at = flowStep(doc, from);
  for (let i = 0; i <= doc.steps.length && at; i += 1) {
    if (at.id === step) return true;
    if (at.type !== 'message') return false;
    at = flowStep(doc, at.next);
  }
  return false;
}

// ─── What the team reads ──────────────────────────────────────────────────

export interface FlowAnswerLine { step: string; question: string; answer: string }

/** Each question with what was picked; a sent form stands in the thread by itself. */
export function flowAnswerLines(flowId: string, doc: FlowDocument, path: FlowPath, text?: FlowViewContext['text']): FlowAnswerLine[] {
  return path.flatMap((entry): FlowAnswerLine[] => {
    const step = flowStep(doc, entry.step);
    if (!step || 'submission' in entry || 'auto' in entry || 'human' in entry) return [];
    const say = (field: string, original: string) => (original && text ? text(flowStepItemId(flowId, step.id), field, original) : original);
    const picked = 'choice' in entry ? flowChoices(step).find((c) => c.id === entry.choice) : undefined;
    const answer = picked ? say(`c.${picked.id}`, picked.label) : 'department' in entry ? entry.name ?? '' : '';
    return answer ? [{ step: step.id, question: say('text', step.text), answer }] : [];
  });
}

/** The last thing the visitor picked, in their words; '' when nothing was, or a form came after it. */
export function flowLastAnswer(lines: readonly FlowAnswerLine[], path: FlowPath): string {
  const answered = answeredPath(path);
  const last = answered[answered.length - 1];
  return last && !('submission' in last) ? lines[lines.length - 1]?.answer ?? '' : '';
}

/** The summary row's body: a title, then one line per answer (its question first, cut to one line). Never empty. */
export function flowSummaryBody(title: string, lines: readonly FlowAnswerLine[]): string {
  const rows = lines.map(({ question, answer }) => {
    const asked = [...question.replace(/\s+/g, ' ').trim()];
    const short = asked.length > 120 ? `${asked.slice(0, 119).join('')}…` : asked.join('');
    return !short ? answer : /[?؟!:：？]$/.test(short) ? `${short} ${answer}` : `${short}: ${answer}`;
  });
  return [title, ...rows].join('\n');
}
