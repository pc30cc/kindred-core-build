// @vitest-environment node
/**
 * A call that changes hands, or whose member is taken out, shows nobody's
 * screen any more (docs/visitor-widget/P7.md §6.3): whoever is on it then
 * starts anew. Through the call center's real routes, router, ticker steps and
 * the end of a membership, over ./screenShareHarness.ts; phones are not rung.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));
vi.mock('../../../server/services/auth/sessions.js', async (real) => (await import('./screenShareHarness')).sessionsModule(await real()));
vi.mock('../../../server/services/callCenter/realtime.js', async (real) => (await import('./screenShareHarness')).silent(await real()));
vi.mock('../../../server/services/push/callRing.js', async (real) => (await import('./screenShareHarness')).silent(await real()));

import {
  ANN, BOB, LEAD, STARTS, WS, as, asks, bothIn, chatCall, closeServers, config, db, deskCall, enter, entryOf, freshWorld, leave, livekit, mayShow, memberOf,
  openServers, people, roomOf, rowOf, share, shareOf, shown, toldOf, visitorOf, world,
} from './screenShareHarness';

const { desk } = await openServers();
const { assignCallToAgent, passOnUnansweredPicks, releaseCallOfOperator, transferCall } = await import('../../../server/services/callCenter/routing.js');
const { COLLEAGUE_OFFER_MS, TEAM_OFFER_MS, moveOnHandedOverCalls, refuseHandOver } = await import('../../../server/services/callCenter/handOvers.js');
const { takeMemberOutOfCalls, takeOutIfGone } = await import('../../../server/services/calls/memberCalls.js');
const { endCallSession } = await import('../../../server/services/calls/endSession.js');
afterAll(closeServers);

const KNOWS = { screen_share: { view: true, start: true } };
const post = (call: string, action: string, user: string, body: Record<string, unknown> = {}) =>
  desk.post(`/api/call-center/calls/${call}/${action}`, { workspaceId: WS, ...body }, as(user));
const accept = (call: string, user: string, body: Record<string, unknown> = KNOWS) => post(call, 'accept', user, body);
const ago = (ms: number) => new Date(Date.now() - ms).toISOString();
const stops = (call: string) => toldOf(call).filter((line) => line[0] === 'screen_share_stopped').map((line) => line[2]);

/** The call is on its way to BOB, and ANN is on it until he takes it. */
function offeredToBob(call: string, sinceMs = 0): void {
  Object.assign(rowOf(call), { assigned_agent_id: BOB, transfer_from_agent_id: ANN });
  Object.assign(entryOf(call), { state: 'offered', assigned_agent_id: BOB, offered_to_user_id: BOB, last_routing_at: ago(sinceMs) });
}
/** ... and then on its way to everyone. */
function offeredToAll(call: string, sinceMs: number): void {
  Object.assign(rowOf(call), { assigned_agent_id: null, transfer_from_agent_id: ANN });
  Object.assign(entryOf(call), { state: 'queued', assigned_agent_id: null, offered_to_user_id: null, last_routing_at: ago(sinceMs) });
}

/** Every way a call of the call center changes hands: [what stands before, what happens, who has the call then]. */
const HANDS: Array<[string, (call: string) => void, (call: string) => Promise<unknown>, string | null]> = [
  ['a lead takes it over', () => undefined, (call) => accept(call, LEAD), LEAD],
  ['the console reconnects (it accepts again)', () => undefined, (call) => accept(call, ANN), ANN],
  ['the colleague it was handed to answers', (call) => offeredToBob(call), (call) => accept(call, BOB), BOB],
  ['the one who handed it over comes back into it', (call) => offeredToBob(call), (call) => accept(call, ANN, { ...KNOWS, takeover: false }), BOB],
  ['it is transferred', () => undefined, (call) => post(call, 'transfer', ANN, { to_agent_id: BOB }), BOB],
  ['it is assigned to somebody', () => undefined, (call) => post(call, 'assign', LEAD, { agent_id: BOB }), BOB],
  ['it is given back to everyone', () => undefined, (call) => assignCallToAgent(config, { workspaceId: WS, callSessionId: call, agentId: null, actorId: LEAD }), null],
  ['its operator lost their place', () => undefined, (call) => releaseCallOfOperator(config, { workspaceId: WS, callSessionId: call, userId: ANN }), null],
  ['the colleague it was handed to refuses it', (call) => offeredToBob(call), (call) => post(call, 'reject', BOB), null],
  ['the colleague it was handed to does not answer', (call) => offeredToBob(call, COLLEAGUE_OFFER_MS + 1000), () => moveOnHandedOverCalls(config), null],
  ['nobody took it, and it stays with the one still in it', (call) => offeredToAll(call, TEAM_OFFER_MS + 1000), () => moveOnHandedOverCalls(config), ANN],
];

beforeEach(async () => {
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  await freshWorld();
});

describe.each(HANDS)('%s', (_name, before, happens, then) => {
  it.each(['visitor', 'operator'] as const)('a screen of the %s is shown no more, and its history says why', async (side) => {
    const call = deskCall();
    const both = await bothIn(call);
    await shown(call, both[side], { who: side === 'visitor' ? { side } : asks(ANN) });
    before(call);
    await happens(call);
    expect(rowOf(call).assigned_agent_id).toBe(then);
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(people(call).flatMap((p) => p.tracks)).toEqual([]);
    expect(stops(call)).toEqual([{ side, reason: 'handed_over' }]);
  });

  it('goes on as it should while LiveKit does not answer; the screen counts as shown until the next one ends it', async () => {
    const call = deskCall();
    await shown(call, (await bothIn(call)).visitor);
    before(call);
    livekit.fails.UpdateParticipant = 'unavailable';
    await happens(call);
    expect(rowOf(call).assigned_agent_id).toBe(then);
    expect(rowOf(call).state).toBe('active');
    expect(shareOf(call)).not.toBeNull();
    expect(stops(call)).toEqual([]);
  });

  it('with nobody showing it asks LiveKit nothing about it', async () => {
    const call = deskCall();
    await bothIn(call);
    before(call);
    livekit.asked.length = 0;
    await happens(call);
    expect(livekit.of('UpdateParticipant')).toEqual([]);
    expect(stops(call)).toEqual([]);
  });

  it('before migration 466 it is as it was', async () => {
    world.before466 = true;
    const call = deskCall();
    await bothIn(call);
    before(call);
    livekit.asked.length = 0;
    await happens(call);
    expect(rowOf(call).assigned_agent_id).toBe(then);
    expect(rowOf(call)).not.toHaveProperty('screen_share');
    expect(livekit.of('UpdateParticipant')).toEqual([]);
  });
});

describe('an accept', () => {
  it('answers once the screen is gone, and says that one may be started', async () => {
    const call = deskCall();
    await shown(call, (await bothIn(call)).visitor);
    let gone = false;
    livekit.after.UpdateParticipant = async () => { await new Promise((done) => setTimeout(done, 20)); gone = true; };
    const { status, body } = await accept(call, LEAD);
    expect(status).toBe(200);
    expect(gone).toBe(true);
    const free = { holder: null, mine: false, blocked: null };
    expect(body.screen_share).toEqual(free);
    expect((body.connect as Record<string, unknown>).screen_share).toEqual(free);
  });

  it('says that somebody still shows when the screen could not be ended', async () => {
    const call = deskCall();
    await shown(call, (await bothIn(call)).visitor);
    livekit.fails.UpdateParticipant = 'unavailable';
    expect((await accept(call, LEAD)).body.screen_share).toEqual({ holder: 'visitor', mine: false, blocked: 'screen_share_busy' });
    livekit.fails = {};
    // The console's own Reconnect ends it.
    expect((await accept(call, LEAD)).body.screen_share).toEqual({ holder: null, mine: false, blocked: null });
    expect(shareOf(call)).toBeNull();
  });

  it.each(['visitor', 'operator'] as const)('one that comes while a claim of the %s is under way: whoever had the call shows nothing in it, and no claim from before is left', async (side) => {
    const call = deskCall();
    const both = await bothIn(call);
    let answer: Awaited<ReturnType<typeof accept>> | null = null;
    let left: unknown = 'not looked at';
    // LiveKit is being asked who is there when the lead takes the call over.
    livekit.during.ListParticipants = async () => { answer = await accept(call, LEAD); left = shareOf(call); };
    const said = await (await share()).claimShare(config, call, side === 'visitor' ? { side } : asks(ANN), both[side]);
    expect(answer!).toMatchObject({ status: 200, body: { screen_share: { holder: null } } });
    expect([rowOf(call).assigned_agent_id, left]).toEqual([LEAD, null]);
    if (side === 'operator') {
      expect(said).toBe('not_in_call');
      expect([shareOf(call), mayShow(call), toldOf(call)]).toEqual([null, [], []]);
    } else {
      // Judged anew: whoever is in the room now can see it, and the lead can end it.
      expect(said).toMatchObject({ holder: 'visitor', mine: true });
      expect(livekit.of('ListParticipants').length).toBeGreaterThan(1);
      await (await share()).stopShare(config, rowOf(call) as never, asks(LEAD), 'PA_lead', 'stopped');
      expect(shareOf(call)).toBeNull();
    }
  });

  it('one that is refused leaves the screen as it is', async () => {
    const call = deskCall();
    const claimed = await shown(call, (await bothIn(call)).visitor);
    expect((await accept(call, BOB)).status).toBe(403);
    expect((await accept(call, LEAD, { ...KNOWS, takeover: false })).status).toBe(409);
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    expect(livekit.asked).toEqual([]);
  });
});

it('a call assigned to the one who has it already keeps its screen', async () => {
  const call = deskCall();
  const claimed = await shown(call, (await bothIn(call)).visitor);
  await assignCallToAgent(config, { workspaceId: WS, callSessionId: call, agentId: ANN, actorId: LEAD });
  expect(shareOf(call)).toMatchObject({ id: claimed.id });
});

it('a transfer that is refused keeps it too', async () => {
  const call = deskCall();
  const claimed = await shown(call, (await bothIn(call)).visitor);
  await expect(transferCall(config, { workspaceId: WS, callSessionId: call, fromAgentId: ANN, toAgentId: '00000000-0000-4000-8000-0000000000ff', actorId: ANN })).rejects.toThrow();
  expect(await refuseHandOver(config, { workspaceId: WS, callSessionId: call, userId: BOB })).toBeNull();
  expect(shareOf(call)).toMatchObject({ id: claimed.id });
});

it('a new call that rang for one operator and goes on to everyone shows nothing', async () => {
  const call = deskCall({ state: 'pending', connected_at: null }, { state: 'offered', accepted_at: null, last_routing_at: ago(60_000) });
  await shown(call, (await bothIn(call)).visitor);
  expect(await passOnUnansweredPicks(config)).toBe(1);
  expect(rowOf(call).assigned_agent_id).toBeNull();
  expect(shareOf(call)).toBeNull();
  expect(stops(call)).toEqual([{ side: 'visitor', reason: 'handed_over' }]);
});

describe('a member who lost their place', () => {
  it.each(['operator', 'admin', 'internal'] as const)('is out of the call with their screen, whatever they joined it as (%s)', async (type) => {
    const call = deskCall();
    enter(call, visitorOf(call));
    const sid = enter(call, await memberOf(call, ANN, type));
    await shown(call, sid, { who: asks(ANN) });
    await takeMemberOutOfCalls(config, ANN, WS);
    expect(people(call).map((p) => p.identity)).toEqual([visitorOf(call)]);
    expect(shareOf(call)).toBeNull();
    expect(stops(call)).toEqual([{ side: 'operator', reason: 'left' }]);
  });

  it('a colleague\'s screen in a chat\'s call goes on without them', async () => {
    const call = chatCall();
    enter(call, visitorOf(call));
    const bob = enter(call, await memberOf(call, BOB, 'admin'));
    enter(call, await memberOf(call, ANN));
    db.call_participants.push(
      { call_session_id: call, participant_type: 'operator', participant_id: ANN, provider_participant_id: await memberOf(call, ANN), left_at: null },
      { call_session_id: call, participant_type: 'admin', participant_id: BOB, provider_participant_id: await memberOf(call, BOB, 'admin'), left_at: null },
    );
    const claimed = await shown(call, bob, { who: asks(BOB) });
    await takeMemberOutOfCalls(config, ANN, WS);
    expect(people(call).map((p) => p.identity)).not.toContain(await memberOf(call, ANN));
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    expect(mayShow(call)).toEqual([await memberOf(call, BOB, 'admin')]);
  });

  it('one who is put out as they come back takes only their own screen along', async () => {
    const call = deskCall();
    const { visitor } = await bothIn(call);
    const gone = '00000000-0000-4000-8000-0000000000ff';
    const back = await memberOf(call, gone);
    enter(call, back);
    const claimed = await shown(call, visitor);
    const room = { id: call, workspace_id: WS, provider: 'livekit', provider_room_id: roomOf(call) };
    expect(await takeOutIfGone(config, room, back, gone)).toBe(true);
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    // Somebody the call knows by the id they joined with, before the opaque reference.
    rowOf(call).screen_share = { ...claimed, side: 'operator', identity: `operator:${gone}` };
    enter(call, `operator:${gone}`);
    expect(await takeOutIfGone(config, room, `operator:${gone}`, gone)).toBe(true);
    expect(shareOf(call)).toBeNull();
  });

  it('is out also when the screen could not be ended', async () => {
    const call = deskCall();
    enter(call, visitorOf(call));
    await shown(call, enter(call, await memberOf(call, ANN)), { who: asks(ANN) });
    livekit.fails.UpdateParticipant = 'unavailable';
    await takeMemberOutOfCalls(config, ANN, WS);
    expect(people(call).map((p) => p.identity)).toEqual([visitorOf(call)]);
    expect(rowOf(call).assigned_agent_id).toBeNull();
  });
});

describe('the end of the call', () => {
  it.each([['an operator\'s', () => deskCall()], ['a chat\'s', () => chatCall()]])('%s: no call that is over says that somebody shows, and its room is closed', async (_name, make) => {
    const call = make();
    await shown(call, (await bothIn(call)).visitor);
    const room = roomOf(call);
    if (rowOf(call).entry_source === 'call_widget') expect((await post(call, 'end', ANN)).status).toBe(200);
    else await endCallSession(config, { callId: call, reason: 'visitor_ended', endedBy: 'visitor' });
    expect(rowOf(call).state).toBe('ended');
    expect(shareOf(call)).toBeNull();
    expect(livekit.rooms[room]).toBeUndefined();
    // And whoever comes back with an old token gets no screen in it.
    livekit.rooms[room] = [];
    const again = enter(call, visitorOf(call), { attributes: STARTS });
    enter(call, await memberOf(call, ANN));
    const { claimShare } = await import('../../../server/services/calls/screenShare.js');
    expect(await claimShare(config, call, { side: 'visitor' }, again)).toBe('call_not_active');
    leave(call, again);
  });
});
