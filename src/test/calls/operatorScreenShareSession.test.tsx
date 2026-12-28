/**
 * A screen shown in a call, on the operator's side (screenShareSession and its
 * hook; docs/visitor-widget/P7.md §7.3): the picker opens inside the click and
 * only when the screen may be shown, the picture goes into the room once the
 * server has given the right, and whatever ends the share stops the capture
 * first. Nothing starts it again but another click. The room and the server
 * are fakes; the room's events carry LiveKit's own names.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { RoomEvent, type Room } from 'livekit-client';
import { createScreenShareSession, SAID_MS, type ScreenShareApi, type ScreenShareSession } from '@/features/calls/screenShareSession';
import { useScreenShare } from '@/features/calls/useScreenShare';
import type { ScreenShareView } from '../../../shared/callScreenShare';
import { FakeShareRoom, SEES, ShownTrack, VISITOR } from './fakeShareRoom';

const FREE: ScreenShareView = { holder: null, mine: false, blocked: null };
const MINE: ScreenShareView = { holder: 'operator', mine: true, blocked: null };
const refusal = (status: number, code: string) => Object.assign(new Error(code), { status, code });
const lost = () => new TypeError('Failed to fetch');

let room: FakeShareRoom;
let session: ScreenShareSession | null = null;
/** What the server answers next; each may be replaced by a test. */
let read: ReturnType<typeof vi.fn<() => Promise<ScreenShareView>>>;
let claim: ReturnType<typeof vi.fn<(sid: string) => Promise<ScreenShareView>>>;
let stop: ReturnType<typeof vi.fn<(sid: string, reason: string) => Promise<ScreenShareView>>>;

const hadPicker = Object.getOwnPropertyDescriptor(navigator, 'mediaDevices');
const picker = (there: boolean) => Object.defineProperty(navigator, 'mediaDevices', {
  configurable: true, value: there ? { getDisplayMedia: async () => null } : {},
});
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const state = () => session!.state();
const captured = () => room.localParticipant.createScreenTracks.mock.calls.length;
const open = (over: { view?: ScreenShareView; recording?: boolean } = {}) => {
  const api: ScreenShareApi = { read, claim, stop: stop as ScreenShareApi['stop'] };
  session = createScreenShareSession({ room: room as unknown as Room, view: over.view ?? FREE, api, recording: over.recording });
  return session;
};
/** With the visitor in the room, and this side's window shown in it. */
async function live(track = new ShownTrack('TR_mine')) {
  room.picker = async () => [track];
  const visitor = room.join(VISITOR);
  open();
  session!.start();
  await wait(0);
  room.allow(true);
  await wait(0);
  expect(state()).toMatchObject({ mine: 'live', holder: 'operator' });
  return { track, visitor };
}

beforeEach(() => {
  vi.useFakeTimers({ now: new Date('2026-12-27T10:00:00Z') });
  picker(true);
  FakeShareRoom.made = [];
  room = new FakeShareRoom();
  read = vi.fn(async () => FREE);
  claim = vi.fn(async () => MINE);
  stop = vi.fn(async () => FREE);
});
afterEach(() => {
  session?.destroy();
  session = null;
  vi.useRealTimers();
  if (hadPicker) Object.defineProperty(navigator, 'mediaDevices', hadPicker);
  else Reflect.deleteProperty(navigator, 'mediaDevices');
});

describe('showing this side\'s screen', () => {
  it('the picker in the click, then the right, then the picture: sharp, silent, once', async () => {
    room.join(VISITOR);
    open();
    expect(state()).toMatchObject({ on: true, mine: 'off', canStart: true, why: null });
    session!.start();
    // Before anything is waited for: a browser opens it nowhere but in the click.
    expect(captured()).toBe(1);
    expect(room.localParticipant.createScreenTracks.mock.calls[0][0]).toEqual({
      audio: false, video: true, contentHint: 'detail', selfBrowserSurface: 'exclude', systemAudio: 'exclude', surfaceSwitching: 'include',
    });
    expect(claim).not.toHaveBeenCalled();
    await wait(0);
    expect(claim.mock.calls).toEqual([['PA_me']]);
    expect(state()).toMatchObject({ mine: 'starting', holder: 'operator', canStart: false });
    // The server said yes; the room has not heard of it yet.
    expect(room.localParticipant.publishTrack).not.toHaveBeenCalled();
    room.allow(true);
    await wait(0);
    expect(room.localParticipant.publishTrack.mock.calls[0][1]).toEqual({
      source: 'screen_share', simulcast: false, screenShareEncoding: { maxBitrate: 1_500_000, maxFramerate: 15 },
    });
    expect(state()).toMatchObject({ mine: 'live', holder: 'operator', why: null });
    session!.start();
    expect(captured()).toBe(1);
  });

  it.each([['window', true], ['browser', true], ['monitor', false]] as const)('%s: seen here as well %s', async (surface, seen) => {
    const { track } = await live(new ShownTrack('TR_mine', surface));
    expect(state().preview).toBe(seen ? track : null);
  });

  it('closed, or not allowed: said once, and the server is not asked for anything', async () => {
    room.join(VISITOR);
    open();
    room.picker = async () => { throw new DOMException('no', 'NotAllowedError'); };
    session!.start();
    await wait(0);
    expect(state()).toMatchObject({ mine: 'off', note: 'notStarted', canStart: true });
    room.picker = async () => { throw new DOMException('busy', 'NotReadableError'); };
    session!.start();
    await wait(0);
    expect(state().note).toBe('failed');
    expect(claim).not.toHaveBeenCalled();
    await wait(SAID_MS);
    expect(state().note).toBeNull();
  });

  it('stopped while the picker is open: what it opens is closed again', async () => {
    room.join(VISITOR);
    open();
    let choose: (tracks: ShownTrack[]) => void = () => {};
    room.picker = () => new Promise((resolve) => { choose = resolve; });
    session!.start();
    session!.stop();
    const track = new ShownTrack('TR_late');
    choose([track]);
    await wait(0);
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(claim).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ mine: 'off', note: 'notStarted' });
  });

  it.each([
    ['given all the same', () => Promise.resolve(MINE), 'stopped'],
    ['not answered', () => Promise.reject(lost()), 'stopped'],
  ])('stopped while the server is asked, and the right is %s: it is given back', async (_how, answer, reason) => {
    const track = new ShownTrack('TR_mine');
    room.picker = async () => [track];
    room.join(VISITOR);
    open();
    let settle: () => void = () => {};
    claim.mockImplementation(() => new Promise((resolve, reject) => { settle = () => answer().then(resolve, reject); }));
    session!.start();
    await wait(0);
    session!.stop();
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(stop).not.toHaveBeenCalled();
    settle();
    await wait(0);
    expect(stop.mock.calls).toEqual([['PA_me', reason]]);
    expect(room.localParticipant.publishTrack).not.toHaveBeenCalled();
  });

  it('the right does not come in time: the capture stops, and the server hears of it', async () => {
    const track = new ShownTrack('TR_mine');
    room.picker = async () => [track];
    room.join(VISITOR);
    open();
    session!.start();
    await wait(7_999);
    expect(state().mine).toBe('starting');
    await wait(1);
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(stop.mock.calls).toEqual([['PA_me', 'failed']]);
    expect(state()).toMatchObject({ mine: 'off', note: 'failed' });
    // Late is too late.
    room.allow(true);
    await wait(0);
    expect(room.localParticipant.publishTrack).not.toHaveBeenCalled();
  });

  it('the room does not take the picture: as said', async () => {
    room.join(VISITOR);
    open();
    room.localParticipant.publishTrack.mockRejectedValueOnce(new Error('timeout'));
    session!.start();
    await wait(0);
    room.allow(true);
    await wait(0);
    expect(stop.mock.calls).toEqual([['PA_me', 'failed']]);
    expect(state()).toMatchObject({ mine: 'off', note: 'failed' });
  });
});

describe('the server says no', () => {
  it.each(['call_not_active', 'call_recording', 'screen_share_busy', 'nobody_there', 'viewer_cannot_show', 'not_in_call'])('409 %s: the capture stops, and why is said', async (code) => {
    const track = new ShownTrack('TR_mine');
    room.picker = async () => [track];
    room.join(VISITOR);
    open();
    claim.mockRejectedValueOnce(refusal(409, code));
    session!.start();
    await wait(0);
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(state()).toMatchObject({ on: true, mine: 'off', refused: code, note: null });
    expect(stop).not.toHaveBeenCalled();
    // It asks how things stand now.
    await wait(500);
    expect(read).toHaveBeenCalledTimes(1);
    await wait(SAID_MS);
    expect(state().refused).toBeNull();
  });

  it('502: said too; an answer nobody knows, or none: it was not shared', async () => {
    room.join(VISITOR);
    open();
    for (const [error, said] of [
      [refusal(502, 'provider_error'), { refused: 'provider_error', note: null }],
      [refusal(500, 'internal_error'), { refused: null, note: 'failed' }],
      [lost(), { refused: null, note: 'failed' }],
    ] as const) {
      claim.mockRejectedValueOnce(error);
      session!.start();
      await wait(0);
      expect(state()).toMatchObject({ mine: 'off', ...said });
    }
    // Only the one without an answer may have been given all the same.
    expect(stop.mock.calls).toEqual([['PA_me', 'failed']]);
  });

  it.each([401, 403, 404])('%i: this call shares nothing any more', async (status) => {
    room.join(VISITOR);
    open();
    claim.mockRejectedValueOnce(refusal(status, 'screen_share_disabled'));
    session!.start();
    await wait(0);
    expect(state()).toMatchObject({ on: false, mine: 'off', canStart: false, note: 'notStarted' });
    session!.start();
    session!.ask();
    expect(captured()).toBe(1);
    await wait(60_000);
    expect(state()).toMatchObject({ on: false, note: null });
    expect(read).not.toHaveBeenCalled();
  });
});

describe('what ends it', () => {
  const ends: Array<[string, (now: { track: ShownTrack; visitor: ReturnType<FakeShareRoom['join']> }) => void, string, string | null]> = [
    ['the button', () => session!.stop(), 'stopped', 'ended'],
    ['the browser\'s own stop, or the window closed', ({ track }) => track.mediaStreamTrack.endedByBrowser(), 'source_ended', 'ended'],
    ['the line that dropped, although the picture still goes', () => room.emit('signalReconnecting'), 'interrupted', 'interrupted'],
    ['the line that is being mended', () => room.emit('reconnecting'), 'interrupted', 'interrupted'],
    ['nobody left to see it', ({ visitor }) => room.leave(visitor), 'interrupted', 'interrupted'],
    ['somebody who could not see it as a screen', () => { room.join('operator:app', {}); }, 'interrupted', null],
    ['the page that goes away', () => window.dispatchEvent(new Event('pagehide')), 'stopped', null],
    ['the call that is over here', () => session!.destroy(), 'stopped', null],
  ];
  it.each(ends)('%s', async (_what, happens, reason, note) => {
    const now = await live();
    const { track } = now;
    happens(now);
    // At once: the library would send again whatever is still there when the line returns.
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(room.localParticipant.unpublishTrack.mock.calls[0]).toEqual([track, true]);
    expect(state().note).toBe(note);
    await wait(0);
    expect(room.localParticipant.trackPublications.size).toBe(0);
    expect(stop.mock.calls).toEqual([['PA_me', reason]]);
    // Nothing takes it up again.
    room.emit('reconnected');
    room.allow(true);
    await wait(120_000);
    expect(captured()).toBe(1);
    expect(room.localParticipant.publishTrack).toHaveBeenCalledTimes(1);
    expect(stop).toHaveBeenCalledTimes(1);
  });

  it('the room is gone: nothing is offered any more', async () => {
    const { track } = await live();
    room.emit('disconnected');
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(state()).toMatchObject({ on: false, mine: 'off', note: 'interrupted' });
    await wait(0);
    expect(stop.mock.calls).toEqual([['PA_me', 'interrupted']]);
  });

  it('another page of the panel, or another window in front: it goes on', async () => {
    const { track } = await live();
    Object.defineProperty(document, 'visibilityState', { configurable: true, value: 'hidden' });
    document.dispatchEvent(new Event('visibilitychange'));
    window.dispatchEvent(new Event('blur'));
    Reflect.deleteProperty(document, 'visibilityState');
    expect(track.mediaStreamTrack.readyState).toBe('live');
    expect(state().mine).toBe('live');
  });

  it.each([
    ['a recording that started', { holder: null, mine: false, blocked: 'call_recording' } as ScreenShareView, null, 'call_recording'],
    ['a share the server gave up', FREE, 'ended', null],
  ])('the right is taken back: why comes from the server (%s)', async (_what, answer, note, why) => {
    const { track } = await live();
    read.mockResolvedValue(answer);
    room.allow(false);
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    await wait(0);
    expect(state()).toMatchObject({ mine: 'off', note, why });
    // It was the server's doing: it is not told.
    expect(stop).not.toHaveBeenCalled();
  });

  it('the server takes the picture off the room: the same, whichever is heard first', async () => {
    const { track } = await live();
    await room.localParticipant.unpublishTrack(track);
    room.allow(false);
    await wait(0);
    expect(state()).toMatchObject({ mine: 'off', note: 'ended' });
    expect(stop).not.toHaveBeenCalled();
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('the end of an earlier one, heard late, leaves the new one alone', async () => {
    const { track: before } = await live();
    // As the library does with one that was still being sent: it is stopped now, and taken off the room afterwards.
    room.localParticipant.unpublishTrack.mockImplementationOnce(async () => undefined);
    session!.stop();
    room.allow(false);
    const track = new ShownTrack('TR_again');
    room.picker = async () => [track];
    session!.start();
    await wait(0);
    room.allow(true);
    await wait(0);
    expect(state().mine).toBe('live');
    await room.localParticipant.unpublishTrack(before);
    await wait(0);
    expect([before.mediaStreamTrack.readyState, track.mediaStreamTrack.readyState, state().mine]).toEqual(['ended', 'live', 'live']);
    expect(read).not.toHaveBeenCalled();
  });

  it('the picture is gone and the server still has it as this side\'s: it is told', async () => {
    const { track } = await live();
    read.mockResolvedValue(MINE);
    await room.localParticipant.unpublishTrack(track);
    await wait(0);
    expect(stop.mock.calls).toEqual([['PA_me', 'source_ended']]);
  });
});

describe('while it is shown', () => {
  it('the server is asked every half minute: no answer changes nothing, "not yours" ends it', async () => {
    const { track } = await live();
    read.mockRejectedValueOnce(lost());
    await wait(30_000);
    expect(read).toHaveBeenCalledTimes(1);
    expect(state().mine).toBe('live');
    read.mockResolvedValueOnce(MINE);
    await wait(30_000);
    expect(read).toHaveBeenCalledTimes(2);
    expect(state().mine).toBe('live');
    read.mockResolvedValueOnce({ holder: null, mine: false, blocked: 'call_recording' });
    await wait(30_000);
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(state()).toMatchObject({ mine: 'off', why: 'call_recording', note: null });
  });

  it('switched off for the workspace meanwhile: it ends, and nothing is offered again', async () => {
    const { track } = await live();
    read.mockRejectedValueOnce(refusal(403, 'screen_share_disabled'));
    await wait(30_000);
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(state()).toMatchObject({ on: false, mine: 'off', note: 'ended' });
  });

  it('a stop that could not be sent is sent once, when the line is back', async () => {
    await live();
    stop.mockRejectedValueOnce(lost());
    room.emit('reconnecting');
    await wait(0);
    room.emit('reconnected');
    await wait(0);
    room.emit('reconnected');
    await wait(0);
    expect(stop.mock.calls).toEqual([['PA_me', 'interrupted'], ['PA_me', 'interrupted']]);
  });
});

describe('when it cannot be shown', () => {
  const blocked: Array<[string, string, () => void, { view?: ScreenShareView; recording?: boolean }]> = [
    ['call_not_active', 'the server says so', () => room.join(VISITOR), { view: { holder: null, mine: false, blocked: 'call_not_active' } }],
    ['call_recording', 'the server says so', () => room.join(VISITOR), { view: { holder: null, mine: false, blocked: 'call_recording' } }],
    ['call_recording', 'the console says so', () => room.join(VISITOR), { recording: true }],
    ['call_recording', 'the room says so', () => { room.join(VISITOR); room.isRecording = true; }, {}],
    ['screen_share_busy', 'the server says so', () => room.join(VISITOR), { view: { holder: 'visitor', mine: false, blocked: 'screen_share_busy' } }],
    ['screen_share_busy', 'a screen is in the room', () => { room.shows(room.join(VISITOR), 'screen_share'); }, {}],
    ['nobody_there', 'an empty room', () => {}, {}],
    ['viewer_cannot_show', 'the visitor\'s page is an old one', () => room.join(VISITOR, {}), {}],
    ['viewer_cannot_show', 'a colleague\'s app is an old one', () => { room.join(VISITOR); room.join('operator:app', {}); }, {}],
  ];
  it.each(blocked)('%s (%s): a click opens no picker, and asks the server how it is now', async (why, _how, given, how) => {
    if (how.view) read.mockResolvedValue(how.view);
    given();
    open(how);
    await wait(500);
    expect(state()).toMatchObject({ mine: 'off', canStart: false, why });
    read.mockClear();
    session!.start();
    await wait(0);
    expect(read).toHaveBeenCalledTimes(1);
    expect(captured()).toBe(0);
    expect(state()).toMatchObject({ mine: 'off', canStart: false, why });
  });

  it('a browser without a picker: nothing to press, and the other side\'s is still seen', () => {
    picker(false);
    const track = room.shows(room.join(VISITOR), 'screen_share');
    open();
    session!.start();
    expect(captured()).toBe(0);
    expect(read).not.toHaveBeenCalled();
    expect(state()).toMatchObject({ on: true, canStart: false, why: 'browser', theirs: track, theirsOf: 'visitor' });
  });

  it('what stood in the way is over: it may be shown again, without a click', async () => {
    const visitor = room.join(VISITOR, {});
    open({ view: { holder: null, mine: false, blocked: 'call_recording' } });
    expect(state().why).toBe('call_recording');
    // Asked soon after the token's own answer, and once more every half minute while it stands.
    await wait(500);
    expect(state().why).toBe('viewer_cannot_show');
    visitor.attributes = SEES;
    room.emit('participantAttributesChanged', {}, visitor);
    expect(state()).toMatchObject({ canStart: true, why: null });
    session!.setRecording(true);
    expect(state().why).toBe('call_recording');
    session!.setRecording(false);
    expect(state().canStart).toBe(true);
  });

  it('what an earlier connection of this side left behind blocks nothing', async () => {
    room.join(VISITOR);
    open({ view: { holder: 'operator', mine: true, blocked: null } });
    expect(state()).toMatchObject({ mine: 'off', holder: null, canStart: true });
    session!.start();
    await wait(0);
    expect(claim).toHaveBeenCalledTimes(1);
  });
});

describe('the other side\'s screen', () => {
  it('is theirs as long as it is in the room; a camera is not it', async () => {
    const visitor = room.join(VISITOR);
    open();
    room.shows(visitor, 'camera');
    expect(state().theirs).toBeNull();
    const track = room.shows(visitor, 'screen_share');
    expect(state()).toMatchObject({ theirs: track, theirsOf: 'visitor', holder: 'visitor', canStart: false, why: 'screen_share_busy' });
    room.hides(visitor, track);
    expect(state()).toMatchObject({ theirs: null, theirsOf: null, holder: null, canStart: true });
    await wait(500);
    expect(read).toHaveBeenCalledTimes(1);
  });

  it('may be a colleague\'s, which is not this operator\'s to end', async () => {
    room.join(VISITOR);
    const track = room.shows(room.join('admin:1111111111111111'), 'screen_share');
    open();
    expect(state()).toMatchObject({ theirs: track, theirsOf: 'operator', holder: 'operator' });
    session!.end();
    await wait(0);
    expect(stop).not.toHaveBeenCalled();
  });

  it('the visitor\'s can be ended from here, once', async () => {
    const visitor = room.join(VISITOR);
    const track = room.shows(visitor, 'screen_share');
    open();
    session!.end();
    session!.end();
    expect(state().ending).toBe(true);
    await wait(0);
    expect(stop.mock.calls).toEqual([['PA_me', 'stopped']]);
    room.hides(visitor, track);
    expect(state()).toMatchObject({ theirs: null, ending: false });
  });

  it('it could not be ended: said, and the button is back', async () => {
    room.shows(room.join(VISITOR), 'screen_share');
    open();
    stop.mockRejectedValueOnce(refusal(502, 'provider_error'));
    session!.end();
    await wait(0);
    expect(state()).toMatchObject({ ending: false, refused: 'provider_error' });
    expect(state().theirs).not.toBeNull();
  });
});

describe('asking for the visitor\'s screen', () => {
  const sent = () => room.localParticipant.publishData.mock.calls;

  it('is a question on the room\'s own line: it names nobody and starts nothing', async () => {
    room.join(VISITOR);
    open();
    session!.ask();
    expect(sent()).toHaveLength(1);
    expect(new TextDecoder().decode(sent()[0][0])).toBe('{"v":1,"t":"ask"}');
    expect(sent()[0][1]).toEqual({ reliable: true, topic: 'screen_share' });
    expect(state()).toMatchObject({ asking: 'waiting', whyNotAsk: 'asked_already' });
    session!.ask();
    expect(sent()).toHaveLength(1);
    // Again after a while.
    await wait(10_000);
    expect(state()).toMatchObject({ asking: 'waiting', whyNotAsk: null });
    session!.ask();
    expect(sent()).toHaveLength(2);
    expect(captured()).toBe(0);
    expect(claim).not.toHaveBeenCalled();
  });

  it('nobody answers it: said, and forgotten', async () => {
    room.join(VISITOR);
    open();
    session!.ask();
    await wait(59_999);
    expect(state().asking).toBe('waiting');
    await wait(1);
    expect(state().asking).toBe('unanswered');
    await wait(SAID_MS);
    expect(state().asking).toBe('no');
  });

  it('"not now" is the visitor\'s to say, on this line and in these words', async () => {
    const visitor = room.join(VISITOR);
    const colleague = room.join('operator:1111111111111111');
    open();
    session!.ask();
    room.says(colleague, '{"v":1,"t":"no"}');
    room.says(visitor, '{"v":1,"t":"no"}', 'chat');
    room.says(visitor, 'no');
    room.says(visitor, '{"v":2,"t":"no"}');
    room.says(visitor, `{"v":1,"t":"no","x":"${'x'.repeat(300)}"}`);
    expect(state().asking).toBe('waiting');
    room.says(visitor, '{"v":1,"t":"no"}');
    expect(state().asking).toBe('declined');
    await wait(SAID_MS);
    expect(state().asking).toBe('no');
    // Nobody was asked: nothing to answer.
    room.says(visitor, '{"v":1,"t":"no"}');
    expect(state().asking).toBe('no');
  });

  it('they show it: that is the answer', () => {
    const visitor = room.join(VISITOR);
    open();
    session!.ask();
    room.shows(visitor, 'screen_share');
    expect(state()).toMatchObject({ asking: 'no', theirsOf: 'visitor' });
  });

  it('they leave: nobody is waited for', () => {
    const visitor = room.join(VISITOR);
    open();
    session!.ask();
    room.leave(visitor);
    expect(state()).toMatchObject({ asking: 'no', whyNotAsk: 'nobody_there' });
  });

  it('it could not be sent: said, and they may ask again at once', async () => {
    room.join(VISITOR);
    open();
    room.localParticipant.publishData.mockRejectedValueOnce(new Error('no line'));
    session!.ask();
    await wait(0);
    expect(state()).toMatchObject({ asking: 'no', refused: 'provider_error', whyNotAsk: null });
  });

  it.each([
    ['a phone', () => room.join(VISITOR, SEES), 'visitor_browser'],
    ['an old page', () => room.join(VISITOR, {}), 'viewer_cannot_show'],
    ['only a colleague there', () => room.join('operator:1111111111111111'), 'nobody_there'],
    ['a recorded call', () => { room.join(VISITOR); room.isRecording = true; }, 'call_recording'],
  ] as const)('%s cannot be asked, and why is said', (_who, given, why) => {
    given();
    open();
    session!.ask();
    expect(state()).toMatchObject({ asking: 'no', whyNotAsk: why });
    expect(sent()).toHaveLength(0);
  });
});

describe('the room', () => {
  it('is listened to by LiveKit\'s own names, and left alone afterwards', () => {
    open();
    const names = [...room.handlers.keys()];
    expect(names.length).toBeGreaterThan(10);
    expect(names.filter((name) => !(Object.values(RoomEvent) as string[]).includes(name))).toEqual([]);
    session!.destroy();
    expect([...room.handlers.values()].flat()).toEqual([]);
  });

  it('of a call that shares nothing is not touched, whatever it can do', async () => {
    const on = vi.spyOn(room, 'on');
    const api: ScreenShareApi = { read, claim, stop: stop as ScreenShareApi['stop'] };
    const { result } = renderHook(() => useScreenShare({ room: room as unknown as Room, view: null, api }));
    act(() => { result.current.start(); result.current.ask(); result.current.stop(); result.current.end(); });
    await wait(60_000);
    expect(result.current).toMatchObject({ on: false, mine: 'off', canStart: false, why: null, holder: null });
    expect(on).not.toHaveBeenCalled();
    expect([captured(), read.mock.calls.length, claim.mock.calls.length, stop.mock.calls.length]).toEqual([0, 0, 0, 0]);
  });

  it('of the next call starts afresh, and the one before is given up', async () => {
    const api: ScreenShareApi = { read, claim, stop: stop as ScreenShareApi['stop'] };
    const track = new ShownTrack('TR_mine');
    room.picker = async () => [track];
    room.join(VISITOR);
    const next = new FakeShareRoom();
    const { result, rerender, unmount } = renderHook(
      ({ at }: { at: FakeShareRoom | null }) => useScreenShare({ room: at as unknown as Room | null, view: FREE, api }),
      { initialProps: { at: room as FakeShareRoom | null } },
    );
    await act(async () => { result.current.start(); await wait(0); room.allow(true); await wait(0); });
    expect(result.current.mine).toBe('live');
    await act(async () => { rerender({ at: null }); await wait(0); });
    expect(track.mediaStreamTrack.readyState).toBe('ended');
    expect(stop.mock.calls).toEqual([['PA_me', 'stopped']]);
    expect(result.current).toMatchObject({ on: false, mine: 'off' });
    act(() => { rerender({ at: next }); });
    expect(result.current).toMatchObject({ on: true, mine: 'off', why: 'nobody_there' });
    unmount();
    expect([...next.handlers.values()].flat()).toEqual([]);
  });
});
