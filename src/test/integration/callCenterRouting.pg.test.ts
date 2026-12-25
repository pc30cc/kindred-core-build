// @vitest-environment node
/**
 * Whom a call-centre call goes to, on a real database built by the whole
 * chain, through the postgres-only data layer: the workspace's round robin
 * remembers its last pick, an unanswered pick becomes everyone's after the
 * offer time, and a call in progress handed over is in the line of whoever
 * it went to until they answer or the call ends; nobody taking it, it goes on
 * to everyone, then back to the operator on it, or it ends. The rules themselves are
 * src/test/calls/callCenterRouting.test.ts; this is that PostgreSQL agrees.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { startTestServer, type TestServer } from '../callWidget/callWidgetHttp';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;
type Ring = { agentId: string | null; exceptUserIds?: readonly string[] };

const fake = vi.hoisted(() => ({
  rings: [] as Array<{ agentId: string | null; exceptUserIds?: readonly string[] }>,
  /** Who is in the call's room; null: it does not answer. */
  inRoom: [] as string[] | null,
  closed: [] as string[],
}));

vi.mock('../../../server/services/push/callRing.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/push/callRing.js')>()),
  ringOperators: async (_config: unknown, input: Ring) => { fake.rings.push({ agentId: input.agentId, exceptUserIds: input.exceptUserIds }); },
  cancelRing: async () => {},
}));
vi.mock('../../../server/services/callCenter/realtime.js', () => ({ publishQueueEvent: async () => {}, publishCallEvent: async () => {} }));
vi.mock('../../../server/services/calls/providerResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/calls/providerResolver.js')>()),
  resolveCallProvider: () => ({
    id: 'livekit', revokeParticipant: async () => {},
    closeRoom: async (_config: unknown, room: string) => { fake.closed.push(room); },
    listRoomIdentities: async () => { if (!fake.inRoom) throw new Error('unreachable'); return fake.inRoom; },
  }),
  resolveEffectiveCallProvider: async () => ({ id: 'livekit', provider: {
    createParticipantToken: async (_config: unknown, input: { participantId: string; providerRoomId: string }) => (
      { token: `${input.providerRoomId} for ${input.participantId}`, expiresAt: null, identity: 'operator:ref' }),
  } }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async (req: { authUser?: { id: string } }) => ({ userId: req.authUser?.id, isAdmin: false, role: 'member' }),
}));

suite('call-centre routing on PostgreSQL', { timeout: 60_000 }, () => {
  let chain: FullChainDatabase;
  let config: never;
  let routing: typeof import('../../../server/services/callCenter/routing.js');
  let router: typeof import('../../../server/routes/callCenter.js')['callCenterRouter'];
  const servers = new Map<string, TestServer>();
  const as = (user: string) => {
    if (!servers.has(user)) servers.set(user, startTestServer('/api/call-center', router, config, { authUserId: user }));
    return servers.get(user)!;
  };
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const ws = randomUUID();
  const owner = randomUUID();
  // Sorted, as the rotation goes.
  const [ann, bob, can] = [randomUUID(), randomUUID(), randomUUID()].sort();

  const callRow = (id: string) => one(`SELECT state, assigned_agent_id FROM public.call_sessions WHERE id = $1`, [id]);
  const entryOf = (id: string) => one(
    `SELECT state, assigned_agent_id, offered_to_user_id, accepted_at, metadata, ended_reason FROM public.call_queue_entries WHERE call_session_id = $1`, [id]);

  /** A widget call waiting in the line, routed as `calls/request` does (its visitor session is the call's own id). */
  async function routedCall(): Promise<string> {
    const id = String((await one(
      `INSERT INTO public.call_sessions (workspace_id, provider, call_type, context_type, state, entry_source, initiated_by_type)
       VALUES ($1, 'livekit', 'audio', 'internal', 'pending', 'call_widget', 'visitor') RETURNING id`, [ws])).id);
    await q(
      `INSERT INTO public.call_queue_entries (workspace_id, channel, state, call_session_id, entry_source, visitor_session_id, expires_at)
       VALUES ($1, 'audio', 'queued', $2, 'call_widget', $3, now() + interval '15 minutes')`, [ws, id, id]);
    await routing.routeIncomingCall(config, { workspaceId: ws, callSessionId: id });
    return id;
  }
  /** The call as [user]'s accept leaves it. */
  async function answered(id: string, user: string) {
    await q(`UPDATE public.call_sessions SET state = 'active', assigned_agent_id = $2, connected_at = now() - interval '1 minute' WHERE id = $1`, [id, user]);
    await q(`UPDATE public.call_queue_entries SET state = 'accepted', assigned_agent_id = $2, offered_to_user_id = $2, accepted_at = now() - interval '1 minute' WHERE call_session_id = $1`, [id, user]);
  }
  async function desk(user: string) {
    const { status, body } = await as(user).get<{ queue: Row[]; handed_over: Row[] }>(`/api/call-center/queue?workspaceId=${ws}`);
    expect(status).toBe(200);
    return { queue: body.queue.map((r) => r.call_session_id), handed: body.handed_over.map((r) => r.call_session_id) };
  }

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `cc_routing_${Date.now()}`);
    for (const [id, name] of [[owner, 'Owner'], [ann, 'Ann'], [bob, 'Bob'], [can, 'Can']]) {
      await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, $2, $3)`, [id, `p-${id.slice(0, 8)}@test.local`, name]);
    }
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`INSERT INTO public.workspace_members (workspace_id, user_id, role)
             VALUES ($1, $2, 'owner'), ($1, $3, 'agent'), ($1, $4, 'agent'), ($1, $5, 'agent') ON CONFLICT DO NOTHING`, [ws, owner, ann, bob, can]);
    await q(`INSERT INTO public.call_center_settings (workspace_id, enabled, public_key, routing_mode)
             VALUES ($1, true, $2, 'round_robin')
             ON CONFLICT (workspace_id) DO UPDATE SET routing_mode = 'round_robin'`, [ws, `cck_${ws.slice(0, 8)}`]);
    for (const user of [ann, bob, can]) {
      await q(`INSERT INTO public.call_center_agent_presence (workspace_id, user_id, status) VALUES ($1, $2, 'available')`, [ws, user]);
    }
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig() as never;
    routing = await import('../../../server/services/callCenter/routing.js');
    router = (await import('../../../server/routes/callCenter.js')).callCenterRouter;
  }, 600_000);

  afterAll(async () => {
    for (const s of servers.values()) s.close();
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => {
    await q(`DELETE FROM public.call_queue_entries WHERE workspace_id = $1`, [ws]);
    await q(`DELETE FROM public.call_sessions WHERE workspace_id = $1`, [ws]);
    fake.rings.length = 0;
    fake.closed.length = 0;
    fake.inRoom = [];
  });

  it('the overview counts how today\'s calls were served', async () => {
    const call = (state: string, seconds: number | null, connected = seconds !== null) => q(
      `INSERT INTO public.call_sessions (workspace_id, provider, call_type, context_type, state, entry_source, initiated_by_type, connected_at, duration_seconds)
       VALUES ($1, 'livekit', 'audio', 'internal', $2, 'call_widget', 'visitor', CASE WHEN $4 THEN now() END, $3)`, [ws, state, seconds, connected]);
    await call('ended', 200); await call('ended', 280); await call('active', null, true);
    await call('missed', null); await call('ended', 0, false); await call('pending', null);
    const { status, body } = await as(ann).get<Row>(`/api/call-center/overview?workspaceId=${ws}`);
    expect(status).toBe(200);
    expect(body).toMatchObject({ today_calls: 6, answered_today: 3, answer_rate: 60, avg_handle_seconds: 240 });
  });

  it('round robin without a department takes turns', async () => {
    const picks = [];
    for (let i = 0; i < 4; i++) picks.push((await callRow(await routedCall())).assigned_agent_id);
    expect(picks).toEqual([ann, bob, can, ann]);
  });

  it('an unanswered pick is everyone\'s after the offer time, once', async () => {
    const id = await routedCall();
    expect(await routing.passOnUnansweredPicks(config)).toBe(0);
    await q(`UPDATE public.call_queue_entries SET last_routing_at = now() - interval '26 seconds' WHERE call_session_id = $1`, [id]);
    expect(await routing.passOnUnansweredPicks(config)).toBe(1);
    expect(await routing.passOnUnansweredPicks(config)).toBe(0);
    expect(await callRow(id)).toMatchObject({ state: 'pending', assigned_agent_id: null });
    expect(await entryOf(id)).toMatchObject({ state: 'queued', assigned_agent_id: null, metadata: { round_robin_pick: ann } });
    expect(fake.rings).toEqual([{ agentId: ann, exceptUserIds: undefined }, { agentId: null, exceptUserIds: [ann] }]);
    // The rotation goes on after the pick, whoever answers this one.
    expect((await callRow(await routedCall())).assigned_agent_id).toBe(bob);
  });

  it('a call in progress handed over: on the colleague\'s desk only, untouched by the ticker, gone when the call ends', async () => {
    const id = await routedCall();
    await answered(id, ann);
    const r = await as(ann).post<Row>(`/api/call-center/calls/${id}/transfer?workspaceId=${ws}`, { to_agent_id: bob });
    expect(r.status).toBe(200);
    expect(await entryOf(id)).toMatchObject({ state: 'offered', assigned_agent_id: bob, offered_to_user_id: bob });
    expect((await entryOf(id)).accepted_at).not.toBeNull();
    expect(await desk(bob)).toEqual({ queue: [], handed: [id] });
    for (const other of [ann, can]) expect(await desk(other)).toEqual({ queue: [], handed: [] });

    const { reapStaleOffers, expireStaleEntries } = await import('../../../server/services/calls/queue.js');
    await q(`UPDATE public.call_queue_entries SET last_routing_at = now() - interval '5 minutes' WHERE call_session_id = $1`, [id]);
    expect(await routing.passOnUnansweredPicks(config)).toBe(0);
    expect(await reapStaleOffers(config)).toEqual({ requeued: 0, missed: 0 });
    expect(await expireStaleEntries(config)).toBe(0);

    const { endCallSession } = await import('../../../server/services/calls/endSession.js');
    expect((await endCallSession(config, { callId: id, reason: 'visitor_ended', endedBy: 'visitor' })).ok).toBe(true);
    expect(await entryOf(id)).toMatchObject({ state: 'cancelled', ended_reason: 'call_ended' });
    expect(await desk(bob)).toEqual({ queue: [], handed: [] });
  });

  it('an offer nobody took goes back to the line by its own offer time, as the database holds it', async () => {
    const { offerEntry, reapStaleOffers } = await import('../../../server/services/calls/queue.js');
    const id = await routedCall();
    const { id: entryId } = await one(`SELECT id FROM public.call_queue_entries WHERE call_session_id = $1`, [id]);
    const offer = await offerEntry(config, entryId as string, ann);
    expect(await reapStaleOffers(config)).toEqual({ requeued: 0, missed: 0 });
    // To the microsecond, which a JavaScript date does not hold.
    await q(`UPDATE public.call_queue_entries SET last_offer_expires_at = date_trunc('second', now()) - interval '1 second' + interval '123456 microseconds'
              WHERE id = $1`, [offer.id]);
    expect(await reapStaleOffers(config)).toEqual({ requeued: 1, missed: 0 });
    expect(await entryOf(id)).toMatchObject({ state: 'queued', offered_to_user_id: null });
  });

  it('a visitor who is in the line again for a newer call: the hand-over stands, and that call keeps its place', async () => {
    const id = await routedCall();
    await answered(id, ann);
    const newer = await routedCall();
    await q(`UPDATE public.call_queue_entries SET visitor_session_id = $2 WHERE call_session_id = $1`, [newer, id]);
    const r = await as(ann).post<Row>(`/api/call-center/calls/${id}/transfer?workspaceId=${ws}`, { to_agent_id: bob });
    expect(r.status).toBe(200);
    expect(await callRow(id)).toMatchObject({ state: 'active', assigned_agent_id: bob });
    expect(await entryOf(id)).toMatchObject({ state: 'accepted', assigned_agent_id: bob });
    expect(await entryOf(newer)).toMatchObject({ state: 'queued' });
    // Bob did not answer, whatever the line could not say: Ann is still the one on it.
    expect((await as(owner).post<Row>(`/api/call-center/calls/${id}/transfer?workspaceId=${ws}`, { to_agent_id: can })).status).toBe(200);
    expect(await one(`SELECT assigned_agent_id, transfer_from_agent_id FROM public.call_sessions WHERE id = $1`, [id]))
      .toEqual({ assigned_agent_id: can, transfer_from_agent_id: ann });
  });

  it('the operator on a call lost their place: it is in the line of everyone else, and ends if it is from a chat', async () => {
    const { takeMemberOutOfCalls } = await import('../../../server/services/calls/memberCalls.js');
    const id = await routedCall();
    await answered(id, ann);
    const chat = String((await one(
      `INSERT INTO public.call_sessions (workspace_id, provider, provider_room_id, call_type, context_type, state, initiated_by, initiated_by_type)
       VALUES ($1, 'livekit', 'room-chat', 'audio', 'conversation', 'active', $2, 'operator') RETURNING id`, [ws, ann])).id);
    fake.rings.length = 0;
    await takeMemberOutOfCalls(config, ann, ws);
    expect(await one(`SELECT state, assigned_agent_id, transfer_from_agent_id FROM public.call_sessions WHERE id = $1`, [id]))
      .toEqual({ state: 'active', assigned_agent_id: null, transfer_from_agent_id: null });
    expect(await entryOf(id)).toMatchObject({ state: 'queued', assigned_agent_id: null, offered_to_user_id: null });
    expect((await entryOf(id)).accepted_at).not.toBeNull();
    expect(await desk(bob)).toEqual({ queue: [id], handed: [] });
    expect(fake.rings).toEqual([{ agentId: null, exceptUserIds: [ann] }]);
    expect(await one(`SELECT state, ended_by, end_reason FROM public.call_sessions WHERE id = $1`, [chat]))
      .toEqual({ state: 'ended', ended_by: 'system', end_reason: 'system_ended' });
    // What the server did is in the calls' records: routed on arrival and now, ended.
    const events = async (call: string) => (await q(`SELECT event_type, actor_type FROM public.call_events WHERE call_session_id = $1 ORDER BY created_at`, [call]))
      .map((e) => `${e.event_type} ${e.actor_type}`);
    expect(await events(id)).toEqual(['call_routed internal', 'call_routed internal']);
    expect(await events(chat)).toEqual(['ended internal']);
  });

  describe('a call in progress handed over that nobody takes', () => {
    /** Ann's call, one minute in with the visitor, handed to Bob [seconds] ago. */
    async function handedToBob(seconds: number): Promise<string> {
      const id = await routedCall();
      await answered(id, ann);
      await q(`UPDATE public.call_sessions SET provider_room_id = $2 WHERE id = $1`, [id, `room-${id}`]);
      expect((await as(ann).post<Row>(`/api/call-center/calls/${id}/transfer?workspaceId=${ws}`, { to_agent_id: bob })).status).toBe(200);
      await waited(id, seconds);
      fake.rings.length = 0;
      return id;
    }
    const waited = (id: string, seconds: number) => q(
      `UPDATE public.call_queue_entries SET last_routing_at = now() - make_interval(secs => $2::int) WHERE call_session_id = $1`, [id, seconds]);
    const pass = async () => (await import('../../../server/services/callCenter/handOvers.js')).moveOnHandedOverCalls(config);
    const identity = async (id: string, user: string) => (await import('../../../server/services/calls/operatorIdentity.js'))
      .memberParticipantIdentity(config, id, 'operator', user);
    const holder = (id: string) => one(`SELECT state, assigned_agent_id, transfer_from_agent_id FROM public.call_sessions WHERE id = $1`, [id]);

    it('after 45 seconds it is everyone\'s who can take it', async () => {
      const id = await handedToBob(40);
      expect(await pass()).toBe(0);
      expect(await desk(bob)).toEqual({ queue: [], handed: [id] });
      await waited(id, 46);
      expect(await pass()).toBe(1);
      expect(await holder(id)).toEqual({ state: 'active', assigned_agent_id: null, transfer_from_agent_id: ann });
      for (const user of [bob, can]) expect(await desk(user)).toEqual({ queue: [id], handed: [] });
      expect(await desk(ann)).toEqual({ queue: [], handed: [] });
      expect(fake.rings).toEqual([{ agentId: null, exceptUserIds: [bob, ann] }]);
      expect(await pass()).toBe(0);
    });

    it('the colleague can refuse it, which is the same at once; nobody else can', async () => {
      const id = await handedToBob(1);
      expect((await as(ann).post<Row>(`/api/call-center/calls/${id}/reject?workspaceId=${ws}`, {})).status).toBe(403);
      const refusal = (await as(bob).post<Row>(`/api/call-center/calls/${id}/reject?workspaceId=${ws}`, {})).body;
      expect(refusal).toEqual({ ok: true, offered_since: expect.any(String) });
      // The moment the others' offer carries: the refuser's desk knows it by that.
      const line = (await as(bob).get<{ queue: Row[] }>(`/api/call-center/queue?workspaceId=${ws}`)).body.queue;
      expect(line.map((e) => [e.call_session_id, Date.parse(String(e.last_routing_at))])).toEqual([[id, Date.parse(String(refusal.offered_since))]]);
      expect(await holder(id)).toEqual({ state: 'active', assigned_agent_id: null, transfer_from_agent_id: ann });
      expect(await desk(can)).toEqual({ queue: [id], handed: [] });
      // One they are on is not refused.
      await answered(id, bob);
      expect((await as(bob).post<Row>(`/api/call-center/calls/${id}/reject?workspaceId=${ws}`, {})).status).toBe(409);
      expect(await holder(id)).toMatchObject({ state: 'active', assigned_agent_id: bob });
    });

    it('until somebody takes it, the operator who handed it over comes back to it, and the offer goes on', async () => {
      const id = await handedToBob(1);
      const back = (user: string) => as(user).post<Row>(`/api/call-center/calls/${id}/accept?workspaceId=${ws}`, { takeover: false });
      const stillOn = async (user: string) => (await as(user).get<{ still_on: Row[] }>(`/api/call-center/queue?workspaceId=${ws}`))
        .body.still_on.map((r) => r.call_session_id);
      const asItWas = async () => ({ call: await holder(id), entry: await entryOf(id) });
      expect(await stillOn(ann)).toEqual([id]);
      for (const other of [bob, can]) expect(await stillOn(other)).toEqual([]);
      // Offered to one colleague, then to everyone: she is in the room again, nothing else changes.
      for (const step of ['offered', 'queued']) {
        if (step === 'queued') { await waited(id, 46); await pass(); }
        const before = await asItWas();
        expect(before.entry.state).toBe(step);
        const r = await back(ann);
        expect([r.status, r.body.token]).toEqual([200, `room-${id} for ${ann}`]);
        expect(await asItWas()).toEqual(before);
      }
      // A colleague is on it: hers no more.
      await answered(id, bob);
      expect(await stillOn(ann)).toEqual([]);
      expect(await back(ann)).toMatchObject({ status: 409, body: { error: 'call_already_accepted' } });
      expect(await holder(id)).toMatchObject({ assigned_agent_id: bob });
    });

    it('60 seconds later the operator still on it keeps it', async () => {
      const id = await handedToBob(46);
      await pass();
      await waited(id, 61);
      fake.inRoom = ['visitor:v1', await identity(id, ann)];
      expect(await pass()).toBe(1);
      expect(await holder(id)).toEqual({ state: 'active', assigned_agent_id: ann, transfer_from_agent_id: null });
      expect(await entryOf(id)).toMatchObject({ state: 'accepted', assigned_agent_id: ann, offered_to_user_id: ann });
      expect(await desk(bob)).toEqual({ queue: [], handed: [] });
      expect(fake.closed).toEqual([]);
    });

    it('with nobody on it, it ends with the minutes the visitor talked, a missed call for their widget', async () => {
      const id = await handedToBob(46);
      await pass();
      await waited(id, 61);
      // A room that does not answer, and a lead who is in it: a later pass.
      fake.inRoom = null;
      expect(await pass()).toBe(0);
      fake.inRoom = ['visitor:v1', await identity(id, owner)];
      expect(await pass()).toBe(0);
      expect(await holder(id)).toMatchObject({ state: 'active', assigned_agent_id: null });
      fake.inRoom = ['visitor:v1'];
      expect(await pass()).toBe(1);
      const call = await one(`SELECT state, ended_by, end_reason, duration_seconds, metadata FROM public.call_sessions WHERE id = $1`, [id]);
      expect(call).toMatchObject({ state: 'ended', ended_by: 'system', end_reason: 'system_ended' });
      expect(Number(call.duration_seconds)).toBeGreaterThanOrEqual(60);
      const { isUnansweredHandOver } = await import('../../../server/services/callCenter/handOvers.js');
      expect(isUnansweredHandOver(call)).toBe(true);
      expect(fake.closed).toEqual([`room-${id}`]);
      expect(await entryOf(id)).toMatchObject({ state: 'cancelled' });
    });

    it('a colleague who answers keeps it', async () => {
      const id = await handedToBob(46);
      await pass();
      await waited(id, 61);
      // Their accept has claimed it, and is making their token.
      await q(`UPDATE public.call_sessions SET assigned_agent_id = $2 WHERE id = $1`, [id, can]);
      expect(await pass()).toBe(0);
      expect(await holder(id)).toMatchObject({ state: 'active', assigned_agent_id: can });
    });
  });
});
