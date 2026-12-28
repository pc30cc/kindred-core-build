/** What the parts of a step's card share: what they are given, and where each problem is said (`data-flow-at`). */
import type { FlowDraftIssue, FlowProblem } from '@/lib/widget-flows-api';
import type { FormOption } from '../../../shared/widgetForms';
import type { FlowDocument, FlowStep, FlowStepType } from '../../../shared/widgetFlows';
import { problemWords, type FlowWords } from './words';

/** What every part of a step is given. */
export interface StepContext {
  workspaceId: string;
  /** Null: the flow is not on the server (it was deleted), so nothing can be uploaded for it. */
  flowId: string | null;
  doc: FlowDocument;
  w: FlowWords;
  readOnly: boolean;
  /** The problems said now, of this step. */
  issues: readonly FlowDraftIssue[];
  articles: readonly { slug: string; title: string }[] | undefined;
  departments: readonly FormOption[] | undefined;
  images: Readonly<Record<string, string>>;
  /** A new step after this one; `build` gives this step with its id in place. */
  onNewStep: (type: FlowStepType, build: (id: string) => FlowStep) => void;
  onPicture: (cardId: string, image: { key: string; url: string }) => void;
}

/** Problems of where a button leads, not of its words. */
const OF_TARGET: ReadonlySet<FlowProblem> = new Set<FlowProblem>(['target_missing', 'url_required', 'url_invalid', 'article_missing']);

/** Problems of a list as a whole. */
export const OF_LIST: ReadonlySet<FlowProblem> = new Set<FlowProblem>(['choices_required', 'too_many_choices', 'actions_required', 'too_many_actions']);

/** The places of a step, in the order they are looked for: `data-flow-at` of what a problem is about. */
export function placesOf({ problem, at }: FlowDraftIssue): string[] {
  if (!at) return ['text'];
  const part = problem === 'url_required' || problem === 'url_invalid' ? 'url' : problem === 'article_missing' ? 'article'
    : problem === 'target_missing' ? 'to' : problem === 'alt_required' ? 'alt' : problem === 'actions_required' ? 'actions' : '';
  return part ? [`${at}:${part}`, at] : [at];
}

/** `ofTarget`: only what is wrong with where it leads, or only the rest. */
export const wordsOf = ({ issues, w }: StepContext, at: string, ofTarget?: boolean): string | null => {
  const found = issues.find((i) => i.at === at && (ofTarget === undefined || OF_TARGET.has(i.problem) === ofTarget));
  return found ? problemWords(w, found.problem) : null;
};

export const problemAt = (context: StepContext, at: string) => wordsOf(context, at);

/** The words of a choice, and of a card's button. */
export const CHOICE_WORDS = { label: 'choice.label', goes: 'choice.goes', url: 'choice.url', article: 'choice.article', add: 'choice.add', remove: 'choice.remove', up: 'choice.up', down: 'choice.down' };
export const CARD_WORDS = { label: 'card.action', goes: 'card.actionGoes', url: 'card.actionUrl', article: 'card.actionArticle', add: 'card.addAction', remove: 'card.removeAction', up: 'card.actionUp', down: 'card.actionDown' };
