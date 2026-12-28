/** The draft's own rules (flowDraft.ts), the examples, the preview's way through a flow, and the words of the screens. */
import { describe, expect, it } from 'vitest';
import { widgetFlowsEn, widgetFlowsFa, widgetFlowsTr } from '@/i18n/widgetFlows';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { draftProblems, publishIssues, stepOf, withStep, withoutStep } from '@/features/widgetFlows/flowDraft';
import { FLOW_EXAMPLES, exampleFlow } from '@/features/widgetFlows/flowTemplates';
import { pressed, previewRun, type PreviewAct, type PreviewWorld } from '@/features/widgetFlows/previewRun';
import { cleanFlowDocument, FLOW_DOCUMENT_PROBLEMS, FLOW_OUTCOMES, FLOW_PUBLISH_PROBLEMS, FLOW_STEP_TYPES, FLOW_WARNINGS, type FlowDocument } from '../../../../shared/widgetFlows';
import { FORM, HELP, SALES, WS, aDocument } from './harness';

const world = (patch: Partial<PreviewWorld> = {}): PreviewWorld => ({
  departments: [{ id: SALES, label: 'Sales' }, { id: HELP, label: 'Support' }], attachments: false, aiAnswers: true, tickets: true, articles: new Set(['returns']), images: {},
  forms: new Map([[FORM, { title: '', intro: '', fields: [{ id: 'aaaaaaaa', type: 'short_text', label: 'Order', state: 'required' }] }]]), ...patch,
});
const go = (doc: FlowDocument, acts: PreviewAct[], w = world()) => previewRun(doc, acts, w)!;
const kinds = (doc: FlowDocument, acts: PreviewAct[], w = world()) => go(doc, acts, w).state.blocks.map((b) => b.type);

describe('the draft', () => {
  it('says every problem that keeps it from being saved, each in its step', () => {
    const doc = aDocument();
    doc.steps[1].text = 'x'.repeat(1001);
    doc.steps[0] = { ...doc.steps[0], choices: [{ id: 'sizeaa', label: 'Page', action: { type: 'open_url', url: 'http://shop.example' } }] } as never;
    expect(draftProblems(doc, WS)).toEqual([
      { problem: 'url_invalid', step: 'hello1', at: 'choices.sizeaa' }, { problem: 'too_long', step: 'teamaa', at: 'text' },
    ]);
    expect(draftProblems(aDocument(), WS)).toEqual([]);
  });

  it('a step that goes takes every way to it along, and the first one hands its place on', () => {
    const doc = withoutStep(aDocument(), 'hello1');
    expect(doc.start).toBe('teamaa');
    const cards = stepOf('cards', { id: 'cardsa' });
    const linked = withStep(aDocument(), { ...cards, cards: [{ ...(cards as { cards: { id: string }[] }).cards[0], actions: [{ id: 'pickaa', label: 'x', action: { type: 'goto', step: 'byeaaa' } }] }] } as never, 'hello1');
    expect(linked.steps.map((s) => s.id)).toEqual(['hello1', 'cardsa', 'teamaa', 'byeaaa']);
    expect(JSON.stringify(withoutStep(linked, 'byeaaa'))).not.toContain('byeaaa');
  });

  it('every new step is one the server takes as a draft', () => {
    for (const type of FLOW_STEP_TYPES) {
      const step = stepOf(type, { id: 'stepaa', text: 'kept' });
      expect(cleanFlowDocument({ v: 1, start: 'stepaa', steps: [step] }, WS), type).toEqual({ ok: true, value: { v: 1, start: 'stepaa', steps: [step] } });
    }
  });

  it('a hand-over and a ticket keep the department when one becomes the other', () => {
    const team = { ...stepOf('handoff', { id: 'stepaa', text: 'One moment' }), department_id: SALES };
    const ticket = stepOf('ticket', team);
    expect(ticket).toEqual({ id: 'stepaa', type: 'ticket', text: 'One moment', department_id: SALES });
    expect(stepOf('handoff', ticket)).toEqual(team);
  });

  it('a ticket step: not in the plan keeps the flow from visitors, off is only said, and its department must be one of theirs', () => {
    const doc: FlowDocument = { v: 1, start: 'ticket', steps: [{ id: 'ticket', type: 'ticket', text: '', department_id: SALES }] };
    const known = { departments: [SALES] };
    expect(publishIssues(doc, known)).toEqual({ problems: [], warnings: [] });
    expect(publishIssues(doc, { ...known, tickets: 'off' })).toMatchObject({ problems: [], warnings: [{ problem: 'tickets_off', step: 'ticket' }] });
    expect(publishIssues(doc, { ...known, tickets: 'out' })).toMatchObject({ problems: [{ problem: 'tickets_not_in_plan', step: 'ticket' }], warnings: [] });
    expect(publishIssues(doc, { departments: [HELP], tickets: 'on' })).toMatchObject({ problems: [{ problem: 'department_missing', step: 'ticket', at: 'department' }] });
  });

  it.each([['en', widgetFlowsEn], ['fa', widgetFlowsFa], ['tr', widgetFlowsTr]] as const)('the examples can be published as they are (%s)', (_locale, words) => {
    const w = (key: string) => key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], words) as string;
    for (const example of FLOW_EXAMPLES) {
      const { draft } = exampleFlow(example, w);
      expect(draftProblems(draft, WS)).toEqual([]);
      expect(publishIssues(draft, { formsPlanned: false, forms: [], articles: [], departments: [], ai: 'out' })).toEqual({ problems: [], warnings: [] });
    }
  });
});

describe('the preview’s way through', () => {
  it('goes where the choices lead, back, and to the end', () => {
    const start = go(aDocument(), []);
    expect(start.state).toMatchObject({ node: 'hello1', can_back: false, status: 'active' });
    const end = go(aDocument(), pressed(start.acts, { do: 'choose', choice: 'nothin' }));
    expect(end.state).toMatchObject({ status: 'ended', outcome: 'finished' });
    expect(end.note).toBe('finished');
    expect(go(aDocument(), [{ do: 'choose', choice: 'sizeaa' }]).note).toBe('human');
    // A flow that finished may still lead to a person, as for a visitor.
    const over = go(aDocument(), pressed(end.acts, { do: 'human' }));
    expect(over).toMatchObject({ note: 'human', state: { outcome: 'human', step: end.acts.length + 1 } });
    expect(pressed(end.acts, { do: 'back' })).toEqual([]);
    expect(pressed(end.acts, { do: 'restart' })).toEqual([]);
  });

  it('keeps the place while the text is edited, and drops only what the draft no longer has', () => {
    const doc: FlowDocument = { v: 1, start: 'hello1', steps: [
      { id: 'hello1', type: 'choices', style: 'quick', text: 'A', choices: [{ id: 'nextaa', label: 'On', action: { type: 'goto', step: 'second' } }] },
      { id: 'second', type: 'choices', style: 'quick', text: 'B', choices: [{ id: 'handaa', label: 'Team', action: { type: 'handoff' } }] },
    ] };
    const acts: PreviewAct[] = [{ do: 'choose', choice: 'nextaa' }];
    expect(go({ ...doc, steps: [doc.steps[0], { ...doc.steps[1], text: 'Changed' }] }, acts).state.node).toBe('second');
    const without = { ...doc, steps: [{ ...doc.steps[0], choices: [] } as never, doc.steps[1]] };
    expect(go(without, acts)).toMatchObject({ acts: [], state: { node: 'hello1' } });
  });

  it('says where the draft leads nowhere yet, which is not the team', () => {
    const doc = aDocument();
    (doc.steps[0] as { choices: { action: unknown }[] }).choices[0].action = { type: 'goto', step: '' };
    expect(go(doc, [{ do: 'choose', choice: 'sizeaa' }]).note).toBe('unfinished');
    expect(go({ v: 1, start: 'msgaaa', steps: [{ id: 'msgaaa', type: 'message', text: 'Hi', next: '' }] }, []).note).toBe('unfinished');
    expect(previewRun({ v: 1, start: '', steps: [] }, [], world())).toBeNull();
  });

  it('forms, departments and the AI as visitors have them now', () => {
    const doc: FlowDocument = { v: 1, start: 'formaa', steps: [
      { id: 'formaa', type: 'form', text: 'Fill in', form_id: FORM, next: 'deptaa' }, { id: 'deptaa', type: 'department', text: 'Who?', departments: [], next: 'aiaaaa' }, { id: 'aiaaaa', type: 'ai', text: 'Ask away' },
    ] };
    expect(kinds(doc, [])).toContain('form');
    expect(go(doc, [{ do: 'form' }])).toMatchObject({ note: 'formSent', state: { node: 'deptaa' } });
    // A form that cannot be filled in leads to the team; one department is no question.
    expect(go(doc, [], world({ forms: new Map() })).note).toBe('human');
    const from = { ...doc, start: 'deptaa' };
    expect(go(from, [], world({ departments: [{ id: SALES, label: 'Sales' }] })).state.node).toBe('aiaaaa');
    expect(go(from, [], world({ departments: [] })).note).toBe('ai');
    // After a form a person has the conversation.
    expect(go(doc, [{ do: 'form' }, { do: 'department', department_id: SALES }]).note).toBe('human');
  });

  it('a ticket waits for its button, and once sent the flow is over; while tickets are off the team has it', () => {
    const doc: FlowDocument = { v: 1, start: 'hello1', steps: [
      { id: 'hello1', type: 'choices', style: 'quick', text: 'A', choices: [{ id: 'nextaa', label: 'A ticket', action: { type: 'goto', step: 'ticket' } }] },
      { id: 'ticket', type: 'ticket', text: 'Tell us', department_id: '' },
    ] };
    const acts: PreviewAct[] = [{ do: 'choose', choice: 'nextaa' }];
    const waits = go(doc, acts);
    expect(waits).toMatchObject({ note: 'ticket', state: { node: 'ticket', status: 'active', outcome: null, can_back: true } });
    expect(waits.state.blocks.at(-1)).toEqual({ step: 'ticket', text: 'Tell us', type: 'ticket' });
    const sent = go(doc, pressed(waits.acts, { do: 'ticket' }));
    expect(sent).toMatchObject({ note: 'ticketSent', state: { node: 'ticket', status: 'ended', outcome: 'ticket', can_back: false } });
    // It is the end: nothing pressed after it, or before its step, counts.
    expect(go(doc, [...sent.acts, { do: 'human' }]).acts).toEqual(sent.acts);
    expect(go(doc, [{ do: 'ticket' }])).toMatchObject({ acts: [], state: { node: 'hello1' } });
    expect(go(doc, acts, world({ tickets: false }))).toMatchObject({ note: 'human', state: { status: 'ended', outcome: 'human' } });
    expect(go(doc, pressed(waits.acts, { do: 'human' })).note).toBe('human');
  });
});

describe('the words', () => {
  const leaves = (value: unknown, path = ''): [string, string][] => (typeof value === 'string' ? [[path, value]] : Object.entries(value as object).flatMap(([key, child]) => leaves(child, `${path}.${key}`)));
  const holes = (value: unknown) => leaves(value).map(([path, text]) => [path, [...new Set(text.match(/\{\{\w+\}\}/g) ?? [])].sort().join()]);

  it('the same keys and placeholders in every language, no brand, and one for every step and problem', () => {
    for (const words of [widgetFlowsFa, widgetFlowsTr]) expect(holes(words)).toEqual(holes(widgetFlowsEn));
    for (const words of [widgetFlowsEn, widgetFlowsFa, widgetFlowsTr]) {
      expect(leaves(words).filter(([, text]) => !text.trim() || /respok|webyar|وب\s?یار/i.test(text))).toEqual([]);
      expect(Object.keys(words.types).sort()).toEqual([...FLOW_STEP_TYPES].sort());
      expect(Object.keys(words.typeHints).sort()).toEqual([...FLOW_STEP_TYPES].sort());
      expect(Object.keys(words.runs.outcomes).sort()).toEqual([...FLOW_OUTCOMES].sort());
      expect(Object.keys(words.problems).sort()).toEqual([...new Set([...FLOW_DOCUMENT_PROBLEMS, ...FLOW_PUBLISH_PROBLEMS, ...FLOW_WARNINGS, 'image_deleted'])].sort());
    }
    for (const locale of [en, fa, tr]) expect([locale.widgetPage.tabs.flows, locale.widgetPage.tabDesc.flows].every(Boolean)).toBe(true);
  });
});
