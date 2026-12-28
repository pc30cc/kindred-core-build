/**
 * public/widget/runtime-flow.js, the shipped file: it draws the states the
 * shared model makes, reports what is pressed by id, and stops while an answer
 * is on its way (docs/visitor-widget/P3B.md §5.1).
 */
import { readFileSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLOW_WORDS } from '../../../shared/widgetFlowWords';
import type { FlowBlock, FlowState } from '../../../shared/widgetFlows';

interface Handle { node: HTMLElement; set(next: Record<string, unknown>): void; focus(first?: boolean): void; destroy(): void }
const mod = () => (window as unknown as { __gs_mod_flow: { v: number; create(o: Record<string, unknown>): Handle } }).__gs_mod_flow;
beforeAll(() => { new Function(readFileSync('public/widget/runtime-flow.js', 'utf8'))(); });

const state = (blocks: FlowBlock[], over: Partial<FlowState> = {}): FlowState => ({
  run_id: 'r', flow_id: 'f', step: 1, node: blocks[blocks.length - 1].step, status: 'active', outcome: null, blocks, can_back: true, conversation_id: null, department_id: null, ...over,
});
const choices = (n: number, over: object = {}): FlowBlock => ({
  step: 'topic1', text: 'About?', type: 'choices', style: 'quick', choices: Array.from({ length: n }, (_, i) => ({ id: `choice${i}`, label: `Label ${i}` })), ...over,
}) as FlowBlock;
let onAct: ReturnType<typeof vi.fn>; let onArticle: ReturnType<typeof vi.fn>; let onForm: ReturnType<typeof vi.fn>;
beforeEach(() => { document.body.innerHTML = ''; onAct = vi.fn(); onArticle = vi.fn(); onForm = vi.fn(); });
const mount = (s: FlowState) => { const h = mod().create({ state: s, words: FLOW_WORDS.en, locale: 'en', dir: 'ltr', onAct, onArticle, onForm }); document.body.append(h.node); return h; };
const all = (sel: string) => [...document.querySelectorAll<HTMLElement>(sel)];
const ways = () => all('[data-flow-do]').map((e) => e.getAttribute('data-flow-do'));
const shown = () => all('[data-flow-choice]').filter((e) => !e.hidden).length;

describe('runtime-flow.js', () => {
  it('reports a choice, a department and the three ways out by id', () => {
    const h = mount(state([choices(2)]));
    all('[data-flow-choice="choice1"]')[0].click();
    for (const way of ['back', 'restart', 'human']) all(`[data-flow-do="${way}"]`)[0].click();
    h.set({ state: state([{ step: 'depart', text: 'Which?', type: 'department', departments: [{ id: 'd1', label: 'Sales' }, { id: 'd2', label: 'Tech' }] }], { step: 2, can_back: false }) });
    expect(all('[data-flow-do="back"]')).toEqual([]);
    all('[data-flow-choice="d2"]')[0].click();
    expect(onAct.mock.calls.map(([a]) => a)).toEqual([{ do: 'choose', choice: 'choice1' }, { do: 'back' }, { do: 'restart' }, { do: 'human' }, { do: 'department', department_id: 'd2' }]);
  });

  it('shows six of twelve choices until asked, and moves the focus to the seventh', () => {
    mount(state([choices(12)]));
    expect(shown()).toBe(6);
    const more = all('.gw-more')[0];
    expect([more.textContent, more.getAttribute('aria-expanded')]).toEqual(['Show all (12)', 'false']);
    more.click();
    expect(shown()).toBe(12);
    expect(document.activeElement?.getAttribute('data-flow-choice')).toBe('choice6');
  });

  it('a page is a link, an article opens in the widget, and neither is an act', () => {
    mount(state([choices(0, { choices: [{ id: 'policy', label: 'Terms', url: 'https://shop.example/terms' }, { id: 'repair', label: 'Guide', article: 'repair' }] })]));
    const link = all('[data-flow-choice="policy"]')[0] as HTMLAnchorElement;
    expect([link.tagName, link.href, link.target, link.rel]).toEqual(['A', 'https://shop.example/terms', '_blank', 'noopener noreferrer']);
    all('[data-flow-choice="repair"]')[0].click();
    expect(onArticle).toHaveBeenCalledWith('repair');
    expect(onAct).not.toHaveBeenCalled();
  });

  it('takes nothing while an answer is on its way, nor in a step that was passed; finished, a new start and a person are left', () => {
    const h = mount(state([choices(2)]));
    h.set({ busy: true });
    expect(h.node.getAttribute('aria-busy')).toBe('true');
    all('[data-flow-choice="choice0"]')[0].click();
    h.set({ busy: false, state: state([choices(2, { chosen: 'Label 0' }), { step: 'thanks', text: 'Bye', type: 'finish' }], { status: 'ended', outcome: 'finished' }) });
    expect([all('[data-flow-choice]'), ways()]).toEqual([[], ['restart', 'human']]);
    expect(h.node.textContent).toContain('Label 0');
    expect(onAct).not.toHaveBeenCalled();
    all('[data-flow-do]').forEach((b) => b.click());
    expect(onAct.mock.calls.map(([a]) => a)).toEqual([{ do: 'restart' }, { do: 'human' }]);
    // With the team, or over by a message, the thread is what goes on.
    for (const outcome of ['human', 'message', 'ai', 'offline', 'replaced'] as const) {
      h.set({ state: state([choices(2, { chosen: 'Label 0' })], { status: 'ended', outcome }) });
      expect(ways()).toEqual([]);
    }
  });

  it('gives a form step\'s host to Core, and keeps it', () => {
    const block: FlowBlock = { step: 'orders', text: 'Your order', type: 'form', form: { id: 'x' } as never };
    const h = mount(state([block]));
    const host = onForm.mock.calls[0][0] as HTMLElement;
    expect(host.isConnected).toBe(true);
    h.set({ state: state([block], { step: 2 }) });
    expect(onForm.mock.calls[1][0]).toBe(host);
  });

  it('draws ten cards with their pictures, and text as text', () => {
    mount(state([{ step: 'cards1', text: '', type: 'cards', cards: Array.from({ length: 10 }, (_, i) => ({
      id: `card0${i}`, title: '<b>x</b>', ...(i ? {} : { image: { src: 'https://cdn.example/a.png', alt: 'A shoe' } }), actions: [0, 1, 2].map((n) => ({ id: `act${i}${n}`, label: `Go ${n}` })) })) }]));
    expect([all('.gw-card').length, all('[data-flow-choice]').length, all('img').map((i) => i.getAttribute('alt')), all('b').length]).toEqual([10, 30, ['A shoe'], 0]);
    all('[data-flow-choice="act92"]')[0].click();
    expect(onAct).toHaveBeenCalledWith({ do: 'choose', choice: 'act92' });
  });

  it('moves the focus to the new step only when it was here, and says a notice', () => {
    const typing = document.body.appendChild(document.createElement('textarea'));
    const h = mount(state([choices(2)]));
    typing.focus();
    h.set({ state: state([choices(2, { step: 'reason' })], { step: 2 }), notice: 'moved' });
    expect(document.activeElement).toBe(typing);
    expect(all('[role="status"]')[0].textContent).toBe(FLOW_WORDS.en.moved);
    all('[data-flow-choice="choice0"]')[0].focus();
    h.set({ state: state([choices(2)], { step: 3 }), notice: '' });
    expect(document.activeElement?.getAttribute('data-flow-step')).toBe('topic1');
    expect(all('[role="status"]')[0].textContent).toBe('');
  });

  it('cards that do not fit have a previous and a next button, off at their ends, and keep their place when the node moves', () => {
    const cards = (n: number): FlowBlock => ({ step: 'cards1', text: '', type: 'cards', cards: Array.from({ length: n }, (_, i) => ({ id: `card0${i}`, title: `C${i}`, actions: [{ id: `act${i}`, label: 'Go' }] })) });
    const room = { scrollWidth: 900, clientWidth: 300 };
    for (const [key, value] of Object.entries(room)) vi.spyOn(Element.prototype, key as 'scrollWidth', 'get').mockReturnValue(value);
    vi.spyOn(HTMLElement.prototype, 'offsetWidth', 'get').mockReturnValue(240);
    const moves: ScrollToOptions[] = [];
    Element.prototype.scrollTo = function (this: Element, to: ScrollToOptions) { moves.push(to); this.scrollLeft = to.left!; this.dispatchEvent(new Event('scroll')); } as never;
    for (const [dir, sign] of [['ltr', 1], ['rtl', -1]] as const) {
      const h = mount(state([cards(4)]));
      h.set({ dir });
      const [previous, next] = all('[data-flow-move]');
      const off = () => [previous, next].map((b) => b.getAttribute('aria-disabled'));
      expect(off()).toEqual(['true', 'false']);
      previous.click();
      expect(moves).toEqual([]);
      next.click();
      expect(moves).toEqual([{ left: 250 * sign, behavior: 'smooth' }]);
      expect(off()).toEqual(['false', 'false']);
      all('.gw-cards')[0].scrollLeft = 0; // what taking the node out of the page does
      (h as Handle & { placed(): void }).placed();
      expect(all('.gw-cards')[0].scrollLeft).toBe(250 * sign);
      next.click(); next.click(); next.click();
      expect(moves).toHaveLength(3);
      expect(off()).toEqual(['false', 'true']);
      vi.stubGlobal('matchMedia', () => ({ matches: true }));
      previous.click();
      expect(moves.at(-1)!.behavior).toBe('auto');
      vi.unstubAllGlobals();
      moves.length = 0;
      h.destroy();
    }
    room.scrollWidth = 300;
    vi.restoreAllMocks();
    vi.spyOn(Element.prototype, 'scrollWidth', 'get').mockReturnValue(300);
    vi.spyOn(Element.prototype, 'clientWidth', 'get').mockReturnValue(300);
    mount(state([cards(1)]));
    expect(all('.gw-moves')[0].hidden).toBe(true);
    vi.restoreAllMocks();
  });

  it('over the leave-a-message form: the last answer, the hand-over and the ways back, nothing to choose', () => {
    mount(state([choices(2, { chosen: 'Label 0' }), choices(2, { step: 'reason', chosen: 'Label 1' }), { step: 'over', text: 'We are away', type: 'handoff' }], { outcome: 'offline' }));
    expect(all('[data-flow-step]').map((e) => e.getAttribute('data-flow-step'))).toEqual(['reason', 'over']);
    expect([all('[data-flow-choice]'), all('[data-flow-do]').map((e) => e.getAttribute('data-flow-do'))]).toEqual([[], ['back', 'restart']]);
    expect(document.body.textContent).not.toContain(FLOW_WORDS.en.write);
  });

  it('over that form: a person once somebody is there, and a new start for a flow that began with it', () => {
    const h = mount(state([{ step: 'over', text: 'We are away', type: 'handoff' }], { step: 0, can_back: false, outcome: 'offline' }));
    expect(ways()).toEqual(['restart']);
    const restart = all('[data-flow-do="restart"]')[0];
    restart.focus();
    h.set({ team: true });
    expect(ways()).toEqual(['restart', 'human']);
    expect(document.activeElement).toBe(restart);
    all('[data-flow-do="human"]')[0].click();
    expect(onAct).toHaveBeenCalledWith({ do: 'human' });
    h.set({ team: false });
    expect(ways()).toEqual(['restart']);
  });

  it('a screen reader hears the message before the question: the focus goes to the first new step, which is named by its text', () => {
    const named = (e: Element | null) => [e?.getAttribute('role'), document.getElementById(e?.getAttribute('aria-labelledby') ?? '')?.textContent ?? e?.getAttribute('aria-label')];
    const h = mount(state([{ step: 'hello1', text: 'Welcome', type: 'message' }, choices(2)], { step: 0 }));
    h.focus(true);
    expect(named(document.activeElement)).toEqual(['group', 'Welcome']);
    all('[data-flow-choice="choice0"]')[0].focus();
    const seen: FlowBlock[] = [{ step: 'hello1', text: 'Welcome', type: 'message' }, choices(2, { chosen: 'Label 0' })];
    h.set({ state: state([...seen, { step: 'days14', text: 'You have 14 days to return an item.', type: 'message' }, choices(2, { step: 'reason', text: 'Which reason?' })], { step: 1 }) });
    expect(named(document.activeElement)).toEqual(['group', 'You have 14 days to return an item.']);
    // Its words again (another language, an article closed) are not new.
    h.focus();
    expect(named(document.activeElement)).toEqual(['group', 'Which reason?']);
    h.set({ state: state([{ step: 'hello1', text: 'Welcome', type: 'message' }, choices(2)], { step: 2 }) });
    expect(named(document.activeElement)).toEqual(['group', 'About?']);
    h.set({ state: state([{ step: 'cards1', text: '', type: 'cards', cards: [] }], { step: 3 }) });
    expect(named(document.activeElement)).toEqual(['group', FLOW_WORDS.en.region]);
  });

  it('says a sentence that is not one of its words as it is, and that a message can be written', () => {
    const h = mount(state([choices(2)]));
    h.set({ notice: 'The chat is closed.' });
    expect(all('[role="status"]')[0].textContent).toBe('The chat is closed.');
    expect(document.body.textContent).toContain(FLOW_WORDS.en.write);
  });
});
