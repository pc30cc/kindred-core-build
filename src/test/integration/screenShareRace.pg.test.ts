// @vitest-environment node
/**
 * Who has a call when two want it at once (docs/visitor-widget/P7.md §6.1 to
 * §6.4), on a database built by the whole chain, through the postgres-only
 * data layer: a screen and a recording, two screens, a screen and the end of
 * the call, a late end and a newer screen. The rules themselves are
 * src/test/calls/screenShareService.test.ts and screenShareRecording.test.ts;
 * this is that PostgreSQL decides as they say, and what a share writes is
 * something its tables take.
 *
 * Nothing here waits for luck: the test holds the call's row, both writers
 * read it and wait to write it in a known order, and both orders are tried.
 * LiveKit is ../calls/screenShareHarness.ts, its rooms filled by hand.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { livekit } from '../calls/screenShareHarness';

vi.mock('../../../server/services/calls/livekitTwirp.js', async (real) => (await import('../calls/screenShareHarness')).livekitModule(await real()));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
type Row = Record<string, unknown>;

suite('a call wanted by two at once (real PostgreSQL)', { timeout: 60_000 }, () => {
  let chain: FullChainDatabase;
  /** Holds a call's row while others wait for it. */
  let holder: pg.Client;
  let config: never;
  let share: typeof import('../../../server/services/calls/screenShare.js');
  let starts: typeof import('../../../server/services/calls/recordingStart.js');
  let webhook: typeof import('../../../server/routes/livekitWebhook.js');
  let service: () => ReturnType<typeof import('../../../server/supabase.js')['getServiceClient']>;
  let operatorOf: (call: string) => string;

  const [ws, ann] = [randomUUID(), randomUUID()];
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const rowOf = async (id: string) => (await q('SELECT state, recording_state, screen_share FROM public.call_sessions WHERE id = $1', [id]))[0] as
    { state: string; recording_state: string; screen_share: { id: string; side: string; sid: string; state: string } | null };
  const history = async (id: string) => (await q(
    `SELECT event_type, actor_type, actor_id, payload FROM public.call_events WHERE call_session_id = $1 AND event_type LIKE 'screen_share_%' ORDER BY created_at`, [id]))
    .map((e) => [String(e.event_type).replace('screen_share_', ''), e.actor_type, e.actor_id, (e.payload as Row).reason ?? null]);

  /** A running call with the visitor and Ann in its room, both on pages that know sharing. */
  async function call(entry: 'chat' | 'call_widget' = 'chat'): Promise<string> {
    const id = randomUUID();
    const room = `gs_${ws.slice(0, 8)}_${id.slice(0, 12)}`;
    await q(
      `INSERT INTO public.call_sessions (id, workspace_id, provider, provider_room_id, call_type, context_type, state, entry_source, initiated_by_type)
       VALUES ($1, $2, 'livekit', $3, 'video', $4, 'active', $5, 'operator')`, [id, ws, room, entry === 'chat' ? 'conversation' : 'internal', entry]);
    livekit.rooms[room] = [['visitor:visitor:v', 'PA_V'], [operatorOf(id), 'PA_A']].map(([identity, sid]) => ({
      identity, sid: `${sid}_${id.slice(0, 8)}`, state: 'ACTIVE', kind: 'STANDARD', attributes: { share_view: '1', share_start: '1' }, hidden: false, sources: ['CAMERA', 'MICROPHONE'], tracks: [],
    }));
    return id;
  }
  const roomOf = (id: string) => livekit.rooms[`gs_${ws.slice(0, 8)}_${id.slice(0, 12)}`];
  const mayShow = (id: string) => roomOf(id).filter((p) => p.sources.includes('SCREEN_SHARE')).map((p) => p.sid.slice(0, 4));

  const visitorShows = (id: string) => share.claimShare(config, id, { side: 'visitor' }, `PA_V_${id.slice(0, 8)}`);
  const annShows = (id: string) => share.claimShare(config, id, { side: 'operator', userId: ann }, `PA_A_${id.slice(0, 8)}`);
  /** A recording's start: true when it has the call, else why not. */
  const records = (id: string) => starts.claimRecordingStart(service(), id, (row) => share.endStaleShare(config, row)).then(
    () => true as const, (err: unknown) => { if (err instanceof starts.RecordingStartRefused) return err.state; throw err; });
  const ends = async (id: string) => {
    const { error } = await service().from('call_sessions').update({ state: 'ended', ended_at: new Date().toISOString() }).eq('id', id);
    if (error) throw new Error(error.message);
  };
  const shows = (side: string) => ({ holder: side, mine: true, blocked: null });

  /** [first] and [second] read the call, then wait to write it in this order; then the row is let go. */
  async function atOnce<A, B>(id: string, first: (id: string) => Promise<A>, second: (id: string) => Promise<B>): Promise<[A, B]> {
    const waiting = (n: number) => vi.waitFor(async () => {
      const [{ held }] = await q(`SELECT count(*)::int AS held FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'`);
      expect(held).toBe(n);
    }, { timeout: 10_000, interval: 5 });
    await holder.query('BEGIN');
    try {
      await holder.query('SELECT 1 FROM public.call_sessions WHERE id = $1 FOR UPDATE', [id]);
      const one = first(id);
      one.catch(() => undefined);
      await waiting(1);
      const two = second(id);
      two.catch(() => undefined);
      await waiting(2);
      await holder.query('COMMIT');
      return await Promise.all([one, two]);
    } finally {
      await holder.query('ROLLBACK');
    }
  }

  async function open() {
    config = (await import('../../../server/config.js')).loadConfig() as never;
    share = await import('../../../server/services/calls/screenShare.js');
    starts = await import('../../../server/services/calls/recordingStart.js');
    webhook = await import('../../../server/routes/livekitWebhook.js');
    const { getServiceClient } = await import('../../../server/supabase.js');
    service = () => getServiceClient(config);
    const { memberParticipantIdentity } = await import('../../../server/services/calls/operatorIdentity.js');
    operatorOf = (id) => memberParticipantIdentity(config, id, 'operator', ann);
  }

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `p7_share_race_${Date.now()}`);
    holder = new pg.Client({ connectionString: chain.url });
    await holder.connect();
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'ann@example.test')`, [ann]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, ann]);
    await q(`INSERT INTO public.widget_settings (workspace_id) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM public.widget_settings WHERE workspace_id = $1)`, [ws]);
    // The three switches of P7.md §4.2, all on, and a media server to ask.
    await q(`UPDATE public.billing_plans SET entitlements = coalesce(entitlements, '{}') || '{"call_screen_share": true, "chat_widget": true}'`);
    await q(`UPDATE public.widget_settings SET call_screen_share_enabled = true WHERE workspace_id = $1`, [ws]);
    await q(`INSERT INTO public.platform_call_center_settings (singleton) VALUES (true) ON CONFLICT DO NOTHING`);
    await q(`UPDATE public.platform_call_center_settings SET screen_share_enabled = true`);
    await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('call_livekit_config', $1) ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
      [JSON.stringify({ enabled: true, api_key: 'k', api_secret: 'secret-of-this-test', rtc_url: 'wss://lk.example' })]);
    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    await open();
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await holder?.end().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(() => {
    for (const level of ['warn', 'log'] as const) vi.spyOn(console, level).mockImplementation(() => undefined);
    livekit.rooms = {};
  });

  describe('a screen and a recording', () => {
    it('the one that writes first has the call, and the other is told why not', async () => {
      const screen = await call();
      expect(await atOnce(screen, visitorShows, records)).toEqual([shows('visitor'), 'screen_share_active']);
      expect(await rowOf(screen)).toMatchObject({ recording_state: 'disabled', screen_share: { side: 'visitor', state: 'granted' } });
      expect(mayShow(screen)).toEqual(['PA_V']);

      const recording = await call();
      expect(await atOnce(recording, records, visitorShows)).toEqual([true, 'call_recording']);
      expect(await rowOf(recording)).toMatchObject({ recording_state: 'pending', screen_share: null });
      expect(mayShow(recording)).toEqual([]);
      expect(await history(recording)).toEqual([]);
    });

    it('nor do they meet at any other moment', async () => {
      for (let round = 0; round < 60; round += 1) {
        const id = await call();
        // Later by a little more each time, over all the steps of a claim.
        const recording = new Promise((done) => setTimeout(done, round % 15)).then(() => records(id));
        const [shown, recorded] = await Promise.all([visitorShows(id), recording]);
        const row = await rowOf(id);
        const screen = row.screen_share !== null;
        expect([screen, row.recording_state === 'pending'].filter(Boolean), `round ${round}`).toHaveLength(1);
        expect([shown, recorded]).toEqual(screen ? [shows('visitor'), 'screen_share_active'] : ['call_recording', true]);
        expect(mayShow(id)).toEqual(screen ? ['PA_V'] : []);
      }
    });

    it('a start that finds a screen that is over, while its page shows again: still one of the two', async () => {
      for (const order of ['recording', 'screen'] as const) {
        const id = await call();
        await visitorShows(id);
        // The page is loaded again: another connection, and the old one is gone.
        const again = `PA_W_${id.slice(0, 8)}`;
        Object.assign(roomOf(id)[0], { sid: again, sources: ['CAMERA', 'MICROPHONE'] });
        const shownAgain = () => share.claimShare(config, id, { side: 'visitor' }, again);
        const [recorded, shown] = order === 'recording'
          ? await atOnce(id, records, shownAgain)
          : (await atOnce(id, shownAgain, records)).reverse();
        const row = await rowOf(id);
        const screen = row.screen_share !== null;
        expect([shown, recorded], order).toEqual(screen ? [shows('visitor'), 'screen_share_active'] : ['call_recording', true]);
        expect(row.recording_state, order).toBe(screen ? 'disabled' : 'pending');
        expect(mayShow(id), order).toEqual(screen ? ['PA_W'] : []);
        // The first screen ended once, however many found it over.
        expect((await history(id)).filter(([what, , , reason]) => what === 'stopped' && reason === 'stale'), order).toHaveLength(1);
      }
    });
  });

  describe('two screens', () => {
    it.each([['the visitor', 'the operator', 'visitor'], ['the operator', 'the visitor', 'operator']] as const)('%s and then %s: one shows', async (_first, _second, side) => {
      const id = await call();
      const both = side === 'visitor' ? [visitorShows, annShows] as const : [annShows, visitorShows] as const;
      expect(await atOnce(id, both[0], both[1])).toEqual([shows(side), 'screen_share_busy']);
      expect((await rowOf(id)).screen_share).toMatchObject({ side });
      expect(mayShow(id)).toEqual([side === 'visitor' ? 'PA_V' : 'PA_A']);
      expect(await history(id)).toEqual([['started', side, side === 'operator' ? ann : null, null]]);
    });

    it('one page that asks twice shows once', async () => {
      const id = await call();
      expect(await atOnce(id, visitorShows, visitorShows)).toEqual([shows('visitor'), shows('visitor')]);
      expect(mayShow(id)).toEqual(['PA_V']);
      expect(await history(id)).toEqual([['started', 'visitor', null, null]]);
    });
  });

  describe('a screen and the end of the call', () => {
    it.each([['the end', 'the screen'], ['the screen', 'the end']] as const)('%s first, then %s: nobody shows, in the row and in the room', async (first, _then) => {
      const id = await call();
      const answers = first === 'the end' ? await atOnce(id, ends, visitorShows) : (await atOnce(id, visitorShows, ends)).reverse();
      expect(answers[1]).toBe('call_not_active');
      expect(await rowOf(id)).toMatchObject({ state: 'ended', screen_share: null });
      expect(mayShow(id)).toEqual([]);
    });
  });

  describe('the end of a share', () => {
    it('two who end it at once: it ended once', async () => {
      const id = await call();
      await visitorShows(id);
      const row = (await share.readShareCall(config, id))!;
      const [byVisitor, byServer] = await atOnce(id,
        () => share.stopShare(config, row, { side: 'visitor' }, `PA_V_${id.slice(0, 8)}`, 'stopped'),
        () => share.releaseScreenShare(config, id, 'handed_over'));
      expect([byVisitor, byServer]).toEqual([{ holder: null, mine: false, blocked: null }, true]);
      expect(await rowOf(id)).toMatchObject({ screen_share: null });
      expect(mayShow(id)).toEqual([]);
      expect(await history(id)).toEqual([['started', 'visitor', null, null], ['stopped', 'visitor', null, 'stopped']]);
    });

    it('one that comes too late, of a row read long ago, ends no newer share', async () => {
      const id = await call();
      await visitorShows(id);
      const old = (await share.readShareCall(config, id))!;
      await share.stopShare(config, old, { side: 'visitor' }, `PA_V_${id.slice(0, 8)}`, 'stopped');
      expect(await annShows(id)).toEqual(shows('operator'));
      const newer = (await rowOf(id)).screen_share;
      // Over is what it is: there is no such share any more.
      expect(await share.releaseScreenShare(config, old, 'left')).toBe(true);
      expect((await rowOf(id)).screen_share).toEqual(newer);
      expect(mayShow(id)).toEqual(['PA_A']);
      expect((await history(id)).filter(([what]) => what === 'stopped')).toHaveLength(1);
    });

    it('LiveKit\'s events find it by its id: the picture is there, and then its page is gone', async () => {
      const id = await call();
      await visitorShows(id);
      const [visitor] = roomOf(id);
      visitor.tracks = [{ sid: 'TR_1', source: 'SCREEN_SHARE', muted: false }];
      const tell = (event: string, over: Row = {}) => webhook.applyEvent(config, {
        event, id: `ev-${randomUUID()}`, room: { name: `gs_${ws.slice(0, 8)}_${id.slice(0, 12)}` }, participant: { identity: visitor.identity, sid: visitor.sid }, ...over,
      } as never);
      await tell('track_published', { track: { sid: 'TR_1', source: 'SCREEN_SHARE' } });
      expect((await rowOf(id)).screen_share).toMatchObject({ side: 'visitor', state: 'live' });
      expect(await share.viewShare(config, (await share.readShareCall(config, id))!, { side: 'operator', userId: ann })).toEqual({ holder: 'visitor', mine: false, blocked: 'screen_share_busy' });

      livekit.rooms[`gs_${ws.slice(0, 8)}_${id.slice(0, 12)}`] = roomOf(id).slice(1);
      await tell('participant_left');
      expect((await rowOf(id)).screen_share).toBeNull();
      expect(await history(id)).toEqual([['started', 'visitor', null, null], ['stopped', 'internal', null, 'left']]);
    });
  });

  it('a call of the call center shares as soon as it is answered, where none is recorded by itself', async () => {
    const id = await call('call_widget');
    await q(`INSERT INTO public.call_queue_entries (workspace_id, channel, state, call_session_id, entry_source, accepted_at) VALUES ($1, 'video', 'accepted', $2, 'call_widget', now())`, [ws, id]);
    expect(await visitorShows(id)).toEqual(shows('visitor'));
  });

  /** The server of this release on the database of the one before: 466 is applied by hand, first (CLAUDE.md). */
  describe('before migration 466', () => {
    beforeAll(async () => {
      await q(`DROP TRIGGER trg_call_sessions_share_ends ON public.call_sessions`);
      await q(`ALTER TABLE public.call_sessions DROP COLUMN screen_share`);
      await q(`ALTER TABLE public.widget_settings DROP COLUMN call_screen_share_enabled, DROP COLUMN call_actions_enabled`);
      await (await import('../../../server/db/index.js')).closeDataLayer();
      (await import('../../../server/services/widget/configSnapshot.js')).__resetWidgetConfigCachesForTests();
    });

    it('no screen is shown, a recording starts as it did, and a hand-over or the end of a call finds nothing to end', async () => {
      const id = await call();
      expect(await visitorShows(id)).toBe('screen_share_disabled');
      expect(await share.releaseScreenShare(config, id, 'handed_over')).toBe(true);
      expect(await records(id)).toBe(true);
      expect(await records(id)).toBe('pending');
      const recording = (await q('SELECT recording_state FROM public.call_sessions WHERE id = $1', [id]))[0];
      expect(recording).toEqual({ recording_state: 'pending' });
      await ends(id);
      expect(mayShow(id)).toEqual([]);
    });
  });
});
