// @vitest-environment node
/**
 * Sharing on a participant's token and in the answer that carries it
 * (docs/visitor-widget/P7.md §5.3): a client that says it knows sharing has it
 * written on its token and is told who shows; every other answer and token is
 * what it was. And what a route tells of the call's row never says who shows.
 * Real routes, services and provider over ./screenShareHarness.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));
vi.mock('../../../server/services/auth/sessions.js', async (real) => (await import('./screenShareHarness')).sessionsModule(await real()));
vi.mock('../../../server/services/callCenter/realtime.js', async (real) => (await import('./screenShareHarness')).silent(await real()));
vi.mock('../../../server/services/push/callRing.js', async (real) => (await import('./screenShareHarness')).silent(await real()));
vi.mock('../../../server/services/realtime/publish.js', async (real) => ({ ...(await real<object>()), publishConversationEvent: async () => undefined, publishOperatorEvent: async () => undefined }));

import {
  ANN, WS, as, bothIn, chatCall, claimsOf, closeServers, config, db, deskCall, freshWorld, livekit, openServers, rowOf, shareOf, shown, switches, tokenDoors, widgetVisitor, world,
  type Given, type Row,
} from './screenShareHarness';

const { __resetWidgetRateLimitsForTests } = await import('../../../server/services/widget/security.js');
const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
const { readShareCall, shareForToken } = await import('../../../server/services/calls/screenShare.js');
const servers = await openServers();
const doors = tokenDoors(servers);
afterAll(closeServers);

const FREE = { holder: null, mine: false, blocked: null };
const KNOWS = { screen_share: { view: true, start: true } };

/** Today's keys of each answer, in the order they are written. */
const TOKEN_ANSWER = ['token', 'expires_at', 'provider', 'rtc_url', 'ws_url', 'turn', 'ice_policy', 'network', 'warnings'];
const ACCEPT_ANSWER = ['ok', 'provider', 'provider_room_id', 'token', 'expires_at', 'connect', 'idempotent', 'takeover'];
const ANSWERS: Record<string, string[]> = {
  'an operator joining a chat\'s call': TOKEN_ANSWER,
  'an operator joining a call of the call center': TOKEN_ANSWER,
  'an operator who answers a call': ACCEPT_ANSWER,
  'an operator whose console connects again': ACCEPT_ANSWER,
  'an operator back in a call they handed over': ACCEPT_ANSWER,
  'the chat\'s visitor': ['invitation_id', 'call_id', 'call_type', 'token', 'expires_at', 'ws_url', 'rtc_url', 'turn', 'ice_policy', 'warnings'],
  'the call widget\'s visitor': ['token', 'provider', 'provider_room_id', 'expires_at', 'connect'],
};
const CLAIMS = ['iss', 'sub', 'nbf', 'iat', 'exp', 'name', 'metadata', 'video'];

/** An answer and its token without what no two calls share: their ids, times and secrets. */
function like({ status, body, text, call }: Given) {
  const claims = claimsOf(body.token);
  const plain = JSON.stringify([status, JSON.parse(text), claims], (key, value) => (['token', 'expires_at', 'exp', 'nbf', 'iat', 'jti', 'invitation_id'].includes(key) ? 'x' : value));
  return plain.replaceAll(call, 'CALL').replaceAll(call.slice(0, 12), 'CALL').replace(/(visitor|operator|admin):[\w:-]+/g, '$1:x');
}

beforeEach(async () => {
  for (const level of ['warn', 'error', 'log'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
  __resetWidgetRateLimitsForTests();
  await freshWorld();
});

describe.each(Object.keys(ANSWERS))('%s', (name) => {
  const ask = doors[name];

  it('who knows sharing has it on the token, and is told who shows', async () => {
    const given = await ask(KNOWS);
    expect(given.status, given.text).toBe(200);
    expect(claimsOf(given.body.token).attributes).toEqual({ share_view: '1', share_start: '1' });
    expect(given.body.screen_share).toEqual(FREE);
    // The desk hands its console `connect` and nothing else of the answer.
    if (ANSWERS[name] === ACCEPT_ANSWER) expect((given.body.connect as Row).screen_share).toEqual(FREE);
    // The right itself comes with a claim only.
    expect((claimsOf(given.body.token).video as Row).canPublishSources).toEqual(['camera', 'microphone']);
  });

  it('a browser that can only look says so', async () => {
    expect(claimsOf((await ask({ screen_share: { view: true, start: false } })).body.token).attributes).toEqual({ share_view: '1' });
  });

  it('who does not is answered as before there was sharing', async () => {
    const today = await ask();
    expect(Object.keys(today.body)).toEqual(ANSWERS[name]);
    expect(Object.keys(claimsOf(today.body.token)).filter((key) => !CLAIMS.includes(key))).toEqual([]);
    // An older or a wrong client.
    for (const screen_share of [null, true, 'yes', [], { start: true }, { view: 'true' }]) {
      expect(like(await ask({ screen_share })), JSON.stringify(screen_share)).toBe(like(today));
    }
  });

  it('and so is who does, wherever nothing may be shown', async () => {
    const today = like(await ask());
    for (const over of [{ platform: false }, { workspace: false }, { plan: 'no' }, { plan: 'unreadable' }] as const) {
      await switches(over);
      expect(like(await ask(KNOWS)), JSON.stringify(over)).toBe(today);
    }
    await switches();
    world.before454 = true;
    delete db.widget_settings[0].call_screen_share_enabled;
    __resetWidgetConfigCachesForTests();
    expect(like(await ask(KNOWS))).toBe(today);
  });

  it('nothing it says of itself but these two marks reaches the room', async () => {
    const given = await ask({ screen_share: { view: true, start: true, name: 'Sara', share_view: '2', note: ANN } });
    expect(claimsOf(given.body.token).attributes).toEqual({ share_view: '1', share_start: '1' });
  });
});

describe('who comes into a call in which somebody shows', () => {
  it('an operator is told that the visitor does; the visitor that they do themselves', async () => {
    const call = chatCall();
    const { visitor } = await bothIn(call);
    await shown(call, visitor);
    const answer = await servers.calls.post(`/api/calls/${call}/token`, { participant_type: 'operator', ...KNOWS }, as(ANN));
    expect(answer.body.screen_share).toEqual({ holder: 'visitor', mine: false, blocked: 'screen_share_busy' });
    // Asking for a token changes nothing of it, and asks LiveKit nothing.
    expect(shareOf(call)).toMatchObject({ sid: visitor });
    expect(livekit.asked).toEqual([]);

    const theirs = deskCall();
    await shown(theirs, (await bothIn(theirs)).visitor);
    const own = await servers.callWidget.post(`/api/call-widget/calls/${theirs}/join-token`, KNOWS, await widgetVisitor(theirs));
    expect(own.body.screen_share).toEqual({ holder: 'visitor', mine: true, blocked: null });
  });

  it('a call that is recorded says why none may be shown', async () => {
    const call = deskCall({ recording_state: 'recording' });
    const answer = await servers.callWidget.post(`/api/call-widget/calls/${call}/join-token`, KNOWS, await widgetVisitor(call));
    expect(answer.body.screen_share).toEqual({ ...FREE, blocked: 'call_recording' });
  });

  it('a token is given although it cannot be told whether the call is about to be recorded', async () => {
    const call = deskCall();
    const proof = await widgetVisitor(call);
    world.down.add('call_queue_entries');
    const answer = await servers.callWidget.post(`/api/call-widget/calls/${call}/join-token`, KNOWS, proof);
    expect(answer.status).toBe(200);
    expect(answer.body.screen_share).toEqual(FREE);
  });
});

describe('a call\'s row in an answer', () => {
  const rows: Array<[string, () => string, (call: string) => Promise<{ status: number; body: Row; text: string }>, (body: Row) => Row]> = [
    ['the state of a chat\'s call', () => chatCall(), (call) => servers.calls.get(`/api/calls/${call}/state`, as(ANN)), (body) => body.session as Row],
    ['a call of the call center', () => deskCall(), (call) => servers.desk.get(`/api/call-center/calls/${call}?workspaceId=${WS}`, as(ANN)), (body) => body.call as Row],
    ['the line', () => deskCall({ assigned_agent_id: null, transfer_from_agent_id: ANN }, { state: 'queued', assigned_agent_id: null, offered_to_user_id: null }),
      () => servers.desk.get(`/api/call-center/queue?workspaceId=${WS}`, as(ANN)), (body) => (body.still_on as Row[])[0].call_session as Row],
    ['the call log', () => deskCall(), () => servers.desk.get(`/api/call-center/calls?workspaceId=${WS}`, as(ANN)), (body) => (body.calls as Row[])[0]],
  ];

  it.each(rows)('%s does not say who shows, and is whole otherwise', async (_name, make, read, rowIn) => {
    const call = make();
    await shown(call, (await bothIn(call)).visitor);
    const { status, body, text } = await read(call);
    expect(status, text).toBe(200);
    const row = rowIn(body);
    expect(row.id).toBe(call);
    // Every other column is there.
    expect(Object.keys(rowOf(call)).filter((column) => !(column in row))).toEqual(['screen_share']);
    for (const secret of [String(shareOf(call)!.sid), String(shareOf(call)!.identity), String(shareOf(call)!.id)]) expect(text).not.toContain(secret);
  });
});

it('a call on a media server that cannot limit who shows has nothing of it', async () => {
  const call = chatCall({ provider: 'custom_webrtc' });
  expect(await shareForToken(config, (await readShareCall(config, call))!, { side: 'visitor' }, KNOWS.screen_share)).toBeNull();
});
