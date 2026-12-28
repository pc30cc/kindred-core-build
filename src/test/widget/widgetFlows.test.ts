/**
 * The one model of the guided flows (shared/widgetFlows.ts): what a save
 * keeps, what keeps a flow from visitors, where each act leads, what a visitor
 * has seen, and the lines the team reads.
 */
import { describe, expect, it } from 'vitest';
import {
  applyFlowAct, canGoBack, cleanFlowDocument, FLOW_LIMITS, flowAnswerLines, flowBlocks, flowDepartment, flowEarlier, flowLastAnswer, flowRestarts, flowStart, flowSummaryBody, isFlowImageKey,
  readFlowDocument, readFlowPath, validateFlow, type FlowAction, type FlowDocument, type FlowPath, type FlowPlace, type FlowReferences, type FlowStep, type FlowWorld,
} from '../../../shared/widgetFlows';

const WS = '11111111-1111-4111-8111-111111111111';
const FORM = '22222222-2222-4222-8222-222222222222';
const SALES = '33333333-3333-4333-8333-333333333333';
const TECH = '44444444-4444-4444-8444-444444444444';
const FLOW = '55555555-5555-4555-8555-555555555555';
const KEY = `workspace/${WS}/widget/flow/66666666-6666-4666-8666-666666666666-shoe.png`;
const go = (step: string): FlowAction => ({ type: 'goto', step });
const c = (id: string, label: string, action: FlowAction) => ({ id, label, action });
const doc = (start: string, ...steps: FlowStep[]): FlowDocument => ({ v: 1, start, steps });

/** Returns → wrong size → order number → request support; technical support → department → team. */
const SHOP = doc('hello1',
  { id: 'hello1', type: 'message', text: 'Welcome.', next: 'topic1' },
  { id: 'topic1', type: 'choices', style: 'quick', text: 'What is it about?', choices: [
    c('return', 'Returns', go('reason')), c('techno', 'Technical support', go('depart')), c('policy', 'Our terms', { type: 'open_url', url: 'https://shop.example/terms' }),
    c('repair', 'Repair guide', { type: 'open_article', slug: 'repair' }), c('person', 'Ask us', { type: 'handoff' }),
  ] },
  { id: 'reason', type: 'choices', style: 'buttons', text: 'Why do you return it?', choices: [c('wrongs', 'Wrong size', go('orders')), c('broken', 'It is broken', go('orders'))] },
  { id: 'orders', type: 'form', text: 'Your order, please', form_id: FORM, next: 'reques' },
  { id: 'reques', type: 'choices', style: 'quick', text: 'Anything else?', choices: [c('suppor', 'Request support', { type: 'handoff' }), c('nothin', 'No', go('thanks'))] },
  { id: 'thanks', type: 'finish', text: 'Thank you.' },
  { id: 'depart', type: 'department', text: 'Which team?', departments: [], next: 'team01' },
  { id: 'team01', type: 'handoff', text: '', department_id: '' });
const REFS: FlowReferences = { formsPlanned: true, forms: [{ id: FORM, enabled: true }], articles: new Set(['repair']), departments: new Set([SALES, TECH]), ai: 'on', tickets: 'on' };
const world = (over: Partial<FlowWorld> = {}): FlowWorld => ({
  departments: () => [{ id: SALES, label: 'Sales' }, { id: TECH, label: 'Technical' }], formAsks: () => true, aiAnswers: true, tickets: true, ...over,
});
const VIEW = { imageUrl: () => 'https://cdn.example/shoe.png', article: () => true, departments: world().departments };
const walk = (d: FlowDocument, acts: Parameters<typeof applyFlowAct>[2][], w = world()): FlowPlace =>
  acts.reduce<FlowPlace>((at, act) => { const next = applyFlowAct(d, at, act, w); if (!next) throw new Error(`refused: ${JSON.stringify(act)}`); return next; }, flowStart(d, w));
const problems = (d: FlowDocument, refs: Partial<FlowReferences> = {}) => validateFlow(d, { ...REFS, ...refs }).problems.map((p) => `${p.problem}${p.step ? ` ${p.step}` : ''}${p.at ? ` ${p.at}` : ''}`);
const warnings = (d: FlowDocument, refs: Partial<FlowReferences> = {}) => validateFlow(d, { ...REFS, ...refs }).warnings.map((p) => `${p.problem}${p.step ? ` ${p.step}` : ''}`);

describe('a save', () => {
  it('keeps a whole flow as it is, and reads it back', () => {
    expect(cleanFlowDocument(JSON.parse(JSON.stringify(SHOP)), WS)).toEqual({ ok: true, value: SHOP });
    expect(readFlowDocument(SHOP, WS)).toEqual(SHOP);
  });

  it('keeps a draft with words and targets still missing, and drops what it does not know', () => {
    const read = cleanFlowDocument({ steps: [{ id: 'step01', type: 'choices', junk: 1, choices: [{ id: 'choice', action: { type: 'goto', url: 'javascript:1' } }] }] }, WS);
    expect(read).toEqual({ ok: true, value: { v: 1, start: '', steps: [{ id: 'step01', type: 'choices', text: '', style: 'quick', choices: [{ id: 'choice', label: '', action: { type: 'goto', step: '' } }] }] } });
  });

  const choice = (action: unknown) => ({ start: 'step01', steps: [{ id: 'step01', type: 'choices', text: 'T', choices: [{ id: 'choice', label: 'L', action }] }] });
  const card = (over: object) => ({ steps: [{ id: 'step01', type: 'cards', text: '', cards: [{ id: 'card01', title: 'T', actions: [], ...over }] }] });
  it.each([
    ['another kind of action', choice({ type: 'run_script', code: '1' }), 'invalid', 'choices.choice'],
    ['a page that is not https', choice({ type: 'open_url', url: 'http://shop.example' }), 'url_invalid', 'choices.choice'],
    ['a script address', choice({ type: 'open_url', url: 'javascript:alert(1)' }), 'url_invalid', 'choices.choice'],
    ['an article given as a path', choice({ type: 'open_article', slug: '../admin' }), 'invalid', 'choices.choice'],
    ['a picture from elsewhere', card({ image_key: 'https://evil.example/x.png' }), 'image_invalid', 'cards.card01.image'],
    ['another workspace\'s picture', card({ image_key: KEY.replace(WS, TECH) }), 'image_invalid', 'cards.card01.image'],
    ['a fourth action on a card', card({ actions: ['a', 'b', 'd', 'e'].map((x) => c(`action${x}`, x, { type: 'handoff' })) }), 'too_many_actions', 'cards.card01'],
    ['one id twice in a step', { steps: [{ id: 'step01', type: 'choices', choices: [c('choice', 'A', { type: 'handoff' }), c('choice', 'B', { type: 'handoff' })] }] }, 'duplicate_id', 'choices.choice'],
    ['21 choices', { steps: [{ id: 'step01', type: 'choices', choices: Array.from({ length: 21 }, (_, i) => c(`choice${i}`, 'A', { type: 'handoff' })) }] }, 'too_many_choices', 'choices'],
    ['11 cards', { steps: [{ id: 'step01', type: 'cards', cards: Array.from({ length: 11 }, (_, i) => ({ id: `cardno${i}`, title: 'A', actions: [] })) }] }, 'too_many_cards', 'cards'],
    ['a label past its length', { steps: [{ id: 'step01', type: 'choices', choices: [c('choice', 'x'.repeat(81), { type: 'handoff' })] }] }, 'too_long', 'choices.choice'],
  ])('refuses %s', (_, input, problem, at) => {
    expect(cleanFlowDocument(input, WS)).toEqual({ ok: false, problem, step: 'step01', at });
  });

  it('refuses 61 steps and a document past its bytes', () => {
    const steps = (n: number, text: string) => ({ steps: Array.from({ length: n }, (_, i) => ({ id: `stepno${i}`, type: 'finish', text })) });
    expect(cleanFlowDocument(steps(61, 'x'), WS)).toMatchObject({ ok: false, problem: 'too_many_steps' });
    expect(cleanFlowDocument(steps(60, 'پ'.repeat(1_000)), WS)).toMatchObject({ ok: false, problem: 'too_large' });
  });

  it('knows its own pictures only', () => {
    expect(isFlowImageKey(KEY, WS)).toBe(true);
    for (const key of [KEY.replace('/flow/', '/home/'), `${KEY}/../x`, KEY.replace('-shoe.png', ''), 7]) expect(isFlowImageKey(key, WS)).toBe(false);
  });
});

describe('a publish', () => {
  it('finds nothing wrong with the shop', () => { expect(validateFlow(SHOP, REFS)).toEqual({ problems: [], warnings: [] }); });

  it('takes more than ten choices, and ten cards of three actions', () => {
    const many = doc('step01', { id: 'step01', type: 'choices', style: 'quick', text: 'T', choices: Array.from({ length: 12 }, (_, i) => c(`choice${i}`, `L${i}`, { type: 'handoff' })) });
    const cards = doc('step01', { id: 'step01', type: 'cards', text: '', cards: Array.from({ length: 10 }, (_, i) => ({
      id: `cardno${i}`, title: `T${i}`, actions: [0, 1, 2].map((n) => c(`act${i}n${n}`, `L${n}`, { type: 'handoff' as const })) })) });
    expect([problems(many), problems(cards)]).toEqual([[], []]);
  });

  it('names what is missing, by step and place', () => {
    expect(problems(doc('', ...[]))).toEqual(['no_steps']);
    expect(problems(doc('gone01', { id: 'step01', type: 'finish', text: '' }))).toEqual(['start_missing', 'text_required step01 text']);
    expect(problems(doc('step01', { id: 'step01', type: 'choices', style: 'quick', text: 'T', choices: [
      c('choice1', '', go('')), c('choice2', 'A', { type: 'open_url', url: '' }), c('choice3', 'B', { type: 'open_article', slug: 'gone' }), c('choice4', 'C', { type: 'handoff' })] })))
      .toEqual(['label_required step01 choices.choice1', 'url_required step01 choices.choice2', 'article_missing step01 choices.choice3', 'target_missing step01 choices.choice1']);
    expect(problems(doc('step01', { id: 'step01', type: 'cards', text: '', cards: [{ id: 'card01', title: '', image_key: KEY, actions: [] }] })))
      .toEqual(['title_required step01 cards.card01', 'alt_required step01 cards.card01.image', 'actions_required step01 cards.card01', 'no_way_out step01']);
  });

  it('refuses a circle the visitor cannot leave, and one nobody is asked in', () => {
    const say = (id: string, next: string): FlowStep => ({ id, type: 'message', text: 'T', next });
    expect(problems(doc('step01', say('step01', 'step02'), say('step02', 'step01')))).toEqual(['auto_cycle step01 next', 'no_way_out step01', 'auto_cycle step02 next', 'no_way_out step02']);
    const menu: FlowStep = { id: 'step02', type: 'choices', style: 'quick', text: 'T', choices: [c('choice1', 'Again', go('step01'))] };
    expect(problems(doc('step01', say('step01', 'step02'), menu))).toEqual(['no_way_out step01', 'no_way_out step02']);
    // A menu that is shown again is fine while it has a way out.
    expect(problems(doc('step01', say('step01', 'step02'), { ...menu, choices: [...menu.choices, c('choice2', 'Ask us', { type: 'handoff' })] } as FlowStep))).toEqual([]);
  });

  it('refuses a way that is too long, and says which steps nothing leads to', () => {
    const steps = Array.from({ length: 27 }, (_, i): FlowStep => (i === 26 ? { id: 'last26', type: 'finish', text: 'T' }
      : { id: `step${String(i).padStart(2, '0')}`, type: 'message', text: 'T', next: i === 25 ? 'last26' : `step${String(i + 1).padStart(2, '0')}` }));
    expect(problems(doc('step00', ...steps))).toEqual(['too_deep last26']);
    expect(warnings(doc('last26', { id: 'last26', type: 'finish', text: 'T' }, { id: 'lonely', type: 'finish', text: 'T' }))).toEqual(['unreachable lonely']);
  });

  it('leans on the plan, the form, the departments and the AI as they are now', () => {
    expect(problems(SHOP, { formsPlanned: false })).toEqual(['forms_not_in_plan orders form']);
    expect(problems(SHOP, { forms: [] })).toEqual(['form_missing orders form']);
    expect(problems(SHOP, { forms: [{ id: FORM, enabled: false }] })).toEqual(['form_off orders form']);
    const ai = doc('step01', { id: 'step01', type: 'ai', text: 'Ask away' });
    expect([problems(ai), problems(ai, { ai: 'out' }), warnings(ai, { ai: 'off' })]).toEqual([[], ['ai_not_in_plan step01'], ['ai_off step01']]);
    expect(problems(doc('step01', { id: 'step01', type: 'handoff', text: '', department_id: SALES }), { departments: new Set() })).toEqual(['department_missing step01 department']);
    expect(warnings(doc('step01', { id: 'step01', type: 'form', text: '', form_id: FORM, next: 'step02' }, { id: 'step02', type: 'ai', text: 'T' }))).toEqual(['ai_after_form step02']);
  });
});

describe('a visitor\'s way', () => {
  it('returns: wrong size, the order, then support', () => {
    expect(flowStart(SHOP, world())).toEqual({ step: 'topic1', path: [], leads: 'stay' });
    const end = walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'choose', choice: 'wrongs' }, { do: 'form', submission: 'S1' }, { do: 'choose', choice: 'suppor' }]);
    expect(end).toEqual({ step: 'reques', leads: 'human', path: [
      { step: 'topic1', choice: 'return' }, { step: 'reason', choice: 'wrongs' }, { step: 'orders', submission: 'S1' }, { step: 'reques', choice: 'suppor' }] });
    const lines = flowAnswerLines(FLOW, SHOP, end.path);
    expect(flowSummaryBody('Chosen', lines)).toBe('Chosen\nWhat is it about? Returns\nWhy do you return it? Wrong size\nAnything else? Request support');
    expect(flowLastAnswer(lines, end.path)).toBe('Request support');
    expect(flowLastAnswer(lines, end.path.slice(0, 3))).toBe('');
  });

  it('technical support goes to the department chosen', () => {
    const end = walk(SHOP, [{ do: 'choose', choice: 'techno' }, { do: 'department', department_id: TECH }]);
    expect(end).toMatchObject({ step: 'team01', leads: 'human' });
    expect(flowDepartment(SHOP, end)).toBe(TECH);
    // The step's own department comes first.
    const fixed = { ...SHOP, steps: SHOP.steps.map((s) => (s.type === 'handoff' ? { ...s, department_id: SALES } : s)) };
    expect(flowDepartment(fixed, end)).toBe(SALES);
  });

  it('passes a department step with nothing to choose, and what cannot be asked goes to the team', () => {
    const one = world({ departments: () => [{ id: SALES, label: 'Sales' }] });
    const passed = walk(SHOP, [{ do: 'choose', choice: 'techno' }], one);
    expect(passed).toMatchObject({ step: 'team01', leads: 'human', path: [{ choice: 'techno' }, { department: SALES, name: 'Sales', auto: true }] });
    expect(flowDepartment(SHOP, passed)).toBe(SALES);
    expect(flowDepartment(SHOP, walk(SHOP, [{ do: 'choose', choice: 'techno' }], world({ departments: () => [] })))).toBeNull();
    expect(walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'choose', choice: 'wrongs' }], world({ formAsks: () => false }))).toMatchObject({ step: 'orders', leads: 'human' });
    const ai = doc('step01', { id: 'step01', type: 'ai', text: 'T' });
    expect([flowStart(ai, world()).leads, flowStart(ai, world({ aiAnswers: false })).leads]).toEqual(['stay', 'human']);
  });

  it('refuses what the step does not offer', () => {
    const at = flowStart(SHOP, world());
    for (const act of [{ do: 'choose', choice: 'wrongs' }, { do: 'choose', choice: 'policy' }, { do: 'choose', choice: 'repair' }, { do: 'department', department_id: TECH }, { do: 'form', submission: 'S' }, { do: 'back' }] as const) {
      expect(applyFlowAct(SHOP, at, act, world()), JSON.stringify(act)).toBeNull();
    }
    const dep = walk(SHOP, [{ do: 'choose', choice: 'techno' }]);
    expect(applyFlowAct(SHOP, dep, { do: 'department', department_id: FORM }, world())).toBeNull();
  });

  it('goes back an answer at a time, over what was passed, never past a sent form', () => {
    const asked = walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'choose', choice: 'wrongs' }]);
    expect(applyFlowAct(SHOP, asked, { do: 'back' }, world())).toEqual({ step: 'reason', path: [{ step: 'topic1', choice: 'return' }], leads: 'stay' });
    expect(canGoBack(walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'choose', choice: 'wrongs' }, { do: 'form', submission: 'S1' }]).path)).toBe(false);
    const auto: FlowPath = [{ step: 'topic1', choice: 'techno' }, { step: 'depart', department: SALES, auto: true }];
    expect(applyFlowAct(SHOP, { step: 'team01', path: auto }, { do: 'back' }, world())).toEqual({ step: 'topic1', path: [], leads: 'stay' });
    expect(canGoBack(auto.slice(1))).toBe(false);
    expect(walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'restart' }])).toEqual(flowStart(SHOP, world()));
  });

  it('"a person" is taken back alone, and is no answer', () => {
    const asked = walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'human' }, { do: 'human' }]);
    expect(asked).toEqual({ step: 'reason', path: [{ step: 'topic1', choice: 'return' }, { step: 'reason', human: true }], leads: 'human' });
    expect(readFlowPath(JSON.parse(JSON.stringify(asked.path)))).toEqual(asked.path);
    expect(applyFlowAct(SHOP, asked, { do: 'back' }, world())).toEqual({ step: 'reason', path: [{ step: 'topic1', choice: 'return' }], leads: 'stay' });
    expect(applyFlowAct(SHOP, asked, { do: 'choose', choice: 'wrongs' }, world())!.path).toEqual([{ step: 'topic1', choice: 'return' }, { step: 'reason', choice: 'wrongs' }]);
    const lines = flowAnswerLines(FLOW, SHOP, asked.path);
    expect([lines.map((l) => l.answer), flowLastAnswer(lines, asked.path)]).toEqual([['Returns'], 'Returns']);
    expect(flowBlocks(FLOW, SHOP, asked, VIEW).map((b) => b.step)).toEqual(['hello1', 'topic1', 'reason']);
    // After a sent form: back from the wish, not past the form.
    const sent = walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'choose', choice: 'wrongs' }, { do: 'form', submission: 'S1' }, { do: 'human' }]);
    expect([canGoBack(sent.path), canGoBack(applyFlowAct(SHOP, sent, { do: 'back' }, world())!.path)]).toEqual([true, false]);
    const ended = walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'choose', choice: 'wrongs' }, { do: 'form', submission: 'S1' }, { do: 'choose', choice: 'nothin' }, { do: 'human' }]);
    expect(applyFlowAct(SHOP, ended, { do: 'back' }, world())).toMatchObject({ step: 'thanks', leads: 'finished' });
  });

  it('begun again: what led to a sent form is kept, with the rounds before it', () => {
    const { path } = walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'choose', choice: 'wrongs' }, { do: 'form', submission: 'S1' }, { do: 'choose', choice: 'nothin' }]);
    const kept = flowEarlier([], path);
    expect(kept).toEqual(path.slice(0, 3));
    expect(flowEarlier(kept, path.slice(0, 2))).toBe(kept);
    expect(flowEarlier(kept, path)).toEqual([...kept, ...kept]);
    expect(flowEarlier(Array(200).fill(path[0]), path)).toHaveLength(FLOW_LIMITS.path + FLOW_LIMITS.steps);
    const loop = doc('step01', { id: 'step01', type: 'choices', style: 'quick', text: 'T', choices: [c('choice1', 'Again', { type: 'restart' }), c('choice2', 'Us', { type: 'handoff' })] });
    expect([{ do: 'restart' }, { do: 'choose', choice: 'choice1' }, { do: 'choose', choice: 'choice2' }, { do: 'back' }].map((act) => flowRestarts(loop, 'step01', act))).toEqual([true, true, false, false]);
  });

  it('ends a walk round and round with the team', () => {
    const loop = doc('step01', { id: 'step01', type: 'choices', style: 'quick', text: 'T', choices: [c('choice1', 'Again', go('step01')), c('choice2', 'Us', { type: 'handoff' })] });
    let at = flowStart(loop, world());
    for (let i = 1; i <= FLOW_LIMITS.path; i += 1) {
      at = applyFlowAct(loop, at, { do: 'choose', choice: 'choice1' }, world())!;
      expect(at.leads).toBe(i < FLOW_LIMITS.path ? 'stay' : 'human');
    }
    expect(readFlowPath(JSON.parse(JSON.stringify(at.path)))).toEqual(at.path);
    expect(flowBlocks(FLOW, loop, at, VIEW).every((b) => b.type === 'choices' && !!b.chosen)).toBe(true);
  });
});

describe('what a visitor has seen', () => {
  const seen = (d: FlowDocument, at: { step: string; path: FlowPath }, view: Partial<Parameters<typeof flowBlocks>[3]> = {}) => flowBlocks(FLOW, d, at, { ...VIEW, ...view });

  it('is every step passed, the last one open', () => {
    const start = seen(SHOP, flowStart(SHOP, world()));
    expect(start.map((b) => [b.step, b.type])).toEqual([['hello1', 'message'], ['topic1', 'choices']]);
    expect(start[1]).toMatchObject({ choices: [{ id: 'return' }, { id: 'techno' }, { id: 'policy', url: 'https://shop.example/terms' }, { id: 'repair', article: 'repair' }, { id: 'person' }] });
    expect(start[1]).not.toHaveProperty('chosen');
    const sent = seen(SHOP, walk(SHOP, [{ do: 'choose', choice: 'return' }, { do: 'choose', choice: 'broken' }, { do: 'form', submission: 'S1' }]));
    expect(sent.map((b) => [b.step, 'chosen' in b ? b.chosen : 'sent' in b ? b.sent : undefined]))
      .toEqual([['hello1', undefined], ['topic1', 'Returns'], ['reason', 'It is broken'], ['orders', true], ['reques', undefined]]);
  });

  it('shows a menu again after the answer that led back to it', () => {
    const menu = doc('step01', { id: 'step01', type: 'choices', style: 'quick', text: 'T', choices: [c('choice1', 'Hours', go('answer')), c('choice2', 'Us', { type: 'handoff' })] },
      { id: 'answer', type: 'message', text: 'Nine to five.', next: 'step01' });
    const once = walk(menu, [{ do: 'choose', choice: 'choice1' }]);
    expect(seen(menu, once).map((b) => [b.step, 'chosen' in b ? b.chosen : ''])).toEqual([['step01', 'Hours'], ['answer', ''], ['step01', '']]);
    expect(seen(menu, walk(menu, [{ do: 'choose', choice: 'choice1' }, { do: 'choose', choice: 'choice2' }])).map((b) => [b.step, 'chosen' in b ? b.chosen : '']))
      .toEqual([['step01', 'Hours'], ['answer', ''], ['step01', 'Us']]);
  });

  it('leaves out an article that is gone and a department that was passed, and reads every text through the translations', () => {
    const at = flowStart(SHOP, world());
    const choices = seen(SHOP, at, { article: () => false })[1];
    expect('choices' in choices && choices.choices.map((x) => x.id)).toEqual(['return', 'techno', 'policy', 'person']);
    const passed = walk(SHOP, [{ do: 'choose', choice: 'techno' }], world({ departments: () => [] }));
    expect(seen(SHOP, passed).map((b) => b.step)).toEqual(['hello1', 'topic1', 'team01']);
    const asked: string[] = [];
    const text = (item: string, field: string, original: string) => { asked.push(`${item.replace(FLOW, 'F')} ${field}`); return `de:${original}`; };
    expect(seen(SHOP, at, { text })[0].text).toBe('de:Welcome.');
    expect(asked).toEqual(['F.hello1 text', 'F.topic1 text', 'F.topic1 c.return', 'F.topic1 c.techno', 'F.topic1 c.policy', 'F.topic1 c.repair', 'F.topic1 c.person']);
  });

  it('gives a card its picture only while it has an address', () => {
    const cards = doc('step01', { id: 'step01', type: 'cards', text: '', cards: [{ id: 'card01', title: 'Shoe', body: 'Red', image_key: KEY, image_alt: 'A red shoe', actions: [c('buyit1', 'Ask', { type: 'handoff' })] }] });
    expect(seen(cards, flowStart(cards, world()))[0]).toMatchObject({ cards: [{ title: 'Shoe', body: 'Red', image: { src: 'https://cdn.example/shoe.png', alt: 'A red shoe' }, actions: [{ id: 'buyit1', label: 'Ask' }] }] });
    expect(seen(cards, flowStart(cards, world()), { imageUrl: () => null })[0]).not.toHaveProperty('cards.0.image');
  });

  it('reads no path that is not whole', () => {
    for (const bad of [null, {}, [{ step: 'a' }], [{ choice: 'x' }], Array(FLOW_LIMITS.path + FLOW_LIMITS.steps + 1).fill({ step: 'a', choice: 'b' })]) expect(readFlowPath(bad)).toEqual([]);
  });
});

describe('a ticket at the end of a flow', () => {
  const WITH = doc('depart',
    { id: 'depart', type: 'department', text: 'Which team?', departments: [], next: 'ticket' },
    { id: 'ticket', type: 'ticket', text: 'Tell us more in a ticket.', department_id: '' },
  );

  it('is a step of its own, whose text may be empty and whose department is one of the workspace\'s', () => {
    expect(cleanFlowDocument(JSON.parse(JSON.stringify(WITH)), WS)).toEqual({ ok: true, value: WITH });
    expect(problems(WITH)).toEqual([]);
    expect(warnings(WITH)).toEqual([]);
    const other = doc('ticket', { id: 'ticket', type: 'ticket', text: '', department_id: FORM });
    expect(problems(other)).toEqual(['department_missing ticket department']);
  });

  it('is refused without the plan, and only warned about while tickets are off', () => {
    expect(problems(WITH, { tickets: 'out' })).toEqual(['tickets_not_in_plan ticket']);
    expect([problems(WITH, { tickets: 'off' }), warnings(WITH, { tickets: 'off' })]).toEqual([[], ['tickets_off ticket']]);
  });

  it('waits there with the department chosen on the way, or its own, and leads to the team when none can be opened', () => {
    const chosen = walk(WITH, [{ do: 'department', department_id: SALES }]);
    expect(chosen).toMatchObject({ step: 'ticket', leads: 'stay' });
    expect(flowDepartment(WITH, chosen)).toBe(SALES);
    expect(flowDepartment(doc('ticket', { id: 'ticket', type: 'ticket', text: '', department_id: TECH }), { step: 'ticket', path: chosen.path })).toBe(TECH);
    expect(flowBlocks('f', WITH, chosen, VIEW).at(-1)).toEqual({ step: 'ticket', type: 'ticket', text: 'Tell us more in a ticket.' });
    expect(canGoBack(chosen.path)).toBe(true);
    expect(walk(WITH, [{ do: 'department', department_id: SALES }], world({ tickets: false }))).toMatchObject({ step: 'ticket', leads: 'human' });
  });
});
