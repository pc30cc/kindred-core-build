/**
 * The chat widget's call pieces, as they meet in the SHIPPED files.
 *
 *  - runtime-call.js adds its engine to `window.__gs_call` and keeps what is
 *    already there: runtime.js puts `ended` on it (the server's call:ended,
 *    which the realtime drivers dispatch), and the call module usually loads
 *    after runtime.js. It used to replace the object, so a call the operator
 *    ended left the visitor's call surface up.
 *  - "Join" waits for the engine (`__gs_call.engine.connect`); the module has
 *    had no `incoming` since Pass 2, and the old check made every Join wait
 *    for a script that could never pass it.
 *  - A load of the module that failed is not kept: a Join asks for it again.
 *  - A Join that fails says so under its card, which is in the widget's
 *    shadow root (it was looked for in the host page's document).
 *  - A joined call that cannot connect is over: the server hears it at once,
 *    and the surface keeps the reason until the visitor closes it.
 *  - An ended call is one line in the thread: the row the server stores and
 *    publishes. call:ended only closes the call surface.
 *  - The call's clock moves every second: the ticker looks for the surface
 *    in the panel-level call host, where it is drawn, not in `.body`.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { boot, click, flush, resetWindow, win, type Dict } from './coreFeaturesHarness';

const CALL_SRC = readFileSync(resolve(process.cwd(), 'public/widget/runtime-call.js'), 'utf8');

describe('runtime-call.js joins the object runtime.js made', () => {
  const doms: JSDOM[] = [];
  afterEach(() => { while (doms.length) doms.pop()!.window.close(); });

  function page() {
    const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://customer.example/', runScripts: 'outside-only' });
    doms.push(dom);
    return dom.window as unknown as Dict & { eval(src: string): void; __gs_call?: Dict & { engine?: Dict } };
  }

  it('keeps `ended` (and anything else on it) and adds the engine', () => {
    const w = page();
    const ended = () => {};
    w.__gs_call = { ended, mine: 1 };
    const before = w.__gs_call;
    let resolved: unknown = null;
    w.__gs_call_resolveReady = (v: unknown) => { resolved = v; };
    w.eval(CALL_SRC);
    expect(w.__gs_call).toBe(before);
    expect(w.__gs_call!.ended).toBe(ended);
    expect(w.__gs_call!.mine).toBe(1);
    expect(typeof w.__gs_call!.engine!.connect).toBe('function');
    expect(typeof w.__gs_call!.preload).toBe('function');
    expect((w.__gs_call!.isActive as () => boolean)()).toBe(false);
    expect(resolved).toBe(before);
  });

  it('first on the page: makes the object itself', () => {
    const w = page();
    w.eval(CALL_SRC);
    expect(typeof w.__gs_call!.engine!.connect).toBe('function');
  });
});

describe('the chat runtime and a call', () => {
  const INVITE = {
    id: 'sys-inv-1', role: 'system', sender_type: 'system', conversation_id: 'c1', text: '', body: '',
    time: new Date().toISOString(),
    metadata: { kind: 'call_invitation', invitation_id: 'inv-1', channel: 'audio', status: 'pending', expires_at: new Date(Date.now() + 120_000).toISOString() },
  };

  beforeEach(() => {
    vi.useRealTimers();
    resetWindow();
    win.__gs_token = { get: () => 'tok', set() {}, onChange() { return () => {}; }, vc: '' };
  });
  afterEach(() => { vi.restoreAllMocks(); });

  it('Join goes ahead once the engine is in (no `incoming`), and a refused Join says so under its card', async () => {
    const joins: string[] = [];
    const h = boot({
      hint: { tab: 'chat', conversationId: 'c1' },
      conversations: [{ id: 'c1' }],
      history: { c1: [INVITE] },
      api: (url) => {
        if (!url.includes('/api/widget/call-invitations/')) return undefined;
        joins.push(url);
        return { status: 409, body: { error: 'invitation_expired' } };
      },
    });
    await flush(40);
    h.runtime.__test.setConnectionState('online');
    await flush(5);
    // What runtime-call.js leaves: runtime.js's own `ended`, and the engine.
    (win.__gs_call as Dict).engine = { connect: () => Promise.resolve(), on() {}, getState: () => ({ state: 'idle' }) };
    const join = h.q<HTMLButtonElement>('[data-ci-action="join"][data-ci-id="inv-1"]');
    expect(join, 'the invitation card is drawn').toBeTruthy();
    click(join);
    await vi.waitFor(() => expect(h.q('[data-ci-card="inv-1"] .ci-err')?.textContent).toBe('پیوستن به تماس ممکن نشد. لطفاً دوباره تلاش کنید.'));
    expect(joins).toEqual(['https://api.test/api/widget/call-invitations/inv-1/join']);
    // No script was asked for: the engine already counted as ready.
    expect(h.scripts.some((s) => /runtime-call/.test(s))).toBe(false);
  });

  // A page whose call module did not load: the loader's request failed (its
  // promise rejected), and the tag it put in <head> is dead.
  async function pageWithoutCallModule(module: 'loads' | 'fails') {
    const asked: string[] = [];
    const joins: string[] = [];
    const h = boot({
      hint: { tab: 'chat', conversationId: 'c1' },
      conversations: [{ id: 'c1' }],
      history: { c1: [INVITE] },
      api: (url) => {
        if (!url.includes('/api/widget/call-invitations/')) return undefined;
        joins.push(url);
        return { status: 409, body: { error: 'invitation_expired' } };
      },
    });
    await flush(40);
    h.runtime.__test.setConnectionState('online');
    await flush(5);
    const dead = document.createElement('script');
    dead.setAttribute('data-gs-runtime-call', 'true');
    HTMLHeadElement.prototype.appendChild.call(document.head, dead);
    const failed = Promise.reject(new Error('call_module_load_failed'));
    failed.catch(() => {});
    win.__gs_call_ready = failed;
    win.__gs_call_url = 'https://cdn.test/widget/runtime-call.0123abcd.js';
    const page = { module };
    vi.mocked(document.head.appendChild).mockImplementation(<T extends Node>(node: T): T => {
      const script = node as unknown as HTMLScriptElement;
      asked.push(script.src);
      setTimeout(() => {
        // The hashed name is a build's own; the canonical one always answers.
        if (page.module === 'fails' || /0123abcd/.test(script.src)) { script.onerror?.(new Event('error')); return; }
        (win.__gs_call as Dict).engine = { connect: () => Promise.resolve(), on() {}, getState: () => ({ state: 'idle' }) };
        script.onload?.(new Event('load'));
      }, 0);
      return HTMLHeadElement.prototype.appendChild.call(document.head, node) as T;
    });
    const join = () => click(h.q<HTMLButtonElement>('[data-ci-action="join"][data-ci-id="inv-1"]'));
    const line = () => h.q('[data-ci-card="inv-1"] .ci-err')?.textContent || '';
    return { h, page, asked, joins, join, line, dead };
  }

  it('Join asks for the call module again when the page\'s first load of it failed', async () => {
    const { asked, joins, join, dead } = await pageWithoutCallModule('loads');
    join();
    await vi.waitFor(() => expect(joins).toEqual(['https://api.test/api/widget/call-invitations/inv-1/join']), { timeout: 4000 });
    // The hashed name of a build that is gone, then the canonical one.
    expect(asked).toHaveLength(2);
    expect(asked[0]).toBe('https://cdn.test/widget/runtime-call.0123abcd.js');
    expect(asked[1]).toMatch(/^https:\/\/cdn\.test\/widget\/runtime-call\.js\?v=/);
    expect(dead.isConnected).toBe(false);
    expect(document.querySelectorAll('script[data-gs-runtime-call]')).toHaveLength(1);
  });

  it('a Join that could not load the module says so, and the next Join asks for it again', async () => {
    const { page, asked, joins, join, line } = await pageWithoutCallModule('fails');
    join();
    await vi.waitFor(() => expect(line()).toBe('سرویس تماس در حال آماده‌سازی است. لطفاً دوباره روی پیوستن بزنید.'), { timeout: 4000 });
    expect(joins).toEqual([]);
    expect(asked).toHaveLength(2);
    expect(document.querySelectorAll('script[data-gs-runtime-call]')).toHaveLength(0);
    page.module = 'loads';
    join();
    await vi.waitFor(() => expect(joins).toHaveLength(1), { timeout: 4000 });
  });

  it('the visitor\'s hang-up tells the server (the invitation\'s /end), once', async () => {
    // closeCallSurface lives in __gs_runtime.init and the request helper in
    // createChatUI. It used to call the helper by a name it could not see,
    // and the ReferenceError went into its catch, so nothing was sent.
    const h = boot({});
    await flush(20);
    const surface = (h.runtime as unknown as { __test: { callSurface(p: Dict): void } }).__test;
    surface.callSurface({ phase: 'connected', channel: 'audio', callId: 'call-1', invitationId: 'inv-1', micEnabled: true, connectedAt: Date.now() - 5_000 });
    await flush(5);
    const hangup = h.q<HTMLButtonElement>('[data-call-host] [data-call-action="hangup"]');
    expect(hangup, 'the hang-up button is drawn').toBeTruthy();
    click(hangup);
    await flush(5);
    const ends = h.posts.filter((p) => p.url.endsWith('/call-invitations/inv-1/end'));
    expect(ends.map((p) => p.url)).toEqual(['https://api.test/api/widget/call-invitations/inv-1/end']);
    expect(ends[0].body).toMatchObject({ workspace_id: 'ws-test' });
    expect(h.q('[data-call-host] .gs-call-surface')).toBeNull();
  });

  it('leaving a call the other side ended ("Back to chat") sends no /end', async () => {
    const h = boot({});
    await flush(20);
    const surface = (h.runtime as unknown as { __test: { callSurface(p: Dict): void } }).__test;
    surface.callSurface({ phase: 'connected', channel: 'audio', callId: 'call-1', invitationId: 'inv-1', micEnabled: true, connectedAt: Date.now() - 5_000 });
    await flush(5);
    surface.callSurface({ phase: 'ended' });
    await flush(5);
    const back = h.q<HTMLButtonElement>('[data-call-host] [data-call-action="close"]');
    expect(back, 'the ended card offers the way back to the chat').toBeTruthy();
    click(back);
    await flush(5);
    expect(h.q('[data-call-host] .gs-call-surface')).toBeNull();
    expect(h.posts.filter((p) => p.url.includes('/call-invitations/'))).toEqual([]);
  });

  // The visitor joined (the server has a live call), and the room does not open.
  async function joinThatCannotConnect(answerEnd: () => { status: number; body: unknown }) {
    const asked: string[] = [];
    const h = boot({
      realtime: true,
      hint: { tab: 'chat', conversationId: 'c1' },
      conversations: [{ id: 'c1' }],
      history: { c1: [INVITE] },
      api: (url) => {
        const action = /\/call-invitations\/inv-1\/(\w+)$/.exec(url)?.[1];
        if (!action) return undefined;
        asked.push(action);
        return action === 'join' ? { body: { call_id: 'call-1', call_type: 'audio', ws_url: 'wss://rt.test', token: 't' } } : answerEnd();
      },
    });
    await flush(40);
    h.runtime.__test.setConnectionState('online');
    await flush(5);
    const on: Record<string, (payload: unknown) => void> = {};
    (win.__gs_call as Dict).engine = {
      on(event: string, fn: (payload: unknown) => void) { on[event] = fn; },
      disconnect() {},
      // As runtime-call.js reports it: the error, the state, the rejection.
      connect: async () => {
        await flush(1);
        const err = { code: 'livekit_connect_failed', message: 'could not establish signal connection' };
        on.error(err);
        on.state('failed');
        throw Object.assign(new Error(err.message), err);
      },
    };
    click(h.q('[data-ci-action="join"][data-ci-id="inv-1"]'));
    await vi.waitFor(() => expect(h.q('[data-call-surface]')?.getAttribute('data-phase')).toBe('failed'), { timeout: 4000 });
    await flush(5);
    const close = () => click(h.q('[data-call-host] [data-call-action="close"]'));
    return { h, asked, close };
  }

  it('a joined call that cannot connect is over: the server is told at once, and the reason stays until the visitor closes it', async () => {
    const { h, asked, close } = await joinThatCannotConnect(() => ({ status: 200, body: { ok: true } }));
    expect(asked).toEqual(['join', 'end']);
    const reason = 'اتصال به تماس ممکن نشد. لطفاً دوباره تلاش کنید.';
    expect(h.q('[data-call-host] [data-call-status]')!.textContent).toBe(reason);
    // The card has no Join any more, so it does not ask for another try.
    expect(h.q('[data-ci-card="inv-1"] [data-ci-action="join"]')).toBeNull();
    expect(h.q('[data-ci-card="inv-1"] .ci-err')).toBeNull();
    // The server's own call:ended does not take the reason away.
    ((win.__gs_call as Dict).ended as (p: Dict) => void)({ kind: 'call:ended', call_session_id: 'call-1', ended_by: 'visitor' });
    await flush(5);
    expect(h.q('[data-call-host] [data-call-status]')?.textContent).toBe(reason);
    close();
    await flush(5);
    expect(h.q('[data-call-host] .gs-call-surface')).toBeNull();
    expect(asked).toEqual(['join', 'end']);
  });

  it('closing it tells the server again when that did not get through', async () => {
    let up = false;
    const { h, asked, close } = await joinThatCannotConnect(() => (up ? { status: 200, body: { ok: true } } : { status: 503, body: {} }));
    expect(asked).toEqual(['join', 'end']);
    up = true;
    close();
    await flush(5);
    expect(h.q('[data-call-host] .gs-call-surface')).toBeNull();
    expect(asked).toEqual(['join', 'end', 'end']);
  });

  it.each(['default', 't1', 't2'] as const)('%s: an ended call is one line in the thread, the server\'s own', async (renderer) => {
    const h = boot({ renderer, realtime: true, hint: { tab: 'chat', conversationId: 'c1' }, conversations: [{ id: 'c1' }], history: { c1: [INVITE] } });
    await flush(30);
    const surface = (h.runtime as unknown as { __test: { callSurface(p: Dict): void } }).__test;
    surface.callSurface({ phase: 'connected', channel: 'audio', callId: 'call-1', invitationId: 'inv-1', micEnabled: true, connectedAt: Date.now() - 5_000 });
    await flush(5);
    const before = (h.runtime.__test.chatState().messages as Dict[]).length;
    // What endCallSession puts on the conversation's channel: its row, then
    // call:ended (twice when two ends met).
    h.emitMessages([{
      id: 'sys-ended-1', role: 'system', sender_type: 'system', conversation_id: 'c1', text: 'Call ended by operator · 01:23', time: new Date().toISOString(),
      metadata: { kind: 'call_ended', call_session_id: 'call-1', ended_by: 'operator', end_reason: 'operator_ended', duration_seconds: 83 },
    }]);
    const ended = (win.__gs_call as Dict).ended as (p: Dict) => void;
    const payload = { kind: 'call:ended', call_session_id: 'call-1', ended_by: 'operator', duration_seconds: 83 };
    ended(payload);
    ended({ ...payload });
    await flush(5);
    expect(h.q('[data-call-host] .gs-call-surface'), 'the call surface is closed').toBeNull();
    const rows = h.runtime.__test.chatState().messages as Dict[];
    expect(rows).toHaveLength(before + 1);
    expect(rows[rows.length - 1].metadata).toMatchObject({ kind: 'call_ended', call_session_id: 'call-1' });
    // Drawn as a system row; the operator's only bubble is what they write next.
    h.emitMessages([{ id: 'm-next', role: 'agent', sender_type: 'agent', conversation_id: 'c1', text: 'سلام', time: new Date().toISOString() }]);
    await flush(5);
    expect(h.shadow.querySelectorAll('.msg-row.system')).toHaveLength(2);
    expect([...h.shadow.querySelectorAll('.msg-row.operator .msg')].map((m) => m.textContent)).toEqual([expect.stringContaining('سلام')]);
  });

  it('the call clock moves every second while connected', async () => {
    const h = boot({});
    await flush(20);
    const surface = (h.runtime as unknown as { __test: { callSurface(p: Dict): void } }).__test;
    surface.callSurface({ phase: 'connected', channel: 'audio', callId: 'call-1', micEnabled: true, connectedAt: Date.now() - 5_000 });
    await flush(5);
    const clock = () => h.q('[data-call-host] [data-call-timer]')?.textContent;
    // In the page's own digits (this widget is Persian).
    expect(clock()).toBe('۰۰:۰۵');
    await new Promise((r) => setTimeout(r, 2_100));
    expect(clock()).toMatch(/^۰۰:۰[۶-۸]$/);
  });
});
