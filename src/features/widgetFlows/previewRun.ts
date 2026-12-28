/**
 * A visitor's way through the draft, for the preview: the same rules the
 * server walks a flow by (shared/widgetFlows.ts), over what was pressed so
 * far. Pressed again from the start after each edit, so what is on the screen
 * is always the draft as it is now. Nothing is asked or written.
 */
import {
  applyFlowAct, canGoBack, flowBlocks, flowStart, flowStep,
  type FlowAct, type FlowBlock, type FlowDocument, type FlowOutcome, type FlowPlace, type FlowState, type FlowWorld,
} from '../../../shared/widgetFlows';
import { publicForm, type FormDocument, type FormOption, type PublicForm } from '../../../shared/widgetForms';

export type PreviewAct = Extract<FlowAct, { do: 'choose' | 'department' | 'human' }> | { do: 'form' } | { do: 'ticket' };

export interface PreviewWorld {
  /** The departments a visitor can choose from. */
  departments: readonly FormOption[];
  /** The forms for the chat that are on and in the plan. */
  forms: ReadonlyMap<string, FormDocument>;
  attachments: boolean;
  aiAnswers: boolean;
  tickets: boolean;
  articles: ReadonlySet<string>;
  images: Readonly<Record<string, string>>;
}

/** What the panel says under the preview: where the visitor is taken from here. */
export type PreviewNote = 'unfinished' | 'human' | 'finished' | 'ai' | 'ticket' | 'ticketSent' | 'formSent';
export interface PreviewRun { state: FlowState; /** Those of `acts` the draft still allows. */ acts: PreviewAct[]; note: PreviewNote | null }

export function previewRun(doc: FlowDocument, acts: readonly PreviewAct[], world: PreviewWorld): PreviewRun | null {
  if (!flowStep(doc, doc.start)) return null;
  const formOf = (id: string): PublicForm | null => {
    const document = world.forms.get(id);
    const form = document && publicForm({ id, revision: 1, document }, { attachments: world.attachments, departments: world.departments });
    return form?.fields.length ? form : null;
  };
  const rules = (sent: boolean): FlowWorld => ({
    departments: (step) => world.departments.filter((d) => !step.departments.length || step.departments.includes(d.id)),
    formAsks: (id) => !!formOf(id),
    // Once a form was sent a person has the conversation.
    aiAnswers: world.aiAnswers && !sent,
    tickets: world.tickets,
  });
  let place: FlowPlace = flowStart(doc, rules(false));
  let before: string | null = null;
  let handed = false;
  let formSent = false;
  let ticketSent = false;
  const done: PreviewAct[] = [];
  for (const act of acts) {
    if (ticketSent || (place.leads !== 'stay' && !(place.leads === 'finished' && act.do === 'human'))) break;
    if (act.do === 'ticket') {
      // Sent, a ticket ends the flow: no step follows it.
      if (flowStep(doc, place.step)?.type !== 'ticket') break;
      ticketSent = true;
      done.push(act);
      continue;
    }
    const sent = act.do === 'form' || place.path.some((entry) => 'submission' in entry);
    const choice = act.do === 'choose' ? act.choice : null;
    const next = applyFlowAct(doc, place, act.do === 'form' ? { do: 'form', submission: 'preview' } : act, rules(sent));
    if (!next) break;
    before = place.step;
    handed = act.do === 'human' || (choice !== null && handsOff(doc, place.step, choice));
    formSent = act.do === 'form';
    place = next;
    done.push(act);
  }
  const at = flowStep(doc, place.step);
  // The way ran out: a target the draft does not have yet.
  const unfinished = place.leads === 'human' && !handed
    && (!at || at.type === 'message' || at.type === 'department' || at.type === 'choices' || at.type === 'cards' || (formSent && at.id === before));
  const outcome: FlowOutcome | null = ticketSent ? 'ticket' : place.leads === 'stay' ? null : place.leads === 'finished' ? 'finished' : 'human';
  const blocks: FlowBlock[] = flowBlocks('preview', doc, place, {
    imageUrl: (key) => world.images[key],
    article: (slug) => world.articles.has(slug),
    departments: rules(false).departments,
    form: at?.type === 'form' && place.leads === 'stay' ? formOf(at.form_id) : null,
  });
  const note: PreviewNote | null = unfinished ? 'unfinished' : outcome === 'ticket' ? 'ticketSent' : outcome === 'finished' ? 'finished' : outcome === 'human' ? 'human'
    : at?.type === 'ai' || at?.type === 'ticket' ? at.type : formSent ? 'formSent' : null;
  return {
    acts: done, note,
    state: {
      run_id: 'preview', flow_id: 'preview', step: done.length, node: place.step, status: outcome ? 'ended' : 'active', outcome, blocks,
      can_back: !outcome && canGoBack(place.path), conversation_id: null, department_id: null,
    },
  };
}

function handsOff(doc: FlowDocument, step: string, choice: string): boolean {
  const at = flowStep(doc, step);
  const all = at?.type === 'choices' ? at.choices : at?.type === 'cards' ? at.cards.flatMap((c) => c.actions) : [];
  return all.find((c) => c.id === choice)?.action.type === 'handoff';
}

/** What the module's press makes of what was pressed so far. */
export function pressed(acts: readonly PreviewAct[], act: FlowAct | { do: 'form' } | { do: 'ticket' }): PreviewAct[] {
  if (act.do === 'restart') return [];
  if (act.do === 'back') return acts.slice(0, -1);
  return [...acts, act.do === 'form' ? { do: 'form' } : act];
}
