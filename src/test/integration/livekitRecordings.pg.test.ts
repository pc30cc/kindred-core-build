// @vitest-environment node
/**
 * A call's recording from LiveKit's own events, on a real database built by
 * the whole chain, through the postgres-only data layer: an egress event
 * names its room in egressInfo (it has no `room`), its int64 values are
 * strings and its duration is in nanoseconds; the row, the path, the size and
 * the seconds are stored and the call's recording_state ends. Also that an
 * event moves only the call of its own room, and that of two starts at once
 * one claims the recording.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

type Row = Record<string, unknown>;

vi.mock('../../../server/services/calls/providerResolver.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/calls/providerResolver.js')>()),
  resolveCallProvider: () => ({ id: 'livekit', closeRoom: async () => {} }),
}));

suite('call recordings from LiveKit\'s events', () => {
  let chain: FullChainDatabase;
  let config: never;
  let webhook: typeof import('../../../server/routes/livekitWebhook.js');
  let starts: typeof import('../../../server/services/calls/recordingStart.js');
  let service: () => ReturnType<typeof import('../../../server/supabase.js')['getServiceClient']>;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];
  const one = async (sql: string, params: unknown[] = []): Promise<Row> => (await q(sql, params))[0];

  const ws = randomUUID();
  const otherWs = randomUUID();

  const call = async (fields: { workspace?: string; room?: string | null; recording?: string; metadata?: Row } = {}) => {
    const id = randomUUID();
    const room = fields.room === undefined ? `room-${id}` : fields.room;
    await q(
      `INSERT INTO public.call_sessions (id, workspace_id, provider, call_type, context_type, state, entry_source, provider_room_id, recording_state, metadata)
       VALUES ($1, $2, 'livekit', 'audio', 'internal', 'ringing', 'chat', $3, $4, $5)`,
      [id, fields.workspace ?? ws, room, fields.recording ?? 'disabled', fields.metadata ?? {}],
    );
    return { id, room: room ?? '' };
  };
  const callRow = (id: string) => one(
    `SELECT state, connected_at, ended_at, recording_state, metadata FROM public.call_sessions WHERE id = $1`, [id]);
  const recordings = (id: string) => q(
    `SELECT provider_recording_id, storage_path, size_bytes, duration_seconds, retention_expires_at, metadata
       FROM public.call_recordings WHERE call_session_id = $1 ORDER BY created_at`, [id]);
  const path = (id: string, file = '1.mp4', workspace = ws) => `workspace/${workspace}/calls/recordings/${id}/${file}`;
  const egress = (event: string, room: string, info: Row) => webhook.applyEvent(config, {
    event, id: `ev-${randomUUID()}`, egressInfo: { roomName: room, ...info },
  } as never);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `lk_recordings_${Date.now()}`);
    for (const id of [ws, otherWs]) {
      const owner = randomUUID();
      await q(`INSERT INTO public.profiles (id, email) VALUES ($1, $2)`, [owner, `o-${owner.slice(0, 8)}@test.local`]);
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Acme', $2, $3)`, [id, `ws-${id.slice(0, 8)}`, owner]);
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
    webhook = await import('../../../server/routes/livekitWebhook.js');
    starts = await import('../../../server/services/calls/recordingStart.js');
    const { getServiceClient } = await import('../../../server/supabase.js');
    service = () => getServiceClient(config);
  }, 600_000);

  afterAll(async () => {
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer().catch(() => undefined);
    await chain?.drop();
  });

  beforeEach(async () => { await q(`DELETE FROM public.call_sessions`); });

  it('is stored from its start to its end: path, bytes and seconds', async () => {
    const c = await call({ recording: 'pending' });
    expect(await egress('egress_started', c.room, { egressId: 'EG_1', status: 'EGRESS_ACTIVE' })).toEqual({ applied: true });
    expect((await callRow(c.id)).recording_state).toBe('recording');
    expect(await recordings(c.id)).toEqual([expect.objectContaining({ provider_recording_id: 'EG_1', storage_path: '', metadata: expect.objectContaining({ status: 'recording' }) })]);

    await egress('egress_ended', c.room, {
      egressId: 'EG_1', status: 'EGRESS_COMPLETE',
      fileResults: [{ filename: path(c.id), size: '5368709120', duration: '3725400000000' }],
    });
    expect((await callRow(c.id)).recording_state).toBe('available');
    const rows = await recordings(c.id);
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ storage_path: path(c.id), duration_seconds: 3725, metadata: { status: 'EGRESS_COMPLETE', storage_provider_source: 'workspace_effective' } });
    expect(Number(rows[0].size_bytes)).toBe(5_368_709_120);
  });

  it('is stored by its end alone when its start never reached us', async () => {
    const c = await call({ recording: 'recording' });
    await egress('egress_ended', c.room, { egressId: 'EG_1', status: 'EGRESS_COMPLETE', fileResults: [{ filename: path(c.id), size: '10', duration: '65000000000' }] });
    expect(await recordings(c.id)).toEqual([expect.objectContaining({ storage_path: path(c.id), duration_seconds: 65 })]);
    expect((await callRow(c.id)).recording_state).toBe('available');
  });

  it('stopped at LiveKit\'s own limit it is over: available with its file, failed without one or with a file of another call', async () => {
    const other = await call();
    for (const [file, state] of [[(id: string) => path(id), 'available'], [null, 'failed'], [() => path(other.id), 'failed']] as const) {
      const c = await call({ recording: 'recording' });
      await egress('egress_started', c.room, { egressId: `EG_${c.id}` });
      await egress('egress_ended', c.room, {
        egressId: `EG_${c.id}`, status: 'EGRESS_LIMIT_REACHED', fileResults: file ? [{ filename: file(c.id), duration: '1000000000' }] : [],
      });
      expect((await callRow(c.id)).recording_state).toBe(state);
      expect((await recordings(c.id))[0].storage_path).toBe(state === 'available' ? path(c.id) : '');
    }
  });

  it('the call stays recorded until its last running recording is over; a late start brings nothing back', async () => {
    const c = await call({ recording: 'pending' });
    await egress('egress_started', c.room, { egressId: 'EG_1' });
    await egress('egress_started', c.room, { egressId: 'EG_2' });
    await egress('egress_ended', c.room, { egressId: 'EG_1', status: 'EGRESS_COMPLETE', fileResults: [{ filename: path(c.id) }] });
    expect((await callRow(c.id)).recording_state).toBe('recording');
    await egress('egress_ended', c.room, { egressId: 'EG_2', status: 'EGRESS_ABORTED' });
    expect((await callRow(c.id)).recording_state).toBe('failed');
    await egress('egress_started', c.room, { egressId: 'EG_2' });
    expect((await callRow(c.id)).recording_state).toBe('failed');

    const stopping = await call({ recording: 'finalizing' });
    await egress('egress_started', stopping.room, { egressId: 'EG_3' });
    expect((await callRow(stopping.id)).recording_state).toBe('finalizing');
  });

  it('an event moves the call of its own room, whatever call its metadata names', async () => {
    const mine = await call();
    const theirs = await call({ workspace: otherWs });
    for (const named of [theirs.id, 'x']) {
      const room = { name: mine.room, metadata: JSON.stringify({ workspace_id: otherWs, call_session_id: named }) };
      expect(await webhook.applyEvent(config, { event: 'room_started', id: randomUUID(), room } as never)).toEqual({ applied: true });
      expect(await webhook.applyEvent(config, { event: 'participant_joined', id: randomUUID(), room, participant: { identity: 'visitor:v1' } } as never)).toEqual({ applied: true });
    }
    expect(await callRow(mine.id)).toMatchObject({ state: 'active', connected_at: expect.any(Date) });
    expect(await callRow(theirs.id)).toMatchObject({ state: 'ringing', connected_at: null });
  });

  it('of starts at once one claims the recording, and the others learn what runs; the call\'s other metadata stays', async () => {
    const c = await call({ recording: 'available', metadata: { operator_notes: ['n'], recording: { recording_id: 'EG_old', consent_given: true } } });
    const claims = await Promise.allSettled(Array.from({ length: 5 }, () => starts.claimRecordingStart(service(), c.id)));
    expect(claims.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    for (const r of claims) {
      if (r.status === 'rejected') expect(r.reason).toMatchObject({ name: 'RecordingStartRefused', state: 'pending', recordingId: null });
    }
    expect(await callRow(c.id)).toMatchObject({
      recording_state: 'pending', metadata: { operator_notes: ['n'], recording: { recording_id: null, consent_given: true } },
    });
    const saving = await call({ recording: 'finalizing', metadata: { recording: { recording_id: 'EG_9' } } });
    await expect(starts.claimRecordingStart(service(), saving.id)).rejects.toMatchObject({ state: 'finalizing', recordingId: 'EG_9' });
  });
});
