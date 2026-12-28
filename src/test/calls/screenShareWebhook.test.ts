// @vitest-environment node
/**
 * What LiveKit's webhook does to a shown screen (docs/visitor-widget/P7.md
 * §6.3): who joined or left, a screen published or gone, a recording that
 * runs. Events come late, twice and out of order, so each case also asks what
 * an old one leaves of a newer share. The real handler, service and provider
 * over ./screenShareHarness.ts; the last group sends them signed, over HTTP.
 */
import { createHash } from 'node:crypto';
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import express from 'express';
import jwt from 'jsonwebtoken';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@supabase/supabase-js', async () => (await import('./screenShareHarness')).supabaseJsModule);
vi.mock('../../../server/supabase.js', async () => (await import('./screenShareHarness')).supabaseModule);
vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('./screenShareHarness')).livekitModule(await real()));

import {
  ANN, BOB, CONFIG, STARTS, WS, asks, bothIn, chatCall, config, db, deskCall, enter, freshWorld, leave, livekit, mayShow, memberOf, people, personOf, publishScreen,
  roomOf, rowOf, share, shareOf, shown, toldOf, visitorOf, world, type Source,
} from './screenShareHarness';
import type { LiveKitWebhookEvent } from '../../../server/routes/livekitWebhook';

const { applyEvent, livekitWebhookRouter } = await import('../../../server/routes/livekitWebhook.js');
const { TEAM_CALL_ENTRY_SOURCE } = await import('../../../server/services/calls/teamCall.js');

const ALL: Source[] = ['CAMERA', 'MICROPHONE', 'SCREEN_SHARE', 'SCREEN_SHARE_AUDIO'];
const SCREEN = { sid: 'TR_1', type: 'VIDEO', source: 'SCREEN_SHARE' };
let events = 0;
/** A webhook about somebody in the call's room, as they are there now. */
function told(event: string, call: string, sid: string | null, more: Partial<LiveKitWebhookEvent> = {}): LiveKitWebhookEvent {
  const one = sid ? personOf(call, sid) : null;
  return {
    event, id: `EV_${++events}`, room: { name: roomOf(call) },
    ...(one ? { participant: { sid: one.sid, identity: one.identity, ...(event === 'participant_joined' ? { attributes: one.attributes, permission: { canPublishSources: one.sources } } : {}) } } : {}),
    ...more,
  };
}
const hears = (ev: LiveKitWebhookEvent) => applyEvent(config, ev);
const stopped = (call: string) => toldOf(call).filter((line) => line[0] === 'screen_share_stopped');
let logged: string[] = [];

beforeEach(async () => {
  logged = [];
  for (const level of ['warn', 'error'] as const) vi.spyOn(console, level).mockImplementation((...said: unknown[]) => { logged.push(said.map(String).join(' ')); });
  await freshWorld();
});

/** A running share of the visitor with ANN looking on; LiveKit was asked nothing yet. */
async function sharing(call = chatCall(), { live = true } = {}) {
  const who = await bothIn(call);
  const claimed = await shown(call, who.visitor, { live });
  return { call, ...who, claimed };
}

describe('a screen in the room', () => {
  it.each([['SCREEN_SHARE'], [3]])('its holder\'s (source %s) is live from then on, and stays theirs', async (source) => {
    const { call, visitor, claimed } = await sharing(undefined, { live: false });
    expect(await hears(told('track_published', call, visitor, { track: { ...SCREEN, source } }))).toEqual({ applied: true });
    expect(shareOf(call)).toEqual({ ...claimed, state: 'live' });
    expect(mayShow(call)).toEqual([visitorOf(call)]);
    // Told again, there is nothing left to do.
    livekit.asked.length = 0;
    await hears(told('track_published', call, visitor, { track: { ...SCREEN, source } }));
    expect(livekit.asked).toEqual([]);
  });

  it('one that is gone again by the time it is told is not live', async () => {
    const { call, visitor } = await sharing(undefined, { live: false });
    const late = told('track_published', call, visitor, { track: SCREEN });
    personOf(call, visitor).tracks = [];
    await hears(late);
    expect(shareOf(call)).toMatchObject({ state: 'granted' });
  });

  it('one that ended while the room was looked at does not make the next one live', async () => {
    const { call, visitor, operator } = await sharing(undefined, { live: false });
    const next = { v: 1, id: '11111111-0000-4000-8000-000000000001', side: 'operator', identity: personOf(call, operator).identity, sid: operator, state: 'granted', at: new Date().toISOString() };
    livekit.after.ListParticipants = () => { rowOf(call).screen_share = next; };
    await hears(told('track_published', call, visitor, { track: SCREEN }));
    expect(shareOf(call)).toEqual(next);
  });

  it.each([
    ['a chat\'s call', () => chatCall()],
    ['a call of the call center', () => deskCall()],
    ['a colleague call', () => chatCall({ entry_source: TEAM_CALL_ENTRY_SOURCE, context_type: 'internal' })],
  ])('one nobody let them show loses the right to it, in %s', async (_name, make) => {
    const call = make();
    const sid = enter(call, await memberOf(call, BOB), { sources: [...ALL], attributes: {} });
    enter(call, visitorOf(call));
    publishScreen(call, sid);
    expect(await hears(told('track_published', call, sid, { track: SCREEN }))).toEqual({ applied: true });
    expect(mayShow(call)).toEqual([]);
    expect(personOf(call, sid).tracks).toEqual([]);
    expect(personOf(call, sid).sources).toEqual(['CAMERA', 'MICROPHONE']);
    expect(toldOf(call)).toEqual([]);
  });

  it('and so does a second one beside the holder\'s, which goes on', async () => {
    const { call, operator, claimed } = await sharing();
    personOf(call, operator).sources = [...ALL];
    publishScreen(call, operator);
    await hears(told('track_published', call, operator, { track: SCREEN }));
    expect(mayShow(call)).toEqual([visitorOf(call)]);
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
  });

  it('gone from the room it is over, whoever took it away', async () => {
    const { call, visitor } = await sharing();
    const gone = told('track_unpublished', call, visitor, { track: SCREEN });
    personOf(call, visitor).tracks = [];
    expect(await hears(gone)).toEqual({ applied: true });
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(stopped(call)).toEqual([['screen_share_stopped', 'internal', { side: 'visitor', reason: 'source_ended' }]]);
    // And told once more it ends nothing again.
    livekit.asked.length = 0;
    await hears({ ...gone, id: 'EV_again' });
    expect(livekit.asked).toEqual([]);
    expect(stopped(call)).toHaveLength(1);
  });

  it('is not over while another picture of it is there, before its first one, or for a track of another connection', async () => {
    const { call, visitor, operator, claimed } = await sharing();
    await hears(told('track_unpublished', call, visitor, { track: SCREEN }));
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    personOf(call, visitor).tracks = [];
    await hears({ ...told('track_unpublished', call, visitor, { track: SCREEN }), participant: { sid: 'PA_before', identity: visitorOf(call) } });
    await hears(told('track_unpublished', call, operator, { track: SCREEN }));
    rowOf(call).screen_share = { ...claimed, state: 'granted' };
    await hears(told('track_unpublished', call, visitor, { track: SCREEN }));
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    expect(mayShow(call)).toEqual([visitorOf(call)]);
  });

  it('cameras, microphones and a screen\'s sound are no screen, and ask nothing', async () => {
    const { call, visitor } = await sharing();
    world.callReads = 0;
    for (const event of ['track_published', 'track_unpublished']) {
      for (const track of [{ source: 'CAMERA' }, { source: 'MICROPHONE' }, { source: 'SCREEN_SHARE_AUDIO' }, { source: 1 }, {}, undefined]) {
        expect(await hears(told(event, call, visitor, { track }))).toEqual({ applied: false, reason: 'unhandled_event_type' });
      }
    }
    expect(livekit.asked).toEqual([]);
    // The one read each event has always cost: which call it is about.
    expect(world.callReads).toBe(12);
    expect(shareOf(call)).not.toBeNull();
  });
});

describe('somebody left', () => {
  it('the holder: the screen goes with them', async () => {
    const { call, visitor } = await sharing();
    const gone = told('participant_left', call, visitor);
    leave(call, visitor);
    await hears(gone);
    expect(shareOf(call)).toBeNull();
    expect(stopped(call)).toEqual([['screen_share_stopped', 'internal', { side: 'visitor', reason: 'left' }]]);
  });

  it('the holder, for a new connection of theirs: it has not claimed the screen, and gets no right to it either', async () => {
    const { call, visitor } = await sharing();
    const replaced = told('participant_left', call, visitor);
    // LiveKit renewed their token while they showed: they come back with the right.
    const again = enter(call, visitorOf(call), { sources: [...ALL] });
    await hears({ ...replaced, participant: { ...replaced.participant, disconnectReason: 'DUPLICATE_IDENTITY' } });
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(stopped(call)).toHaveLength(1);
    // They are in the call as before: nothing else of the event was applied.
    expect(db.call_participants.filter((p) => p.left_at)).toEqual([]);
    // Then the join is told, as LiveKit says it: with the right it came in with.
    await hears({ ...told('participant_joined', call, again), participant: { sid: again, identity: visitorOf(call), attributes: STARTS, permission: { canPublishSources: ALL } } });
    expect(mayShow(call)).toEqual([]);
    expect(stopped(call)).toHaveLength(1);
  });

  it('the last one who could see it: it is shown to nobody', async () => {
    const { call, operator } = await sharing();
    const gone = told('participant_left', call, operator);
    leave(call, operator);
    await hears(gone);
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(stopped(call)[0][2]).toEqual({ side: 'visitor', reason: 'left' });
  });

  it('one of several who see it, or a connection somebody replaced: it goes on', async () => {
    const { call, operator, claimed } = await sharing();
    enter(call, await memberOf(call, BOB, 'admin'));
    const gone = told('participant_left', call, operator);
    leave(call, operator);
    await hears(gone);
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    // The operator is back, and the end of the first connection comes only now.
    enter(call, await memberOf(call, ANN));
    await hears({ ...gone, participant: { ...gone.participant, disconnectReason: 2 } });
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    expect(mayShow(call)).toEqual([visitorOf(call)]);
  });

  it('an earlier connection of the holder, told late: the share of the new one goes on', async () => {
    const { call, visitor } = await sharing();
    const late = told('participant_left', call, visitor);
    const again = enter(call, visitorOf(call));
    await (await share()).claimShare(config, call, { side: 'visitor' }, again);
    const newer = shareOf(call)!;
    await hears(late);
    expect(shareOf(call)).toMatchObject({ id: newer.id, sid: again });
    expect(mayShow(call)).toEqual([visitorOf(call)]);
  });
});

describe('somebody joined', () => {
  it('on an app that would draw the screen as a camera: the screen is shown no more', async () => {
    const { call } = await sharing();
    const phone = enter(call, await memberOf(call, BOB, 'admin'), { attributes: {} });
    await hears(told('participant_joined', call, phone));
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(stopped(call)).toEqual([['screen_share_stopped', 'internal', { side: 'visitor', reason: 'viewer' }]]);
  });

  it('on a page that knows sharing: it goes on, and they see it', async () => {
    const { call, claimed } = await sharing();
    await hears(told('participant_joined', call, enter(call, await memberOf(call, BOB, 'admin'))));
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    expect(livekit.methods()).toEqual(['ListParticipants']);
  });

  it('the holder, on another connection: the screen of the first one is over', async () => {
    const { call } = await sharing();
    await hears(told('participant_joined', call, enter(call, visitorOf(call), { sources: [...ALL] })));
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(stopped(call)[0][2]).toEqual({ side: 'visitor', reason: 'left' });
  });

  it('an earlier connection of the holder, told late, or theirs once more: nothing happens to the share', async () => {
    const { call, visitor, claimed } = await sharing();
    const same = told('participant_joined', call, visitor);
    await hears(same);
    await hears({ ...same, participant: { ...same.participant, sid: 'PA_before', permission: { canPublishSources: ALL } } });
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    expect(mayShow(call)).toEqual([visitorOf(call)]);
  });

  it.each([
    ['a chat\'s call', () => chatCall()],
    ['a colleague call', () => chatCall({ entry_source: TEAM_CALL_ENTRY_SOURCE, context_type: 'internal' })],
  ])('with the right to show and no claim: the right alone is taken back, in %s', async (_name, make) => {
    for (const given of [ALL, [1, 2, 3, 4]]) {
      const call = make();
      const back = enter(call, await memberOf(call, ANN, 'internal'), { sources: [...ALL] });
      await hears({ ...told('participant_joined', call, back), participant: { sid: back, identity: personOf(call, back).identity, permission: { canPublishSources: given } } });
      expect(mayShow(call), JSON.stringify(given)).toEqual([]);
      expect(livekit.methods()).not.toContain('ListParticipants');
      expect(toldOf(call)).toEqual([]);
    }
  });

  it('as everybody does: with nobody showing, LiveKit is asked nothing', async () => {
    const call = chatCall();
    const { visitor, operator } = await bothIn(call);
    for (const sid of [visitor, operator]) await hears(told('participant_joined', call, sid));
    // Before the event types carried a permission.
    await hears({ ...told('participant_joined', call, visitor), participant: { sid: visitor, identity: visitorOf(call) } });
    for (const sid of [visitor, operator]) await hears(told('participant_left', call, sid));
    expect(livekit.asked).toEqual([]);
    expect(db.call_participants).toHaveLength(2);
  });

  it('one who lost their place meanwhile is put out, and their screen with them', async () => {
    const call = deskCall();
    const { visitor } = await bothIn(call);
    const bob = await memberOf(call, BOB);
    const sid = enter(call, bob);
    await shown(call, sid, { who: asks(BOB) });
    db.workspace_members.find((m) => m.user_id === BOB)!.suspended_at = '2026-12-01T00:00:00Z';
    await hears(told('participant_joined', call, sid));
    expect(people(call).map((p) => p.sid)).not.toContain(sid);
    expect(shareOf(call)).toBeNull();
    // ANN's place is hers, and so is the visitor's.
    expect(people(call).map((p) => p.sid)).toContain(visitor);
  });
});

describe('a recording that runs', () => {
  const egress = (call: string): LiveKitWebhookEvent => ({ event: 'egress_started', id: `EV_${++events}`, egressInfo: { egressId: 'EG_1', roomName: roomOf(call), status: 'EGRESS_ACTIVE' } });

  it('although a screen is shown: the screen goes, the recording stays', async () => {
    const { call } = await sharing(deskCall());
    expect(await hears(egress(call))).toEqual({ applied: true });
    expect(rowOf(call).recording_state).toBe('recording');
    expect(shareOf(call)).toBeNull();
    expect(mayShow(call)).toEqual([]);
    expect(stopped(call)).toEqual([['screen_share_stopped', 'internal', { side: 'visitor', reason: 'recording' }]]);
  });

  it('told after it was over: the screen shown since goes on', async () => {
    const { call, claimed } = await sharing(deskCall());
    db.call_recordings.push({ id: 'r1', call_session_id: call, workspace_id: WS, provider_recording_id: 'EG_1', metadata: { status: 'EGRESS_COMPLETE' } });
    rowOf(call).recording_state = 'available';
    await hears(egress(call));
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
    // And one that is being saved records nothing of it either.
    db.call_recordings[0].metadata = { status: 'recording' };
    rowOf(call).recording_state = 'finalizing';
    await hears(egress(call));
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
  });
});

describe('when LiveKit or the database does not answer', () => {
  it('a room that cannot be asked ends nothing that may still be shown', async () => {
    const { call, visitor, operator, claimed } = await sharing();
    livekit.fails.ListParticipants = 'unavailable';
    const phone = enter(call, await memberOf(call, BOB, 'admin'), { attributes: {} });
    await hears(told('participant_joined', call, phone));
    await hears(told('participant_left', call, operator));
    await hears(told('track_unpublished', call, visitor, { track: SCREEN }));
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
  });

  it('a right that could not be taken back leaves the share on the row: the next one ends it', async () => {
    const { call, visitor } = await sharing();
    const gone = told('participant_left', call, visitor);
    livekit.fails.UpdateParticipant = 'unavailable';
    await hears(gone);
    expect(shareOf(call)).not.toBeNull();
    // What the event means for the call was applied all the same.
    expect(db.call_events.map((e) => e.event_type)).toContain('lk.participant_left');
    livekit.fails = {};
    leave(call, visitor);
    expect(await (await share()).viewShare(config, (await (await share()).readShareCall(config, call))!, asks(ANN))).toMatchObject({ holder: 'visitor' });
    rowOf(call).screen_share = { ...shareOf(call), at: new Date(Date.now() - 31_000).toISOString() };
    expect(await (await share()).viewShare(config, (await (await share()).readShareCall(config, call))!, asks(ANN))).toMatchObject({ holder: null });
  });

  it('no log names who it was about', async () => {
    const { call, visitor, operator } = await sharing();
    livekit.fails = { UpdateParticipant: 'unavailable', ListParticipants: 'unavailable' };
    await hears(told('participant_left', call, visitor));
    await hears(told('participant_joined', call, operator, { participant: { sid: operator, identity: await memberOf(call, ANN), permission: { canPublishSources: ALL } } }));
    const said = logged.filter((line) => line.startsWith('[screen-share]')).join('\n');
    expect(said).toContain(call);
    for (const secret of ['visitor:', 'operator:', 'PA_', ANN]) expect(said, secret).not.toContain(secret);
  });
});

describe('over HTTP, signed as LiveKit signs it', () => {
  const app = express();
  app.use((req, _res, next) => { (req as unknown as { serverConfig: object }).serverConfig = CONFIG; next(); });
  app.use('/webhook', livekitWebhookRouter);
  const server = http.createServer(app).listen(0);
  afterAll(() => { server.close(); });

  function deliver(ev: LiveKitWebhookEvent): Promise<{ status: number; body: Record<string, unknown> }> {
    const body = JSON.stringify(ev);
    const signed = jwt.sign({ sha256: createHash('sha256').update(body).digest('base64') }, 'secret-of-this-test', { algorithm: 'HS256', issuer: 'k', expiresIn: 60 });
    return new Promise((resolve, reject) => {
      const req = http.request({
        agent: false, host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/webhook', method: 'POST',
        headers: { authorization: signed, 'content-type': 'application/webhook+json', 'content-length': String(Buffer.byteLength(body)) },
      }, (res) => {
        let text = '';
        res.on('data', (c) => { text += c; });
        res.on('end', () => resolve({ status: res.statusCode ?? 0, body: JSON.parse(text) }));
      });
      req.on('error', reject);
      req.end(body);
    });
  }

  it('a screen\'s event that could not be applied is brought again; one that was is not', async () => {
    const { call, visitor } = await sharing(undefined, { live: false });
    const ev = told('track_published', call, visitor, { track: SCREEN });
    livekit.during.ListParticipants = () => { world.down.add('call_sessions'); };
    expect(await deliver(ev)).toMatchObject({ status: 500, body: { error: 'apply_error' } });
    expect(shareOf(call)).toMatchObject({ state: 'granted' });
    world.down.clear();
    expect(await deliver(ev)).toEqual({ status: 200, body: { ok: true, applied: true } });
    expect(shareOf(call)).toMatchObject({ state: 'live' });
    expect(await deliver(ev)).toEqual({ status: 200, body: { ok: true, dedup: true } });
  });

  it('one whose foreign screen could not be taken away is brought again too', async () => {
    const call = chatCall();
    const sid = enter(call, visitorOf(call), { sources: [...ALL] });
    publishScreen(call, sid);
    const ev = told('track_published', call, sid, { track: SCREEN });
    livekit.fails.UpdateParticipant = 'unavailable';
    expect((await deliver(ev)).status).toBe(500);
    livekit.fails = {};
    expect((await deliver(ev)).status).toBe(200);
    expect(mayShow(call)).toEqual([]);
  });

  it('somebody who left has left, whatever became of the screen', async () => {
    const { call, visitor } = await sharing();
    await deliver(told('participant_joined', call, visitor));
    const gone = told('participant_left', call, visitor);
    leave(call, visitor);
    livekit.fails.UpdateParticipant = 'unavailable';
    expect(await deliver(gone)).toMatchObject({ status: 200, body: { applied: true } });
    expect(db.call_participants.find((p) => p.provider_participant_id === visitorOf(call))!.left_at).toBeTruthy();
  });

  it('nothing is taken from one that is not signed', async () => {
    const { call, visitor, claimed } = await sharing();
    const body = JSON.stringify(told('participant_left', call, visitor));
    const status = await new Promise((resolve, reject) => {
      const req = http.request({ agent: false, host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: '/webhook', method: 'POST', headers: { 'content-length': String(Buffer.byteLength(body)) } }, (res) => { res.resume(); resolve(res.statusCode); });
      req.on('error', reject);
      req.end(body);
    });
    expect(status).toBe(401);
    expect(shareOf(call)).toMatchObject({ id: claimed.id });
  });
});
