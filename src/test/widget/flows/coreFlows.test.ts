/**
 * A guided flow in the widget (docs/visitor-widget/P3B.md §5), with the SHIPPED
 * runtime.js, runtime-flow.js, runtime-form.js and the real templates (`intl`,
 * `t1-intl` and `t2-intl` are the same renderers over another skin). The server
 * is flowServer.ts: the contract's answers, over the shared model.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { FLOW_WORDS } from '../../../../shared/widgetFlowWords';
import { FORM_WORDS } from '../../../../shared/widgetFormWords';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';
import { boot, click, flush, key, resetWindow, typeInto, win, type BootOptions, type Dict, type Harness } from '../coreFeaturesHarness';
import { CONVERSATION, FLOW, FlowServer, OTHER, RUN, TECH, type Row } from './flowServer';

beforeEach(() => { resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const W = FLOW_WORDS.fa;
const TEMPLATES = ['default', 't1', 't2'] as const;
const KEY = 'gs:flow:ws-test';
const AWAY = { state: 'offline', offline_mode: 'capture_message', labels: {}, next_open_at: null };
const TOPICS = [{ label: 'مرجوعی', icon: 'box', flowId: FLOW }, { label: 'سلام', icon: 'chat' }];
const config = (over: Dict = {}): Dict => ({
  flows: { ids: [FLOW], words: W, styleUrl: 'https://cdn.test/widget/runtime-flow.abc.css' },
  forms: { words: FORM_WORDS.fa, styleUrl: 'https://cdn.test/widget/runtime-form.abc.css' },
  templateOptions: { topics: TOPICS }, ...over,
});
const identity = (timing: string, over: Dict = {}) => ({
  identity_state: 'anonymous', contact: null,
  prechat: { ask_name: false, ask_email: true, ask_phone: false, require_name: false, require_email: true, require_phone: false, timing, ...over },
});
/** Lets the requests, the module and both stylesheets (jsdom loads none) in. */
const settle = async (h: Harness, event = 'load') => {
  await flush(12);
  h.shadow.querySelectorAll('link[data-gs-flows], link[data-gs-forms]').forEach((l) => l.dispatchEvent(new Event(event)));
  await flush(20);
};
type Inst = Harness['runtime'] & { startFlow(id: string): void };
async function up(server: FlowServer, opts: BootOptions = {}) {
  const h = boot({
    chat: 'real', ...opts, config: config(opts.config),
    api: (u, init) => server.answer(u, init) ?? opts.api?.(u, init) ?? threads(server, u),
  });
  await flush(30);
  h.runtime.__test.setConnectionState('online');
  return h;
}
/** The conversation's own rows, as the history route has them. */
const threads = (server: FlowServer, u: string) => (server.rows.length && u.includes('/history')
  ? { body: { conversation_id: CONVERSATION, messages: server.rows } } : undefined);
async function started(server: FlowServer, opts: BootOptions = {}) {
  const h = await up(server, opts);
  (h.runtime as Inst).startFlow(FLOW);
  await settle(h);
  return h;
}
const node = (h: Harness) => h.q('[data-gs-flow] .gs-flow');
const press = async (h: Harness, sel: string) => { click(h.q(sel)!); await settle(h); };
const pick = (h: Harness, id: string) => press(h, `[data-flow-current] [data-flow-choice="${id}"]`);
const posts = (h: Harness, end: string) => h.posts.filter((p) => p.url.endsWith(end)).map((p) => p.body);
const composer = (h: Harness) => h.q<HTMLElement>('[data-input-bar]')!;
const before = (a: Element, b: Element) => !!(a.compareDocumentPosition(b) & Node.DOCUMENT_POSITION_FOLLOWING);
const kept = () => JSON.parse(sessionStorage.getItem(KEY) || 'null');
const send = async (h: Harness, text: string) => {
  const box = h.q<HTMLTextAreaElement>('[data-msg-input]')!;
  typeInto(box as unknown as HTMLInputElement, text);
  key(box, 'Enter');
  await settle(h);
};

for (const renderer of TEMPLATES) {
  describe(`in ${renderer}`, () => {
    it('Returns: reason, order reference, a person; one node through it all, then the thread with what was chosen above it', async () => {
      const server = new FlowServer();
      const h = await up(server, { renderer, open: true });
      h.runtime.setTab('chat');
      await flush(20);
      click(h.q('[data-topic="مرجوعی"]')!);
      await settle(h);
      expect(server.starts).toEqual([{ workspace_id: 'ws-test', flow_id: FLOW, start_id: expect.any(String), locale: 'fa' }]);
      expect(kept()).toEqual({ run: RUN, v: 1 });
      const own = node(h)!;
      expect(own.closest('.messages')).not.toBeNull();
      expect(own.closest('.gs-flow-on')).not.toBeNull();
      expect(composer(h).style.display).toBe('flex');
      await pick(h, 'returns');
      await pick(h, 'size');
      expect(node(h)).toBe(own);
      expect(server.rows).toEqual([]);
      expect(posts(h, '/message')).toEqual([]);

      const field = h.q<HTMLInputElement>('[data-gs-form="flow"] input')!;
      const go = () => click([...h.shadow.querySelectorAll('[data-gs-form="flow"] button')].find((b) => b.textContent === FORM_WORDS.fa.send)!);
      go();
      await flush(10);
      expect(field.getAttribute('aria-invalid')).toBe('true');
      expect(server.acts).toHaveLength(2);
      typeInto(field, 'A-1042');
      go();
      await settle(h);
      expect(server.acts[2]).toMatchObject({ do: 'form', step: 2, node: 'order1', answers: { order: 'A-1042' }, revision: 1, asked: ['order'], client_submission_id: expect.any(String), conversation_id: null });
      // Its conversation is on screen, and the path is not said twice there.
      const list = h.q('.messages')!;
      expect(list.textContent).toContain('A-1042');
      expect(list.querySelectorAll('.msg-row').length).toBeGreaterThanOrEqual(2);
      expect(list.querySelectorAll('.gs-flow-said')).toHaveLength(1);
      expect(node(h)).toBe(own);
      expect(h.shadow.querySelectorAll('[data-gs-form="flow"] .gs-form')).toHaveLength(0);

      await pick(h, 'support');
      expect(server.acts[3]).toMatchObject({ do: 'choose', choice: 'support', conversation_id: CONVERSATION });
      expect(own.querySelector('[role="status"]')!.textContent).toBe(W.handed);
      expect(own.querySelector('[data-flow-do]')).toBeNull();
      const last = [...h.shadow.querySelectorAll('.msg-row')].at(-1)!;
      expect(last.textContent).toContain('دیگر چه؟');
      expect(before(own, last)).toBe(true);
      expect(kept()).toBeNull();
      expect(composer(h).style.display).toBe('flex');
    });

    it('Technical support: the department, then the leave-a-message form with it, the path above and the ways back', async () => {
      const server = new FlowServer();
      server.online = false;
      const h = await started(server, {
        renderer, late: 'hold', config: { availability: AWAY }, identity: identity('never'),
        api: (u) => (u.endsWith('/offline-messages') ? { body: { ok: true, captured: true, conversation_id: CONVERSATION, transitioning: false } } : undefined),
      });
      await pick(h, 'technical');
      await pick(h, TECH);
      const own = node(h)!;
      const submit = h.q('[data-fb-submit]')!;
      expect(before(own, submit)).toBe(true);
      expect(own.textContent).toContain('به همکاران می‌سپاریم.');
      expect(own.textContent).toContain('فنی');
      expect([...own.querySelectorAll('[data-flow-do]')].map((b) => b.getAttribute('data-flow-do'))).toEqual(['back', 'restart']);
      expect(h.q('[data-flow-choice]')).toBeNull();
      // Back is the step before, in the thread again; and forward once more.
      await press(h, '[data-flow-do="back"]');
      expect(h.q('[data-fb-submit]')).toBeNull();
      expect(composer(h).style.display).toBe('flex');
      await pick(h, TECH);
      click(h.q('[data-fb-submit]')!);
      await flush(20);
      expect(posts(h, '/offline-messages')).toEqual([]); // no contact, no message
      typeInto(h.q<HTMLInputElement>('[data-fb="email"]')!, 'sara@example.com');
      typeInto(h.q<HTMLInputElement>('[data-fb="message"]')!, 'روشن نمی‌شود');
      click(h.q('[data-fb-submit]')!);
      await settle(h);
      expect(posts(h, '/offline-messages')).toEqual([expect.objectContaining({ flow_run: RUN, department_id: TECH, message: 'روشن نمی‌شود', email: 'sara@example.com' })]);
      expect(kept()).toBeNull();
      expect(h.q('[data-flow-do], [data-fb-submit]')).toBeNull();
    });

    it('a typed message goes where it always went, names the run once, and ends the flow above it', async () => {
      const server = new FlowServer();
      const sent: Dict[] = [];
      const h = await started(server, {
        renderer, api: (u, init) => {
          if (!u.endsWith('/api/widget/message')) return undefined;
          sent.push(JSON.parse(String(init!.body)));
          return { body: { conversation_id: CONVERSATION, message_id: `m${sent.length}` } };
        },
      });
      await pick(h, 'returns');
      await send(h, 'کفش من پاره است');
      expect(sent).toEqual([expect.objectContaining({ message: 'کفش من پاره است', flow_run: RUN })]);
      expect(kept()).toBeNull();
      const own = node(h)!;
      expect(own.querySelector('[data-flow-do], [data-flow-current]')).toBeNull();
      const row = [...h.shadow.querySelectorAll('.msg-row')].find((r) => r.textContent!.includes('پاره'))!;
      expect(before(own, row)).toBe(true);
      await send(h, 'و دیگر هیچ');
      expect(sent[1]).not.toHaveProperty('flow_run');
    });

    it('the pre-chat form asked before every chat comes first; the flow starts once it is passed', async () => {
      const server = new FlowServer();
      let known = false;
      const h = await started(server, {
        renderer, identity: identity('always'),
        api: (u) => {
          if (u.includes('/identity/prechat')) { known = true; return { body: { ok: true, contact_id: 'k1', contact: { email: 'sara@example.com' } } }; }
          return u.includes('/identity/me') && known ? { body: { identity_state: 'known', contact: { email: 'sara@example.com' }, prechat: identity('always').prechat } } : undefined;
        },
      });
      expect(h.q('[data-prechat-submit]')).not.toBeNull();
      expect(server.starts).toEqual([]);
      typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
      await press(h, '[data-prechat-submit]');
      expect(server.starts).toHaveLength(1);
      expect(node(h)!.isConnected).toBe(true);
      expect(h.q('[data-prechat-submit]')).toBeNull();
    });

    it('started from a topic, its first step has the focus; finished, the topics are back with a new start and a person', async () => {
      const server = new FlowServer();
      const h = await up(server, { renderer, open: true });
      h.runtime.setTab('chat');
      await flush(20);
      const topic = h.q<HTMLElement>('[data-topic="مرجوعی"]')!;
      topic.focus();
      click(topic);
      await settle(h);
      expect(h.shadow.activeElement).toBe(h.q('[data-flow-current]'));
      const hidden = () => !!h.q('[data-topic]')!.closest('.gs-flow-on');
      expect(hidden()).toBe(true);
      await pick(h, 'returns');
      await pick(h, 'other0');
      expect(server.run).toMatchObject({ status: 'ended', outcome: 'finished' });
      expect(hidden()).toBe(false);
      const ways = () => [...node(h)!.querySelectorAll('[data-flow-do]')].map((b) => b.getAttribute('data-flow-do'));
      expect(ways()).toEqual(['restart', 'human']);
      await press(h, '[data-flow-do="restart"]');
      expect(server.starts).toHaveLength(2);
      expect(server.starts[1].start_id).not.toBe(server.starts[0].start_id);
      expect(h.shadow.activeElement).toBe(h.q('[data-flow-current]'));
      await pick(h, 'returns');
      await pick(h, 'other0');
      await press(h, '[data-flow-do="human"]');
      expect(server.acts.at(-1)).toMatchObject({ do: 'human', node: 'thanks' });
      expect(server.run).toMatchObject({ outcome: 'human' });
      expect(node(h)!.querySelector('[role="status"]')!.textContent).toBe(W.handed);
      expect(ways()).toEqual([]);
    });

    it('over the leave-a-message form: a person once the team is there, without a reload', async () => {
      const server = new FlowServer();
      server.online = false;
      let state = AWAY as Dict;
      const h = await started(server, { renderer, late: 'hold', config: { availability: AWAY }, identity: identity('never'), api: (u) => (u.includes('/api/widget/availability') ? { body: { availability: state } } : undefined) });
      await press(h, '[data-flow-do="human"]');
      expect(h.q('[data-fb-submit]')).not.toBeNull();
      expect(h.q('[data-flow-do="human"]')).toBeNull();
      state = { state: 'online', offline_mode: 'capture_message', labels: {}, next_open_at: null };
      server.online = true;
      // The state is read again when the panel opens, once a minute at most.
      const now = Date.now();
      vi.spyOn(Date, 'now').mockReturnValue(now + 61_000);
      h.runtime.close();
      h.runtime.open();
      await settle(h);
      expect(h.q('[data-fb-submit]')).not.toBeNull();
      await press(h, '[data-flow-do="human"]');
      expect(server.run).toMatchObject({ status: 'ended', outcome: 'human' });
      expect(h.q('[data-fb-submit]')).toBeNull();
    });

    it('a flow that is gone, or whose files do not come, leaves a sentence and the ordinary chat', async () => {
      const server = new FlowServer();
      server.next = [{ status: 404, body: { error: 'flow_not_found' } }];
      let h = await started(server, { renderer });
      expect(h.q('[data-gs-flow]')!.textContent).toContain(W.gone);
      expect(composer(h).style.display).toBe('flex');
      expect(h.q('[data-gs-flow] button')!.textContent).toBe(W.human);
      vi.restoreAllMocks();
      resetWindow();
      h = await started(new FlowServer(), { renderer, flow: 'fail' });
      expect(h.q('[data-gs-flow]')!.textContent).toContain(W.failed);
      expect(composer(h).style.display).toBe('flex');
      expect(kept()).toBeNull();
    });
  });
}

it('writing by the time a flow is drawn, the visitor keeps the focus', async () => {
  const h = await up(new FlowServer());
  (h.runtime as Inst).startFlow(FLOW);
  const box = h.q<HTMLTextAreaElement>('[data-msg-input]')!;
  box.focus();
  typeInto(box as unknown as HTMLInputElement, 'سلا');
  await settle(h);
  expect(node(h)!.isConnected).toBe(true);
  expect(h.shadow.activeElement).toBe(h.q('[data-msg-input]'));
});

describe('one act at a time, on the step the visitor sees', () => {
  it('two presses are one act; a lost answer is asked for again under the same id', async () => {
    const server = new FlowServer();
    const h = await started(server);
    server.next = ['lost'];
    const button = h.q('[data-flow-choice="returns"]')!;
    click(button);
    click(button);
    await flush(10);
    expect(node(h)!.getAttribute('aria-busy')).toBe('true');
    expect(server.acts).toHaveLength(1);
    await new Promise((r) => setTimeout(r, 1050));
    await settle(h);
    expect(server.acts).toHaveLength(2);
    expect(server.acts[1].action_id).toBe(server.acts[0].action_id);
    expect([server.run!.node, server.run!.step]).toEqual(['reason', 1]);
    expect(h.q('[data-flow-current]')!.getAttribute('data-flow-step')).toBe('reason');
  });

  it('no answer at all: said, and the next press of it is still the same act', async () => {
    const server = new FlowServer();
    const h = await started(server);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    server.next = [{ status: 503, body: {} }, { status: 503, body: {} }, { status: 503, body: {} }];
    click(h.q('[data-flow-choice="returns"]')!);
    await vi.advanceTimersByTimeAsync(5000);
    vi.useRealTimers();
    expect(node(h)!.querySelector('[role="status"]')!.textContent).toBe(W.failed);
    const sent = () => h.posts.filter((p) => p.url.includes('/act')).map((p) => p.body.action_id);
    expect(new Set(sent()).size).toBe(1);
    await pick(h, 'returns');
    expect(sent()).toHaveLength(4);
    expect(new Set(sent()).size).toBe(1);
    await pick(h, 'size');
    expect(new Set(sent()).size).toBe(2);
  });

  it('moved on in another tab: the current step, and a word about it', async () => {
    const server = new FlowServer();
    const h = await started(server);
    Object.assign(server.run!, { step: 4, node: 'teams', path: [{ step: 'topics', choice: 'technical' }] });
    await pick(h, 'returns');
    expect(h.q('[data-flow-current]')!.getAttribute('data-flow-step')).toBe('teams');
    expect(node(h)!.querySelector('[role="status"]')!.textContent).toBe(W.moved);
  });

  it('paused while the visitor is in it: a sentence, and the way to a person is an ordinary message', async () => {
    const server = new FlowServer();
    const h = await started(server, { api: (u) => (u.endsWith('/api/widget/message') ? { body: { conversation_id: CONVERSATION, message_id: 'm1' } } : undefined) });
    server.run!.status = 'ended';
    server.run!.outcome = 'replaced';
    await pick(h, 'returns');
    expect(h.q('[data-gs-flow]')!.textContent).toContain(W.gone);
    await press(h, '[data-gs-flow] button');
    expect(posts(h, '/api/widget/message')).toEqual([expect.objectContaining({ message: W.human })]);
    expect(posts(h, '/api/widget/message')[0]).not.toHaveProperty('flow_run');
    expect(h.q('[data-gs-flow]')).toBeNull();
  });

  it('a refused answer is said in its field and keeps what was typed', async () => {
    const server = new FlowServer();
    const h = await started(server);
    await pick(h, 'returns');
    await pick(h, 'size');
    const field = () => h.q<HTMLInputElement>('[data-gs-form="flow"] input')!;
    typeInto(field(), 'A-1');
    server.next = [{ status: 400, body: { error: 'field_too_long', field: 'order', form: true } }];
    await press(h, '[data-gs-form="flow"] button');
    expect(field().value).toBe('A-1');
    expect(field().getAttribute('aria-invalid')).toBe('true');
    expect(h.q('[data-gs-form="flow"]')!.textContent).toContain(FORM_WORDS.fa.field_too_long);
    await press(h, '[data-gs-form="flow"] button');
    expect(server.run!.node).toBe('confirm');
  });
});

describe('the visitor\'s focus and place', () => {
  it('keyboard: the focus follows an act made in the flow, stays in the composer otherwise, and every repaint leaves it', async () => {
    const server = new FlowServer();
    const h = await started(server, { realtime: true });
    const focused = () => h.shadow.activeElement as HTMLElement;
    const at = h.q('[data-flow-choice="returns"]')!;
    at.focus();
    await pick(h, 'returns');
    expect(focused()).toBe(h.q('[data-flow-current]'));
    const more = h.q('.gw-more')!;
    more.focus();
    click(more);
    expect(focused().getAttribute('data-flow-choice')).toBe('other5');
    h.runtime.refreshIdentity();
    await flush(10);
    expect(focused().getAttribute('data-flow-choice')).toBe('other5');
    const box = h.q<HTMLTextAreaElement>('[data-msg-input]')!;
    box.focus();
    await pick(h, 'other0');
    expect(focused()).toBe(box);
  });

  it('an article opened from a step: the panel\'s Back is the step again, not the article list', async () => {
    const server = new FlowServer();
    const h = await started(server, { kb: { article: { slug: 'returns-guide', title: 'مرجوعی', content: 'متن' } } });
    await pick(h, 'article');
    expect(node(h)).toBeNull();
    expect(h.fetches.some((u) => u.includes('/kb/article?') && u.includes('returns-guide'))).toBe(true);
    await press(h, '[data-view-back]');
    expect(node(h)!.isConnected).toBe(true);
    expect(server.acts).toEqual([]);
  });
});

describe('what is written while nobody is there', () => {
  for (const renderer of ['t1', 't2'] as const) {
    it(`${renderer}: left as an offline message of the run (runtime-late.js)`, async () => {
      const server = new FlowServer();
      const h = await started(server, {
        renderer, config: { availability: AWAY }, identity: { ...identity('never'), contact: { email: 'sara@example.com' } },
        api: (u) => (u.endsWith('/offline-messages') ? { body: { ok: true, conversation_id: CONVERSATION, message_id: 'm1' } } : undefined),
      });
      await pick(h, 'returns');
      await send(h, 'کفش من پاره است');
      expect([...posts(h, '/offline-messages'), ...posts(h, '/api/widget/message')]).toEqual([expect.objectContaining({ message: 'کفش من پاره است', flow_run: RUN })]);
      expect(kept()).toBeNull();
      expect(node(h)!.querySelector('[data-flow-do]')).toBeNull();
    });
  }

  it('default: the leave-a-message form opens with it, under the path; Back is where they wrote it, with their words', async () => {
    const server = new FlowServer();
    const h = await started(server, { config: { availability: AWAY }, identity: identity('never') });
    await pick(h, 'returns');
    await send(h, 'کفش من پاره است');
    expect(h.q<HTMLTextAreaElement>('[data-fb="message"]')!.value).toBe('کفش من پاره است');
    expect(before(node(h)!, h.q('[data-fb-submit]')!)).toBe(true);
    await press(h, '[data-flow-do="back"]');
    expect(h.q('[data-fb-submit]')).toBeNull();
    expect(h.q('[data-flow-current]')!.getAttribute('data-flow-step')).toBe('reason');
    expect(h.q<HTMLTextAreaElement>('[data-msg-input]')!.value).toBe('کفش من پاره است');
    expect(server.acts).toHaveLength(1);
  });
});

describe('what starts one, and what does not', () => {
  it('nothing of it is asked for or kept until a visitor starts one', async () => {
    const h = await up(new FlowServer(), {});
    h.runtime.setTab('chat');
    await flush(20);
    expect(h.scripts.filter((s) => s.includes('runtime-flow'))).toEqual([]);
    expect(h.q('link[data-gs-flows]')).toBeNull();
    expect(h.fetches.some((u) => u.includes('/widget/flows/'))).toBe(false);
  });

  it('a flow that is not live is the ordinary chat', async () => {
    const h = await up(new FlowServer(), {});
    (h.runtime as Inst).startFlow(OTHER);
    await flush(20);
    expect(h.fetches.some((u) => u.includes('/widget/flows/'))).toBe(false);
    expect(h.q('[data-gs-flow]')).toBeNull();
    expect(composer(h).style.display).toBe('flex');
  });

  it('a contact card on the home screen', async () => {
    const server = new FlowServer();
    const h = await up(server, { config: { homeCards: [{ id: 'c1', type: 'contact', title: 'مرجوعی کالا', flowId: FLOW }], homeStyleUrl: 'https://cdn.test/widget/runtime-home.css', modules: { home: 'https://cdn.test/widget/runtime-home.12345678.js' } } });
    h.shadow.querySelector('link[href*="runtime-home"]')!.dispatchEvent(new Event('load'));
    await flush(10);
    await press(h, '[data-home-flow]');
    expect(server.starts).toHaveLength(1);
    expect(node(h)!.isConnected).toBe(true);
  });

  it('a reload in the middle takes it up where it stood; one that ended elsewhere is forgotten', async () => {
    const server = new FlowServer();
    let h = await started(server);
    await pick(h, 'returns');
    const memory = { ...sessionStorage };
    const reload = async () => {
      vi.restoreAllMocks();
      resetWindow();
      Object.entries(memory).forEach(([k, v]) => sessionStorage.setItem(k, String(v)));
      h = await up(server);
      await settle(h);
    };
    await reload();
    expect(server.reads).toBe(1);
    expect(server.starts).toHaveLength(1);
    expect(h.q('[data-flow-current]')!.getAttribute('data-flow-step')).toBe('reason');
    server.run = null;
    await reload();
    expect(node(h)).toBeNull();
    expect(kept()).toBeNull();
  });

  it('a new conversation leaves it; the same topic takes it up again', async () => {
    const server = new FlowServer();
    server.rows = [];
    const h = await started(server);
    await pick(h, 'returns');
    h.runtime.setTab('home');
    await flush(10);
    expect(node(h)).toBeNull();
    (h.runtime as Inst).startFlow(FLOW);
    await settle(h);
    expect(h.q('[data-flow-current]')!.getAttribute('data-flow-step')).toBe('reason');
    expect(server.acts).toHaveLength(1);
  });
});

const row = (id: string, body: string, sender: string): Row => ({ id, body, sender, created_at: new Date().toISOString() });
it('in a conversation there already is, it stands under what was said, and above what comes after', async () => {
  const server = new FlowServer();
  const h = await up(server, { chat: undefined, realtime: true, conversations: [{ id: CONVERSATION }], history: { [CONVERSATION]: [row('m1', 'سلام', 'visitor'), row('m2', 'بفرمایید', 'operator')] as never } });
  h.runtime.__test.openConversation(CONVERSATION);
  await flush(20);
  (h.runtime as Inst).startFlow(FLOW);
  await settle(h);
  const text = () => [...h.shadow.querySelectorAll('.messages .msg-row, .messages [data-gs-flow]')].map((e) => (e.matches('[data-gs-flow]') ? 'flow' : /سلام|بفرمایید|تازه/.exec(e.textContent!)?.[0]));
  expect(text()).toEqual(['سلام', 'بفرمایید', 'flow']);
  h.emitMessages([{ ...row('m3', 'پیام تازه', 'operator'), conversation_id: CONVERSATION }]);
  await flush(20);
  expect(text()).toEqual(['سلام', 'بفرمایید', 'flow', 'تازه']);
  await pick(h, 'returns');
  expect(server.acts[0]).toMatchObject({ conversation_id: CONVERSATION });
});

/** `ctx`, as the chat menu's module gets it (this one draws nothing). */
let lent: { ctx: { menuNow(): Array<{ id: string; run(): void }> }; end(done: (what: string) => void): void; unsaved(): boolean } | null = null;
const withMenu = () => {
  lent = null;
  const mod = { v: 1, create(l: typeof lent) { lent = l; return { refresh() {}, close() {}, language() {}, note() {}, transcript() {} }; } };
  Object.defineProperty(win, '__gs_mod_menu', { configurable: true, get: () => mod, set: () => {} });
  return { controls: { menu: true, window: false, end: true, export: false, words: CONTROL_WORDS.fa, styleUrl: 'https://cdn.test/widget/runtime-menu.abc.css' } };
};

it.each(TEMPLATES)('End chat takes the flow of that chat along, in %s', async (renderer) => {
  const server = new FlowServer();
  const h = await up(server, {
    renderer, chat: undefined, realtime: true, config: withMenu(), conversations: [{ id: CONVERSATION }],
    history: { [CONVERSATION]: [row('m1', 'سلام', 'visitor'), row('m2', 'بفرمایید', 'operator')] as never },
    api: (u) => (u.endsWith('/close') ? { body: { ok: true, status: 'closed', closed_id: 'cl1', already: false } } : undefined),
  });
  h.runtime.__test.openConversation(CONVERSATION);
  await flush(20);
  h.shadow.querySelectorAll('link[data-gs-part]').forEach((l) => l.dispatchEvent(new Event('load')));
  await flush(10);
  (h.runtime as Inst).startFlow(FLOW);
  await settle(h);
  await pick(h, 'returns');
  expect(kept()).toEqual({ run: RUN, v: 1 });
  expect(await new Promise((done) => { lent!.end(done); })).toBe('closed');
  await settle(h);
  expect(node(h)).toBeNull();
  expect(kept()).toBeNull();
});
