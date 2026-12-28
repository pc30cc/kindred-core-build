// @vitest-environment node
/**
 * A call is recorded or shows a screen, never both (docs/visitor-widget/P7.md
 * §6.4): the claim of a recording's start, both recording routes and the start
 * that follows an answer by itself. Real routes, services and provider over
 * ./screenShareHarness.ts; on PostgreSQL the two run against each other in
 * src/test/integration/screenShareRace.pg.test.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));
vi.mock('../../../server/services/auth/sessions.js', async (real) => (await import('./screenShareHarness')).sessionsModule(await real()));
vi.mock('../../../server/services/callCenter/realtime.js', async (real) => (await import('./screenShareHarness')).silent(await real()));
vi.mock('../../../server/services/push/callRing.js', async (real) => (await import('./screenShareHarness')).silent(await real()));

import {
  ANN, WS, aged, as, asks, bothIn, chatCall, client, closeServers, config, db, deskCall, enter, entryOf, freshWorld, leave, livekit, mayShow, openServers, personOf,
  people, publishScreen, recordsCalls, roomOf, rowOf, share, shareOf, shown, toldOf, visitorOf, world,
} from './screenShareHarness';

const { calls, desk } = await openServers();
const { RecordingStartRefused, claimRecordingStart } = await import('../../../server/services/calls/recordingStart.js');
const { applyEvent } = await import('../../../server/routes/livekitWebhook.js');
const { claimShare, endStaleShare, viewShare, readShareCall } = await share();
afterAll(closeServers);

const VISITOR = { side: 'visitor' } as const;
const start = (call: string, asked = true) => claimRecordingStart(client as never, call, asked ? (row) => endStaleShare(config, row) : undefined);
const refused = async (doing: Promise<unknown>) => {
  const err = await doing.then(() => null, (e: unknown) => e);
  expect(err).toBeInstanceOf(RecordingStartRefused);
  return (err as InstanceType<typeof RecordingStartRefused>).state;
};
const eventsOf = (call: string) => db.call_events.filter((e) => e.call_session_id === call).map((e) => e.event_type);
const settle = () => new Promise((done) => setTimeout(done, 30));

/** Both routes of "Record", each on its kind of call. */
const ROUTES: Array<[string, () => string, (call: string) => Promise<{ status: number; body: Record<string, unknown> }>]> = [
  ['a chat\'s call', () => chatCall(), (call) => calls.post(`/api/calls/${call}/recording/start`, {}, as(ANN))],
  ['a call of the call center', () => deskCall(), (call) => desk.post(`/api/call-center/calls/${call}/recording/start`, { workspaceId: WS }, as(ANN))],
];

beforeEach(async () => {
  for (const level of ['warn', 'error', 'log'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  await freshWorld();
  await recordsCalls();
});

describe('the claim of a start', () => {
  it('waits for nobody while nobody shows, and then no screen is shown', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await start(call);
    expect(rowOf(call)).toMatchObject({ recording_state: 'pending', screen_share: null });
    expect(livekit.asked).toEqual([]);
    expect(await claimShare(config, call, VISITOR, visitor)).toBe('call_recording');
  });

  it('is refused while somebody shows, and leaves the call as it is', async () => {
    const call = chatCall();
    const claimed = await shown(call, (await bothIn(call)).visitor);
    const before = structuredClone(rowOf(call));
    expect(await refused(start(call))).toBe('screen_share_active');
    // And with nobody to ask whether they still do.
    expect(await refused(start(call, false))).toBe('screen_share_active');
    expect(rowOf(call)).toEqual(before);
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
  });

  it('ends a share that is over although nobody said so, once, and starts', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    leave(call, visitor);
    await start(call);
    expect(rowOf(call)).toMatchObject({ recording_state: 'pending', screen_share: null });
    expect(toldOf(call).at(-1)).toEqual(['screen_share_stopped', 'internal', { side: 'visitor', reason: 'stale' }]);
  });

  it('is refused when it cannot be told whether they still show, or the right not be taken back', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    leave(call, visitor);
    livekit.fails.ListParticipants = 'unavailable';
    expect(await refused(start(call))).toBe('screen_share_active');
    // Back on another connection, which may still have the right.
    enter(call, visitorOf(call));
    livekit.fails = { UpdateParticipant: 'unavailable' };
    expect(await refused(start(call))).toBe('screen_share_active');
    expect(rowOf(call).recording_state).toBe('disabled');
  });

  it.each([['right before the start is written', 'beforeCallWrite'], ['right after the call was read', 'afterCallRead']] as const)('a screen shown %s wins', async (_name, moment) => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    const theirs = { v: 1, id: '11111111-0000-4000-8000-000000000001', side: 'visitor', identity: personOf(call, visitor).identity, sid: visitor, state: 'granted', at: new Date().toISOString() };
    world[moment] = () => {
      // Written by another process at this very moment, which moves `updated_at` as every write does.
      Object.assign(rowOf(call), { screen_share: theirs, updated_at: new Date().toISOString() });
    };
    expect(await refused(start(call))).toBe('screen_share_active');
    expect(rowOf(call)).toMatchObject({ recording_state: 'disabled', screen_share: theirs });
  });

  it('a screen that comes and does not move the row\'s time wins too: the write asks for none', async () => {
    const call = chatCall();
    const theirs = { v: 9 };
    world.beforeCallWrite = () => { rowOf(call).screen_share = theirs; };
    expect(await refused(start(call, false))).toBe('screen_share_active');
    expect(rowOf(call)).toMatchObject({ recording_state: 'disabled', screen_share: theirs });
  });

  it('asks once whether a screen is over: one that is there again refuses the start', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    const asked = vi.fn(async () => true);
    expect(await refused(claimRecordingStart(client as never, call, asked))).toBe('screen_share_active');
    expect(asked).toHaveBeenCalledTimes(1);
    expect(rowOf(call).recording_state).toBe('disabled');
  });

  it('keeps what somebody else writes on the call meanwhile: the console\'s notes', async () => {
    const call = chatCall();
    world.beforeCallWrite = () => { Object.assign(rowOf(call), { metadata: { operator_notes: ['n'] }, updated_at: new Date().toISOString() }); };
    await start(call);
    expect(rowOf(call)).toMatchObject({ recording_state: 'pending', metadata: { operator_notes: ['n'], recording: { recording_id: null } } });
  });

  it('before migration 466 it is what it was, and names no column that is not there', async () => {
    world.before466 = true;
    const call = chatCall();
    await start(call);
    expect(rowOf(call).recording_state).toBe('pending');
    expect(await refused(start(call))).toBe('pending');
  });
});

describe.each(ROUTES)('Record, in %s', (_name, make, record) => {
  it('is refused with a word of its own while a screen is shown, before LiveKit is asked to record', async () => {
    const call = make();
    await shown(call, (await bothIn(call)).visitor);
    expect(await record(call)).toMatchObject({ status: 409, body: { error: 'screen_share_active' } });
    expect(rowOf(call).recording_state).toBe('disabled');
    expect(livekit.of('StartRoomCompositeEgress')).toEqual([]);
    // Nor does the call's history say that one began, or failed.
    expect(eventsOf(call).filter((event) => String(event).startsWith('recording'))).toEqual([]);
  });

  it('the operator\'s own screen keeps it off as well', async () => {
    const call = make();
    await shown(call, (await bothIn(call)).operator, { who: asks(ANN) });
    expect((await record(call)).body).toEqual({ error: 'screen_share_active' });
  });

  it('records once the screen is gone, and then none is shown', async () => {
    const call = make();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    leave(call, visitor);
    expect((await record(call)).status).toBe(200);
    expect(rowOf(call)).toMatchObject({ recording_state: 'recording', screen_share: null });
    expect(livekit.of('StartRoomCompositeEgress')).toHaveLength(1);
    const { visitor: again } = await bothIn(call);
    expect(await claimShare(config, call, VISITOR, again)).toBe('call_recording');
    expect(await viewShare(config, (await readShareCall(config, call))!, VISITOR)).toEqual({ holder: null, mine: false, blocked: 'call_recording' });
  });

  it('a screen that began while it was asked for wins: nothing is recorded, and the call is not marked as failed', async () => {
    const call = make();
    const { visitor } = await bothIn(call);
    // The first write of the call is the claim of the start: by then the visitor shows.
    world.beforeCallWrite = () => {
      Object.assign(rowOf(call), {
        screen_share: { v: 1, id: '11111111-0000-4000-8000-000000000001', side: 'visitor', identity: personOf(call, visitor).identity, sid: visitor, state: 'granted', at: new Date().toISOString() },
        updated_at: new Date().toISOString(),
      });
    };
    expect(await record(call)).toMatchObject({ status: 409, body: { error: 'screen_share_active' } });
    expect(rowOf(call).recording_state).toBe('disabled');
    expect(shareOf(call)).toMatchObject({ sid: visitor });
    expect(livekit.of('StartRoomCompositeEgress')).toEqual([]);
    expect(eventsOf(call)).not.toContain('recording_failed');
  });

  it('a screen that began while it was asked for, of somebody who left since, does not hold it up', async () => {
    const call = make();
    const { visitor } = await bothIn(call);
    const theirs = { v: 1, id: '11111111-0000-4000-8000-000000000001', side: 'visitor', identity: personOf(call, visitor).identity, sid: visitor, state: 'granted', at: new Date().toISOString() };
    world.beforeCallWrite = () => {
      Object.assign(rowOf(call), { screen_share: theirs, updated_at: new Date().toISOString() });
      leave(call, visitor);
    };
    expect((await record(call)).status).toBe(200);
    expect(rowOf(call)).toMatchObject({ recording_state: 'recording', screen_share: null });
    expect(livekit.of('StartRoomCompositeEgress')).toHaveLength(1);
  });
});

describe.each(ROUTES)('the answer to the start is lost while the recorder runs, in %s', (_name, make, record) => {
  /** LiveKit starts it and says so by its webhook; its answer never comes. */
  const lost = (call: string, heard = true) => {
    livekit.during.StartRoomCompositeEgress = async () => {
      enter(call, 'EG_9', { kind: 'EGRESS', attributes: {}, hidden: true });
      if (heard) await applyEvent(config, { event: 'egress_started', id: `EV_${call}`, egressInfo: { egressId: 'EG_9', roomName: roomOf(call) } });
    };
    livekit.failsOnce.StartRoomCompositeEgress = 'unavailable';
  };

  it('the call goes on saying that it is recorded, and no screen is shown', async () => {
    const call = make();
    const { visitor } = await bothIn(call);
    lost(call);
    expect((await record(call)).status).toBeGreaterThanOrEqual(400);
    expect(rowOf(call).recording_state).toBe('recording');
    expect(await claimShare(config, call, VISITOR, visitor)).toBe('call_recording');
  });

  it('with the webhook late too the row says "failed", and the recorder in the room is enough', async () => {
    const call = make();
    const { visitor } = await bothIn(call);
    lost(call, false);
    await record(call);
    expect(rowOf(call).recording_state).toBe('failed');
    expect(await claimShare(config, call, VISITOR, visitor)).toBe('call_recording');
    expect([shareOf(call), mayShow(call)]).toEqual([null, []]);
    livekit.rooms[roomOf(call)] = people(call).filter((p) => p.kind !== 'EGRESS');
    expect(await claimShare(config, call, VISITOR, visitor)).toMatchObject({ mine: true });
  });

  it('a start that LiveKit refused is a failed one, as before', async () => {
    const call = make();
    livekit.failsOnce.StartRoomCompositeEgress = 'invalid_argument';
    expect((await record(call)).status).toBeGreaterThanOrEqual(400);
    expect(rowOf(call).recording_state).toBe('failed');
  });
});

it('a call center\'s recording whose start never heard its id can still be stopped, by the one LiveKit told of', async () => {
  const call = deskCall();
  await bothIn(call);
  livekit.during.StartRoomCompositeEgress = () => applyEvent(config, { event: 'egress_started', id: 'EV_stop', egressInfo: { egressId: 'EG_9', roomName: roomOf(call) } });
  livekit.failsOnce.StartRoomCompositeEgress = 'unavailable';
  await ROUTES[1][2](call);
  expect(rowOf(call)).toMatchObject({ recording_state: 'recording', metadata: { recording: { state: 'recording', recording_id: null } } });
  const stop = () => desk.post(`/api/call-center/calls/${call}/recording/stop`, { workspaceId: WS }, as(ANN));
  expect((await stop()).status).toBe(200);
  expect(livekit.of('StopEgress').map((a) => a.body.egress_id)).toEqual(['EG_9']);
  expect(rowOf(call).recording_state).toBe('finalizing');
  expect(await stop()).toMatchObject({ status: 409 });
});

describe('a recording that starts by itself', () => {
  const answer = (call: string) => desk.post(`/api/call-center/calls/${call}/accept`, { workspaceId: WS, screen_share: { view: true, start: true } }, as(ANN));

  it('follows the answer, and the answer says that no screen may be shown', async () => {
    const call = deskCall({ state: 'pending', connected_at: null, assigned_agent_id: null }, { state: 'queued', accepted_at: null, assigned_agent_id: null, offered_to_user_id: null });
    const { body } = await answer(call);
    expect(body.screen_share).toEqual({ holder: null, mine: false, blocked: 'call_recording' });
    await vi.waitFor(() => expect(rowOf(call).recording_state).toBe('recording'));
  });

  it('is left out, without a word in the history, while a screen could not be ended', async () => {
    const call = deskCall();
    await shown(call, (await bothIn(call)).visitor);
    livekit.fails.UpdateParticipant = 'unavailable';
    expect((await answer(call)).status).toBe(200);
    await settle();
    expect(rowOf(call).recording_state).toBe('disabled');
    expect(shareOf(call)).not.toBeNull();
    expect(livekit.of('StartRoomCompositeEgress')).toEqual([]);
    expect(eventsOf(call).filter((event) => String(event).startsWith('recording'))).toEqual([]);
  });

  it('comes after a screen of the call before the hand-over was ended', async () => {
    const call = deskCall();
    await shown(call, (await bothIn(call)).visitor);
    await answer(call);
    await vi.waitFor(() => expect(rowOf(call).recording_state).toBe('recording'));
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
  });

  it('does not come again with the next answer once it failed: that is the operator\'s to do', async () => {
    const call = deskCall({ recording_state: 'failed' });
    expect((await answer(call)).body.screen_share).toEqual({ holder: null, mine: false, blocked: null });
    await settle();
    expect(rowOf(call).recording_state).toBe('failed');
    expect(livekit.of('StartRoomCompositeEgress')).toEqual([]);
  });

  it('means calls of the call center that were never recorded; while a switch is off no plan is asked', async () => {
    const { recordsOnAnswer } = await import('../../../server/services/callCenter/autoRecording.js');
    const records = (extra: Partial<Parameters<typeof recordsOnAnswer>[1]> = {}) =>
      recordsOnAnswer(config, { workspace_id: WS, entry_source: 'call_widget', recording_state: 'disabled', metadata: {}, ...extra });
    const rpc = vi.spyOn(client, 'rpc');
    expect(await records()).toBe(true);
    expect(rpc).toHaveBeenCalled();
    rpc.mockClear();
    expect(await records({ entry_source: 'chat' })).toBe(false);
    for (const recording_state of ['pending', 'recording', 'finalizing', 'available', 'failed']) expect(await records({ recording_state }), recording_state).toBe(false);
    for (const off of [{ platform: false }, { workspace: false }, { consent: true }]) {
      await recordsCalls(off);
      expect(await records(), JSON.stringify(off)).toBe(false);
    }
    expect(rpc).not.toHaveBeenCalled();
    rpc.mockRestore();
  });

  it('does not come where the plan has no recording, and a screen may be shown at once', async () => {
    world.planRecords = false;
    await recordsCalls();
    const call = deskCall();
    const { visitor } = await bothIn(call);
    expect((await answer(call)).body.screen_share).toEqual({ holder: null, mine: false, blocked: null });
    await settle();
    expect(rowOf(call).recording_state).toBe('disabled');
    entryOf(call).accepted_at = new Date().toISOString();
    expect(await claimShare(config, call, VISITOR, visitor)).toMatchObject({ mine: true });
  });
});

it('a share whose picture never came does not keep a recording off for longer than its half minute', async () => {
  const call = chatCall();
  const { visitor } = await bothIn(call);
  await shown(call, visitor, { live: false });
  personOf(call, visitor).tracks = [];
  expect(await refused(start(call))).toBe('screen_share_active');
  aged(call, 31_000);
  await start(call);
  expect(rowOf(call).recording_state).toBe('pending');
  // One that is there goes on, however old it is.
  const other = chatCall();
  const theirs = (await bothIn(other)).visitor;
  await shown(other, theirs);
  aged(other, 3_600_000);
  publishScreen(other, theirs);
  expect(await refused(start(other))).toBe('screen_share_active');
});
