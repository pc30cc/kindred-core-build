// @vitest-environment node
/**
 * What the server says to LiveKit about a shown screen, to the letter
 * (docs/visitor-widget/P7.md §4.3): the right is given and taken with the
 * participant's whole permission, a screen that outlives its right is muted
 * or its participant removed, and who is in a room is people only.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));

import { STARTS, chatCall, config, enter, freshWorld, leave, livekit, personOf, people, publishScreen, roomOf, visitorOf } from './screenShareHarness';

const { livekitProvider } = await import('../../../server/services/calls/providers/livekitProvider.js');
const { isScreenSource } = await import('../../../server/services/calls/livekitTwirp.js');

let call: string;
let sid: string;
const grant = (allowed: boolean, identity = visitorOf(call)) => livekitProvider.setScreenShareGrant!(config, roomOf(call), identity, allowed);
/** Every question asked, as [method, body]. */
const said = () => livekit.asked.map((a) => [a.method, a.body]);
const permission = (...more: string[]) => ({ can_subscribe: true, can_publish: true, can_publish_data: true, can_publish_sources: ['CAMERA', 'MICROPHONE', ...more] });

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  await freshWorld();
  call = chatCall();
  sid = enter(call, visitorOf(call));
});

describe('the right to show a screen', () => {
  it('is given with everything the token gave beside it, for this participant of this room', async () => {
    expect(await grant(true)).toBe(true);
    expect(said()).toEqual([['UpdateParticipant', { room: roomOf(call), identity: visitorOf(call), permission: permission('SCREEN_SHARE') }]]);
    expect(livekit.asked[0]).toMatchObject({ service: 'livekit.RoomService', room: roomOf(call), timeoutMs: 5_000 });
  });

  it('is taken back the same way, and the room is asked whether the screen went with it', async () => {
    await grant(true);
    publishScreen(call, sid);
    livekit.asked.length = 0;
    expect(await grant(false)).toBe(true);
    expect(said()).toEqual([
      ['UpdateParticipant', { room: roomOf(call), identity: visitorOf(call), permission: permission() }],
      ['GetParticipant', { room: roomOf(call), identity: visitorOf(call) }],
    ]);
    expect(personOf(call, sid)).toMatchObject({ sources: ['CAMERA', 'MICROPHONE'], tracks: [] });
  });

  it('a screen that stays in the room without it is muted; the camera is let be', async () => {
    livekit.leavesScreens = true;
    await grant(true);
    personOf(call, sid).tracks = [
      { sid: 'TR_cam', source: 'CAMERA', muted: false }, { sid: 'TR_one', source: 'SCREEN_SHARE', muted: false }, { sid: 'TR_two', source: 3, muted: false },
    ];
    livekit.asked.length = 0;
    expect(await grant(false)).toBe(true);
    expect(said().slice(2)).toEqual(['TR_one', 'TR_two'].map((track_sid) => ['MutePublishedTrack', { room: roomOf(call), identity: visitorOf(call), track_sid, muted: true }]));
    expect(personOf(call, sid).tracks.map((t) => [t.sid, t.muted])).toEqual([['TR_cam', false], ['TR_one', true], ['TR_two', true]]);
  });

  it('whoever cannot be silenced has to leave the room', async () => {
    livekit.leavesScreens = true;
    livekit.fails.MutePublishedTrack = 'internal';
    await grant(true);
    publishScreen(call, sid);
    livekit.asked.length = 0;
    expect(await grant(false)).toBe(true);
    expect(said().at(-1)).toEqual(['RemoveParticipant', { room: roomOf(call), identity: visitorOf(call) }]);
    expect(people(call)).toEqual([]);
  });

  it('a screen that went by itself meanwhile removes nobody', async () => {
    livekit.leavesScreens = true;
    await grant(true);
    publishScreen(call, sid);
    livekit.after.GetParticipant = () => { personOf(call, sid).tracks = []; };
    expect(await grant(false)).toBe(true);
    expect(livekit.methods()).not.toContain('RemoveParticipant');
  });

  it('somebody who is not in the room has none, given or taken, and that is no failure', async () => {
    expect(await grant(true, 'visitor:visitor:nobody')).toBe(false);
    expect(await grant(false, 'visitor:visitor:nobody')).toBe(false);
    livekit.after.UpdateParticipant = () => { livekit.rooms[roomOf(call)] = []; };
    expect(await grant(false)).toBe(false);
    // Whether they are there cannot be told: then it is a failure.
    livekit.fails.ListParticipants = 'unavailable';
    await expect(grant(false)).rejects.toThrow();
  });

  it.each([['UpdateParticipant', true], ['UpdateParticipant', false], ['GetParticipant', false]] as const)(
    'a LiveKit that does not answer %s is a failure (given: %s)', async (method, allowed) => {
      livekit.fails[method] = 'unavailable';
      await expect(grant(allowed)).rejects.toThrow();
    });

  it('one that can neither mute nor remove is a failure too: the screen may still be seen', async () => {
    livekit.leavesScreens = true;
    Object.assign(livekit.fails, { MutePublishedTrack: 'internal', RemoveParticipant: 'unavailable' });
    await grant(true);
    publishScreen(call, sid);
    await expect(grant(false)).rejects.toThrow();
  });
});

describe('who is in a room', () => {
  it('people, with what their page can do and whether they show a screen', async () => {
    const other = enter(call, 'operator:0123456789abcdef', { attributes: {}, kind: 0 });
    publishScreen(call, sid);
    expect(await livekitProvider.listRoomParticipants!(config, roomOf(call))).toEqual({ recorded: false, people: [
      { identity: visitorOf(call), sid, attributes: STARTS, showsScreen: true },
      { identity: 'operator:0123456789abcdef', sid: other, attributes: {}, showsScreen: false },
    ] });
    expect(said()).toEqual([['ListParticipants', { room: roomOf(call) }]]);
  });

  it('nobody who is on the way out, records, answers by itself or is hidden; the list of identities counts those as it did', async () => {
    enter(call, 'gone:1', { state: 'DISCONNECTED' });
    enter(call, 'gone:2', { state: 3 });
    enter(call, 'EG_recorder', { kind: 'EGRESS' });
    enter(call, 'agent', { kind: 4 });
    enter(call, 'internal:hidden', { hidden: true });
    expect((await livekitProvider.listRoomParticipants!(config, roomOf(call))).people.map((p) => p.identity)).toEqual([visitorOf(call)]);
    expect(await livekitProvider.listRoomIdentities!(config, roomOf(call))).toEqual([visitorOf(call), 'EG_recorder', 'agent', 'internal:hidden']);
  });

  it.each([['by its name', { kind: 'EGRESS' }], ['by its number', { kind: 2 }], ['hidden, as it is', { kind: 'EGRESS', hidden: true }]])('a recorder is told beside them, %s', async (_name, one) => {
    const recorder = enter(call, 'EG_recorder', one);
    expect(await livekitProvider.listRoomParticipants!(config, roomOf(call))).toMatchObject({ recorded: true, people: [{ identity: visitorOf(call) }] });
    leave(call, recorder);
    expect(await livekitProvider.listRoomParticipants!(config, roomOf(call))).toMatchObject({ recorded: false });
  });

  it('a room that is gone is empty; one that cannot be asked is not', async () => {
    expect(await livekitProvider.listRoomParticipants!(config, 'room-of-nothing')).toEqual({ people: [], recorded: false });
    livekit.fails.ListParticipants = 'unavailable';
    await expect(livekitProvider.listRoomParticipants!(config, roomOf(call))).rejects.toThrow();
  });
});

describe('a token', () => {
  const claims = async (attributes?: Record<string, string>) => jwt.verify((await livekitProvider.createParticipantToken(config, {
    callSessionId: call, providerRoomId: roomOf(call), participantId: `visitor:${call}`, participantType: 'visitor',
    canPublish: true, canSubscribe: true, canPublishData: true, ...(attributes ? { attributes } : {}),
  })).token, 'secret-of-this-test') as Record<string, unknown>;

  it('says what the page can do in the room, or nothing at all of it', async () => {
    expect((await claims(STARTS)).attributes).toEqual(STARTS);
    expect(await claims()).not.toHaveProperty('attributes');
  });

  it('never lets anybody publish a screen, whatever their page can do', async () => {
    for (const attributes of [undefined, STARTS]) {
      expect((await claims(attributes)).video).toEqual({
        room: roomOf(call), roomJoin: true, canPublish: true, canSubscribe: true, canPublishData: true, canPublishSources: ['camera', 'microphone'],
      });
    }
  });
});

it('a screen is one by its name and by its number, in every answer of LiveKit\'s', () => {
  expect(['SCREEN_SHARE', 3].map(isScreenSource)).toEqual([true, true]);
  expect(['CAMERA', 'MICROPHONE', 'SCREEN_SHARE_AUDIO', 1, 2, 4, undefined, null].some(isScreenSource)).toBe(false);
});
