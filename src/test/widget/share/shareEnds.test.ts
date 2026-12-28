/**
 * How the visitor's shown screen ends (docs/visitor-widget/P7.md §7.3): the
 * SHIPPED runtime-share.js, with a room that does what livekit-client does.
 *
 *  - whatever ends it, the capture is closed and the picture off the room
 *    before anything else happens, the server hears once why, and nothing
 *    begins again by itself;
 *  - a lost connection ends it before the client could publish it again; a
 *    stop the server did not hear is said once more when there is a line;
 *  - what the server or the room took back is told in the server's own
 *    reason, and nothing is asked of a call that may not share any more.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { settle } from '../../callWidget/mountCallWidget';
import { SCREEN_SHARE_LIMITS, SHARE_CLIENT_STOPS, screenShareRefusal } from '../../../../shared/callScreenShare';
import { W, closeSharePages, fakeTimers, sharing, wait, type SharePage } from './sharePage';

beforeEach(() => { fakeTimers(); });
afterEach(() => { closeSharePages(); vi.useRealTimers(); });

const FREE = { holder: null, mine: false, blocked: null };
/** Nothing is captured and nothing is in the room; `after` a while no capture has begun again. */
async function gone(p: SharePage): Promise<void> {
  const over = () => {
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    expect([...p.room.localParticipant.trackPublications.values()].filter((pub) => pub.source === 'screen_share')).toEqual([]);
    expect(p.ui.state()).toMatchObject({ mine: 'off', shown: null });
    expect(p.bar.hidden).toBe(true);
  };
  over();
  const captures = p.lk.captures.length;
  await wait(3 * SCREEN_SHARE_LIMITS.checkEveryMs);
  over();
  expect(p.lk.captures).toHaveLength(captures);
}
/** The stop the server heard: once, with nothing captured and nothing in the room any more. */
function stopped(p: SharePage, reason: (typeof SHARE_CLIENT_STOPS)[number], times = 1): void {
  const stops = p.asked.filter((a) => a.what === 'POST /stop');
  expect(stops.map((a) => a.body)).toEqual(Array.from({ length: times }, () => ({ sid: 'PA_visitor', reason })));
  for (const s of stops) expect([s.capturing, s.inRoom]).toEqual([false, false]);
}

describe('the visitor stops it', () => {
  it.each(['in the call', 'in the bar'])('%s: closed before the click is over, then the server hears', async (where) => {
    const p = await sharing();
    const node = where === 'in the bar' ? p.bar : p.node;
    node.querySelector<HTMLElement>('[data-share-stop]')!.click();
    // (All of it inside the click.)
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    expect(p.room.localParticipant.trackPublications.size).toBe(0);
    expect(p.bar.hidden).toBe(true);
    expect(p.text('say')).toBe(W.ended);
    await settle();
    stopped(p, 'stopped');
    // It is their own act: the line goes by itself, and the button is back at once.
    expect(p.button('start')).not.toBeNull();
    await wait(10_000);
    expect(p.text('say')).toBe('');
    await gone(p);
    stopped(p, 'stopped');
  });

  it('in the browser\'s own bar: said, told once, and no word of livekit-client\'s about a picture it does not know', async () => {
    const p = await sharing();
    p.screen().mediaStreamTrack.readyState = 'ended';
    p.screen().mediaStreamTrack.dispatchEvent(new p.win.Event('ended'));
    await settle();
    await wait(0);
    expect(p.text('say')).toBe(W.ended);
    stopped(p, 'source_ended');
    expect(p.room.localParticipant.unknown).toBe(0);
    await gone(p);
    stopped(p, 'source_ended');
  });

  it('there, before the room had it: the same', async () => {
    let take!: () => void;
    const p = await sharing().then(async (first) => { first.ui.stop(); await settle(); return first; });
    p.asked.length = 0;
    p.lk.publishing = () => new Promise<void>((r) => { take = r; });
    p.press('start');
    await settle();
    expect(p.ui.state().mine).toBe('starting');
    p.screen().mediaStreamTrack.readyState = 'ended';
    p.screen().mediaStreamTrack.dispatchEvent(new p.win.Event('ended'));
    take();
    await settle();
    stopped(p, 'source_ended');
    await gone(p);
  });
});

describe('the connection is lost', () => {
  it.each(['signalReconnecting', 'reconnecting', 'disconnected'])('%s: ended before the client could publish it again', async (event) => {
    const p = await sharing();
    // (livekit-client publishes what is on its list as soon as it is back: the picture has to be off it when the event returns.)
    p.room.emit(event);
    expect(p.room.localParticipant.trackPublications.size).toBe(0);
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    expect(p.text('say')).toBe(W.interrupted);
    // Nothing can be started while there is no line.
    expect(p.ui.state().can).toBe(false);
    expect(p.button('start')).toBeNull();
    await settle();
    stopped(p, 'interrupted');
    p.room.emit('reconnected');
    await wait(500);
    // The button is back, with what happened; the visitor's click is theirs to give.
    expect(p.button('start')).not.toBeNull();
    expect(p.asked[p.asked.length - 1].what).toBe('GET');
    await gone(p);
    // It was not the visitor's own act: the line stands until they do something.
    expect(p.text('say')).toBe(W.interrupted);
    p.press('start');
    await settle();
    expect(p.ui.state().mine).toBe('live');
  });

  it('the room closes and takes its tracks off first: it was interrupted, not stopped by the visitor', async () => {
    const p = await sharing();
    p.room.disconnect();
    await settle();
    await wait(0);
    stopped(p, 'interrupted');
    expect(p.text('say')).toBe(W.interrupted);
  });

  it('a start on its way: the browser\'s question is still open, and what comes of it is closed', async () => {
    let pick!: () => void;
    const p = await sharing();
    p.ui.stop();
    await settle();
    p.lk.picker = new Promise((r) => { pick = r; });
    p.press('start');
    p.room.emit('signalReconnecting');
    expect(p.ui.state().mine).toBe('off');
    p.room.emit('reconnected');
    pick();
    await settle();
    await gone(p);
    expect(p.room.localParticipant.published).toHaveLength(1);
  });

  it('the stop did not get through: once more when there is a line, and only once', async () => {
    let up = false;
    const p = await sharing({ answer: (what) => (what === 'POST /stop' && !up ? { status: 0 } : undefined) });
    p.room.emit('signalReconnecting');
    await settle();
    stopped(p, 'interrupted');
    up = true;
    p.room.emit('reconnected');
    await settle();
    stopped(p, 'interrupted', 2);
    p.room.emit('signalReconnecting');
    p.room.emit('reconnected');
    await settle();
    stopped(p, 'interrupted', 2);
  });

  it('a server that stays down hears it twice, and no more', async () => {
    const p = await sharing({ answer: (what) => (what === 'POST /stop' ? { status: 0 } : undefined) });
    p.room.emit('signalReconnecting');
    p.room.emit('reconnected');
    await wait(120_000);
    stopped(p, 'interrupted', 2);
  });

  it('it was given up only after the line was back: at once, once', async () => {
    let fail!: () => void;
    let n = 0;
    const p = await sharing({ answer: (what) => (what === 'POST /stop' && !n++ ? new Promise((r) => { fail = () => r({ status: 0 }); }) : undefined) });
    p.room.emit('signalReconnecting');
    p.room.emit('reconnected');
    await settle();
    stopped(p, 'interrupted');
    fail();
    await settle();
    stopped(p, 'interrupted', 2);
    await gone(p);
    stopped(p, 'interrupted', 2);
  });

  it('a stop that is owed is not said over a new share on the same connection', async () => {
    let up = false;
    const p = await sharing({ answer: (what) => (what === 'POST /stop' && !up ? { status: 0 } : undefined) });
    p.ui.stop();
    await settle();
    up = true;
    p.server.share = null;
    p.press('start');
    await settle();
    expect(p.ui.state().mine).toBe('live');
    p.room.emit('reconnected');
    await settle();
    expect(p.posts()).toEqual(['claim', 'stop stopped', 'claim']);
    expect(p.ui.state().mine).toBe('live');
  });
});

describe('the page goes', () => {
  it('the stop is one that outlives it', async () => {
    const p = await sharing();
    p.win.dispatchEvent(new p.win.Event('pagehide'));
    expect(p.asked.filter((a) => a.what === 'POST /stop')).toEqual([{ what: 'POST /stop', body: { sid: 'PA_visitor', reason: 'stopped' }, last: true, capturing: false, inRoom: false }]);
    // A page that is kept and comes back begins with nothing shown.
    await gone(p);
    stopped(p, 'stopped');
  });

  it('nothing is said while nothing is shown', async () => {
    const p = await sharing();
    p.ui.stop();
    await settle();
    p.win.dispatchEvent(new p.win.Event('pagehide'));
    stopped(p, 'stopped');
  });
});

describe('the server or the room takes it back', () => {
  it.each(['right', 'track'] as const)('a recording begins (the %s goes first): over at once, the reason in the visitor\'s words, and no stop for what the server ended', async (first) => {
    const p = await sharing();
    p.server.recording = true;
    p.server.share = null;
    p.room.permit(false, first);
    await wait(0);
    expect(p.text('say')).toBe(W.call_recording);
    expect(p.asked[p.asked.length - 1].what).toBe('GET');
    expect(p.posts()).toEqual(['claim']);
    expect(p.button('start')!.getAttribute('aria-disabled')).toBe('true');
    await gone(p);
    expect(p.posts()).toEqual(['claim']);
  });

  it('for a reason that has no words: that it has ended', async () => {
    const p = await sharing();
    p.server.share = null;
    p.room.permit(false, 'track');
    await wait(0);
    expect(p.text('say')).toBe(W.ended);
    expect(p.ui.state()).toMatchObject({ can: true, why: '' });
    await gone(p);
  });

  it('the right goes and the picture is left where it was: over all the same', async () => {
    const p = await sharing();
    p.server.share = null;
    const lp = p.room.localParticipant, before = lp.permissions;
    lp.permissions = { canPublishSources: [1, 2] };
    p.room.emit('participantPermissionsChanged', before, lp);
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    expect(lp.trackPublications.size).toBe(0);
    await gone(p);
    expect(p.posts()).toEqual(['claim']);
  });

  it('a right that changes in another way, and one that is given twice, change nothing', async () => {
    const p = await sharing();
    p.room.permit(true);
    p.room.permit(true);
    await wait(0);
    expect(p.ui.state().mine).toBe('live');
    expect(p.room.localParticipant.published).toHaveLength(1);
  });

  it('the room says that it is recorded: over before the server says so', async () => {
    const p = await sharing();
    p.room.record(true);
    expect(p.text('say')).toBe(W.call_recording);
    await settle();
    stopped(p, 'interrupted');
    await gone(p);
  });

  it('somebody joins whose app cannot show it: over, and why', async () => {
    const p = await sharing();
    p.room.join('operator:b2');
    expect(p.ui.state().mine).toBe('live');
    p.room.join('operator:c3', { app: true });
    expect(p.text('say')).toBe(W.viewer_cannot_show);
    await settle();
    stopped(p, 'interrupted');
    await gone(p);
  });

  it('the last other person leaves: over; one of two leaves: not', async () => {
    const p = await sharing();
    p.room.join('operator:b2');
    p.room.leave('operator:a1');
    await wait(1_000);
    expect(p.ui.state().mine).toBe('live');
    p.room.leave('operator:b2');
    expect(p.text('say')).toBe(W.interrupted);
    await settle();
    stopped(p, 'interrupted');
    await gone(p);
  });
});

describe('the server is asked while it is shown', () => {
  it('every so often, and never once it is over', async () => {
    const p = await sharing();
    const gets = () => p.asked.filter((a) => a.what === 'GET').length;
    const before = gets();
    await wait(3 * SCREEN_SHARE_LIMITS.checkEveryMs + 100);
    expect(gets()).toBe(before + 3);
    expect(p.ui.state().mine).toBe('live');
    p.ui.stop();
    await settle();
    const after = gets();
    await wait(4 * SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(gets()).toBe(after);
  });

  it('it knows of none here any more: over, with its reason, and no stop for what it ended', async () => {
    const p = await sharing();
    p.server.share = null;
    p.server.recording = true;
    await wait(SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.text('say')).toBe(W.call_recording);
    expect(p.posts()).toEqual(['claim']);
    await gone(p);
  });

  it('an answer that is late (asked before the share, or before its claim was answered) ends nothing', async () => {
    let late!: () => void;
    let n = 0;
    const p = await sharing({
      words: null,
      answer: (what) => (what === 'GET' && n++ === 1 ? new Promise((r) => { late = () => r({ status: 200, body: { screen_share: FREE } }); }) : undefined),
    });
    // The question of the first share …
    await wait(SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(late).toBeTypeOf('function');
    // … is answered while the second is on.
    p.ui.stop();
    await settle();
    p.press('start');
    await settle();
    expect(p.ui.state().mine).toBe('live');
    late();
    await settle();
    expect(p.ui.state().mine).toBe('live');
  });

  it('one that was asked while it was only starting, and says that nothing is shown, ends nothing either', async () => {
    let late!: () => void;
    const p = await sharing().then(async (first) => { first.ui.stop(); await settle(); return first; });
    let answer!: () => void;
    p.lk.publishing = () => new Promise<void>((r) => { answer = r; });
    p.press('start');
    await settle();
    // Asked by somebody's arrival, and answered from before the claim.
    const real = p.server.answer;
    const slow = new Promise<void>((r) => { late = r; });
    p.server.answer = (what, body) => (what === 'GET' ? slow.then(() => ({ status: 200, body: { screen_share: FREE } })) as never : real(what, body));
    p.room.join('operator:b2');
    await wait(500);
    answer();
    await settle();
    expect(p.ui.state().mine).toBe('live');
    late();
    await settle();
    expect(p.ui.state().mine).toBe('live');
  });

  it.each([0, 500, 503])('no answer, or a server in trouble (%s): it goes on, and is asked again', async (status) => {
    const p = await sharing({ answer: (what) => (what === 'GET' ? { status } : undefined) });
    await wait(3 * SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.ui.state().mine).toBe('live');
    expect(p.asked.filter((a) => a.what === 'GET').length).toBeGreaterThanOrEqual(3);
  });

  it.each([401, 403, 404])('it says %s: over, no button any more, and nothing is asked again', async (status) => {
    const p = await sharing({ answer: (what) => (what === 'GET' ? { status, body: screenShareRefusal('screen_share_disabled').body } : undefined) });
    await wait(SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.text('say')).toBe(W.ended);
    expect(p.ui.state().can).toBe(false);
    expect(p.button('start')).toBeNull();
    const asked = p.asked.length;
    await gone(p);
    expect(p.asked).toHaveLength(asked);
  });
});

describe('the call is over', () => {
  it('nothing is captured, listened to, due or left in the page; the server hears it', async () => {
    let leaves = 0;
    const p = await sharing({
      picks: 'browser',
      before: (_room, win) => {
        for (const [how, n] of [['addEventListener', 1], ['removeEventListener', -1]] as const) {
          const real = win[how].bind(win) as (...a: unknown[]) => void;
          (win as unknown as Record<string, unknown>)[how] = (type: string, ...rest: unknown[]) => { if (type === 'pagehide') leaves += n; real(type, ...rest); };
        }
      },
    });
    const theirs = p.room.show('operator:a1');
    expect([theirs.on.size, p.screen().on.size, leaves]).toEqual([1, 1, 1]);
    const heard = p.changed();
    p.ui.destroy();
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    // (The room keeps the operator's picture for as long as it is one: nothing here holds it.)
    expect([theirs.on.size, p.screen().on.size, leaves]).toEqual([0, 0, 0]);
    expect(p.room.listeners()).toBe(0);
    expect(p.q('.gs-share, .gs-share-bar')).toBeNull();
    await settle();
    stopped(p, 'interrupted');
    const asked = p.asked.length;
    p.room.record(true);
    p.win.dispatchEvent(new p.win.Event('pagehide'));
    p.ui.destroy();
    await wait(5 * SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.asked).toHaveLength(asked);
    expect(vi.getTimerCount()).toBe(0);
    expect(p.changed()).toBe(heard);
  });

  it('with a question of the operator\'s on show, or the words still to come: nothing is due either', async () => {
    const asked = await sharing();
    asked.ui.stop();
    await settle();
    asked.room.say('operator:a1', '{"v":1,"t":"ask"}');
    expect(asked.bar.hidden).toBe(false);
    asked.ui.destroy();
    const silent = await sharing().then((p) => { p.ui.destroy(); return p; });
    await settle();
    expect(vi.getTimerCount()).toBe(0);
    expect(silent.q('.gs-share-bar')).toBeNull();
  });

  it('while the browser still asks, or the server is still to answer: what comes then is closed', async () => {
    let pick!: () => void;
    const p = await sharing();
    p.ui.stop();
    await settle();
    p.lk.picker = new Promise((r) => { pick = r; });
    p.press('start');
    p.ui.destroy();
    pick();
    await settle();
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    expect(p.posts()).toEqual(['claim', 'stop stopped']);

    let answer!: () => void;
    const q = await sharing();
    q.ui.stop();
    await settle();
    const real = q.posts().length;
    expect(real).toBe(2);
    q.lk.publishing = () => new Promise<void>((r) => { answer = r; });
    q.press('start');
    await settle();
    q.ui.destroy();
    answer();
    await settle();
    expect(q.screen().mediaStreamTrack.readyState).toBe('ended');
    expect(q.room.localParticipant.trackPublications.size).toBe(0);
    expect(q.posts()).toEqual(['claim', 'stop stopped', 'claim', 'stop interrupted']);
  });
});
