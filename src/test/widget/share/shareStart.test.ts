/**
 * A visitor shows their screen in a call: the SHIPPED runtime-share.js, which
 * both widgets load (docs/visitor-widget/P7.md §7.3).
 *
 *  - nothing but their own click starts a capture, and the click reaches the
 *    browser's question with nothing awaited before it;
 *  - what was picked is shown only once the server granted it and the room
 *    gave the right, whichever of the two comes first;
 *  - a start that comes to nothing says so in the visitor's words, closes
 *    what was captured, and tells the server exactly when the server may
 *    count on a picture;
 *  - what is agreed with the server (limits, topic, source, words) is the
 *    server's own.
 *
 * @vitest-environment node
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { RoomEvent } from 'livekit-client';
import { ROOM_EVENTS, settle } from '../../callWidget/mountCallWidget';
import { isScreenSource } from '../../../../server/services/calls/livekitTwirp';
import { SCREEN_SHARE_BLOCKS, SCREEN_SHARE_LIMITS, SHARE_TOPIC, readShareAbility, readShareMessage, screenShareRefusal } from '../../../../shared/callScreenShare';
import { W, closeSharePages, fakeTimers, sharePage, sharing, wait, words } from './sharePage';

beforeEach(() => { fakeTimers(); });
afterEach(() => { closeSharePages(); vi.useRealTimers(); });

const RECORDED = { holder: null, mine: false, blocked: 'call_recording' as const };
/** What the browser is asked for (docs/visitor-widget/P7.md §7.3). */
const ASKED_OF_THE_BROWSER = { audio: false, video: true, contentHint: 'detail', selfBrowserSurface: 'exclude', systemAudio: 'exclude', surfaceSwitching: 'include' };

describe('what is agreed with the server', () => {
  it('the limits, the topic, the source and what a browser says of itself', async () => {
    const p = await sharing({ picks: 'window' });
    for (const [name, value] of Object.entries(p.mod.LIMITS)) expect(value, name).toBe(SCREEN_SHARE_LIMITS[name as keyof typeof SCREEN_SHARE_LIMITS]);
    expect(p.mod.LIMITS).toMatchObject({ publishWithinMs: expect.any(Number), permissionWaitMs: expect.any(Number), checkEveryMs: expect.any(Number), askShownMs: expect.any(Number) });
    expect(readShareAbility(p.mod.ability())).toEqual({ view: true, start: true });
    // The number the module waits for is the server's name for a screen.
    expect(p.room.localParticipant.permissions.canPublishSources.filter(isScreenSource)).toEqual([3]);
    // One picture, sharp before smooth, and no second one of another size.
    expect(p.room.localParticipant.published).toEqual([{
      kind: 'video', source: 'screen_share', simulcast: false, screenShareEncoding: { maxBitrate: SCREEN_SHARE_LIMITS.maxBitrate, maxFramerate: SCREEN_SHARE_LIMITS.maxFps },
    }]);
  });

  it('a browser without getDisplayMedia says that it can only see', async () => {
    const p = await sharePage({ picks: undefined });
    expect(readShareAbility(p.mod.ability())).toEqual({ view: true, start: false });
  });

  it('every event it listens to is one livekit-client has, by its own name', async () => {
    const names: string[] = [];
    await sharePage({ before: (room) => { const on = room.on.bind(room); room.on = (event, fn) => { names.push(event); return on(event, fn); }; } });
    expect(names.length).toBeGreaterThan(10);
    for (const name of names) expect(Object.values(RoomEvent) as string[], name).toContain(name);
    // (The fake room of these tests speaks with the same names.)
    for (const [name, event] of Object.entries(ROOM_EVENTS)) expect(event, name).toBe(RoomEvent[name as keyof typeof RoomEvent]);
  });
});

describe('nothing but the visitor\'s own click', () => {
  it('no capture comes from the module\'s start, an answer, a question, somebody who joins, or a connection that is back', async () => {
    const p = await sharePage();
    p.room.join('operator:b2');
    p.room.say('operator:a1', '{"v":1,"t":"ask"}');
    p.room.emit('reconnecting');
    p.room.emit('reconnected');
    p.room.permit(true);
    p.ui.set({ locale: 'en', mini: true });
    p.ui.set({ mini: false });
    await wait(120_000);
    expect(p.lk.captures).toEqual([]);
    expect(p.posts()).toEqual([]);
    expect(p.ui.state().mine).toBe('off');
  });

  it('the click reaches the browser\'s question at once, with what it is to offer', async () => {
    const p = await sharePage();
    expect(p.text('warn')).toBe(W.warn);
    p.press('start');
    // (Nothing has been awaited: a browser refuses a question that comes later than the click.)
    expect(p.lk.captures).toEqual([ASKED_OF_THE_BROWSER]);
    expect(p.asked.filter((a) => a.what !== 'GET')).toEqual([]);
    expect(p.ui.state()).toMatchObject({ mine: 'starting', shown: null });
    expect(p.text('say')).toBe(W.starting);
  });

  it('the second press of a double click is neither a second question nor a stop', async () => {
    const p = await sharePage();
    p.press('start', 1);
    p.press('stop', 2);
    await settle();
    expect(p.lk.captures).toHaveLength(1);
    expect(p.ui.state().mine).toBe('live');
    // Later, one press is a stop.
    p.press('stop', 1);
    expect(p.ui.state().mine).toBe('off');
  });

  it('the host may start and stop it (the chat\'s menu), with the same rules', async () => {
    const p = await sharePage();
    p.ui.start();
    expect(p.lk.captures).toHaveLength(1);
    p.ui.start();
    expect(p.lk.captures).toHaveLength(1);
    await settle();
    expect(p.ui.state().mine).toBe('live');
    p.ui.stop();
    expect(p.ui.state().mine).toBe('off');
    p.ui.stop();
    await settle();
    expect(p.posts()).toEqual(['claim', 'stop stopped']);
  });
});

describe('shown once it is granted', () => {
  it.each(['before', 'after'] as const)('the room\'s right %s the server\'s answer', async (right) => {
    const p = await sharePage({ right });
    p.press('start');
    await settle();
    expect(p.posts()).toEqual(['claim']);
    // By the connection it is claimed on: another tab is another one.
    expect(p.asked.find((a) => a.what === 'POST')!.body).toEqual({ sid: p.room.localParticipant.sid });
    expect(p.room.localParticipant.published).toHaveLength(1);
    expect(p.ui.state().mine).toBe('live');
    expect(p.text('say')).toBe('');
    expect(p.text('line')).toBe(W.live);
    expect(p.bar.getAttribute('data-mode')).toBe('live');
    // Two ways to stop: in the call, and wherever the visitor is.
    expect(p.node.querySelector('[data-share-stop]')!.textContent).toBe(W.stop);
    expect(p.bar.querySelector<HTMLElement>('[data-share-stop]')!.hidden).toBe(false);
  });

  it('not before both: granted without the right, or the right of an earlier time without an answer', async () => {
    let answer: (() => void) | null = null;
    const p = await sharePage({ right: 'never', answer: (what) => (what === 'POST' ? new Promise((r) => { answer = () => r({ status: 200, body: { screen_share: { holder: 'visitor', mine: true, blocked: null } } }); }) : undefined) });
    p.room.permit(true);
    p.press('start');
    await settle();
    expect(p.room.localParticipant.published).toEqual([]);
    p.room.permit(false);
    answer!();
    await settle();
    expect(p.room.localParticipant.published).toEqual([]);
    expect(p.ui.state().mine).toBe('starting');
    p.room.permit(true);
    await settle();
    expect(p.ui.state().mine).toBe('live');
  });

  it('a room whose token names no sources (every one is allowed) needs no message', async () => {
    const p = await sharePage({ right: 'never', before: (room) => { room.localParticipant.permissions = { canPublishSources: [] }; } });
    p.press('start');
    await settle();
    expect(p.ui.state().mine).toBe('live');
  });
});

describe('a start that comes to nothing', () => {
  it.each([['NotAllowedError', W.notStarted], ['NotReadableError', W.failed]] as const)('%s in the browser\'s question: said, nothing asked of the server, and the next click asks again', async (picks, said) => {
    const p = await sharePage({ picks });
    p.press('start');
    await settle();
    expect(p.text('say')).toBe(said);
    expect(p.posts()).toEqual([]);
    expect(p.ui.state()).toMatchObject({ mine: 'off', can: true, why: '' });
    p.lk.picks = 'monitor';
    p.press('start');
    await settle();
    expect(p.lk.captures).toHaveLength(2);
    expect(p.ui.state().mine).toBe('live');
  });

  it('stopped while the browser still asks: what is picked then is closed, and never shown', async () => {
    let pick!: () => void;
    const p = await sharePage({ picker: new Promise((r) => { pick = r; }) });
    p.press('start');
    p.press('stop');
    expect(p.ui.state().mine).toBe('off');
    expect(p.text('say')).toBe(W.notStarted);
    pick();
    await settle();
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    expect(p.posts()).toEqual([]);
    expect(p.room.localParticipant.published).toEqual([]);
  });

  it('stopped before the server answered: the stop follows its claim, never before it', async () => {
    let answer!: () => void;
    const p = await sharePage({ right: 'never', answer: (what) => (what === 'POST' ? new Promise((r) => { answer = () => r({ status: 200, body: { screen_share: { holder: 'visitor', mine: true, blocked: null } } }); }) : undefined) });
    p.press('start');
    await settle();
    p.press('stop');
    await settle();
    expect(p.posts()).toEqual(['claim']);
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    answer();
    await settle();
    expect(p.posts()).toEqual(['claim', 'stop stopped']);
    expect(p.asked.find((a) => a.what === 'POST /stop')!.body).toEqual({ sid: 'PA_visitor', reason: 'stopped' });
    // The right that comes too late shows nothing.
    p.room.permit(true);
    await settle();
    expect(p.room.localParticipant.published).toEqual([]);
  });

  it.each([
    ['the right never comes', { right: 'never' as const }, SCREEN_SHARE_LIMITS.permissionWaitMs],
    ['the room never takes the picture', { publishing: () => new Promise<void>(() => {}) }, SCREEN_SHARE_LIMITS.publishWithinMs],
    ['the server never answers', { answer: (what: string) => (what === 'POST' ? new Promise<never>(() => {}) : undefined) }, SCREEN_SHARE_LIMITS.publishWithinMs],
  ])('%s: given up in its time, closed, and said', async (_name, o, ms) => {
    const p = await sharePage(o);
    p.press('start');
    await settle();
    await wait(ms - 50);
    expect(p.ui.state().mine).toBe('starting');
    await wait(100);
    expect(p.ui.state().mine).toBe('off');
    expect(p.text('say')).toBe(W.failed);
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
  });

  it('the room refuses the picture: the server hears of it', async () => {
    const p = await sharePage({ publishing: () => Promise.reject(new Error('unsupported')) });
    p.press('start');
    await settle();
    expect(p.text('say')).toBe(W.failed);
    expect(p.posts()).toEqual(['claim', 'stop failed']);
  });

  it.each([[0, undefined], [500, { error: 'internal' }], [502, screenShareRefusal('provider_error').body]])('answer %s: it may have been granted, so the stop is said', async (status, body) => {
    const p = await sharePage({ answer: (what) => (what === 'POST' ? { status, body } : undefined) });
    p.press('start');
    await settle();
    expect(p.text('say')).toBe(W.failed);
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    expect(p.posts()).toEqual(['claim', 'stop failed']);
    expect(p.button('start')).not.toBeNull();
  });

  it.each(SCREEN_SHARE_BLOCKS.filter((b) => b !== 'call_not_active'))('refused with %s: the reason in the visitor\'s words, and nothing to take back', async (block) => {
    const p = await sharePage({ answer: (what) => { const r = screenShareRefusal(block); return what === 'POST' ? r : undefined; } });
    p.press('start');
    await settle();
    expect(p.text('say')).toBe(W[block]);
    expect(p.posts()).toEqual(['claim']);
    expect(p.screen().mediaStreamTrack.readyState).toBe('ended');
    expect(p.room.localParticipant.published).toEqual([]);
    // Until the server says otherwise it is off, and says why.
    expect(p.ui.state()).toMatchObject({ mine: 'off', can: true, why: W[block] });
    expect(p.button('start')!.getAttribute('aria-disabled')).toBe('true');
  });

  it.each(['not_in_call', 'call_not_active'] as const)('refused with %s, which has no words of its own: that it could not be shared', async (code) => {
    const p = await sharePage({ answer: (what) => (what === 'POST' ? screenShareRefusal(code) : undefined) });
    p.press('start');
    await settle();
    expect(p.text('say')).toBe(W.failed);
    expect(p.posts()).toEqual(['claim']);
    // It is no reason that stands: the next click tries again.
    expect(p.ui.state()).toMatchObject({ can: true, why: '' });
    expect(p.button('start')!.hasAttribute('aria-disabled')).toBe(false);
  });

  it.each([[401, { error: 'unauthorized' }], [403, screenShareRefusal('plan_forbidden').body], [403, screenShareRefusal('screen_share_disabled').body], [404, { error: 'not_found' }]])('refused for good (%s): not shared, and no button any more', async (status, body) => {
    const p = await sharePage({ answer: (what) => (what === 'POST' ? { status, body } : undefined) });
    p.press('start');
    await settle();
    expect(p.text('say')).toBe(W.notStarted);
    expect(p.ui.state()).toMatchObject({ mine: 'off', can: false });
    expect(p.button('start')).toBeNull();
    expect(p.text('warn')).toBe('');
    expect(p.posts()).toEqual(['claim']);
    // What is said about the visitor's own act goes by itself, and nothing is left.
    await wait(10_000);
    expect(p.text('say')).toBe('');
    expect(p.node.hidden).toBe(true);
    // Whatever happens in the room, the server is not asked for it any more.
    p.room.join('operator:b2');
    await wait(60_000);
    expect(p.asked.map((a) => a.what)).toEqual(['POST']);
  });
});

describe('while nobody could start', () => {
  it.each([
    ['somebody\'s app cannot show it', { apps: ['operator:a1'] }, W.viewer_cannot_show],
    ['nobody else is there', { present: [] as string[] }, W.nobody_there],
    ['the room is recorded', { before: (room: { isRecording: boolean }) => { room.isRecording = true; } }, W.call_recording],
    ['the server says so', { view: RECORDED, answer: (what: string) => (what === 'GET' ? { status: 200, body: { screen_share: RECORDED } } : undefined) }, W.call_recording],
  ])('%s: the button stays, says why, and a press asks the server instead of the browser', async (_name, o, why) => {
    const p = await sharePage(o);
    const start = p.button('start')!;
    expect(p.ui.state()).toEqual({ mine: 'off', shown: null, can: true, why });
    expect(p.text('why')).toBe(why);
    // Not `disabled`: a keyboard and a screen reader still reach it, and hear why.
    expect(start.disabled).toBe(false);
    expect(start.getAttribute('aria-disabled')).toBe('true');
    const told = start.getAttribute('aria-describedby')!.split(' ').map((id) => p.q(`#${id}`)!);
    expect(told.filter((el) => !el.hidden).map((el) => el.textContent)).toEqual([why]);
    p.press('start');
    await settle();
    expect(p.lk.captures).toEqual([]);
    expect(p.asked.map((a) => a.what)).toEqual(['GET']);
    // Said once, where a screen reader hears it.
    expect(p.text('say')).toBe(why);
    expect(p.text('why')).toBe('');
  });

  it('it follows the room: somebody joins, whose app cannot show it, who leaves again', async () => {
    const p = await sharePage({ present: [], view: { holder: null, mine: false, blocked: 'nobody_there' } });
    expect(p.text('why')).toBe(W.nobody_there);
    p.room.join('operator:a1', { app: true });
    expect(p.text('why')).toBe(W.viewer_cannot_show);
    p.room.join('operator:b2');
    expect(p.text('why')).toBe(W.viewer_cannot_show);
    p.room.leave('operator:a1');
    expect(p.text('why')).toBe('');
    expect(p.text('warn')).toBe(W.warn);
    // An app that says it later: the attributes of a participant come with the room's own message.
    p.room.remoteParticipants.get('operator:b2')!.attributes = {};
    p.room.emit('participantAttributesChanged', {}, p.room.remoteParticipants.get('operator:b2'));
    expect(p.text('why')).toBe(W.viewer_cannot_show);
  });

  it('the room knows better who is there than an answer that is a moment old', async () => {
    // (The token was asked for before the operator came.)
    const early = await sharePage({ view: { holder: null, mine: false, blocked: 'nobody_there' } });
    expect(early.ui.state().why).toBe('');
    // (Refused while an app without it was there, which has left since.)
    const p = await sharePage({ answer: (what) => (what === 'POST' ? screenShareRefusal('viewer_cannot_show') : undefined) });
    p.room.join('operator:b2');
    p.press('start');
    await settle();
    expect(p.ui.state().why).toBe(W.viewer_cannot_show);
    p.room.leave('operator:b2');
    expect(p.ui.state().why).toBe('');
    // A reason of the server's own stands until the server takes it back.
    const recorded = await sharePage({ view: RECORDED });
    recorded.room.join('operator:b2');
    expect(recorded.ui.state().why).toBe(W.call_recording);
  });

  it('an older answer never unsays a newer one', async () => {
    let late!: () => void;
    const p = await sharePage({ answer: (what) => (what === 'POST' ? screenShareRefusal('call_recording')
      : new Promise((r) => { late = () => r({ status: 200, body: { screen_share: { holder: null, mine: false, blocked: null } } }); })) });
    p.room.join('operator:b2');
    await wait(500);
    p.press('start');
    await settle();
    expect(p.ui.state().why).toBe(W.call_recording);
    late();
    await settle();
    expect(p.ui.state().why).toBe(W.call_recording);
    expect(p.text('say')).toBe(W.call_recording);
  });

  it('it follows the server: a recording that is over by its next answer', async () => {
    const p = await sharePage({ view: RECORDED });
    p.press('start');
    await settle();
    // The press asked, and there is none any more: the reason that no longer holds is not said any longer.
    expect(p.text('say')).toBe('');
    expect(p.ui.state()).toMatchObject({ can: true, why: '' });
    p.press('start');
    await settle();
    expect(p.ui.state().mine).toBe('live');
  });

  it('a recording that is still being saved when it stops: asked again until it is, with nobody doing anything', async () => {
    const p = await sharePage();
    p.server.recording = true;
    p.room.record(true);
    p.room.record(false);
    await wait(500);
    // The room has nothing to tell any more, and the server still says no.
    expect(p.text('why')).toBe(W.call_recording);
    await wait(SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.text('why')).toBe(W.call_recording);
    p.server.recording = false;
    await wait(SCREEN_SHARE_LIMITS.checkEveryMs);
    expect([p.text('why'), p.button('start')!.hasAttribute('aria-disabled')]).toEqual(['', false]);
    // And then no more.
    const asked = p.asked.length;
    await wait(5 * SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.asked).toHaveLength(asked);
  });

  it('so is a no that came with the token; not while the other side\'s screen is there, whose end the room tells', async () => {
    const p = await sharePage({ view: { holder: null, mine: false, blocked: 'call_recording' } });
    expect(p.text('why')).toBe(W.call_recording);
    await wait(SCREEN_SHARE_LIMITS.checkEveryMs);
    expect([p.asked.map((a) => a.what), p.text('why')]).toEqual([['GET'], '']);
    const busy = await sharePage({ view: { holder: 'operator', mine: false, blocked: 'screen_share_busy' }, before: (room) => { room.show('operator:a1'); } });
    await wait(5 * SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(busy.asked).toEqual([]);
  });

  it('a phone, or a browser without getDisplayMedia: no button, no sentence, nothing in the way', async () => {
    const p = await sharePage({ picks: undefined });
    expect(p.ui.state()).toMatchObject({ mine: 'off', can: false });
    expect(p.button('start')).toBeNull();
    expect(p.node.hidden).toBe(true);
    expect(p.bar.hidden).toBe(true);
    p.ui.start();
    await settle();
    expect(p.asked).toEqual([]);
  });
});

describe('its words', () => {
  it('only as text, whatever they are', async () => {
    const p = await sharePage({ words: { ...W, warn: '<img src=x onerror=alert(1)>', share: '<b>Share</b>' } });
    expect(p.text('warn')).toBe('<img src=x onerror=alert(1)>');
    expect(p.doc.querySelectorAll('.gs-share img, .gs-share b')).toHaveLength(0);
  });

  it('in the call widget they come with the first answer; without them there is nothing to press, and they are asked for again', async () => {
    let up = false;
    const p = await sharePage({ words: null, locale: 'fa', dir: 'rtl', answer: (what) => (what !== 'GET' ? undefined
      : up ? { status: 200, body: { screen_share: { holder: null, mine: false, blocked: null }, words: words('fa'), language: 'fa' } } : { status: 0 }) });
    expect(p.ui.state().can).toBe(false);
    expect(p.node.hidden).toBe(true);
    up = true;
    await wait(SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.button('start')!.textContent).toBe(words('fa').share);
    expect([p.node.lang, p.node.dir, p.bar.lang, p.bar.dir]).toEqual(['fa', 'rtl', 'fa', 'rtl']);
    // Once they are in, nothing is asked while nothing is shown.
    const before = p.asked.length;
    await wait(5 * SCREEN_SHARE_LIMITS.checkEveryMs);
    expect(p.asked).toHaveLength(before);
  });

  it('a language the server answers in another one says which, so that a screen reader reads it right', async () => {
    const p = await sharePage({ words: null, locale: 'xx' });
    expect(p.node.lang).toBe('en');
  });

  it('the visitor picks another language: the chat hands them over, the call widget asks for them, and an answer in the old one is late', async () => {
    const chat = await sharePage();
    chat.ui.set({ words: words('tr'), locale: 'tr', dir: 'ltr' });
    expect(chat.button('start')!.textContent).toBe(words('tr').share);
    expect(chat.node.lang).toBe('tr');
    expect(chat.asked).toEqual([]);

    const waiting: Array<(locale: 'en' | 'fa') => void> = [];
    const call = await sharePage({ words: null, answer: (what) => (what === 'GET' ? new Promise((r) => {
      waiting.push((locale) => r({ status: 200, body: { screen_share: { holder: null, mine: false, blocked: null }, words: words(locale), language: locale } }));
    }) : undefined) });
    call.ui.set({ locale: 'fa', dir: 'rtl' });
    expect(waiting).toHaveLength(2);
    waiting[1]('fa');
    await settle();
    waiting[0]('en');
    await settle();
    expect(call.button('start')!.textContent).toBe(words('fa').share);
    expect(call.node.lang).toBe('fa');
  });

  it('the question the visitor answers is the topic\'s own', () => {
    expect(SHARE_TOPIC).toBe('screen_share');
    expect(readShareMessage('{"v":1,"t":"ask"}')).toBe('ask');
  });
});
