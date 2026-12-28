/** A guided flow as it is being edited (FlowEditor): its new parts, what is wrong with it and where. */
import {
  FLOW_LIMITS, cleanFlowDocument, flowChoices, flowStep, validateFlow,
  type FlowAction, type FlowCard, type FlowChoice, type FlowDocument, type FlowReferences, type FlowStep, type FlowStepType,
} from '../../../shared/widgetFlows';
import { newFormId } from '../../../shared/widgetForms';
import type { FlowDraftIssue } from '@/lib/widget-flows-api';

/** An id no other part of its kind has. */
export function freshId(taken: Iterable<string>): string {
  const used = new Set(taken);
  let id = '';
  do id = newFormId(crypto.getRandomValues(new Uint8Array(10))); while (used.has(id));
  return id;
}

const NOWHERE: FlowAction = { type: 'goto', step: '' };
export const newChoice = (taken: Iterable<string>): FlowChoice => ({ id: freshId(taken), label: '', action: NOWHERE });
export function newCard(step: FlowStep): FlowCard {
  const cards = step.type === 'cards' ? step.cards : [];
  return { id: freshId(cards.map((c) => c.id)), title: '', actions: [newChoice(flowChoices(step).map((c) => c.id))] };
}

/** A step of a kind, its id and text kept where there is one; what the new kind has too (its choices, its next step) stays. */
export function stepOf(type: FlowStepType, from: Pick<FlowStep, 'id'> & Partial<FlowStep>): FlowStep {
  const base = { id: from.id, text: from.text ?? '' };
  const next = 'next' in from && from.next ? from.next : '';
  switch (type) {
    case 'message': return { ...base, type, next };
    case 'form': return { ...base, type, form_id: '', next };
    case 'department': return { ...base, type, departments: [], next };
    case 'ticket':
    case 'handoff': return { ...base, type, department_id: 'department_id' in from && from.department_id ? from.department_id : '' };
    case 'choices': {
      const first = newChoice([]);
      return { ...base, type, style: 'quick', choices: next ? [{ ...first, action: { type: 'goto', step: next } }] : [first, newChoice([first.id])] };
    }
    case 'cards': return { ...base, type, cards: [newCard({ ...base, type, cards: [] })] };
    default: return { ...base, type };
  }
}
export const newStep = (type: FlowStepType, doc: FlowDocument): FlowStep => stepOf(type, { id: freshId(doc.steps.map((s) => s.id)) });

/** What a change of its kind, or its removal, would take from the owner. */
export const stepIsFilled = (step: FlowStep): boolean => !!step.text.trim()
  || (step.type === 'cards' && step.cards.some((c) => c.title.trim() || c.body || c.image_key)) || flowChoices(step).some((c) => c.label.trim())
  || (step.type === 'form' && !!step.form_id) || (step.type === 'department' && step.departments.length > 0);

/** Every way that leads to `id` leads nowhere. */
function withoutTarget(step: FlowStep, id: string): FlowStep {
  const choice = (c: FlowChoice): FlowChoice => (c.action.type === 'goto' && c.action.step === id ? { ...c, action: NOWHERE } : c);
  if ('next' in step) return step.next === id ? { ...step, next: '' } : step;
  if (step.type === 'choices') return { ...step, choices: step.choices.map(choice) };
  return step.type === 'cards' ? { ...step, cards: step.cards.map((c) => ({ ...c, actions: c.actions.map(choice) })) } : step;
}
export function withoutStep(doc: FlowDocument, id: string): FlowDocument {
  const steps = doc.steps.filter((s) => s.id !== id).map((s) => withoutTarget(s, id));
  return { ...doc, steps, start: doc.start === id ? steps[0]?.id ?? '' : doc.start };
}
/** `step` after the one named (or at the end); the first one of a flow is where it starts. */
export function withStep(doc: FlowDocument, step: FlowStep, after?: string): FlowDocument {
  const at = after ? doc.steps.findIndex((s) => s.id === after) + 1 : 0;
  const steps = [...doc.steps];
  steps.splice(at || steps.length, 0, step);
  return { ...doc, steps, start: flowStep(doc, doc.start) ? doc.start : step.id };
}
export const withStepChanged = (doc: FlowDocument, step: FlowStep): FlowDocument => ({ ...doc, steps: doc.steps.map((s) => (s.id === step.id ? step : s)) });

export const roomForStep = (doc: FlowDocument): boolean => doc.steps.length < FLOW_LIMITS.steps;

/** The first words of a step, or the name of its kind. */
export function stepName(step: FlowStep, kind: string): string {
  const text = step.text.replace(/\s+/g, ' ').trim();
  const words = [...text];
  return !text ? kind : words.length > 40 ? `${words.slice(0, 39).join('')}…` : text;
}

/**
 * What keeps the draft from being saved, by the server's own rule
 * (cleanFlowDocument, which names one problem at a time): each step by
 * itself, then the flow as a whole.
 */
export function draftProblems(doc: FlowDocument, workspaceId: string): FlowDraftIssue[] {
  const problems: FlowDraftIssue[] = [];
  for (const step of doc.steps) {
    const read = cleanFlowDocument({ v: 1, start: '', steps: [step] }, workspaceId);
    if (read.ok === false) problems.push({ problem: read.problem, step: read.step ?? step.id, at: read.at });
  }
  const whole = cleanFlowDocument(doc, workspaceId);
  if (whole.ok === false && !(whole.step && problems.some((p) => p.step === whole.step))) problems.push({ problem: whole.problem, step: whole.step, at: whole.at });
  return problems;
}

/** What the page knows of what a flow leans on; undefined while it is on its way or could not be read. */
export interface KnownReferences {
  formsPlanned?: boolean;
  forms?: FlowReferences['forms'];
  articles?: readonly string[];
  departments?: readonly string[];
  ai?: FlowReferences['ai'];
  tickets?: FlowReferences['tickets'];
}

/** Everything that keeps the flow from visitors. What is not known yet is no problem: the server decides. */
export function publishIssues(doc: FlowDocument, known: KnownReferences): { problems: FlowDraftIssue[]; warnings: FlowDraftIssue[] } {
  return validateFlow(doc, {
    formsPlanned: known.formsPlanned ?? true,
    forms: known.forms ?? doc.steps.flatMap((s) => (s.type === 'form' && s.form_id ? [{ id: s.form_id, enabled: true }] : [])),
    articles: new Set(known.articles ?? doc.steps.flatMap(flowChoices).flatMap((c) => (c.action.type === 'open_article' && c.action.slug ? [c.action.slug] : []))),
    departments: new Set(known.departments ?? doc.steps.flatMap((s) => (s.type === 'department' ? s.departments : (s.type === 'handoff' || s.type === 'ticket') && s.department_id ? [s.department_id] : []))),
    ai: known.ai ?? 'on',
    tickets: known.tickets ?? 'on',
  });
}
