/** The example flows of the empty list: drafts in the panel's language, whole enough to be published as they are. */
import type { FlowDocument, FlowStep } from '../../../shared/widgetFlows';
import { freshId } from './flowDraft';
import type { FlowWords } from './words';

export const FLOW_EXAMPLES = ['returns', 'support'] as const;
export type FlowExample = (typeof FLOW_EXAMPLES)[number];

export function exampleFlow(example: FlowExample, w: FlowWords): { name: string; draft: FlowDocument } {
  const say = (key: string) => w(`examples.${example}.${key}`);
  const taken: string[] = [];
  const id = () => { const next = freshId(taken); taken.push(next); return next; };
  const to = (label: string, step: string) => ({ id: id(), label: say(label), action: { type: 'goto' as const, step } });
  const steps: FlowStep[] = [];
  if (example === 'returns') {
    const [hello, size, damaged, team, bye] = [id(), id(), id(), id(), id()];
    steps.push(
      { id: hello, type: 'choices', style: 'quick', text: say('hello'), choices: [to('size', size), to('damaged', damaged), to('other', team)] },
      { id: size, type: 'choices', style: 'quick', text: say('sizeText'), choices: [to('yes', team), to('no', bye)] },
      { id: damaged, type: 'message', text: say('damagedText'), next: team },
      { id: team, type: 'handoff', text: say('team'), department_id: '' },
      { id: bye, type: 'finish', text: say('bye') },
    );
  } else {
    const [hello, department, team] = [id(), id(), id()];
    steps.push(
      { id: hello, type: 'choices', style: 'quick', text: say('hello'), choices: [to('broken', department), to('setup', department), to('question', department)] },
      { id: department, type: 'department', text: say('department'), departments: [], next: team },
      { id: team, type: 'handoff', text: say('team'), department_id: '' },
    );
  }
  return { name: say('name'), draft: { v: 1, start: steps[0].id, steps } };
}
