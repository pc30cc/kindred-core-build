// @vitest-environment node
/**
 * One screen at a time, never with a recording, and never a right without a
 * claim (server/services/calls/screenShare.ts; docs/visitor-widget/P7.md §6).
 * The real service and provider; the database and LiveKit are in memory
 * (./screenShareHarness.ts).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));

import {
  ANN, BOB, LEAD, STARTS, VIEWS, VISITOR_ASKS, aged, asks, bothIn, chatCall, config, db, deskCall, enter, entryOf, freshWorld, leave, livekit, mayShow,
  memberOf, people, personOf, recordsCalls, roomOf, rowOf, shareOf, shown, switches, toldOf, visitorOf, world,
} from './screenShareHarness';

const { claimShare, endStaleShare, readShareCall, releaseScreenShare, stopShare, viewShare } = await import('../../../server/services/calls/screenShare.js');
const { TEAM_CALL_ENTRY_SOURCE } = await import('../../../server/services/calls/teamCall.js');

const NOTHING = { holder: null, mine: false, blocked: null };
const MINE = { holder: 'visitor', mine: true, blocked: null };
const claim = (call: string, sid: string, who: Parameters<typeof claimShare>[2] = VISITOR_ASKS) => claimShare(config, call, who, sid);
const view = async (call: string, who: Parameters<typeof viewShare>[2] = VISITOR_ASKS) => viewShare(config, (await readShareCall(config, call))!, who);
const stop = async (call: string, sid: string, who: Parameters<typeof stopShare>[2] = VISITOR_ASKS, reason: Parameters<typeof stopShare>[4] = 'stopped') =>
  stopShare(config, (await readShareCall(config, call))!, who, sid, reason);
/** What went to the console, as one text. */
let logged: string[];

beforeEach(async () => {
  logged = [];
  vi.spyOn(console, 'warn').mockImplementation((...said) => { logged.push(said.join(' ')); });
  await freshWorld();
});

describe('starting', () => {
  it('claims the call for this connection, then lets it show; the history says which side, never who', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    let whenAsked: unknown;
    livekit.during.UpdateParticipant = () => { whenAsked = shareOf(call)?.sid; };
    expect(await claim(call, visitor)).toEqual(MINE);
    // The row said so before the media server was asked.
    expect(whenAsked).toBe(visitor);
    expect(shareOf(call)).toMatchObject({ v: 1, side: 'visitor', identity: visitorOf(call), sid: visitor, state: 'granted' });
    expect(mayShow(call)).toEqual([visitorOf(call)]);
    expect(toldOf(call)).toEqual([['screen_share_started', 'visitor', { side: 'visitor' }]]);
    expect(db.call_events.at(-1)).toMatchObject({ actor_id: null });
  });

  it('an operator does it the same way, in a call of the call center and under whatever they joined as', async () => {
    const call = deskCall();
    const { operator } = await bothIn(call);
    expect(await claim(call, operator, asks(ANN))).toEqual({ ...MINE, holder: 'operator' });
    expect(mayShow(call)).toEqual([await memberOf(call, ANN)]);
    expect(toldOf(call)).toEqual([['screen_share_started', 'operator', { side: 'operator' }]]);
    expect(db.call_events.at(-1)).toMatchObject({ actor_id: ANN });

    const joinedAsAdmin = chatCall();
    enter(joinedAsAdmin, visitorOf(joinedAsAdmin));
    expect(await claim(joinedAsAdmin, enter(joinedAsAdmin, await memberOf(joinedAsAdmin, BOB, 'admin')), asks(BOB))).toMatchObject({ mine: true });
    const fromBefore = chatCall();
    enter(fromBefore, visitorOf(fromBefore));
    expect(await claim(fromBefore, enter(fromBefore, `operator:${BOB}`), asks(BOB))).toMatchObject({ mine: true });
  });

  it('is refused with the switch that is off, and then nobody is asked anything', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    const refused = async (over: Parameters<typeof switches>[0]) => { await switches(over); return claim(call, visitor); };
    expect(await refused({ platform: false })).toBe('screen_share_disabled');
    expect(await refused({ workspace: false })).toBe('screen_share_disabled');
    expect(await refused({ plan: 'no' })).toBe('plan_forbidden');
    expect(await refused({ plan: 'unreadable' })).toBe('entitlements_unavailable');
    expect(livekit.asked).toEqual([]);
    expect(shareOf(call)).toBeNull();
  });

  it('is refused in a colleague call, and on a media server that cannot limit who shows', async () => {
    for (const extra of [{ entry_source: TEAM_CALL_ENTRY_SOURCE }, { provider: 'jitsi' }, { provider: 'agora_cloud' }]) {
      const call = chatCall(extra);
      const { visitor } = await bothIn(call);
      expect(await claim(call, visitor), JSON.stringify(extra)).toBe('screen_share_disabled');
    }
    expect(livekit.asked).toEqual([]);
  });

  it('is refused in a call that is over, or not there', async () => {
    for (const state of ['ended', 'failed', 'cancelled', 'missed']) {
      const call = chatCall({ state });
      const { visitor } = await bothIn(call);
      expect(await claim(call, visitor), state).toBe('call_not_active');
    }
    expect(await claim('00000000-0000-4000-8000-0000000000ff', 'PA_1')).toBe('call_not_active');
  });

  it('is refused to a connection that is not theirs in the room', async () => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    expect(await claim(call, 'PA_none')).toBe('not_in_call');
    // The other side's own connection, and another member's.
    expect(await claim(call, operator)).toBe('not_in_call');
    expect(await claim(call, visitor, asks(ANN))).toBe('not_in_call');
    expect(await claim(call, operator, asks(BOB))).toBe('not_in_call');
    // A call whose room is not made yet has nobody in it.
    rowOf(call).provider_room_id = null;
    expect(await claim(call, visitor)).toBe('not_in_call');
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
  });

  it('is refused with nobody there to see it, or somebody whose app would draw it as a camera', async () => {
    const call = chatCall();
    const visitor = enter(call, visitorOf(call));
    // A program that answers by itself is nobody's eyes.
    enter(call, 'agent', { kind: 'AGENT', attributes: {} });
    expect(await claim(call, visitor)).toBe('nobody_there');
    const app = enter(call, await memberOf(call, ANN), { attributes: {} });
    expect(await claim(call, visitor)).toBe('viewer_cannot_show');
    leave(call, app);
    // One that shows it but cannot start one is enough, and so must be everybody.
    enter(call, await memberOf(call, ANN), { attributes: VIEWS });
    const second = enter(call, await memberOf(call, BOB), { attributes: { share_view: '0' } });
    expect(await claim(call, visitor)).toBe('viewer_cannot_show');
    leave(call, second);
    expect(await claim(call, visitor)).toEqual(MINE);
  });

  it('is refused while LiveKit cannot say who is there', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    livekit.fails.ListParticipants = 'unavailable';
    expect(await claim(call, visitor)).toBe('provider_error');
    expect(shareOf(call)).toBeNull();
  });

  it('a right LiveKit did not give is taken back all the same, and leaves no claim and no word of a start', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    livekit.failsOnce.UpdateParticipant = 'internal';
    expect(await claim(call, visitor)).toBe('provider_error');
    expect(livekit.methods()).toEqual(['ListParticipants', 'UpdateParticipant', 'UpdateParticipant', 'GetParticipant']);
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(toldOf(call)).toEqual([]);
  });

  it('while it cannot be taken back either the call goes on saying that somebody may show; the next try begins it', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    livekit.fails.UpdateParticipant = 'unavailable';
    expect(await claim(call, visitor)).toBe('provider_error');
    expect(shareOf(call)).toMatchObject({ sid: visitor });
    livekit.fails = {};
    expect(await claim(call, visitor)).toEqual(MINE);
    expect(mayShow(call)).toEqual([visitorOf(call)]);
  });

  it('whoever left while they asked gets nothing, and leaves nothing', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    livekit.during.UpdateParticipant = () => leave(call, visitor);
    expect(await claim(call, visitor)).toBe('not_in_call');
    expect(shareOf(call)).toBeNull();
    expect(toldOf(call)).toEqual([]);
  });
});

describe('one at a time', () => {
  it('while one shows, the other side is told it is taken; the holder is not', async () => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    await shown(call, visitor);
    expect(await claim(call, operator, asks(ANN))).toBe('screen_share_busy');
    expect(await view(call, asks(ANN))).toEqual({ holder: 'visitor', mine: false, blocked: 'screen_share_busy' });
    expect(await view(call)).toEqual(MINE);
    expect(mayShow(call)).toEqual([visitorOf(call)]);
  });

  it('of two who ask at once one gets it, and only that one may show', async () => {
    for (const first of ['visitor', 'operator'] as const) {
      const call = chatCall();
      const { visitor, operator } = await bothIn(call);
      const both = () => first === 'visitor'
        ? [claim(call, visitor), claim(call, operator, asks(ANN))]
        : [claim(call, operator, asks(ANN)), claim(call, visitor)];
      const answers = await Promise.all(both());
      expect(answers.filter((a) => a === 'screen_share_busy'), first).toHaveLength(1);
      expect(answers.filter((a) => typeof a !== 'string')).toEqual([{ holder: shareOf(call)!.side, mine: true, blocked: null }]);
      expect(mayShow(call)).toEqual([shareOf(call)!.identity]);
    }
  });

  it('asked again on the same connection it is given again, as a newer claim with no second start in the history', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    const before = await shown(call, visitor);
    expect(await claim(call, visitor)).toEqual(MINE);
    expect(shareOf(call)!.id).not.toBe(before.id);
    expect(mayShow(call)).toEqual([visitorOf(call)]);
    expect(toldOf(call)).toHaveLength(1);
  });

  it('one\'s own, left behind on another connection, makes way', async () => {
    const call = chatCall();
    await bothIn(call);
    const old = await shown(call, people(call)[0].sid);
    // The page came back: LiveKit replaced the connection.
    const now = enter(call, visitorOf(call));
    expect(await claim(call, now)).toEqual(MINE);
    expect(shareOf(call)).toMatchObject({ sid: now });
    expect(shareOf(call)!.id).not.toBe(old.id);
    expect(toldOf(call)).toEqual([
      ['screen_share_started', 'visitor', { side: 'visitor' }],
      ['screen_share_stopped', 'internal', { side: 'visitor', reason: 'stale' }],
      ['screen_share_started', 'visitor', { side: 'visitor' }],
    ]);
  });

  it('a member who shows as an operator and asks as an admin has one screen, not two', async () => {
    const call = chatCall();
    const { operator } = await bothIn(call);
    await shown(call, operator, { who: asks(ANN) });
    const again = enter(call, await memberOf(call, ANN, 'admin'));
    expect(await claim(call, again, asks(ANN))).toMatchObject({ mine: true });
    expect(mayShow(call)).toEqual([await memberOf(call, ANN, 'admin')]);
    expect(toldOf(call)[1]).toEqual(['screen_share_stopped', 'internal', { side: 'operator', reason: 'left' }]);
  });

  it.each([
    ['its holder is in the room on another connection only', (call: string) => { enter(call, visitorOf(call)); }],
    ['its picture never came', (call: string, sid: string) => { personOf(call, sid).tracks = []; aged(call, 31_000); }],
  ])('one that is over although nobody said so makes way for the other side: %s', async (_name, happens) => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    await shown(call, visitor, { live: false });
    happens(call, visitor);
    expect(await claim(call, operator, asks(ANN))).toEqual({ holder: 'operator', mine: true, blocked: null });
    expect(mayShow(call)).toEqual([await memberOf(call, ANN)]);
    expect(toldOf(call)[1]).toEqual(['screen_share_stopped', 'internal', { side: 'visitor', reason: 'stale' }]);
  });

  it('a right that is still on its way to the screen is not over: half a minute is its time', async () => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    await claim(call, visitor);
    aged(call, 29_000);
    expect(await claim(call, operator, asks(ANN))).toBe('screen_share_busy');
  });

  it('one that this build cannot read is one all the same, and is taken from everybody before the next', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    people(call).forEach((p) => { p.sources = ['CAMERA', 'MICROPHONE', 'SCREEN_SHARE']; });
    rowOf(call).screen_share = { v: 2, holders: ['somebody'] };
    expect(await view(call)).toEqual(NOTHING);
    expect(await claim(call, visitor)).toEqual(MINE);
    expect(mayShow(call)).toEqual([visitorOf(call)]);
    expect(toldOf(call)[0]).toEqual(['screen_share_stopped', 'internal', { reason: 'stale' }]);
  });
});

describe('a claim and what else happens to the call', () => {
  it.each([
    ['a recording starts', (call: string) => { rowOf(call).recording_state = 'pending'; }, 'call_recording'],
    ['the call ends', (call: string) => { rowOf(call).state = 'ended'; }, 'call_not_active'],
    ['the other side claims it', (call: string) => { rowOf(call).screen_share = { v: 1, id: '11111111-0000-4000-8000-000000000001', side: 'operator', identity: people(call)[1].identity, sid: people(call)[1].sid, state: 'granted', at: new Date().toISOString() }; }, 'screen_share_busy'],
  ])('%s between the look and the claim: nothing is claimed, nobody may show', async (_name, happens, answer) => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    world.beforeCallWrite = () => happens(call);
    expect(await claim(call, visitor)).toBe(answer);
    expect(shareOf(call)?.side ?? null).toBe(answer === 'screen_share_busy' ? 'operator' : null);
    // Not even for a moment.
    expect(livekit.of('UpdateParticipant')).toEqual([]);
    expect(mayShow(call)).toEqual([]);
    expect(toldOf(call)).toEqual([]);
  });

  it('a renewal is one of the same share only: ended meanwhile and taken by the other side, it is theirs', async () => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    await shown(call, visitor);
    const theirs = { v: 1, id: '11111111-0000-4000-8000-000000000001', side: 'operator', identity: personOf(call, operator).identity, sid: operator, state: 'granted', at: new Date().toISOString() };
    world.beforeCallWrite = () => { rowOf(call).screen_share = theirs; };
    expect(await claim(call, visitor)).toBe('screen_share_busy');
    expect(shareOf(call)).toEqual(theirs);
  });

  it.each([
    ['handed over', (call: string) => releaseScreenShare(config, call, 'handed_over'), 'screen_share_busy'],
    ['over', async (call: string) => { rowOf(call).state = 'ended'; rowOf(call).screen_share = null; }, 'call_not_active'],
  ])('%s while the right was on its way: the right does not outlive the claim', async (_name, happens, answer) => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    let times = 0;
    // The answer to the grant is on its way when it happens, each time the claim is tried.
    const again = () => { times += 1; livekit.after.ListParticipants = arm; return happens(call); };
    const arm = () => { livekit.after.UpdateParticipant = again; };
    livekit.after.ListParticipants = arm;
    expect(await claim(call, visitor)).toBe(answer);
    expect(times).toBeGreaterThan(0);
    expect(mayShow(call)).toEqual([]);
    expect(shareOf(call)).toBeNull();
    expect(toldOf(call).filter((line) => line[0] === 'screen_share_started')).toEqual([]);
  });

  it.each(['this one', 'nobody'])('the call changed hands between the look and the claim: an operator who is not on it any more shows nothing (it had %s before)', async (had) => {
    const call = deskCall({ assigned_agent_id: had === 'nobody' ? null : ANN });
    const { operator } = await bothIn(call);
    world.beforeCallWrite = () => { rowOf(call).assigned_agent_id = LEAD; };
    expect(await claim(call, operator, asks(ANN))).toBe('not_in_call');
    expect(shareOf(call)).toBeNull();
    // Not even for a moment.
    expect(livekit.of('UpdateParticipant')).toEqual([]);
    expect(toldOf(call)).toEqual([]);
  });

  it('... the one who handed it over is still on it, and so is the visitor: theirs starts anew with whoever has it then', async () => {
    for (const side of ['operator', 'visitor'] as const) {
      const call = deskCall();
      const both = await bothIn(call);
      world.beforeCallWrite = () => { Object.assign(rowOf(call), { assigned_agent_id: BOB, transfer_from_agent_id: ANN }); };
      livekit.asked.length = 0;
      expect(await claim(call, both[side], side === 'visitor' ? VISITOR_ASKS : asks(ANN)), side).toEqual({ holder: side, mine: true, blocked: null });
      // The room was looked at again after the hand-over.
      expect(livekit.of('ListParticipants'), side).toHaveLength(2);
    }
  });

  it('a renewal that is asked twice at once stays one share', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    const answers = await Promise.all([claim(call, visitor), claim(call, visitor)]);
    expect(answers).toEqual([MINE, MINE]);
    expect(shareOf(call)).toMatchObject({ sid: visitor });
    expect(mayShow(call)).toEqual([visitorOf(call)]);
  });
});

describe('stopping', () => {
  it('ends one\'s own: the right first, then the row, then a line with the reason they gave', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    let stillClaimed = false;
    livekit.during.UpdateParticipant = () => { stillClaimed = !!shareOf(call); };
    expect(await stop(call, visitor, VISITOR_ASKS, 'source_ended')).toEqual(NOTHING);
    expect(stillClaimed).toBe(true);
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(personOf(call, visitor).tracks).toEqual([]);
    expect(toldOf(call).at(-1)).toEqual(['screen_share_stopped', 'visitor', { side: 'visitor', reason: 'source_ended' }]);
  });

  it('the other side may end it too, and it is said to be the other\'s screen and their doing', async () => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    await shown(call, visitor);
    expect(await stop(call, operator, asks(ANN))).toEqual(NOTHING);
    expect(shareOf(call)).toBeNull();
    expect(toldOf(call).at(-1)).toEqual(['screen_share_stopped', 'operator', { side: 'visitor', reason: 'stopped' }]);
    // And the visitor the operator's.
    await shown(call, operator, { who: asks(ANN) });
    expect(await stop(call, visitor)).toEqual(NOTHING);
    expect(shareOf(call)).toBeNull();
  });

  it('another connection of the same side ends nothing: a tab closed late, a colleague in the call', async () => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    await shown(call, visitor);
    expect(await stop(call, 'PA_of_an_old_tab', VISITOR_ASKS, 'interrupted')).toEqual(MINE);
    expect(shareOf(call)).toMatchObject({ sid: visitor });
    await stop(call, visitor);
    await shown(call, operator, { who: asks(ANN) });
    expect(await stop(call, operator, asks(BOB))).toEqual({ holder: 'operator', mine: false, blocked: 'screen_share_busy' });
    expect(shareOf(call)).toMatchObject({ sid: operator });
    expect(livekit.methods()).toEqual([]);
  });

  it('nothing to stop is no error, and asks LiveKit nothing', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    expect(await stop(call, visitor)).toEqual(NOTHING);
    const over = chatCall({ state: 'ended' });
    expect(await stop(over, 'PA_1')).toEqual({ holder: null, mine: false, blocked: 'call_not_active' });
    expect(livekit.asked).toEqual([]);
  });

  it('works with every switch off: a screen can always be taken away', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    await switches({ platform: false, plan: 'no', workspace: false });
    expect(await stop(call, visitor)).toEqual(NOTHING);
    expect(mayShow(call)).toEqual([]);
  });

  it('says that it did not work while LiveKit does not answer, and the call goes on saying that a screen is shown', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    livekit.fails.UpdateParticipant = 'unavailable';
    expect(await stop(call, visitor)).toBe('provider_error');
    expect(shareOf(call)).toMatchObject({ sid: visitor });
    livekit.fails = {};
    expect(await stop(call, visitor)).toEqual(NOTHING);
    expect(mayShow(call)).toEqual([]);
  });

  it('one that came too late does not end the share that began meanwhile', async () => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    await shown(call, visitor);
    const asRead = (await readShareCall(config, call))!;
    await stop(call, visitor);
    const newer = await shown(call, operator, { who: asks(ANN) });
    await stopShare(config, asRead, VISITOR_ASKS, visitor, 'interrupted');
    expect(shareOf(call)).toMatchObject({ id: newer.id });
    expect(mayShow(call)).toEqual([await memberOf(call, ANN)]);
    expect(toldOf(call).filter((line) => line[0] === 'screen_share_stopped')).toHaveLength(1);
  });

  it('one that cannot be read is taken from everybody', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    people(call).forEach((p) => { p.sources = ['CAMERA', 'MICROPHONE', 'SCREEN_SHARE']; });
    rowOf(call).screen_share = 'a later release\'s';
    expect(await stop(call, visitor)).toEqual(NOTHING);
    expect(mayShow(call)).toEqual([]);
    expect(shareOf(call)).toBeNull();
  });
});

describe('looking', () => {
  it('says why one could not start now: over, recorded, taken', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    expect(await view(call)).toEqual(NOTHING);
    for (const recording_state of ['pending', 'recording', 'finalizing']) {
      rowOf(call).recording_state = recording_state;
      expect(await view(call), recording_state).toEqual({ ...NOTHING, blocked: 'call_recording' });
      expect(await claim(call, visitor), recording_state).toBe('call_recording');
    }
    // One that is saved, and one that failed, are over.
    for (const recording_state of ['disabled', 'failed', 'available']) {
      rowOf(call).recording_state = recording_state;
      expect(await view(call), recording_state).toEqual(NOTHING);
    }
    rowOf(call).state = 'ended';
    expect(await view(call)).toEqual({ ...NOTHING, blocked: 'call_not_active' });
  });

  it('a switch turned off ends the screen that is shown, whoever asks, and says which', async () => {
    for (const [over, refusal] of [
      [{ platform: false }, 'screen_share_disabled'], [{ workspace: false }, 'screen_share_disabled'], [{ plan: 'no' }, 'plan_forbidden'],
    ] as const) {
      await switches();
      const call = chatCall();
      const { visitor } = await bothIn(call);
      await shown(call, visitor);
      await switches(over);
      expect(await view(call), refusal).toBe(refusal);
      expect(shareOf(call)).toBeNull();
      expect(mayShow(call)).toEqual([]);
      expect(toldOf(call).at(-1)).toEqual(['screen_share_stopped', 'internal', { side: 'visitor', reason: 'switched_off' }]);
    }
  });

  it.each([
    ['the plan', async () => switches({ plan: 'unreadable' })],
    ['the Super Admin\'s switch', async () => { await switches(); world.down.add('platform_call_center_settings'); }],
    ['the workspace\'s switch', async () => { await switches(); world.down.add('widget_settings'); }],
  ])('%s that cannot be read is no switch turned off: the screen goes on, and nobody new starts', async (_name, breaks) => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    await shown(call, visitor);
    const before = shareOf(call);
    await breaks();
    expect(await view(call)).toBe('entitlements_unavailable');
    expect(await view(call, asks(ANN))).toBe('entitlements_unavailable');
    expect(shareOf(call)).toEqual(before);
    expect(mayShow(call)).toEqual([visitorOf(call)]);
    expect(toldOf(call).filter((line) => line[0] === 'screen_share_stopped')).toEqual([]);
    const other = chatCall();
    expect(await claim(other, (await bothIn(other)).operator, asks(ANN))).toBe('entitlements_unavailable');
    expect(await claim(call, operator, asks(ANN))).toBe('entitlements_unavailable');
    // Read again: it is as it was, and still theirs.
    world.down.clear();
    await switches();
    expect(await view(call)).toEqual(MINE);
  });

  it('asks the room only about the other side\'s screen that is due, and ends it when it is over', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    await view(call, asks(ANN));
    aged(call, 31_000);
    // The holder's own look, however old.
    await view(call);
    expect(livekit.asked).toEqual([]);
    expect(await view(call, asks(ANN))).toMatchObject({ holder: 'visitor' });
    expect(livekit.methods()).toEqual(['ListParticipants']);
    personOf(call, visitor).tracks = [];
    expect(await view(call, asks(ANN))).toEqual(NOTHING);
    expect(shareOf(call)).toBeNull();
    expect(toldOf(call).at(-1)).toEqual(['screen_share_stopped', 'internal', { side: 'visitor', reason: 'stale' }]);
  });

  it('while the room cannot be asked, or the right not be taken back, the screen counts as shown', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    aged(call, 31_000);
    livekit.fails.ListParticipants = 'unavailable';
    expect(await view(call, asks(ANN))).toMatchObject({ holder: 'visitor', blocked: 'screen_share_busy' });
    livekit.fails = { UpdateParticipant: 'unavailable' };
    // Back on another connection, which may still have the right.
    leave(call, visitor);
    enter(call, visitorOf(call));
    expect(await view(call, asks(ANN))).toMatchObject({ holder: 'visitor', blocked: 'screen_share_busy' });
    expect(shareOf(call)).not.toBeNull();
  });
});

describe('a call that is about to be recorded', () => {
  /** A call of the call center answered [seconds] ago, in a workspace that records its calls. */
  async function answered(seconds: number, over: { settings?: Parameters<typeof recordsCalls>[0]; agreed?: boolean; state?: string } = {}) {
    await recordsCalls(over.settings);
    const call = deskCall(
      { recording_state: over.state ?? 'disabled', metadata: { call_center: true, recording: { consent_given: over.agreed ?? false } } },
      { accepted_at: new Date(Date.now() - seconds * 1000).toISOString() },
    );
    return { call, ...(await bothIn(call)) };
  }
  const RECORDED = { ...NOTHING, blocked: 'call_recording' };

  it('shows no screen in the half minute in which the recording may still start by itself', async () => {
    const { call, visitor } = await answered(3);
    expect(await view(call)).toEqual(RECORDED);
    expect(await claim(call, visitor)).toBe('call_recording');
    expect(livekit.asked).toEqual([]);
  });

  it('after that it does: the recording did not come', async () => {
    const { call, visitor } = await answered(31);
    expect(await view(call)).toEqual(NOTHING);
    expect(await claim(call, visitor)).toEqual(MINE);
  });

  it('and at once where none would start: switched off, not agreed to, failed before, not in the plan, or nobody answered', async () => {
    for (const over of [{ settings: { platform: false } }, { settings: { workspace: false } }, { settings: { consent: true } }, { state: 'failed' }]) {
      const { call } = await answered(3, over);
      expect(await view(call), JSON.stringify(over)).toEqual(NOTHING);
    }
    expect(await view((await answered(3, { settings: { consent: true }, agreed: true })).call)).toEqual(RECORDED);
    const { call } = await answered(3);
    entryOf(call).accepted_at = null;
    expect(await view(call)).toEqual(NOTHING);
    world.planRecords = false;
    expect(await view((await answered(3)).call)).toEqual(NOTHING);
  });

  it('a chat\'s call never records by itself', async () => {
    await answered(3);
    const call = chatCall();
    const { visitor } = await bothIn(call);
    expect(await claim(call, visitor)).toEqual(MINE);
  });
});

describe('releaseScreenShare', () => {
  it('with nobody showing it reads the call once and asks LiveKit nothing', async () => {
    const call = chatCall();
    await bothIn(call);
    world.callReads = 0;
    expect(await releaseScreenShare(config, call, 'handed_over')).toBe(true);
    expect(world.callReads).toBe(1);
    expect(await releaseScreenShare(config, (await readShareCall(config, call))!, 'handed_over')).toBe(true);
    expect(world.callReads).toBe(2);
    expect(await releaseScreenShare(config, '00000000-0000-4000-8000-0000000000ff', 'left')).toBe(true);
    expect(livekit.asked).toEqual([]);
    expect(db.call_events).toEqual([]);
  });

  it('ends only the shares it is about', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    expect(await releaseScreenShare(config, call, 'left', (s) => s.side === 'operator')).toBe(true);
    expect(shareOf(call)).not.toBeNull();
    expect(await releaseScreenShare(config, call, 'left', (s) => s.side === 'visitor')).toBe(true);
    expect(shareOf(call)).toBeNull();
  });

  it('somebody who is not in the room any more has nothing left to take back', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    leave(call, visitor);
    expect(await releaseScreenShare(config, call, 'left')).toBe(true);
    expect(shareOf(call)).toBeNull();
    delete livekit.rooms[roomOf(call)];
    rowOf(call).screen_share = { v: 1, id: '11111111-0000-4000-8000-000000000001', side: 'visitor', identity: visitorOf(call), sid: visitor, state: 'live', at: new Date().toISOString() };
    expect(await releaseScreenShare(config, call, 'left')).toBe(true);
    expect(shareOf(call)).toBeNull();
  });

  it('never throws: LiveKit silent, or the database gone, it says that it could not, and the next one does', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    livekit.fails.UpdateParticipant = 'unavailable';
    expect(await releaseScreenShare(config, call, 'handed_over')).toBe(false);
    livekit.fails = {};
    world.down.add('call_sessions');
    expect(await releaseScreenShare(config, call, 'handed_over')).toBe(false);
    world.down.clear();
    expect(shareOf(call)).not.toBeNull();
    // Its history alone cannot be written: the share is over all the same.
    world.down.add('call_events');
    expect(await releaseScreenShare(config, call, 'handed_over')).toBe(true);
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
  });

  it('of two that end the same share one writes the line', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    const row = (await readShareCall(config, call))!;
    expect(await Promise.all([releaseScreenShare(config, row, 'left'), releaseScreenShare(config, row, 'handed_over')])).toEqual([true, true]);
    expect(toldOf(call).filter((line) => line[0] === 'screen_share_stopped')).toHaveLength(1);
  });

  it('one that ends a claim just renewed leaves the newer claim on the call', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    const row = (await readShareCall(config, call))!;
    await claim(call, visitor);
    const renewed = shareOf(call)!.id;
    expect(await releaseScreenShare(config, row, 'handed_over')).toBe(true);
    expect(shareOf(call)).toMatchObject({ id: renewed });
  });

  it('nor does one that ends a share it could not read end the readable one that came after it', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    rowOf(call).screen_share = { v: 2, holders: ['somebody'] };
    const row = (await readShareCall(config, call))!;
    await claim(call, visitor);
    const newer = shareOf(call)!;
    // It says that it ended nothing: whoever needs a call without a screen asks again.
    expect(await releaseScreenShare(config, row, 'handed_over')).toBe(false);
    expect(shareOf(call)).toEqual(newer);
  });
});

describe('endStaleShare, for a recording that wants to start', () => {
  it('true with nobody showing or a share that is over, false while somebody shows or it is not known', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    const ask = async () => endStaleShare(config, (await readShareCall(config, call))!);
    expect(await ask()).toBe(true);
    await shown(call, visitor);
    expect(await ask()).toBe(false);
    leave(call, visitor);
    livekit.fails.ListParticipants = 'unavailable';
    expect(await ask()).toBe(false);
    livekit.fails = {};
    expect(await ask()).toBe(true);
    expect(shareOf(call)).toBeNull();
    rowOf(call).screen_share = { v: 9 };
    expect(await ask()).toBe(true);
    expect(shareOf(call)).toBeNull();
  });
});

describe('before migration 466', () => {
  it('nobody shows, nothing names the column, and the workspace has no switch to turn on', async () => {
    world.before466 = true;
    const call = chatCall();
    const { visitor } = await bothIn(call);
    delete db.widget_settings[0].call_screen_share_enabled;
    const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
    __resetWidgetConfigCachesForTests();
    expect(await claim(call, visitor)).toBe('screen_share_disabled');
    expect(await view(call)).toBe('screen_share_disabled');
    expect(await stop(call, visitor)).toEqual(NOTHING);
    expect(await releaseScreenShare(config, call, 'handed_over')).toBe(true);
    expect(livekit.asked).toEqual([]);
    expect(logged).toEqual([]);
  });
});

it('no log and no history line names anybody or their connection', async () => {
  const call = chatCall();
  const { visitor, operator } = await bothIn(call);
  await shown(call, visitor);
  // Every way it can go wrong, LiveKit's own texts naming the participant.
  livekit.fails = { UpdateParticipant: 'unavailable', ListParticipants: 'unavailable' };
  await stop(call, visitor);
  await claim(call, visitor);
  await releaseScreenShare(config, call, 'left');
  livekit.fails = { MutePublishedTrack: 'internal' };
  livekit.leavesScreens = true;
  await stop(call, operator, asks(ANN));
  livekit.fails = {};
  await shown(call, enter(call, visitorOf(call), { attributes: STARTS }));
  world.down.add('call_events');
  await releaseScreenShare(config, call, 'left');
  world.down.clear();
  expect(logged.length).toBeGreaterThan(3);
  const said = `${logged.join('\n')}\n${JSON.stringify(toldOf(call))}`;
  for (const secret of ['visitor:visitor', await memberOf(call, ANN), ANN, 'PA_', 'somebody', 'sara@shop.example']) expect(said, secret).not.toContain(secret);
  expect(logged.filter((line) => line.startsWith('[screen-share]')).every((line) => line.includes(call))).toBe(true);
});
