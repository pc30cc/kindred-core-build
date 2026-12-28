/**
 * What Core lends the chat's menu, the separate window and the printout
 * (docs/visitor-widget/P6.md §6 to §8), with the SHIPPED runtime.js and the
 * real renderers. The three modules are this test's own: it stands where
 * runtime-menu.js, runtime-window.js and runtime-print.js do.
 *
 *  - without `config.controls` no module is asked for, no channel is opened
 *    and nothing is kept, in any template;
 *  - the menu's module comes with the first opening of the panel, and again
 *    after a failure;
 *  - `ctx.menuNow()` gives the providers' items in their order, a provider
 *    that throws or offers something that cannot run harms nobody, and
 *    `ctx.menuChanged` is called for a different answer only;
 *  - an end waits for what is on its way and for a call; a refusal clears
 *    nothing; once it is done the draft, the quote, the file and the message
 *    that had not gone are gone, and thread, rating and list are read again;
 *  - the printout's rows come from the server, its sentences from the thread's;
 *  - the sound's choice stays in this browser;
 *  - the rating's card waits for the chosen look, and has the template's own
 *    when the module does not come;
 *  - the tabs hear of a chat begun, read, ended and rated and of a call, a
 *    call in another tab refuses a second one, and what they say is acted on.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, win, type ApiAnswer, type BootOptions, type ConversationSeed, type Dict, type Harness } from '../coreFeaturesHarness';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';

const CID = '33333333-3333-4333-8333-333333333333';
const W = CONTROL_WORDS.fa;
const TEMPLATES = ['default', 't1', 't2'] as const;
const T = (min: number) => new Date(Date.now() - min * 60_000).toISOString();
const said = (id: string, who: 'visitor' | 'agent', text: string, min: number) =>
  ({ id, role: who, sender_type: who === 'agent' ? 'agent' : 'contact', ...(who === 'agent' ? { sender_name: 'سارا' } : {}), text, time: T(min), conversation_id: CID });
const closedLine = {
  id: 'cl1', role: 'system', sender_type: 'system', text: 'The conversation was closed', body: 'The conversation was closed', time: T(0), conversation_id: CID,
  metadata: { kind: 'conversation_closed', by: 'visitor', closed_reason: 'visitor', agent_name: null, status: 'closed' },
};
const THREAD = [said('m1', 'visitor', 'سلام', 5), said('m2', 'agent', 'بفرمایید', 4)];
const controls = (over: Dict = {}) => ({
  controls: { menu: false, window: false, end: false, export: false, words: W, styleUrl: 'https://cdn.test/widget/runtime-menu.abc.css', ...over },
});

type Lent = Dict & {
  ctx: Dict & { menuItems: Array<(ctx: unknown) => unknown>; menuNow: () => Array<{ id: string; run: () => void }>; menuChanged: (() => void) | null };
  thread: () => Dict; pending: () => string; unsaved: () => boolean; calls: () => boolean;
  end: (done: (what: string) => void) => void; print: (done: (what: string) => void) => void;
  sound: { allowed: boolean; on: () => boolean; set: (on: boolean) => void };
};
type LentTabs = Dict & { here: () => Dict; heard: (m: Dict) => void; draft: (cid: string | null, text: string) => void; hide: (text: string) => void; chimed: { get: () => string; set: (id: string) => void } };
let menu: Lent | null;
let tabs: LentTabs | null;
let told: Dict[];
let rang: string[];
let elsewhere: boolean;
let closes: number;
let papers: Array<{ paper: Dict; chat: Dict }>;
/** A module of this test's in the place of the shipped file (whose own assignment changes nothing). */
const standIn = (name: string, mod: unknown) => Object.defineProperty(win, `__gs_mod_${name}`, { configurable: true, get: () => mod, set: () => {} });

beforeEach(() => {
  vi.useRealTimers();
  resetWindow();
  localStorage.clear();
  menu = null; tabs = null; told = []; rang = []; elsewhere = false; closes = 0; papers = [];
  standIn('menu', { v: 1, create(lent: Lent) {
    menu = lent;
    return { refresh() {}, close() { closes += 1; }, language() {}, note() {}, transcript() {}, scale: (vm: Dict) => `<div class="own-scale" data-csat-rate="3">${String(vm.rating)}</div>` };
  } });
  standIn('window', { v: 1, create(lent: LentTabs) {
    tabs = lent;
    return { tell: (m: Dict) => told.push(m), chime: (id: string, play: () => unknown) => { rang.push(id); play(); }, callElsewhere: () => elsewhere, language() {} };
  } });
  standIn('print', { v: 1, create: (paper: Dict) => ({ print(chat: Dict, done: (what: string) => void) { papers.push({ paper, chat }); done('shown'); } }) });
});
afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

/** The stylesheet's answer (jsdom loads none). */
const styled = async (h: Harness, event = 'load') => {
  await flush(20);
  h.shadow.querySelectorAll('link[data-gs-part]').forEach((l) => l.dispatchEvent(new Event(event)));
  await flush(10);
};
async function thread(opts: BootOptions & { route?: (url: string, init?: RequestInit) => ApiAnswer | undefined } = {}) {
  const h = boot({
    renderer: 'default', realtime: true,
    conversations: [{ id: CID, status: 'open', operatorName: 'سارا', updatedAt: T(4) }],
    history: { [CID]: THREAD },
    config: controls({ end: true }),
    api: (url, init) => opts.route?.(url, init),
    ...opts,
  });
  await flush(20);
  h.runtime.__test.openConversation(CID);
  await flush(30);
  h.runtime.__test.setConnectionState('online');
  await styled(h);
  return h;
}
const asked = (h: Harness, name: string) => h.scripts.filter((s) => s.includes(`runtime-${name}`)).length;
const input = (h: Harness) => h.q<HTMLTextAreaElement>('[data-msg-input]')!;
const outcome = (act: (done: (what: string) => void) => void) => new Promise<string>((resolve) => { act(resolve); });

describe('without config.controls', () => {
  for (const renderer of TEMPLATES) {
    it(`${renderer}: nothing of it is asked for, listened to or kept`, async () => {
      const channel = vi.fn();
      vi.stubGlobal('BroadcastChannel', channel);
      const h = await thread({ renderer, config: {} });
      h.emitMessages([{ ...said('m3', 'agent', 'هنوز هستید؟', 0), sender_name: 'سارا' }]);
      await flush(20);
      h.runtime.close();
      h.runtime.open();
      await flush(20);
      expect(['menu', 'window', 'print'].map((name) => asked(h, name))).toEqual([0, 0, 0]);
      expect(h.shadow.querySelector('link[data-gs-part]')).toBeNull();
      expect(channel).not.toHaveBeenCalled();
      expect(Object.keys(localStorage).filter((k) => /gs:(sound|chime)/.test(k))).toEqual([]);
      expect(h.panel.textContent).toContain('هنوز هستید؟');
    });
  }
});

describe('the menu\'s module', () => {
  it('comes with the first opening, once, and again after a failure', async () => {
    const h = await thread({ open: false });
    expect(asked(h, 'menu')).toBe(0);
    h.runtime.open();
    await styled(h, 'error');
    await styled(h, 'error'); // the canonical name too
    expect(menu).toBeNull();
    h.runtime.close();
    h.runtime.open();
    await styled(h);
    expect(menu).not.toBeNull();
    h.runtime.close();
    h.runtime.open();
    await flush(20);
    expect(asked(h, 'menu')).toBe(1); // (Core kept the script; only the stylesheet had not come.)
  });

  it('is told to close with the panel and with another view', async () => {
    const h = await thread();
    const before = closes;
    h.runtime.setTab('home');
    await flush();
    expect(closes).toBeGreaterThan(before);
  });
});

describe('ctx.menuItems', () => {
  it('gives the items in their order, and one bad provider harms nobody', async () => {
    const h = await thread();
    const { ctx } = menu!;
    const ran: string[] = [];
    const item = (id: string, order: number) => ({ id, order, label: id, run: () => ran.push(id) });
    ctx.menuItems.push(() => item('end', 90), () => { throw new Error('its own'); }, () => null, () => [item('pdf', 70), { id: 'dead', order: 1, label: 'dead' }], () => item('window', 40));
    expect(ctx.menuNow().map((i) => i.id)).toEqual(['window', 'pdf', 'end']);
    ctx.menuNow()[1].run();
    expect(ran).toEqual(['pdf']);
    expect(h.panel).toBeTruthy();
  });

  it('tells who draws the menu about a different answer, and only then', async () => {
    const h = await thread();
    const { ctx } = menu!;
    const drawn = vi.fn();
    ctx.menuChanged = drawn;
    ctx.menuItems.push(() => (menu!.unsaved() ? { id: 'x', order: 1, label: 'x', run() {} } : null));
    typeInto(input(h), 'a');
    await flush();
    expect(drawn).toHaveBeenCalledTimes(1);
    typeInto(input(h), 'ab');
    await flush();
    expect(drawn).toHaveBeenCalledTimes(1);
    typeInto(input(h), '');
    await flush();
    expect(drawn).toHaveBeenCalledTimes(2);
  });

  it('tells it too when what a part told of itself is taken away again', async () => {
    const h = await thread();
    const { ctx } = menu!;
    typeInto(input(h), 'a');
    await flush();
    const drawn = vi.fn();
    ctx.menuChanged = drawn;
    // A part that comes in, and says so itself.
    ctx.menuItems.push(() => (menu!.unsaved() ? { id: 'x', order: 1, label: 'x', run() {} } : null));
    ctx.menuChanged!();
    expect(drawn).toHaveBeenCalledTimes(1);
    typeInto(input(h), '');
    await flush();
    expect(drawn).toHaveBeenCalledTimes(2);
    // Nobody draws it: nobody is told, and nothing breaks.
    ctx.menuChanged = null;
    expect(ctx.menuChanged).toBeNull();
    typeInto(input(h), 'b');
    await flush();
    expect(drawn).toHaveBeenCalledTimes(2);
  });
});

describe('End chat', () => {
  const closing = (h: Harness) => h.posts.filter((p) => p.url.endsWith(`/conversations/${CID}/close`));

  it('says what the thread on screen is', async () => {
    const h = await thread();
    expect(menu!.thread()).toEqual({ cid: CID, past: false, ended: false, wrote: true, any: true });
    h.runtime.__test.startNew();
    await flush();
    expect(menu!.thread()).toMatchObject({ cid: null, wrote: false, any: false });
    const over = await thread({ history: { [CID]: [...THREAD, closedLine] } });
    expect(over).toBeTruthy();
    expect(menu!.thread()).toMatchObject({ cid: CID, ended: true });
  });

  it('a chat that is live again with nothing written since has not ended; one whose list is older than its end has', async () => {
    const minute = (n: number) => new Date(Date.parse(String(closedLine.time)) + n * 60_000).toISOString();
    const declined = { id: 'inv1', role: 'system', sender_type: 'system', text: 'call', time: minute(1), conversation_id: CID, metadata: { kind: 'call_invitation', invitation_id: 'i1', channel: 'audio', status: 'declined' } };
    const state = async (list: Dict, ...after: Dict[]) => {
      await thread({ history: { [CID]: [...THREAD, closedLine, ...after] }, conversations: [{ ...list, id: CID, operatorName: 'سارا' }] });
      return menu!.thread().ended;
    };
    expect(await state({ status: 'open', updatedAt: minute(1) })).toBe(false); // reopened from the panel
    expect(await state({ status: 'open', updatedAt: minute(1) }, declined)).toBe(false);
    expect(await state({ status: 'open', updatedAt: minute(-1) })).toBe(true);
    expect(await state({ status: 'closed', updatedAt: minute(1) }, declined)).toBe(true);
  });

  it('a call invitation under the closed line brings its status, and the end is offered again', async () => {
    const conversations: ConversationSeed[] = [{ id: CID, status: 'closed', updatedAt: closedLine.time, operatorName: 'سارا' }];
    const h = await thread({ history: { [CID]: [...THREAD, closedLine] }, conversations });
    expect(menu!.thread().ended).toBe(true);
    const time = new Date(Date.now() + 60_000).toISOString();
    Object.assign(conversations[0], { status: 'open', updatedAt: time });
    h.emitMessages([{ id: 'inv1', role: 'system', sender_type: 'system', text: 'call', time, conversation_id: CID, metadata: { kind: 'call_invitation', invitation_id: 'i1', channel: 'audio', status: 'declined' } }]);
    await flush(30);
    expect(menu!.thread().ended).toBe(false);
  });

  /** A message that failed for a moment, and the end asked for before its automatic resend. */
  async function resending() {
    let answer: (a: ApiAnswer) => void = () => {};
    const sends: Dict[] = [];
    const h = await thread({
      send: (o) => {
        sends.push(o);
        if (sends.length === 1) { setTimeout(() => (o.onError as (e: Dict) => void)({ status: 429, retryAfter: 1 }), 0); return undefined; }
        return { conversationId: (o.conversationId as string) || CID, messageId: `s${sends.length}` };
      },
      api: (url) => (url.endsWith('/close') ? new Promise<ApiAnswer>((r) => { answer = r; }) : undefined),
    });
    h.runtime.__test.send('آخرین پیام');
    await flush(20);
    expect([menu!.pending(), menu!.unsaved(), sends.length]).toEqual(['', true, 1]);
    const end = outcome(menu!.end);
    await new Promise((r) => setTimeout(r, 1300)); // its resend is due
    expect(sends).toHaveLength(1);
    return { h, sends, end, answer: (a: ApiAnswer) => answer(a) };
  }
  const visitors = (h: Harness) => (h.runtime.__test.chatState().messages as Dict[]).filter((m) => m.sender === 'visitor').map((m) => [m.body, m.status]);
  const settled = () => new Promise((r) => setTimeout(r, 60));

  it('a message that waits to be sent again does not go while the chat ends, nor after it', async () => {
    const { h, sends, end, answer } = await resending();
    click(h.q('[data-msg-retry]')); // (nor by the visitor's own press on it)
    answer({ body: { ok: true, status: 'closed', closed_id: 'cl1', already: false } });
    expect(await end).toBe('closed');
    await settled();
    h.runtime.__test.setConnectionState('reconnecting');
    h.runtime.__test.setConnectionState('online');
    await settled();
    expect(sends).toHaveLength(1);
    expect(visitors(h).map(([body]) => body)).not.toContain('آخرین پیام');
  });

  it('and goes, once, when the chat could not be ended', async () => {
    const { h, sends, end, answer } = await resending();
    answer({ status: 503, body: { error: 'end_chat_unavailable', code: 'END_CHAT_UNAVAILABLE' } });
    expect(await end).toBe('failed');
    await settled();
    expect(sends.map((o) => [o.conversationId, o.clientMessageId])).toEqual([[CID, sends[0].clientMessageId], [CID, sends[0].clientMessageId]]);
    expect(visitors(h).at(-1)).toEqual(['آخرین پیام', 'sent']);
  });

  it('waits for a message on its way and for a call, without a request', async () => {
    const h = await thread();
    h.runtime.__test.send('یک لحظه'); // never answered
    await flush();
    expect(menu!.pending()).toBe('sending');
    expect(await outcome(menu!.end)).toBe('busy');
    const other = await thread();
    other.runtime.__test.callSurface({ phase: 'connected' });
    expect(menu!.calls()).toBe(true);
    expect(await outcome(menu!.end)).toBe('call');
    expect([...closing(h), ...closing(other)]).toEqual([]);
  });

  it('clears nothing when it is refused or lost', async () => {
    let answer: ApiAnswer = { status: 409, body: { error: 'call_active', code: 'CALL_ACTIVE' } };
    const h = await thread({ route: (url) => (url.endsWith('/close') ? answer : undefined) });
    typeInto(input(h), 'هنوز ننوشته‌ام');
    const reads = h.historyReads.length;
    expect(await outcome(menu!.end)).toBe('call');
    answer = { status: 503, body: { error: 'end_chat_unavailable', code: 'END_CHAT_UNAVAILABLE' } };
    expect(await outcome(menu!.end)).toBe('failed');
    expect(input(h).value).toBe('هنوز ننوشته‌ام');
    expect(menu!.unsaved()).toBe(true);
    expect(h.historyReads.length).toBe(reads);
    expect(closing(h).map((p) => p.body)).toEqual([{ workspace_id: 'ws-test' }, { workspace_id: 'ws-test' }]);
  });

  it('clears what was not sent once the server has ended it, and reads thread and list again', async () => {
    const history: Record<string, Array<Record<string, unknown>>> = { [CID]: THREAD };
    const h = await thread({
      history, config: controls({ end: true, window: true }),
      send: () => undefined,
      route: (url) => {
        if (!url.endsWith('/close')) return undefined;
        history[CID] = [...THREAD, closedLine];
        return { body: { ok: true, status: 'closed', closed_id: 'cl1', already: false } };
      },
    });
    typeInto(input(h), 'پیش‌نویس');
    click(h.q('[data-msg-reply="m2"]'));
    expect(h.q('[data-reply-preview]')!.hidden).toBe(false);
    const lists = h.fetches.filter((u) => /\/api\/widget\/conversations\?/.test(u)).length;
    expect(await outcome(menu!.end)).toBe('closed');
    await flush(30);
    expect(input(h).value).toBe('');
    expect(h.runtime.__test.chatState().drafts).toEqual({});
    expect(h.q('[data-reply-preview]')!.hidden).toBe(true);
    expect(menu!.unsaved()).toBe(false);
    expect(menu!.thread()).toMatchObject({ cid: CID, ended: true });
    expect(h.fetches.filter((u) => /\/api\/widget\/conversations\?/.test(u)).length).toBeGreaterThan(lists);
    expect(told).toContainEqual({ v: 1, t: 'changed', cid: CID });
  });
});

describe('the printout', () => {
  const rows = [
    { at: T(5), who: 'visitor', name: null, text: 'سلام', file: null },
    { at: T(4), who: 'system', kind: 'routing_agent_joined', meta: { agent_name: 'سارا' } },
  ];
  it('has the server\'s rows and the thread\'s own sentences', async () => {
    const h = await thread({
      config: { ...controls({ export: true, printStyleUrl: 'https://cdn.test/widget/runtime-print.abc.css' }), presentationFontsUrl: 'https://cdn.test/widget/fonts.css' },
      route: (url) => (url.includes('/export?') ? { body: { started_at: T(5), ended_at: null, truncated: false, rows } } : undefined),
    });
    expect(asked(h, 'print')).toBe(0);
    expect(await outcome(menu!.print)).toBe('shown');
    expect(h.fetches.filter((u) => u.includes('/export?'))).toEqual([`https://api.test/api/widget/conversations/${CID}/export?workspace_id=ws-test`]);
    const [{ paper, chat }] = papers;
    expect(chat.rows).toEqual(rows);
    expect(paper).toMatchObject({ locale: 'fa', dir: 'rtl', dates: 'fa-IR-u-ca-persian', name: 'فروشگاه نیلوفر' });
    expect((paper.system as (row: unknown) => string)(rows[1])).toContain('سارا');
    expect((paper.sheets as string[][]).map(([url]) => url)).toEqual(['https://cdn.test/widget/runtime-print.abc.css', 'https://cdn.test/widget/fonts.css']);
  });

  it('is a failure when the server refuses or the module does not come', async () => {
    await thread({ config: controls({ export: true }), route: (url) => (url.includes('/export?') ? { status: 403, body: { error: 'export_disabled', code: 'EXPORT_DISABLED' } } : undefined) });
    expect(await outcome(menu!.print)).toBe('failed');
    resetWindow();
    standIn('menu', { v: 1, create(lent: Lent) { menu = lent; return { close() {}, language() {} }; } });
    await thread({ print: 'fail', config: controls({ export: true }), route: (url) => (url.includes('/export?') ? { body: { started_at: T(5), ended_at: null, truncated: false, rows } } : undefined) });
    expect(await outcome(menu!.print)).toBe('failed');
    expect(papers).toEqual([]);
  });
});

describe('the sound', () => {
  it('is the visitor\'s choice for this browser, told to the other tabs', async () => {
    await thread({ config: controls({ menu: true, window: true }) });
    expect(menu!.sound.on()).toBe(true);
    menu!.sound.set(false);
    expect(localStorage.getItem('gs:sound:ws-test')).toBe('0');
    expect(told).toContainEqual({ v: 1, t: 'sound', on: false });
    await thread({ config: controls({ menu: true }) });
    expect(menu!.sound.on()).toBe(false);
    menu!.sound.set(true);
    expect(localStorage.getItem('gs:sound:ws-test')).toBeNull();
  });
});

describe('the rating\'s look', () => {
  const CSAT = { closed_id: 'cl1', rateable: true, rating: null, operator: { name: 'سارا', avatar: null }, subject: 'operator', transcript: { available: false, to: null } };
  const rated = (opts: BootOptions = {}) => ({
    history: { [CID]: [...THREAD, closedLine] }, config: controls({ rating: 'numbers' }),
    route: (url: string) => (url.includes('/csat') ? { body: CSAT } : undefined), ...opts,
  });
  it('waits for the module, which draws it', async () => {
    const h = boot({ renderer: 'default', realtime: true, conversations: [{ id: CID, status: 'closed', unreadCount: 1, unreadReplies: 1 }], ...rated(), api: (url) => rated().route(url) });
    await flush(20);
    h.runtime.__test.openConversation(CID);
    await flush(40);
    expect(h.q('[data-csat]')).toBeNull(); // the stylesheet is still on its way
    await styled(h);
    await flush(20);
    const view = h.lastCall('messagesHtml')![2] as Dict;
    expect(typeof (view.csat as Dict).scale).toBe('function');
    expect(h.q('[data-csat]')).not.toBeNull();
  });
  it('is the template\'s own when the module does not come', async () => {
    const h = await thread({ ...rated(), menu: 'fail' });
    await styled(h);
    expect((h.lastCall('messagesHtml')![2] as { csat: Dict }).csat.scale).toBeNull();
    expect(h.shadow.querySelectorAll('[data-csat-rate]')).toHaveLength(5);
  });
});

describe('the visitor\'s tabs', () => {
  const on = (over: Dict = {}) => controls({ window: true, ...over });

  it('hear of a chat read and of a call, and ring once for a message', async () => {
    const h = await thread({ config: on() });
    h.runtime.close(); // (A reply the visitor sees arrive rings nowhere, as before.)
    h.emitMessages([{ ...said('77777777-7777-4777-8777-777777777777', 'agent', 'هستم', 0) }]);
    await flush(20);
    expect(rang).toEqual(['77777777-7777-4777-8777-777777777777']);
    h.runtime.open();
    await flush(20);
    h.runtime.__test.callSurface({ phase: 'connecting' });
    h.runtime.__test.callSurface({ phase: 'connected' });
    h.runtime.__test.callSurface({ phase: 'ended' });
    expect(told.filter((m) => m.t === 'call')).toEqual([{ v: 1, t: 'call', on: true }, { v: 1, t: 'call', on: false }]);
    expect(told).toContainEqual({ v: 1, t: 'read', cid: CID, at: expect.any(Number) });
  });

  it('are asked for by an unread reply too, not by a tab with nothing to share', async () => {
    const quiet = boot({ renderer: 'default', realtime: true, open: false, conversations: [{ id: CID }], history: { [CID]: THREAD }, config: on() });
    await flush(40);
    expect(asked(quiet, 'window')).toBe(0);
    quiet.emitMessages([{ ...said('m9', 'agent', 'سلام', 0) }]);
    await flush(20);
    expect(asked(quiet, 'window')).toBe(1);
  });

  it('are acted on: read, changed, sound; and the window takes the draft along', async () => {
    const h = await thread({ config: on(), conversations: [{ id: CID, unreadCount: 2, unreadReplies: 2 }] });
    h.runtime.close();
    await flush();
    h.emitMessages([{ ...said('m8', 'agent', 'یک خبر', 0) }]);
    await flush(20);
    expect(h.unread.at(-1)).toBeGreaterThan(0);
    tabs!.heard({ v: 1, t: 'read', cid: CID, at: 0 });
    expect(h.unread.at(-1)).toBe(0);
    const reads = h.historyReads.length;
    tabs!.heard({ v: 1, t: 'changed', cid: CID });
    await flush(20);
    expect(h.historyReads.length).toBe(reads + 1);
    tabs!.heard({ v: 1, t: 'sound', on: false });
    expect(menu!.sound.on()).toBe(false);

    h.runtime.open();
    h.runtime.setTab('chat');
    typeInto(input(h), 'در راه');
    expect(tabs!.here()).toMatchObject({ loaded: true, cid: CID, text: 'در راه', busy: false });
    expect((tabs!.here().knows as (id: string) => boolean)(CID)).toBe(true);
    tabs!.hide('در راه');
    expect(h.runtime.isOpen()).toBe(false);
    expect(h.openStates.at(-1)).toBe(false);
    expect(input(h).value).toBe('');
    tabs!.draft(CID, 'در پنجره');
    expect(input(h).value).toBe('در پنجره');
  });

  it('keep the last rung message\'s id and nothing else', async () => {
    await thread({ config: on() });
    tabs!.chimed.set('m9');
    expect(tabs!.chimed.get()).toBe('m9');
    expect(Object.keys(localStorage).filter((k) => k.startsWith('gs:chime'))).toEqual(['gs:chime:ws-test']);
  });

  it('refuse a second call while one is live in another tab', async () => {
    const invitation = {
      id: 'inv1', role: 'system', sender_type: 'system', text: 'call', time: T(0), conversation_id: CID,
      metadata: { kind: 'call_invitation', invitation_id: 'i1', channel: 'audio', status: 'pending', expires_at: new Date(Date.now() + 60_000).toISOString(), operator_name: 'سارا' },
    };
    const h = await thread({ config: on(), history: { [CID]: [...THREAD, invitation] } });
    elsewhere = true;
    click(h.q('[data-ci-action="join"]'));
    await flush();
    expect(h.q('.ci-err')!.textContent).toBe(W.callElsewhere);
    expect(h.posts.filter((p) => p.url.includes('/call-invitations/'))).toEqual([]);
    expect((h.q('[data-ci-action="join"]') as HTMLButtonElement).disabled).toBe(false);
  });
});
