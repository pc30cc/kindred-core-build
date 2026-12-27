/**
 * Core's own parts (public/widget/runtime-part-<id>.js), with the SHIPPED
 * files (docs/operations/WIDGET_TEMPLATE_RULES.md §2, "Core's parts"):
 *
 *  - create() of each names what Core hands it, one for one in Core's order;
 *  - without an option none is asked for, in any template; with one, its own;
 *  - the loader usually has them in before Core starts. When one is still on
 *    its way, what needs it waits: a pre-chat form does not go without the
 *    workspace's fields, a flow starts once it can, a ticket's form does not
 *    begin as the leave-a-message form; when it does not come, each falls
 *    back as it does where its module does not come;
 *  - the loader asks for them with the first files and starts Core without
 *    one that keeps it waiting 1.5 seconds.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { CORE_PARTS, boot, click, flush, resetWindow, typeInto, win, type BootOptions, type Dict, type Harness } from './coreFeaturesHarness';
import { ticketsConfig, TicketServer } from './tickets/ticketServer';
import { FLOW, FlowServer } from './flows/flowServer';
import { FLOW_WORDS } from '../../../shared/widgetFlowWords';
import { FORM_WORDS } from '../../../shared/widgetFormWords';
import { CONTROL_WORDS } from '../../../shared/widgetControlsWords';
import { SHOP_WORDS } from '../../../shared/widgetShopWords';
import { CALL_WORDS } from '../../../shared/widgetCallWords';

const read = (path: string) => readFileSync(resolve(process.cwd(), path), 'utf8');
const TEMPLATES = ['default', 't1', 't2'] as const;
const css = (name: string) => `https://cdn.test/widget/${name}.abc.css`;
const FORMS = {
  forms: {
    words: FORM_WORDS.fa, styleUrl: css('runtime-form'),
    prechat: { id: '11111111-1111-4111-8111-111111111111', revision: 1, title: '', intro: '', fields: [{ id: 'company', type: 'short_text', label: 'نام شرکت', required: true }] },
  },
};
const FLOWS = { flows: { ids: [FLOW], words: FLOW_WORDS.fa, styleUrl: css('runtime-flow') } };
const CONTROLS = { controls: { menu: true, window: false, end: true, export: false, words: CONTROL_WORDS.fa, styleUrl: css('runtime-menu') } };
const LANGUAGE = {
  language: {
    id: 'fa', dir: 'rtl', intl: 'fa-IR', packUrl: null, styleUrl: css('runtime-lang'),
    options: [{ id: 'fa', name: 'فارسی', dir: 'rtl' }, { id: 'en', name: 'English', dir: 'ltr' }],
  },
  modules: { lang: 'https://cdn.test/widget/runtime-lang.abc.js' },
};
const CARDS = { homeCards: [{ id: 'c1', type: 'contact', items: [{ kind: 'phone', value: '+982100000000', label: 'تلفن' }] }], homeStyleUrl: css('runtime-home') };
const CALLS = { calls: { actions: true, share: true, words: CALL_WORDS.fa, styleUrl: css('runtime-calls'), shareStyleUrl: css('runtime-share') } };

beforeEach(() => { resetWindow(); sessionStorage.clear(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const asked = (h: Harness) => h.scripts.map((src) => /runtime-part-([a-z]+)\.js/.exec(src)?.[1]).filter(Boolean).sort();
const styled = async (h: Harness) => {
  await flush(20);
  h.shadow.querySelectorAll('link').forEach((l) => l.dispatchEvent(new Event('load')));
  await flush(20);
};

describe('what Core hands a part', () => {
  const core = read('public/widget/runtime.js');
  const list = (text: string) => text.replace(/\/\/.*$/gm, '').split(',').map((name) => name.trim()).filter(Boolean);
  it.each(CORE_PARTS)('%s: the parameters of create() are its arguments, by name and in order', (file) => {
    const id = /part-([a-z]+)/.exec(file)![1];
    const params = list(/create: function \(([^)]*)\)/.exec(read(file))![1]);
    const calls = [...core.matchAll(/return mod\.create\(([\s\S]*?)\);\n {4}\}/g)].map((m) => m[1]);
    // The forms' and the shop's first is an object of their own.
    const given = calls.map((call) => list(call.replace(/^\{[\s\S]*\n {6}\}/, 'deps')));
    expect(given, id).toContainEqual(params);
    expect(core).toContain(`corePart(ctx, '${id}', `);
  });

  // A browser may hold one of the two from another build: a list that moved
  // is another contract, and Core takes no part of another one. When this
  // fails after a change of a list (or of `core`), write the stamp it gives in
  // the part (`v`) and in Core's corePart(ctx, '<id>', '<stamp>', …).
  it.each(CORE_PARTS)('%s: its stamp is that of its list, in the file and in Core', (file) => {
    const id = /part-([a-z]+)/.exec(file)![1];
    const src = read(file);
    const params = list(/create: function \(([^)]*)\)/.exec(src)![1]);
    const call = core.slice(core.indexOf(`corePart(ctx, '${id}', `));
    const own = params[0] === 'deps' ? [.../mod\.create\(\{([\s\S]*?)\n {6}\}/.exec(call)![1].matchAll(/^ {8}(\w+):/gm)].map((m) => m[1]) : [];
    const under = params.includes('core') ? [...core.matchAll(/^ {6}([gs]et \w+)\(/gm)].map((m) => m[1]) : [];
    if (params[0] === 'deps') expect(own.length).toBeGreaterThan(5);
    if (params.includes('core')) expect(under.length).toBeGreaterThan(15);
    const stamp = createHash('sha256').update([params, own, under].map((names) => names.join()).join('|')).digest('hex').slice(0, 4);
    expect(/^ {4}v: '(\w+)',$/m.exec(src)?.[1], `${id}: its v`).toBe(stamp);
    expect(/^corePart\(ctx, '\w+', '(\w+)'/.exec(call)?.[1], `${id}: Core's`).toBe(stamp);
  });

  it('one of another build is as good as none', async () => {
    const create = vi.fn();
    win['__gs_mod_part-flows'] = { v: 1, create };
    const h = boot({ config: FLOWS, coreParts: 'tick' });
    await flush(30);
    (h.runtime as Inst).startFlow(FLOW);
    await flush(30);
    expect(h.q('[data-msg-input]')).toBeTruthy();
    expect(create).not.toHaveBeenCalled();
  });
});
type Inst = Harness['runtime'] & { startFlow(id: string): boolean | void };

describe('which parts are asked for', () => {
  it.each(TEMPLATES)('%s: none with everything off', async (renderer) => {
    const h = boot({ renderer, coreParts: 'tick' });
    await flush(30);
    h.runtime.setTab('chat');
    await flush(30);
    h.runtime.setTab('home');
    await flush(30);
    expect(asked(h)).toEqual([]);
  });

  it.each([
    ['forms', FORMS, ['forms']],
    ['flows', FLOWS, ['flows']],
    ['the shop', { shop: { products: true, cart: false, coupons: false, words: SHOP_WORDS.fa, styleUrl: css('runtime-shop') } }, ['shop']],
    ['tickets', ticketsConfig(), ['controls', 'forms', 'tickets']],
    ['controls', CONTROLS, ['controls']],
    ['languages', LANGUAGE, ['lang']],
    ['home cards', CARDS, ['home']],
    ['calls', CALLS, ['calls']],
  ] as Array<[string, Dict, string[]]>)('%s: its own', async (_name, config, parts) => {
    for (const renderer of TEMPLATES) {
      resetWindow();
      vi.restoreAllMocks();
      const h = boot({ renderer, config, coreParts: 'tick' });
      await flush(30);
      // (A menu of its own holds the calls: what gives the menu its items comes with them.)
      expect(asked(h), renderer).toEqual(config === CALLS && renderer !== 'default' ? [...parts, 'controls'] : parts);
    }
  });
});

describe('a part that is still on its way', () => {
  const always = { identity_state: 'anonymous', contact: null, prechat: { ask_name: false, ask_email: true, ask_phone: false, require_email: true, timing: 'always' } };
  async function chat(opts: BootOptions) {
    const h = boot(opts);
    await flush(30);
    h.runtime.setTab('chat');
    await flush(30);
    h.runtime.__test.setConnectionState('online');
    await flush(10);
    return h;
  }
  const prechats = (h: Harness) => h.posts.filter((p) => p.url.endsWith('/identity/prechat'));

  it.each(TEMPLATES)('%s: the pre-chat form waits for the workspace\'s fields, and asks them', async (renderer) => {
    const h = await chat({ renderer, config: FORMS, identity: always, coreParts: 'hold' });
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
    click(h.q('[data-prechat-submit]')!);
    await flush(20);
    expect(prechats(h)).toEqual([]);
    h.releaseParts();
    await styled(h);
    expect(h.q('[data-gs-form] .gs-form')).toBeTruthy();
    expect(prechats(h)).toEqual([]); // a required field is still empty
    expect(h.q<HTMLInputElement>('[data-prechat="email"]')!.value).toBe('sara@example.com');
    typeInto(h.q<HTMLInputElement>('[data-gs-form] [id$="-company"]')!, 'نیلوفر');
    click(h.q('[data-prechat-submit]')!);
    await flush(20);
    expect(prechats(h).map((p) => (p.body.form as Dict).answers)).toEqual([{ company: 'نیلوفر' }]);
  });

  it('one that does not come leaves today\'s form, which goes without them', async () => {
    const h = await chat({ config: FORMS, identity: always, coreParts: 'fail' });
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
    click(h.q('[data-prechat-submit]')!);
    await flush(20);
    expect(prechats(h).map((p) => p.body.form)).toEqual([undefined]);
  });

  it('a flow asked for meanwhile starts then', async () => {
    const server = new FlowServer();
    const h = boot({ chat: 'real', config: FLOWS, coreParts: 'hold', api: (u, init) => server.answer(u, init) });
    await flush(30);
    (h.runtime as Inst).startFlow(FLOW);
    await flush(20);
    expect(h.posts.filter((p) => /\/flows\//.test(p.url))).toEqual([]);
    h.releaseParts();
    await styled(h);
    expect(h.q('[data-gs-flow] .gs-flow')).toBeTruthy();
  });
  it('and leads to the chat when it does not come', async () => {
    const h = boot({ config: FLOWS, coreParts: 'fail' });
    (h.runtime as Inst).startFlow(FLOW);
    await flush(30);
    expect(h.runtime.__test.chatState().activeTab ?? 'chat').toBe('chat');
    expect(h.q('[data-gs-flow]')).toBeNull();
    expect(h.q('[data-msg-input]')).toBeTruthy();
  });

  const away = { availability: { state: 'offline', offline_mode: 'capture_message', labels: {}, next_open_at: null } };
  it.each(TEMPLATES)('%s: a ticket\'s form never begins as the leave-a-message form', async (renderer) => {
    const server = new TicketServer();
    const h = await chat({ renderer, config: { ...ticketsConfig('prefer'), ...away }, coreParts: 'hold', api: (u, init) => server.answer(u, init) });
    expect(h.q('[data-fb]')).toBeNull();
    h.releaseParts();
    await styled(h);
    expect(h.q('[data-fb]')).toBeNull();
    expect(h.q('[data-gs-ticket], .gs-ticket')).toBeTruthy();
  });
  it('and is that form when the part does not come', async () => {
    const h = await chat({ config: { ...ticketsConfig('prefer'), ...away }, coreParts: 'fail' });
    await flush(30);
    expect(h.q('[data-fb]')).toBeTruthy();
  });

  it('is given up after 8 seconds', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
    const h = boot({ config: { ...ticketsConfig('prefer'), ...away }, coreParts: 'hold' });
    await wait(100);
    h.runtime.setTab('chat');
    await wait(7_000);
    expect(h.q('[data-fb]')).toBeNull();
    await wait(1_500);
    expect(h.q('[data-fb]')).toBeTruthy();
  });
});

/** What the review of the parts found. */
describe('a part that comes late, or not at all', () => {
  const ask = (more: Dict = {}) => ({ identity_state: 'anonymous', contact: null, prechat: { ask_name: true, ask_email: true, ask_phone: false, require_email: true, timing: 'always', ...more } });
  const away = { availability: { state: 'offline', offline_mode: 'capture_message', labels: {}, next_open_at: null } };
  const wait = async (ms: number) => { await vi.advanceTimersByTimeAsync(ms); };
  /** The panel on the chat, with the clock in the test's hand. */
  async function slow(opts: BootOptions) {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const h = boot(opts);
    await wait(100);
    h.runtime.setTab('chat');
    await wait(50);
    h.runtime.__test.setConnectionState('online');
    await wait(50);
    return h;
  }

  it('the pre-chat form is through, also when the part comes while its answer is on the way', async () => {
    let answer: (a: Dict) => void = () => {};
    const h = await slow({
      config: FORMS, identity: ask(), coreParts: 'hold',
      api: (u) => (u.includes('/identity/prechat') ? new Promise((res) => { answer = res as never; }) : undefined),
    });
    typeInto(h.q<HTMLInputElement>('[data-prechat="name"]')!, 'Sara');
    typeInto(h.q<HTMLInputElement>('[data-prechat="email"]')!, 'sara@example.com');
    click(h.q('[data-prechat-submit]')!);
    await wait(8_500);
    expect(h.posts.filter((p) => p.url.endsWith('/identity/prechat'))).toHaveLength(1);
    h.releaseParts();
    await wait(50);
    answer({ status: 200, body: { ok: true, contact_id: 'c-1', contact: { name: 'Sara', email: 'sara@example.com' }, identity_state: 'identified' } });
    await wait(300);
    expect(h.q('[data-err="form"]')?.textContent || '').toBe('');
    expect(h.q('[data-prechat]')).toBeNull();
  });

  it('the message left is taken, also when the part comes while its answer is on the way', async () => {
    let answer: (a: Dict) => void = () => {};
    const offline = { ...FORMS.forms, prechat: undefined, offline: FORMS.forms.prechat };
    const h = await slow({
      config: { forms: offline, ...away }, coreParts: 'hold',
      api: (u) => (u.includes('/offline-messages') ? new Promise((res) => { answer = res as never; }) : undefined),
    });
    typeInto(h.q<HTMLInputElement>('[data-fb="email"]')!, 'sara@example.com');
    typeInto(h.q<HTMLInputElement>('[data-fb="message"]')!, 'Hello');
    click(h.q('[data-fb-submit]')!);
    await wait(8_500);
    const left = () => h.posts.filter((p) => p.url.endsWith('/offline-messages'));
    expect(left()).toHaveLength(1);
    h.releaseParts();
    await wait(50);
    answer({ status: 200, body: { captured: true, conversation_id: 'conv-left' } });
    await wait(300);
    expect(h.runtime.__test.chatState().conversationId).toBe('conv-left');
    expect(h.q('.fallback-status.error, .fallback-status.err')).toBeNull();
    expect(left()).toHaveLength(1);
  });

  it('one that comes after it was given up changes nothing any more', async () => {
    const server = new TicketServer();
    const h = await slow({ config: { ...ticketsConfig('prefer'), ...away }, coreParts: 'hold', api: (u, init) => server.answer(u, init) });
    await wait(8_500);
    const field = h.q<HTMLInputElement>('[data-fb="message"]')!;
    typeInto(field, 'Half a sen');
    h.releaseParts();
    await wait(500);
    expect(h.q('[data-fb="message"]')).toBe(field);
    expect(field.value).toBe('Half a sen');
    expect(h.q('[data-gs-ticket]')).toBeNull();
  });

  describe.each([['which does not come', 'fail'], ['which is still on its way', 'hold']] as const)('without the tickets\' part, %s', (_name, coreParts) => {
    it('a message to a closed ticket is said to have failed', async () => {
      vi.spyOn(console, 'warn').mockImplementation(() => {});
      const cid = '99999999-9999-4999-8999-999999999999';
      const h = boot({
        chat: 'real', config: ticketsConfig(), coreParts, conversations: [{ id: cid }],
        api: (u, init) => {
          if (u.endsWith('/api/widget/message') && init?.method === 'POST') return { status: 409, body: { error: 'ticket_closed', code: 'ticket_closed' } };
          if (u.includes('/history')) return { body: { conversation_id: cid, messages: [{ id: 'm1', body: 'Hi', sender_type: 'operator', created_at: new Date().toISOString() }] } };
          return undefined;
        },
      });
      await flush(30);
      h.runtime.__test.setConnectionState('online');
      h.runtime.__test.openConversation(cid);
      await flush(30);
      h.runtime.__test.send('Is anybody there?');
      await flush(30);
      const mine = () => (h.runtime.__test.chatState() as { messages?: Dict[] }).messages?.filter((m) => m.sender === 'visitor') || [];
      if (coreParts === 'hold') { h.failParts(); await flush(30); }
      expect(h.posts.filter((p) => p.url.endsWith('/api/widget/message'))).toHaveLength(1);
      expect(mine().map((m) => [m.body, m.status])).toEqual([['Is anybody there?', 'failed']]);
      expect(h.body.textContent).toContain('Is anybody there?');
    });
  });

  it.each(TEMPLATES)('%s: the visitor goes on in the field they are filling in', async (renderer) => {
    const everything = { ...FORMS, ...FLOWS, ...CONTROLS, ...CARDS, ...LANGUAGE, ...ticketsConfig(), shop: { products: true, cart: false, coupons: false, words: SHOP_WORDS.fa, styleUrl: css('runtime-shop') } };
    const h = boot({ renderer, config: everything, identity: ask(), coreParts: 'hold' });
    await flush(30);
    h.runtime.setTab('chat');
    await flush(30);
    const email = h.q<HTMLInputElement>('[data-prechat="email"]')!;
    email.focus();
    typeInto(email, 'sara@exam');
    h.releaseParts();
    await styled(h);
    expect(h.q('[data-prechat="email"]')).toBe(email);
    expect(h.shadow.activeElement).toBe(email);
    expect(h.q('[data-gs-form] .gs-form')).toBeTruthy(); // the workspace's fields came to it
  });

  it('a flow\'s form step says so when only the forms\' part does not come', async () => {
    const server = new FlowServer();
    const h = boot({
      chat: 'real', config: { ...FLOWS, forms: { words: FORM_WORDS.fa, styleUrl: css('runtime-form') } }, coreParts: 'hold',
      api: (u, init) => server.answer(u, init),
    });
    await flush(30);
    h.runtime.__test.setConnectionState('online');
    h.releaseParts('flows');
    h.failParts();
    await flush(10);
    (h.runtime as Inst).startFlow(FLOW);
    await styled(h);
    for (const id of ['returns', 'size']) { click(h.q(`[data-flow-current] [data-flow-choice="${id}"]`)!); await styled(h); }
    expect(h.q('[data-gs-flow]')!.textContent).toContain(FLOW_WORDS.fa.failed);
  });

  it.each(['fail', 'hold', 'before'] as const)('the sound a visitor turned off stays off (the part: %s)', async (coreParts) => {
    let beeps = 0;
    const param = { value: 0, setValueAtTime() {}, linearRampToValueAtTime() {}, exponentialRampToValueAtTime() {} };
    win.AudioContext = class {
      state = 'running'; currentTime = 0; destination = {};
      resume() { return Promise.resolve(); }
      createGain() { const node = { gain: param, connect: () => node }; return node; }
      createOscillator() { return { type: '', frequency: param, connect: (n: unknown) => n, stop() {}, start: () => { beeps += 1; } }; }
    };
    /** A reply while the panel is closed; how often it beeped. */
    const reply = async (off: boolean) => {
      resetWindow();
      vi.restoreAllMocks();
      beeps = 0;
      if (off) localStorage.setItem('gs:sound:ws-test', '0'); else localStorage.clear();
      const h = boot({ config: CONTROLS, coreParts, realtime: true, conversations: [{ id: 'conv-1' }], history: { 'conv-1': [] } });
      await flush(30);
      h.runtime.__test.openConversation('conv-1');
      await flush(20);
      h.runtime.close();
      window.dispatchEvent(new Event('pointerdown'));
      h.emitMessages([{ id: 'r-1', conversation_id: 'conv-1', body: 'Hello', sender_type: 'operator', created_at: new Date().toISOString() }]);
      await flush(20);
      return beeps;
    };
    try {
      expect(await reply(false)).toBeGreaterThan(0);
      expect(await reply(true)).toBe(0);
    } finally { delete win.AudioContext; }
  });

  describe('a flow asked for from home', () => {
    const topics = { ...FLOWS, availability: { state: 'online', offline_mode: 'capture_message', live_chat_enabled: true }, templateOptions: { topics: [{ label: 'Returns', icon: 'box', flowId: FLOW }], homeTopics: true } };
    /** t1's home has the topics; elsewhere it is what a home card or a smart rule calls. */
    async function pressed(renderer: 'default' | 't1' | 't2', more: BootOptions = {}) {
      const server = new FlowServer();
      const h = boot({ renderer, chat: 'real', config: topics, coreParts: 'hold', api: (u, init) => server.answer(u, init), ...more });
      await flush(20);
      await new Promise((r) => setTimeout(r, 340));
      await flush(20);
      h.runtime.__test.setConnectionState('online');
      h.runtime.setTab('home');
      await flush(20);
      expect(h.q('.wy-home-scroll')).toBeTruthy();
      if (renderer === 't1') click(h.q('[data-topic]')!); else (h.runtime as Inst).startFlow(FLOW);
      await flush(20);
      return h;
    }
    const starts = (h: Harness) => h.posts.filter((p) => p.url.endsWith('/flows/start'));
    const said = (h: Harness) => h.posts.filter((p) => p.url.endsWith('/api/widget/message')).map((p) => p.body.message);

    it.each(TEMPLATES)('%s: the chat is there at once, and it starts in it', async (renderer) => {
      const h = await pressed(renderer);
      expect(h.q('.wy-home-scroll')).toBeNull();
      expect(h.q('.wy-skeleton')).toBeTruthy();
      h.releaseParts();
      await styled(h);
      expect(starts(h)).toHaveLength(1);
      expect(h.q('[data-gs-flow] .gs-flow')).toBeTruthy();
    });
    it('not once the visitor went elsewhere, or closed the panel', async () => {
      for (const leave of [(h: Harness) => { h.runtime.setTab('help'); }, (h: Harness) => { h.runtime.close(); }]) {
        resetWindow();
        vi.restoreAllMocks();
        const h = await pressed('t1');
        leave(h);
        await flush(10);
        h.releaseParts();
        await styled(h);
        expect(starts(h)).toEqual([]);
        expect(h.q('[data-gs-flow]')).toBeNull();
      }
    });
    it('under what the visitor\'s conversation says already, whichever of the two is in first', async () => {
      const old = [{ __id: 'm-1', id: 'm-1', conversation_id: 'conv-1', body: 'As before', sender: 'operator', senderType: 'operator', time: new Date() }];
      for (const first of ['part', 'history']) {
        resetWindow();
        vi.restoreAllMocks();
        const h = await pressed('default', { chat: undefined, conversations: [{ id: 'conv-1', operatorName: 'S' }], history: { 'conv-1': old }, holdHistory: true });
        const steps = [() => h.releaseParts(), () => h.releaseHistory()];
        if (first === 'history') steps.reverse();
        for (const step of steps) { step(); await styled(h); }
        expect(starts(h), first).toHaveLength(1);
        const row = [...h.shadow.querySelectorAll('.msg-row')].find((el) => el.textContent!.includes('As before'))!;
        expect(row.compareDocumentPosition(h.q('[data-gs-flow] .gs-flow')!) & Node.DOCUMENT_POSITION_FOLLOWING, first).toBeTruthy();
      }
    });
    it('and its words are sent when it does not come', async () => {
      const h = await pressed('t1');
      h.failParts();
      await flush(40);
      expect(said(h)).toEqual(['Returns']);
      expect(h.q('.wy-skeleton')).toBeNull();
    });
  });
});

describe('the loader', () => {
  const LOADER = read('public/widget/loader.js');
  const u = (name: string) => `https://cdn.test/widget/${name}`;
  const PART = u('runtime-part-forms.0123abcd.js');
  const tick = async (n = 12) => { for (let i = 0; i < n; i++) await new Promise((r) => setTimeout(r, 0)); };
  /** The panel opened with the first files in; `part` decides how the part answers. */
  async function open(modules: Dict | undefined, part: 'load' | 'hold' | 'error' = 'load') {
    const order: string[] = [];
    const held: Array<() => void> = [];
    const watch = (target: Node) => {
      const real = target.appendChild.bind(target);
      vi.spyOn(target, 'appendChild').mockImplementation(((node: HTMLElement & { src?: string; href?: string }) => {
        const url = node.src || node.href || '';
        if (node.tagName === 'SCRIPT' || node.tagName === 'LINK') {
          order.push(url);
          const mine = url.includes('runtime-part-');
          const answer = () => { node.dispatchEvent(new Event(mine && part === 'error' ? 'error' : 'load')); };
          if (mine && part === 'hold') held.push(answer); else setTimeout(answer, 0);
        }
        return real(node);
      }) as never);
    };
    win.__gs_id = 'ws-test';
    win.__gs_api_base = 'https://api.test';
    const config = {
      enabled: true, features: { chat: true }, primaryColor: '#3B82F6', templateId: 'default', locale: 'en', loaderVersion: 'lv1',
      styleUrl: u('runtime.0123abcd.css'), runtimeUrl: u('runtime.0123abcd.js'), presentationRegistryUrl: u('presentation-registry.0123abcd.js'),
      presentationUrl: u('presentation-default.0123abcd.js'), presentationStyleUrl: u('presentation-default.0123abcd.css'), modules,
    };
    win.fetch = vi.fn((url: string) => Promise.resolve({
      ok: true, status: 200, headers: { get: () => null },
      json: () => Promise.resolve(String(url).includes('/boot') ? { session_token: 't', workspace_id: 'ws-test', protocol: 3, availability: { state: 'online' }, config } : {}),
    }));
    watch(document.head);
    new Function(LOADER).call(window);
    await tick();
    const root = document.querySelector('gs-widget')!.shadowRoot!;
    watch(root);
    win.__gs_presentation_default = { prepare: () => Promise.resolve(), create: () => ({}) };
    win.__gs_presentation_registry = { resolve: () => ({ globalKey: '__gs_presentation_default' }) };
    const init = vi.fn(() => ({ open() {}, close() {}, toggle() {}, isOpen: () => true }));
    win.__gs_runtime = { init };
    root.querySelector<HTMLButtonElement>('.launcher')!.click();
    await tick();
    return { init, order, release: async () => { held.splice(0).forEach((f) => f()); await tick(); } };
  }

  it('asks for a part with the first files, before Core starts, and for nothing else of `modules`', async () => {
    const on = await open({ chat: u('runtime-chat.0123abcd.js'), 'part-forms': PART, form: u('runtime-form.0123abcd.js') }, 'hold');
    expect(on.order).toContain(PART);
    expect(on.order.some((url) => /runtime-(chat|form)\./.test(url))).toBe(false);
    expect(on.init).not.toHaveBeenCalled();
    await on.release();
    expect(on.init).toHaveBeenCalledTimes(1);
  });
  it('starts Core without one that takes longer than 1.5 seconds, once', async () => {
    const on = await open({ 'part-forms': PART }, 'hold');
    await new Promise((r) => setTimeout(r, 1_300));
    expect(on.init).not.toHaveBeenCalled();
    await new Promise((r) => setTimeout(r, 350));
    expect(on.init).toHaveBeenCalledTimes(1);
    await on.release();
    expect(on.init).toHaveBeenCalledTimes(1);
  });
  it('and at once without one that is not there (its canonical name tried too)', async () => {
    const on = await open({ 'part-forms': PART }, 'error');
    expect(on.order.filter((url) => url.includes('runtime-part-forms'))).toHaveLength(2);
    expect(on.init).toHaveBeenCalledTimes(1);
  });
  it('waits for nothing without a part', async () => {
    const on = await open(undefined);
    expect(on.order.some((url) => url.includes('runtime-part-'))).toBe(false);
    expect(on.init).toHaveBeenCalledTimes(1);
  });
});
