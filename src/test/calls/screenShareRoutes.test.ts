// @vitest-environment node
/**
 * The routes of a shown screen (docs/visitor-widget/P7.md §6.1), for each who
 * may ask: the chat's visitor, the call widget's visitor, and an operator in
 * both kinds of call. The same answers and codes for all; the proof is each
 * one's own. Real routers, middleware, services and provider over
 * ./screenShareHarness.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));
vi.mock('../../../server/services/auth/sessions.js', async (real) => (await import('./screenShareHarness')).sessionsModule(await real()));

import {
  ANN, BOB, LEAD, OTHER_WS, STRANGER, VIEWER, WS, aged, as, asks, bothIn, chatCall, chatVisitor, closeServers, db, deskCall, enter, freshWorld, invitation,
  leave, livekit, mayShow, memberOf, openServers, people, personOf, rowOf, shareOf, shown, switches, visitorOf, widgetVisitor, world,
} from './screenShareHarness';

const { __resetWidgetRateLimitsForTests } = await import('../../../server/services/widget/security.js');
const { TEAM_CALL_ENTRY_SOURCE } = await import('../../../server/services/calls/teamCall.js');
const { calls, callWidget, chat } = await openServers();
afterAll(closeServers);

type Side = 'visitor' | 'operator';
type Asked = Promise<{ status: number; body: Record<string, unknown>; text: string }>;
/** One who may ask, about a call both sides are in. */
interface Asker {
  side: Side;
  call: string;
  mine: string;
  theirs: string;
  get(headers?: Record<string, string>): Asked;
  start(body?: unknown, headers?: Record<string, string>): Asked;
  stop(body?: unknown, headers?: Record<string, string>): Asked;
}

const ASKERS: Record<string, () => Promise<Asker>> = {
  'the chat\'s visitor': async () => {
    const call = chatCall();
    const path = `/api/widget/call-invitations/${invitation(call)}/screen-share`;
    const proof = await chatVisitor();
    const { visitor, operator } = await bothIn(call);
    return {
      side: 'visitor', call, mine: visitor, theirs: operator,
      get: (headers = proof) => chat.get(`${path}?workspace_id=${WS}`, headers),
      start: (body = { sid: visitor }, headers = proof) => chat.post(path, body && { workspace_id: WS, ...(body as object) }, headers),
      stop: (body = { sid: visitor, reason: 'stopped' }, headers = proof) => chat.post(`${path}/stop`, { workspace_id: WS, ...(body as object) }, headers),
    };
  },
  'the call widget\'s visitor': async () => {
    const call = deskCall();
    const path = `/api/call-widget/calls/${call}/screen-share`;
    const proof = await widgetVisitor(call);
    const { visitor, operator } = await bothIn(call);
    return {
      side: 'visitor', call, mine: visitor, theirs: operator,
      get: (headers = proof) => callWidget.get(path, headers),
      start: (body = { sid: visitor }, headers = proof) => callWidget.post(path, body, headers),
      stop: (body = { sid: visitor, reason: 'stopped' }, headers = proof) => callWidget.post(`${path}/stop`, body, headers),
    };
  },
  'an operator in a chat\'s call': () => operatorIn(chatCall()),
  'an operator in a call of the call center': () => operatorIn(deskCall()),
};
async function operatorIn(call: string): Promise<Asker> {
  const path = `/api/calls/${call}/screen-share`;
  const { visitor, operator } = await bothIn(call);
  return {
    side: 'operator', call, mine: operator, theirs: visitor,
    get: (headers = as(ANN)) => calls.get(path, headers),
    start: (body = { sid: operator }, headers = as(ANN)) => calls.post(path, body, headers),
    stop: (body = { sid: operator, reason: 'stopped' }, headers = as(ANN)) => calls.post(`${path}/stop`, body, headers),
  };
}
const whoIs = (one: Asker) => (one.side === 'visitor' ? { side: 'visitor' } as const : asks(ANN));
const other = (one: Asker) => (one.side === 'visitor' ? asks(ANN) : { side: 'visitor' } as const);
const viewIs = (holder: Side | null, mine = false, blocked: string | null = null) => ({ holder, mine, blocked });
const refusal = (code: string, more: Record<string, unknown> = {}) => ({ error: code, code, ...more });

beforeEach(async () => {
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  __resetWidgetRateLimitsForTests();
  await freshWorld();
});

describe.each(Object.keys(ASKERS))('%s', (name) => {
  let one: Asker;
  beforeEach(async () => { one = await ASKERS[name](); });

  it('looks, starts, and stops; no answer is stored', async () => {
    const free = await one.get();
    expect(free).toMatchObject({ status: 200, body: { screen_share: viewIs(null) } });
    expect(await one.start()).toMatchObject({ status: 200, body: { screen_share: viewIs(one.side, true) } });
    expect(shareOf(one.call)).toMatchObject({ side: one.side, sid: one.mine });
    expect(mayShow(one.call)).toEqual([personOf(one.call, one.mine).identity]);
    expect((await one.get()).body.screen_share).toEqual(viewIs(one.side, true));
    expect(await one.stop()).toMatchObject({ status: 200, body: { screen_share: viewIs(null) } });
    expect(shareOf(one.call)).toBeNull();
    expect(mayShow(one.call)).toEqual([]);
    // Nothing to stop: the same answer.
    expect(await one.stop()).toMatchObject({ status: 200, body: { screen_share: viewIs(null) } });
  });

  it('sees the other side\'s, cannot start beside it, and can end it', async () => {
    await shown(one.call, one.theirs, { who: other(one) });
    const theirs = one.side === 'visitor' ? 'operator' : 'visitor';
    expect((await one.get()).body.screen_share).toEqual(viewIs(theirs, false, 'screen_share_busy'));
    expect(await one.start()).toMatchObject({ status: 409, body: refusal('screen_share_busy') });
    expect(await one.stop()).toMatchObject({ status: 200, body: { screen_share: viewIs(null) } });
    expect(mayShow(one.call)).toEqual([]);
  });

  it('each switch says which one it is, on a look and on a start; a stop asks none', async () => {
    await shown(one.call, one.mine, { who: whoIs(one) });
    for (const [over, status, body] of [
      [{ platform: false }, 403, refusal('screen_share_disabled')],
      [{ workspace: false }, 403, refusal('screen_share_disabled')],
      [{ plan: 'no' }, 403, refusal('plan_forbidden', { capability: 'call_screen_share', upgrade_required: true })],
      [{ plan: 'unreadable' }, 503, refusal('entitlements_unavailable', { retryable: true })],
    ] as const) {
      await switches(over);
      const looked = await one.get();
      expect([looked.status, looked.body], JSON.stringify(over)).toEqual([status, body]);
      const started = await one.start();
      expect([started.status, started.body], JSON.stringify(over)).toEqual([status, body]);
      expect((await one.stop()).status).toBe(200);
    }
    // The first look had ended it.
    expect(shareOf(one.call)).toBeNull();
    expect(mayShow(one.call)).toEqual([]);
  });

  it('every other refusal of a start', async () => {
    const refused = async (code: string, status = 409) => expect(await one.start(), code).toMatchObject({ status, body: refusal(code) });
    livekit.fails.ListParticipants = 'unavailable';
    await refused('provider_error', 502);
    livekit.fails = { UpdateParticipant: 'unavailable' };
    await refused('provider_error', 502);
    livekit.fails = {};
    rowOf(one.call).screen_share = null;
    expect(await one.start({ sid: 'PA_of_another_tab' })).toMatchObject({ status: 409, body: refusal('not_in_call') });
    personOf(one.call, one.theirs).attributes = {};
    await refused('viewer_cannot_show');
    leave(one.call, one.theirs);
    await refused('nobody_there');
    rowOf(one.call).recording_state = 'recording';
    await refused('call_recording');
    expect((await one.get()).body.screen_share).toEqual(viewIs(null, false, 'call_recording'));
    expect(shareOf(one.call)).toBeNull();
    expect(mayShow(one.call)).toEqual([]);
  });

  it('a call that is over shows nothing', async () => {
    rowOf(one.call).state = 'ended';
    const over = viewIs(null, false, 'call_not_active');
    // The call widget's page still has its session; the others' proof is as it was.
    expect((await one.get()).body.screen_share).toEqual(over);
    expect(await one.start()).toMatchObject({ status: 409, body: refusal('call_not_active') });
    expect((await one.stop()).body.screen_share).toEqual(over);
  });

  it('a stop that LiveKit did not hear is no 200: the screen may still be seen', async () => {
    await shown(one.call, one.mine, { who: whoIs(one) });
    livekit.fails.UpdateParticipant = 'unavailable';
    expect(await one.stop()).toMatchObject({ status: 502, body: refusal('provider_error') });
    expect(shareOf(one.call)).not.toBeNull();
  });

  it('a body that says nothing is refused before anything is asked', async () => {
    const wrong = refusal('invalid_body');
    for (const body of [{}, { sid: '' }, { sid: 7 }, { sid: 'x'.repeat(101) }]) {
      expect(await one.start(body), JSON.stringify(body)).toMatchObject({ status: 400, body: wrong });
    }
    for (const body of [{ sid: one.mine }, { reason: 'stopped' }, { sid: one.mine, reason: 'recording' }, { sid: one.mine, reason: 'because' }]) {
      expect(await one.stop(body), JSON.stringify(body)).toMatchObject({ status: 400, body: wrong });
    }
    expect(livekit.asked).toEqual([]);
  });

  it('a line of the history that is not written stops nobody; a call that cannot be read is an answer of its own', async () => {
    world.down.add('call_events');
    expect((await one.start()).status).toBe(200);
    world.down.add('call_sessions');
    const { status, body } = await one.get();
    // The operators' call routes have always answered it so.
    expect([status, body]).toEqual(one.side === 'visitor' ? [500, refusal('internal_error')] : [404, { error: 'Call session not found' }]);
  });

  it('nothing of the call\'s row is in any answer: no identity, no connection, no claim', async () => {
    const said = [await one.get(), await one.start(), await one.get(), await one.stop(), await one.start({ sid: 'PA_none' })].map((r) => r.text).join('\n');
    for (const secret of ['visitor:', 'operator:', 'PA_', 'granted', ANN]) expect(said, secret).not.toContain(secret);
  });
});

describe('who may ask', () => {
  it('the chat: the page\'s session, the site and the workspace it is of, and the visitor whose chat it is', async () => {
    const call = chatCall();
    const id = invitation(call);
    const { visitor } = await bothIn(call);
    const path = `/api/widget/call-invitations/${id}/screen-share`;
    const ask = async (headers: Record<string, string>, at = path, workspace = WS) => [
      await chat.get(`${at}?workspace_id=${workspace}`, headers),
      await chat.post(at, { workspace_id: workspace, sid: visitor }, headers),
      await chat.post(`${at}/stop`, { workspace_id: workspace, sid: visitor, reason: 'stopped' }, headers),
    ].map((r) => [r.status, r.body.code]);
    const thrice = (status: number, code: string) => [[status, code], [status, code], [status, code]];
    const proof = await chatVisitor();
    expect(await ask({})).toEqual(thrice(401, 'MISSING_TOKEN'));
    expect(await ask({ ...proof, origin: 'https://elsewhere.example' })).toEqual(thrice(403, 'ORIGIN_MISMATCH'));
    expect(await ask(proof, path, OTHER_WS)).toEqual(thrice(403, 'WORKSPACE_MISMATCH'));
    // Another workspace's page, and another visitor of this one: a code, so that the widget does not renew its session for nothing.
    expect(await ask(await chatVisitor({ workspace: OTHER_WS }), path, OTHER_WS)).toEqual(thrice(403, 'invitation_access_denied'));
    expect(await ask(await chatVisitor({ visitor: '77777777-7777-4777-8777-777777777777' }))).toEqual(thrice(403, 'invitation_access_denied'));
    expect(await ask({ 'x-widget-token': proof['x-widget-token'] })).toEqual(thrice(403, 'invitation_access_denied'));
    expect(await ask(proof, path.replace(id, '00000000-0000-4000-8000-0000000000ff'))).toEqual(thrice(404, 'invitation_access_denied'));
    expect(shareOf(call)).toBeNull();
    expect(livekit.asked).toEqual([]);
  });

  it('the chat: the invitation\'s older actions refuse in the words they always had, without a code', async () => {
    const id = invitation(null);
    const denied = (message: string) => ({ error: 'invitation_access_denied', message });
    const elsewhere = await chatVisitor({ workspace: OTHER_WS });
    const another = await chatVisitor({ visitor: '77777777-7777-4777-8777-777777777777' });
    for (const action of ['join', 'decline']) {
      const ask = async (headers: Record<string, string>, workspace = WS, invited = id) => {
        const { status, body } = await chat.post(`/api/widget/call-invitations/${invited}/${action}`, { workspace_id: workspace }, headers);
        return [status, body];
      };
      expect(await ask(another), action).toEqual([403, denied('Visitor does not own this conversation.')]);
      expect(await ask(elsewhere, OTHER_WS), action).toEqual([403, denied('Invitation does not belong to this workspace.')]);
      expect(await ask(another, WS, '00000000-0000-4000-8000-0000000000ff'), action).toEqual([404, denied('Invitation not found.')]);
    }
    expect(db.call_invitations.find((i) => i.id === id)).toMatchObject({ status: 'pending', call_session_id: null });
  });

  it('the chat: an invitation nobody joined yet has no call to show a screen in', async () => {
    const path = `/api/widget/call-invitations/${invitation(null)}/screen-share`;
    const proof = await chatVisitor();
    const none = { screen_share: viewIs(null, false, 'call_not_active') };
    expect(await chat.get(`${path}?workspace_id=${WS}`, proof)).toMatchObject({ status: 200, body: none });
    expect(await chat.post(path, { workspace_id: WS, sid: 'PA_1' }, proof)).toMatchObject({ status: 409, body: refusal('call_not_active') });
    expect(await chat.post(`${path}/stop`, { workspace_id: WS, sid: 'PA_1', reason: 'stopped' }, proof)).toMatchObject({ status: 200, body: none });
  });

  it('the chat: asked too often, the visitor is told to wait, like every other route of the widget', async () => {
    const call = chatCall();
    const path = `/api/widget/call-invitations/${invitation(call)}/screen-share?workspace_id=${WS}`;
    const proof = await chatVisitor();
    let last = await chat.get(path, proof);
    for (let i = 0; i < 400 && last.status === 200; i += 1) last = await chat.get(path, proof);
    expect(last).toMatchObject({ status: 429, body: { code: 'RATE_LIMITED' } });
  });

  it('the call widget: the session of this very call, from its own site, which may still have the widget', async () => {
    const call = deskCall();
    const { visitor } = await bothIn(call);
    const ask = async (headers: Record<string, string>, id = call) => [
      await callWidget.get(`/api/call-widget/calls/${id}/screen-share`, headers),
      await callWidget.post(`/api/call-widget/calls/${id}/screen-share`, { sid: visitor }, headers),
      await callWidget.post(`/api/call-widget/calls/${id}/screen-share/stop`, { sid: visitor, reason: 'stopped' }, headers),
    ].map((r) => [r.status, r.body.error]);
    const thrice = (status: number, error: string) => [[status, error], [status, error], [status, error]];
    const proof = await widgetVisitor(call);
    expect(await ask({})).toEqual(thrice(401, 'invalid_session'));
    expect(await ask({ 'x-cc-session': `${proof['x-cc-session']}x` })).toEqual(thrice(401, 'invalid_session'));
    expect(await ask({ ...proof, origin: 'https://elsewhere.example' })).toEqual(thrice(403, 'origin_mismatch'));
    expect(await ask(await widgetVisitor(deskCall()))).toEqual(thrice(403, 'forbidden'));
    db.call_sessions = db.call_sessions.filter((r) => r.id !== call);
    expect(await ask(proof)).toEqual(thrice(404, 'not_found'));
    db.call_center_settings[0].allowed_domains = ['another.example'];
    expect(await ask(proof)).toEqual(thrice(403, 'origin_denied'));
    expect(livekit.asked).toEqual([]);
  });

  it('an operator: a member who works on this call; one who only reads may look', async () => {
    const [chatsCall, desksCall] = [chatCall(), deskCall()];
    for (const call of [chatsCall, desksCall]) await bothIn(call);
    const ask = async (headers: Record<string, string>, call: string) => [
      await calls.get(`/api/calls/${call}/screen-share`, headers),
      await calls.post(`/api/calls/${call}/screen-share`, { sid: 'PA_none' }, headers),
      await calls.post(`/api/calls/${call}/screen-share/stop`, { sid: 'PA_none', reason: 'stopped' }, headers),
    ].map((r) => [r.status, r.body.error]);
    const [seen, notIn, stopped] = [[200, undefined], [409, 'not_in_call'], [200, undefined]];
    const thrice = (status: number, error: string) => [[status, error], [status, error], [status, error]];
    for (const call of [chatsCall, desksCall]) {
      expect(await ask({}, call)).toEqual(thrice(401, 'Not authenticated'));
      expect(await ask(as(STRANGER), call)).toEqual(thrice(403, 'Not a workspace member'));
      expect(await ask(as(VIEWER), call)).toEqual([seen, [403, 'operator_permission_required'], [403, 'operator_permission_required']]);
      expect(await ask(as(ANN), call)).toEqual([seen, notIn, stopped]);
      expect(await ask(as(LEAD), call)).toEqual([seen, notIn, stopped]);
    }
    // A colleague answers any chat, but not a call of the call center that is somebody else's.
    expect(await ask(as(BOB), chatsCall)).toEqual([seen, notIn, stopped]);
    expect(await ask(as(BOB), desksCall)).toEqual([seen, [403, 'call_assigned_to_another_operator'], [403, 'call_assigned_to_another_operator']]);
    db.workspace_members.find((m) => m.user_id === ANN)!.suspended_at = '2026-12-01T00:00:00Z';
    expect(await ask(as(ANN), chatsCall)).toEqual(thrice(403, 'membership_suspended'));
    expect(await ask(as(LEAD), '00000000-0000-4000-8000-0000000000ff')).toEqual(thrice(404, 'Call session not found'));
  });

  it('nobody in a colleague call, its two members included: these routes do not know it', async () => {
    const call = chatCall({ entry_source: TEAM_CALL_ENTRY_SOURCE, context_type: 'internal' });
    const sid = enter(call, await memberOf(call, ANN, 'internal'));
    enter(call, await memberOf(call, BOB, 'internal'));
    for (const answer of [
      await calls.get(`/api/calls/${call}/screen-share`, as(ANN)),
      await calls.post(`/api/calls/${call}/screen-share`, { sid }, as(ANN)),
      await calls.post(`/api/calls/${call}/screen-share/stop`, { sid, reason: 'stopped' }, as(ANN)),
    ]) expect(answer).toMatchObject({ status: 404, body: { error: 'Call session not found' } });
    expect(shareOf(call)).toBeNull();
    expect(livekit.asked).toEqual([]);
  });
});

describe('what the call widget\'s look brings beside it', () => {
  it('the words of the module, in the page\'s language', async () => {
    const call = deskCall();
    const at = (locale: string) => callWidget.get(`/api/call-widget/calls/${call}/screen-share${locale}`, proof);
    const proof = await widgetVisitor(call);
    const { visitorShareWords } = await import('../../../server/services/widget/visitorWords.js');
    for (const locale of ['fa', 'en', 'de', 'ar']) {
      const { body } = await at(`?locale=${locale}`);
      expect(body).toEqual({ screen_share: viewIs(null), ...visitorShareWords(locale) });
      expect(Object.keys(body.words as object).length).toBeGreaterThan(5);
    }
    expect((await at('')).body).toEqual({ screen_share: viewIs(null), ...visitorShareWords(null) });
    // Only there: the chat has them in its configuration.
    await bothIn(call);
    expect(Object.keys((await callWidget.post(`/api/call-widget/calls/${call}/screen-share`, { sid: people(call)[0].sid }, proof)).body)).toEqual(['screen_share']);
    const other = chatCall();
    expect(Object.keys((await chat.get(`/api/widget/call-invitations/${invitation(other)}/screen-share?workspace_id=${WS}`, await chatVisitor())).body)).toEqual(['screen_share']);
  });
});

it('a page that never came back is found out by the other side\'s next look', async () => {
  const call = deskCall();
  const { visitor } = await bothIn(call);
  await shown(call, visitor);
  aged(call, 31_000);
  leave(call, visitor);
  expect((await calls.get(`/api/calls/${call}/screen-share`, as(ANN))).body).toEqual({ screen_share: viewIs(null) });
  expect(shareOf(call)).toBeNull();
  // And the visitor who is back starts again.
  const again = enter(call, visitorOf(call));
  expect((await callWidget.post(`/api/call-widget/calls/${call}/screen-share`, { sid: again }, await widgetVisitor(call))).status).toBe(200);
});
