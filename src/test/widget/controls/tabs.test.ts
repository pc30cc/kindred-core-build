/**
 * The visitor's tabs in step (docs/visitor-widget/P6.md §7.1, §7.5), with the
 * SHIPPED runtime.js and runtime-window.js. The other tab is a second module
 * on the same page (they meet only on the channel, in the storage and at the
 * lock, as two tabs do), or a bare channel of this test's.
 *
 *  - what may be said is exactly shared/widgetControls.ts's TabMessage, in the
 *    module as in isTabMessage: ids and preferences, never a text or a name;
 *  - what the others say is acted on; what is not a message, or comes from
 *    another origin, is not;
 *  - one ring for a message in however many tabs, none for one being read in
 *    front of the visitor, and never silence because a tab that could not
 *    ring came first;
 *  - a call is known in every tab while it is live, and forgotten when its
 *    tab says nothing any more;
 *  - without the browser's parts each tab goes on by itself.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { flush, typeInto, win, type Dict, type Harness } from '../coreFeaturesHarness';
import { isTabMessage, type TabMessage } from '../../../../shared/widgetControls';
import { CID, SIX, chat, fresh, input, said } from './chatControls';
import { FakeChannel, leave, withoutTabs, withTabs } from './fakeTabs';

const CHANNEL = 'gs:chat:ws-test';
const RUNG = 'gs:chime:ws-test';
const T0 = SIX[0];
const M = (n: number) => `9${n}999999-9999-4999-8999-999999999999`;
interface Part { ring: (id: string, play: () => unknown) => void; quiet: (id: string) => void; tell: (m: TabMessage) => void; chime: (id: string, play: () => unknown) => void; seen: (id: string) => void; callElsewhere: () => boolean; there: () => boolean; language: () => void }
const shipped = () => win.__gs_mod_window as { accepts: (m: unknown) => boolean; create: (lent: Dict) => Part };

let locks: ReturnType<typeof withTabs>['locks'];
beforeEach(() => { vi.useRealTimers(); fresh(); ({ locks } = withTabs()); });
afterEach(leave);

/** A bell the page can ring, once the visitor has touched the page, and how often it did. */
function bell(): { rings: number } {
  const count = { rings: 0 };
  const param = { setValueAtTime() {}, exponentialRampToValueAtTime() {} };
  class Audio {
    state = 'running'; currentTime = 0; destination = {}; private notes = 0;
    createGain() { const node = { gain: param, connect: () => node }; return node; }
    createOscillator() { return { type: '', frequency: param, connect: (n: unknown) => n, stop() {}, start: () => { this.notes += 1; if (this.notes % 2) count.rings += 1; } }; }
  }
  win.AudioContext = Audio;
  window.dispatchEvent(new Event('pointerdown'));
  return count;
}
/** The other tab: the module again, with what Core would lend it. */
function second(over: Dict = {}): Part & { heard: TabMessage[]; items: Array<() => { id: string } | null> } {
  const heard: TabMessage[] = [];
  const items: Array<() => { id: string } | null> = [];
  const ui = shipped().create({
    ctx: { workspaceId: 'ws-test', config: { _loader: { src: 'https://app.test/widget/loader.js', nonce: '' }, workspaceName: 'Nilufar' }, menuItems: items, menuChanged: null },
    conf: () => ({ words: { window: 'Window' } }), speaks: () => ({ locale: 'en', dir: 'ltr' }), say() {}, note() {}, draft() {}, hide() {}, show() {}, hush() {},
    here: () => ({ loaded: true, cid: CID, knows: () => true, text: '', call: false, busy: false }),
    heard: (m: TabMessage) => heard.push(m),
    chimed: { get: () => localStorage.getItem(RUNG) || '', set: (v: string) => localStorage.setItem(RUNG, v) },
    ...over,
  });
  return Object.assign(ui, { heard, items });
}
const open = (opts: Parameters<typeof chat>[1] = {}): Promise<Harness> => chat(T0, { on: { window: true }, ...opts });
const saidOf = (t: string) => (FakeChannel.said as TabMessage[]).filter((m) => m.t === t);
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));

describe('what may be said', () => {
  const cid = CID;
  const good: unknown[] = [
    { v: 1, t: 'hello' }, { v: 1, t: 'read', cid, at: 0 }, { v: 1, t: 'read', cid, at: 1767000000000 }, { v: 1, t: 'changed', cid: cid.toUpperCase() }, { v: 1, t: 'quiet', id: cid },
    { v: 1, t: 'sound', on: true }, { v: 1, t: 'sound', on: false }, { v: 1, t: 'call', on: true },
    { v: 1, t: 'win', s: 'open' }, { v: 1, t: 'win', s: 'here' }, { v: 1, t: 'win', s: 'closed' },
  ];
  const bad: unknown[] = [
    null, undefined, 0, '', 'hello', [], [1], {}, { t: 'hello' }, { v: 2, t: 'hello' }, { v: '1', t: 'hello' }, { v: 1 }, { v: 1, t: 'boo' }, { v: 1, t: ['hello'] },
    { v: 1, t: 'hello', text: 'Hello' }, { v: 1, t: 'hello', cid }, { v: 1, t: 'read' }, { v: 1, t: 'read', cid: 'c1', at: 0 }, { v: 1, t: 'read', cid: 7, at: 0 }, { v: 1, t: 'read', cid: [cid], at: 0 },
    { v: 1, t: 'read', cid }, { v: 1, t: 'read', cid, at: '5' }, { v: 1, t: 'read', cid, at: -1 }, { v: 1, t: 'read', cid, at: NaN }, { v: 1, t: 'read', cid, at: Infinity }, { v: 1, t: 'changed', cid, at: 5 },
    { v: 1, t: 'quiet' }, { v: 1, t: 'quiet', id: 'inv1' }, { v: 1, t: 'quiet', id: cid, name: 'Sara' },
    { v: 1, t: 'read', cid, at: 0, name: 'Sara' }, { v: 1, t: 'changed', cid: `${cid} ` }, { v: 1, t: 'changed', cid, token: 'x' }, { v: 1, t: 'changed', cid: `${cid}\n` },
    { v: 1, t: 'sound', on: 1 }, { v: 1, t: 'sound' }, { v: 1, t: 'call', on: 'true' }, { v: 1, t: 'call', on: true, cid },
    { v: 1, t: 'win' }, { v: 1, t: 'win', s: 'gone' }, { v: 1, t: 'win', s: 'open', url: 'https://x.test' }, Object.assign([], { v: 1, t: 'hello' }),
  ];
  it('is the same in the module as in shared/widgetControls.ts', async () => {
    await open();
    for (const m of good) expect([m, isTabMessage(m), shipped().accepts(m)]).toEqual([m, true, true]);
    for (const m of bad) expect([m, isTabMessage(m), shipped().accepts(m)]).toEqual([m, false, false]);
  });
});

describe('a tab and the others', () => {
  it('says that a chat was read, begun and written in: its id, and nothing of what is in it', async () => {
    const h = await open({ send: () => ({ conversationId: CID, messageId: 'm9' }) });
    typeInto(input(h), 'My card number is 1234');
    h.runtime.__test.send('My card number is 1234');
    await flush(30);
    h.emitMessages([{ ...said(M(1), 'agent', 'A secret answer', 0) }]);
    await flush(30);
    expect(FakeChannel.open(CHANNEL)).toHaveLength(1);
    expect(FakeChannel.all.map((c) => c.name)).toEqual([CHANNEL]);
    expect(saidOf('hello')).toHaveLength(1);
    expect(saidOf('read')).toContainEqual({ v: 1, t: 'read', cid: CID, at: expect.any(Number) });
    expect(FakeChannel.said.every(isTabMessage)).toBe(true);
    expect(JSON.stringify(FakeChannel.said)).not.toMatch(/1234|secret|سارا|سلام/);
  });

  it('is acted on: read there is read here, and what is new is asked of the server', async () => {
    const h = await open({ conversations: [{ id: CID, status: 'open', unreadCount: 0, hasVisitorMessage: true }] });
    const other = new FakeChannel(CHANNEL);
    h.runtime.close();
    await flush();
    h.emitMessages([{ ...said(M(2), 'agent', 'یک خبر', 0) }]);
    await flush(20);
    expect(h.unread.at(-1)).toBe(1);
    const reads = h.historyReads.length;
    other.postMessage({ v: 1, t: 'read', cid: CID, at: 0 });
    await flush();
    expect(h.unread.at(-1)).toBe(0);
    other.postMessage({ v: 1, t: 'changed', cid: CID });
    await flush(20);
    expect(h.historyReads.slice(reads)).toEqual([CID]);
  });

  it('what was read there is not new here either when this tab hears of it only later; what came after it is', async () => {
    const h = await open({ publicEvents: true });
    const count = bell();
    const other = new FakeChannel(CHANNEL);
    h.runtime.close();
    await flush();
    const at = Date.now();
    const time = (ms: number) => new Date(ms).toISOString();
    other.postMessage({ v: 1, t: 'read', cid: CID, at });
    await flush();
    const shown = h.unread.at(-1) ?? 0;
    h.emitMessages([{ ...said(M(5), 'agent', 'خوانده شد', 0), time: time(at) }]);
    await wait(260);
    const toast = () => h.shadow.querySelector('.gs-toast.visible')?.textContent ?? null;
    expect([h.unread.at(-1) ?? 0, toast(), h.events, count.rings]).toEqual([shown, null, [], 0]);
    h.emitMessages([{ ...said(M(6), 'agent', 'تازه', 0), time: time(at + 1000) }]);
    await wait(260);
    expect([h.unread.at(-1), h.events.length, count.rings]).toEqual([1, 1, 1]);
    expect(toast()).toContain('تازه');
  });

  it('says how far it was read, by the server\'s clock', async () => {
    const h = await open({ settle: true });
    const time = new Date(Date.now() + 5000).toISOString();
    h.emitMessages([{ ...said(M(1), 'agent', 'پاسخ', 0), time }]);
    await flush(5); // (at once: the server's own marker may wait for seconds)
    expect(saidOf('read').at(-1)).toEqual({ v: 1, t: 'read', cid: CID, at: Date.parse(time) });
  });

  it('shows no toast beside the chat\'s own window, and counts the reply until it is read there', async () => {
    const h = await open();
    const other = new FakeChannel(CHANNEL);
    h.runtime.close();
    other.postMessage({ v: 1, t: 'win', s: 'here' });
    await flush();
    h.emitMessages([{ ...said(M(2), 'agent', 'یک خبر', 0) }]);
    await flush(20);
    expect([h.unread.at(-1), h.shadow.querySelector('.gs-toast.visible')]).toEqual([1, null]);
    other.postMessage({ v: 1, t: 'win', s: 'closed' });
    await flush();
    h.emitMessages([{ ...said(M(3), 'agent', 'یک خبر دیگر', 0) }]);
    await flush(20);
    expect(h.shadow.querySelector('.gs-toast.visible')!.textContent).toContain('یک خبر دیگر');
  });

  it('is not, when it is no message of ours or comes from another origin', async () => {
    const h = await open();
    h.runtime.close();
    await flush();
    h.emitMessages([{ ...said(M(3), 'agent', 'یک خبر', 0) }]);
    await flush(20);
    const [own] = FakeChannel.open(CHANNEL);
    own.onmessage!({ origin: 'https://evil.test', data: { v: 1, t: 'read', cid: CID, at: 0 } });
    own.onmessage!({ origin: location.origin, data: { v: 1, t: 'read', cid: CID, at: 0, more: 1 } });
    own.onmessage!({ origin: location.origin, data: 'read' });
    await flush();
    expect(h.unread.at(-1)).toBe(1);
  });

  it('keeps the sound\'s choice of the other tab', async () => {
    const h = await open();
    const count = bell();
    const other = new FakeChannel(CHANNEL);
    h.runtime.close();
    h.emitMessages([{ ...said(M(1), 'agent', 'یک خبر', 0) }]);
    await wait(260);
    expect(count.rings).toBe(1);
    other.postMessage({ v: 1, t: 'sound', on: false });
    await flush();
    h.emitMessages([{ ...said(M(4), 'agent', 'یک خبر دیگر', 0) }]);
    await wait(260);
    expect(count.rings).toBe(1);
    expect(localStorage.getItem(RUNG)).toBe(M(1)); // (the second was not heard: another tab may still ring for it)
  });

  it('lets go of the channel as the page goes, and takes it again when the browser brings the page back', async () => {
    await open();
    window.dispatchEvent(new Event('pagehide'));
    expect(FakeChannel.open(CHANNEL)).toHaveLength(0);
    const back = (persisted: boolean) => window.dispatchEvent(Object.assign(new Event('pageshow'), { persisted }));
    back(false);
    expect(FakeChannel.open(CHANNEL)).toHaveLength(0);
    back(true);
    back(true);
    expect(FakeChannel.open(CHANNEL)).toHaveLength(1);
    expect(saidOf('hello')).toHaveLength(2);
  });
});

describe('one ring for one message', () => {
  it('in however many tabs it arrives, at the same moment or later', async () => {
    const h = await open();
    const count = bell();
    const b = second();
    const c = second();
    h.runtime.close();
    await flush();
    const play = vi.fn(() => { count.rings += 1; return true; });
    h.emitMessages([{ ...said(M(5), 'agent', 'یک خبر', 0) }]);
    b.chime(M(5), play);
    c.chime(M(5), play);
    await wait(260);
    expect(count.rings).toBe(1);
    b.chime(M(5), play); // (a slow tab)
    await wait(260);
    expect(count.rings).toBe(1);
    expect(localStorage.getItem(RUNG)).toBe(M(5));
    expect(new Set(locks.asked)).toEqual(new Set([RUNG]));
    // The next message rings again, and a tab that is one behind does not.
    c.chime(M(6), play);
    await wait(260);
    b.chime(M(5), play);
    await wait(260);
    expect(count.rings).toBe(2);
  });

  it('by the tab that can: one whose sound is not heard leaves it to the next', async () => {
    await open();
    const [b, c] = [second(), second()];
    const mute = vi.fn(() => undefined);
    const loud = vi.fn(() => true);
    b.chime(M(1), mute);
    c.chime(M(1), loud);
    await wait(260);
    expect([mute.mock.calls.length, loud.mock.calls.length]).toEqual([1, 1]);
  });

  it('and none for one the visitor is reading, whichever tab hears of it first', async () => {
    const h = await open({ settle: true });
    const count = bell();
    const b = second();
    const play = vi.fn(() => true);
    expect(document.hasFocus()).toBe(true); // (the composer has it)
    b.chime(M(2), play);
    h.emitMessages([{ ...said(M(2), 'agent', 'یک خبر', 0) }]);
    await wait(260);
    expect([count.rings, play.mock.calls.length]).toEqual([0, 0]);
    // Open, but behind another window: it is nobody's in front of them.
    vi.spyOn(document, 'hasFocus').mockReturnValue(false);
    b.chime(M(3), play);
    h.emitMessages([{ ...said(M(3), 'agent', 'یک خبر', 0) }]);
    await wait(260);
    expect(play).toHaveBeenCalledTimes(1);
  });

  it('keeps the ids of the last few messages, and nothing else', async () => {
    await open();
    const b = second();
    for (let n = 0; n < 10; n++) b.seen(`m${n}`);
    await flush();
    expect(localStorage.getItem(RUNG)).toBe('m9 m8 m7 m6 m5 m4 m3 m2');
    expect(Object.keys(localStorage).filter((k) => /^gs:(chime|tab|win)/.test(k))).toEqual([RUNG]);
  });
});

describe('one ringtone for one call invitation', () => {
  const INV = 'e1999999-9999-4999-8999-999999999999';
  const NEXT = 'e2999999-9999-4999-8999-999999999999';
  const invitation = (id = INV, status = 'pending'): Dict => ({
    id: `row-${id}`, role: 'system', sender_type: 'system', text: 'call', time: new Date().toISOString(), conversation_id: CID,
    metadata: { kind: 'call_invitation', invitation_id: id, channel: 'audio', status, expires_at: new Date(Date.now() + 60_000).toISOString(), operator_name: 'سارا' },
  });
  /** Another tab that rings with a spy. */
  const phone = (over: Dict = {}) => {
    const state = { on: false, starts: 0 };
    const tab = second({ hush: () => { state.on = false; }, ...over });
    return { tab, state, ring: (id = INV) => tab.ring(id, () => { state.on = true; state.starts += 1; }) };
  };
  /** Rings of the shipped Core in the next `ms`. */
  const heardIn = async (count: { rings: number }, ms = 2100) => { const from = count.rings; await wait(ms); return count.rings - from; };

  it('rings in one tab; the next one takes over when that tab goes, and none once it is answered', async () => {
    await open();
    const [a, b] = [phone(), phone()];
    a.ring();
    b.ring();
    a.ring(); // (asked again with every frame that has it)
    await wait(450);
    expect([a.state.starts, b.state.starts]).toEqual([1, 0]);
    b.tab.quiet(INV); // declined where it does not ring
    await wait(450);
    expect([a.state.on, b.state.starts]).toEqual([false, 0]);
    // A tab that hears of it late, still open, does not start; the next one rings again.
    const late = phone();
    b.ring();
    a.ring();
    late.ring(NEXT);
    await wait(450);
    expect([a.state.starts, b.state.starts, late.state.starts]).toEqual([1, 0, 1]);
    expect(saidOf('quiet')).toEqual([{ v: 1, t: 'quiet', id: INV }]);
  });

  it('answered in the tab that rings, the one that waited stays silent', async () => {
    await open();
    const [a, b] = [phone(), phone()];
    a.ring();
    await wait(230);
    b.ring();
    await wait(230);
    a.tab.quiet(INV);
    await wait(450);
    expect([a.state.starts, b.state.starts]).toEqual([1, 0]);
  });

  it('Core\'s own: silent while another tab rings, ringing by itself else, and its answer stops the others', async () => {
    const h = await open();
    const count = bell();
    const b = phone();
    h.runtime.close();
    await flush();
    b.ring();
    await wait(230);
    expect(b.state.on).toBe(true);
    h.emitMessages([invitation()]);
    await wait(210);
    // (Four notes a ring, counted by twos; the row's own chime is one.)
    expect(await heardIn(count)).toBeLessThanOrEqual(1);
    h.emitMessages([invitation(INV, 'declined')]);
    await flush(10);
    expect(b.state.on).toBe(false);
    expect(saidOf('quiet')).toEqual([{ v: 1, t: 'quiet', id: INV }]);
    h.emitMessages([invitation(NEXT)]);
    expect(await heardIn(count)).toBeGreaterThanOrEqual(3); // (the chime and its first round)
    expect(await heardIn(count)).toBeGreaterThanOrEqual(2); // (and on)
    const other = new FakeChannel(CHANNEL);
    other.postMessage({ v: 1, t: 'quiet', id: NEXT });
    await flush();
    expect(await heardIn(count)).toBe(0);
    h.emitMessages([invitation(NEXT)]);
    expect(await heardIn(count)).toBe(0);
    expect(saidOf('quiet')).toHaveLength(2); // (its own, and the other tab's: nobody says it back)
  }, 20_000);

  it('an older invitation in the same frame, answered long ago, does not stop it', async () => {
    const h = await open();
    const count = bell();
    h.runtime.close();
    await flush();
    const both = () => h.emitMessages([invitation(INV, 'declined'), invitation(NEXT)]);
    both();
    await wait(400);
    both(); // (as every poll brings them)
    expect(await heardIn(count, 4000)).toBeGreaterThanOrEqual(4);
    expect(saidOf('quiet')).toEqual([]);
  }, 20_000);

  it('without the switch, and without locks, it rings as before', async () => {
    const plain = await chat(T0, { on: { menu: true } });
    const count = bell();
    plain.runtime.close();
    plain.emitMessages([invitation()]);
    expect(count.rings).toBeGreaterThanOrEqual(2); // (at once: no turn to wait for)
    plain.emitMessages([invitation(INV, 'declined')]);
    await open();
    Object.defineProperty(navigator, 'locks', { configurable: true, value: undefined });
    const b = phone();
    b.ring();
    await wait(260);
    expect(b.state.starts).toBe(1);
  });
});

describe('a call', () => {
  it('is known in the other tabs while it is live, said again to a new one, and over when it says so', async () => {
    const h = await open();
    const b = second();
    await flush();
    expect(b.callElsewhere()).toBe(false);
    h.runtime.__test.callSurface({ phase: 'connecting' });
    await flush();
    expect(b.callElsewhere()).toBe(true);
    const late = second();
    await flush();
    expect(late.callElsewhere()).toBe(true);
    // The chat's own window would be a second page of the same call.
    expect(b.items.map((item) => item())).toEqual([null]);
    h.runtime.__test.callSurface({ phase: 'ended' });
    await flush();
    expect([b.callElsewhere(), late.callElsewhere()]).toEqual([false, false]);
    expect(b.items.map((item) => item()?.id)).toEqual(['window']);
  });

  it('is said every ten seconds, and believed for twenty-five', async () => {
    await open();
    const [a, b] = [second(), second()];
    await flush();
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout', 'setInterval', 'clearInterval', 'Date'] });
    a.tell({ v: 1, t: 'call', on: true });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(saidOf('call')).toHaveLength(7);
    expect(b.callElsewhere()).toBe(true);
    // Its tab is gone without a word (a crash): nobody waits for it for ever.
    for (const c of FakeChannel.all) c.close();
    await vi.advanceTimersByTimeAsync(24_000);
    expect(b.callElsewhere()).toBe(true);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(b.callElsewhere()).toBe(false);
  });

  it('ends for the others as its page goes', async () => {
    await open();
    const b = second();
    const a = second();
    a.tell({ v: 1, t: 'call', on: true });
    await flush();
    expect(b.callElsewhere()).toBe(true);
    window.dispatchEvent(new Event('pagehide'));
    expect(saidOf('call').at(-1)).toEqual({ v: 1, t: 'call', on: false });
  });
});

describe('a browser without them', () => {
  it('has a chat in each tab, which rings by itself', async () => {
    withoutTabs();
    const h = await open();
    const count = bell();
    h.runtime.close();
    await flush();
    h.emitMessages([{ ...said(M(7), 'agent', 'یک خبر', 0) }]);
    await wait(260);
    expect(count.rings).toBe(1);
    expect(h.unread.at(-1)).toBe(1);
    h.runtime.__test.callSurface({ phase: 'connecting' });
    h.runtime.__test.callSurface({ phase: 'ended' });
    await flush();
    expect(FakeChannel.said).toEqual([]);
  });

  it('a lock that is refused (a sandboxed frame) does not silence the bell', async () => {
    Object.defineProperty(navigator, 'locks', { configurable: true, value: { request: () => Promise.reject(new DOMException('no', 'SecurityError')) } });
    await open();
    const play = vi.fn(() => true);
    second().chime(M(8), play);
    await wait(260);
    expect(play).toHaveBeenCalledTimes(1);
  });
});
