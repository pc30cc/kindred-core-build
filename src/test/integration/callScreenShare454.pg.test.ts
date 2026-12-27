// @vitest-environment node
/**
 * 454 — calls from the chat and a screen shown in a call, against a database
 * built by the whole migration chain: both switches off, the platform's own
 * off, a share that ends with its call however it ends, the two conditional
 * updates that keep a recording and a share apart, and the file run again.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { RECORDING_ALLOWS_SHARE, readScreenShare, type StoredScreenShare } from '../../../shared/callScreenShare';
import { LIVE_CALL_STATES, TERMINAL_CALL_STATES } from '../../../server/services/calls/callStateGuards';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/454_call_screen_share.sql'), 'utf8');
type Row = Record<string, unknown>;

suite('454 — a screen shown in a call (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  const [ws, owner] = [randomUUID(), randomUUID()];
  const q = async (sql: string, p: unknown[] = []) => (await base.db.query(sql, p)).rows as Row[];
  const share = (over: Partial<StoredScreenShare> = {}): StoredScreenShare => ({
    v: 1, id: randomUUID(), side: 'visitor', identity: 'visitor:visitor:abc', sid: 'PA_1', state: 'granted', at: '2026-12-27T10:00:00.000Z', ...over,
  });
  const call = async (over: Row = {}): Promise<string> => {
    const row: Row = { workspace_id: ws, provider: 'livekit', call_type: 'video', context_type: 'conversation', state: 'active', initiated_by_type: 'operator', ...over };
    const keys = Object.keys(row);
    return (await q(`INSERT INTO public.call_sessions (${keys.join(', ')}) VALUES (${keys.map((_, i) => `$${i + 1}`).join(', ')}) RETURNING id`, Object.values(row)))[0].id as string;
  };
  const shown = async (id: string) => (await q('SELECT screen_share FROM public.call_sessions WHERE id = $1', [id]))[0].screen_share;
  /** The two claims as the server writes them (screenShare.ts, recordingStart.ts): true when this one got the row. */
  const claimShare = async (id: string, value = share()) => (await q(
    `UPDATE public.call_sessions SET screen_share = $2 WHERE id = $1 AND state::text = ANY ($3) AND recording_state::text = ANY ($4) AND screen_share IS NULL RETURNING id`,
    [id, JSON.stringify(value), LIVE_CALL_STATES, RECORDING_ALLOWS_SHARE])).length === 1;
  const claimRecording = async (id: string, readAt: unknown) => (await q(
    `UPDATE public.call_sessions SET recording_state = 'pending' WHERE id = $1 AND recording_state = 'disabled' AND updated_at = $2 RETURNING id`, [id, readAt])).length === 1;
  const state = async () => (await q(`SELECT
      (SELECT md5(pg_get_functiondef(oid)) FROM pg_proc WHERE proname = 'tg_call_sessions_share_ends') AS function,
      (SELECT string_agg(pg_get_triggerdef(oid), ';' ORDER BY tgname) FROM pg_trigger WHERE tgrelid = 'public.call_sessions'::regclass AND NOT tgisinternal) AS triggers,
      (SELECT string_agg(column_name || data_type || is_nullable || coalesce(column_default, ''), ',' ORDER BY ordinal_position) FROM information_schema.columns
        WHERE table_schema = 'public' AND table_name IN ('call_sessions', 'widget_settings')) AS columns,
      (SELECT count(*)::int FROM public.call_sessions WHERE screen_share IS NOT NULL) AS shares`))[0];

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `p7_share_454_${Date.now()}`);
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner454@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner454@example.test') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', 'w-454', $2)`, [ws, owner]);
  }, 600_000);
  afterAll(async () => { await base?.drop(); });

  it('every switch is off, the platform\'s too', async () => {
    await q('INSERT INTO public.widget_settings (workspace_id) SELECT $1 WHERE NOT EXISTS (SELECT 1 FROM public.widget_settings WHERE workspace_id = $1)', [ws]);
    const rows = await q('SELECT call_actions_enabled, call_screen_share_enabled FROM public.widget_settings');
    expect(rows.length).toBeGreaterThan(0);
    for (const row of rows) expect(row).toEqual({ call_actions_enabled: false, call_screen_share_enabled: false });
    for (const row of await q('SELECT screen_share_enabled FROM public.platform_call_center_settings')) expect(row).toEqual({ screen_share_enabled: false });
  });

  it('a new call shows nothing, and what the server writes comes back as it was', async () => {
    const id = await call();
    expect(await shown(id)).toBeNull();
    const mine = share();
    expect(await claimShare(id, mine)).toBe(true);
    expect(readScreenShare(await shown(id))).toEqual(mine);
  });

  it.each([...TERMINAL_CALL_STATES])('a call that becomes %s shows nothing, whoever ends it', async (over) => {
    const id = await call();
    await claimShare(id);
    await q(`UPDATE public.call_sessions SET state = $2::public.call_state WHERE id = $1`, [id, over]);
    expect(await shown(id)).toBeNull();
    // Nor does one that is over already, whatever is written.
    await q('UPDATE public.call_sessions SET screen_share = $2 WHERE id = $1', [id, JSON.stringify(share())]);
    expect(await shown(id)).toBeNull();
    expect(await claimShare(id)).toBe(false);
  });

  it('a call that goes on keeps it through every other update', async () => {
    const id = await call({ state: 'connecting' });
    const mine = share();
    await claimShare(id, mine);
    await q(`UPDATE public.call_sessions SET state = 'active', metadata = '{"note":1}'::jsonb WHERE id = $1`, [id]);
    expect(await shown(id)).toEqual(mine);
  });

  it('one holder at a time', async () => {
    const id = await call();
    expect([await claimShare(id), await claimShare(id, share({ side: 'operator' }))]).toEqual([true, false]);
  });

  it('a recording and a share never both start: whichever writes first, the other finds nothing to change', async () => {
    const read = async (id: string) => (await q('SELECT updated_at::text AS at FROM public.call_sessions WHERE id = $1', [id]))[0].at;
    const shareFirst = await call();
    const before = await read(shareFirst);
    expect(await claimShare(shareFirst)).toBe(true);
    expect(await claimRecording(shareFirst, before)).toBe(false);
    const recordFirst = await call();
    expect(await claimRecording(recordFirst, await read(recordFirst))).toBe(true);
    expect(await claimShare(recordFirst)).toBe(false);
    for (const busy of ['pending', 'recording', 'finalizing']) expect(await claimShare(await call({ recording_state: busy })), busy).toBe(false);
    for (const idle of RECORDING_ALLOWS_SHARE) expect(await claimShare(await call({ recording_state: idle })), idle).toBe(true);
  });

  it('the trigger\'s function is nobody\'s to call', async () => {
    const [row] = await q(`SELECT has_function_privilege('anon', oid, 'EXECUTE') AS anon, has_function_privilege('authenticated', oid, 'EXECUTE') AS member FROM pg_proc WHERE proname = 'tg_call_sessions_share_ends'`);
    expect(row).toEqual({ anon: false, member: false });
  });

  it('run again it changes nothing', async () => {
    await claimShare(await call());
    const before = await state();
    expect(before.shares).toBeGreaterThan(0);
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect(await state()).toEqual(before);
  });
});
