// @vitest-environment node
/**
 * Migration 309 in real PostgreSQL (PGlite): user_onboarding, the
 * `onboarding_guide` flag and the identity purge list
 * (docs/operations/ONBOARDING_GUIDE.md).
 *
 * Over minimal profiles and feature_flags tables and 110's
 * admin_reset_identity_tables(), 309's file as-is. Proven: every profile
 * that exists when it runs is marked 'preexisting' (and nothing else is
 * written but the flag), one row per person that goes with the person, the
 * CHECKs refuse an unknown outcome and oversized arrays, the table is
 * server-only, Super Admin's purges keep it with everything 110 kept (and
 * the function keeps its search_path), no SECURITY DEFINER function, and a
 * second run changes nothing (a row written since is kept as it is).
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const M309 = readFileSync('database/migrations/309_onboarding_guide.sql', 'utf8');
const M110 = readFileSync('database/migrations/110_admin_data_reset.sql', 'utf8');

function identityFunctionOf(sql: string): string {
  const start = sql.indexOf('create or replace function public.admin_reset_identity_tables()');
  const end = sql.indexOf('$$;', start);
  return sql.slice(start, end + 3);
}

const CODE = M309.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
const OLD1 = '11111111-1111-4111-8111-111111111111';
const OLD2 = '22222222-2222-4222-8222-222222222222';
const NEW1 = '33333333-3333-4333-8333-333333333333';

let db: PGlite;
let before110: string[];

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.profiles (id uuid PRIMARY KEY, full_name text);
    CREATE TABLE public.workspaces (id uuid PRIMARY KEY);
    CREATE TABLE public.feature_flags (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      workspace_id uuid REFERENCES public.workspaces(id) ON DELETE CASCADE,
      key text NOT NULL, enabled boolean DEFAULT false, description text,
      UNIQUE (workspace_id, key)
    );
    INSERT INTO public.profiles (id, full_name) VALUES ('${OLD1}', 'one'), ('${OLD2}', 'two');
  `);
  await db.exec(identityFunctionOf(M110));
  await db.exec('ALTER FUNCTION public.admin_reset_identity_tables() SET search_path = public');
  before110 = (await db.query<{ t: string[] }>('SELECT public.admin_reset_identity_tables() AS t')).rows[0].t;
  await db.exec(M309);
});

afterAll(async () => { await db.close(); });

const rows = async () =>
  (await db.query<{ user_id: string; tour_outcome: string | null }>('SELECT user_id, tour_outcome FROM public.user_onboarding ORDER BY user_id')).rows;

describe('migration 309 — the getting-started guide', () => {
  it('writes only the backfill and the flag, creates only with IF NOT EXISTS, in no transaction of its own, with lock_timeout', () => {
    const writes = [...CODE.matchAll(/\b(INSERT\s+INTO\s+\S+|UPDATE\s+public\.\S+|DELETE\s+FROM|TRUNCATE|DROP\s+(?:TABLE|SCHEMA|COLUMN))/gi)].map((m) => m[1].replace(/\s+/g, ' '));
    expect(writes).toEqual(['INSERT INTO public.user_onboarding', 'INSERT INTO public.feature_flags']);
    for (const m of CODE.matchAll(/CREATE TABLE\s+(\S+\s+\S+\s+\S+)/gi)) expect(m[1]).toMatch(/^IF NOT EXISTS/i);
    expect(CODE).not.toMatch(/\bBEGIN\s*;|\bCOMMIT\b/i);
    expect(CODE).not.toMatch(/SECURITY DEFINER/i);
    expect(CODE).toMatch(/SET lock_timeout = '5s'/);
  });

  it('marks every person who exists now as preexisting, so the guide never opens by itself for them', async () => {
    expect(await rows()).toEqual([
      { user_id: OLD1, tour_outcome: 'preexisting' },
      { user_id: OLD2, tour_outcome: 'preexisting' },
    ]);
  });

  it('adds the brand switch on, once', async () => {
    const flags = await db.query<{ enabled: boolean; workspace_id: string | null }>(
      `SELECT enabled, workspace_id FROM public.feature_flags WHERE key = 'onboarding_guide'`);
    expect(flags.rows).toEqual([{ enabled: true, workspace_id: null }]);
  });

  it('one row per person; the row goes with the person; defaults are empty', async () => {
    await db.query(`INSERT INTO public.profiles (id) VALUES ($1)`, [NEW1]);
    await db.query(`INSERT INTO public.user_onboarding (user_id) VALUES ($1)`, [NEW1]);
    await expect(db.query(`INSERT INTO public.user_onboarding (user_id) VALUES ($1)`, [NEW1])).rejects.toThrow(/user_onboarding_pkey/);
    const fresh = await db.query<{ tour_outcome: string | null; goals: string[]; tips_seen: string[]; checklist_hidden: string[]; tour_version: number }>(
      'SELECT tour_outcome, goals, tips_seen, checklist_hidden, tour_version FROM public.user_onboarding WHERE user_id = $1', [NEW1]);
    expect(fresh.rows[0]).toEqual({ tour_outcome: null, goals: [], tips_seen: [], checklist_hidden: [], tour_version: 1 });
    await db.query('DELETE FROM public.profiles WHERE id = $1', [OLD2]);
    expect((await rows()).map((r) => r.user_id)).toEqual([OLD1, NEW1]);
  });

  it('refuses an unknown person, an unknown outcome and oversized arrays', async () => {
    await expect(db.query(`INSERT INTO public.user_onboarding (user_id) VALUES ('44444444-4444-4444-8444-444444444444')`))
      .rejects.toThrow(/user_onboarding_user_fkey/);
    await expect(db.query(`UPDATE public.user_onboarding SET tour_outcome = 'done' WHERE user_id = $1`, [NEW1])).rejects.toThrow(/user_onboarding_outcome_check/);
    await expect(db.query(`UPDATE public.user_onboarding SET goals = array_fill('chat'::text, ARRAY[9]) WHERE user_id = $1`, [NEW1])).rejects.toThrow(/user_onboarding_goals_check/);
    await expect(db.query(`UPDATE public.user_onboarding SET tips_seen = array_fill('t'::text, ARRAY[33]) WHERE user_id = $1`, [NEW1])).rejects.toThrow(/user_onboarding_tips_check/);
    await expect(db.query(`UPDATE public.user_onboarding SET checklist_hidden = array_fill('${OLD1}'::uuid, ARRAY[65]) WHERE user_id = $1`, [NEW1])).rejects.toThrow(/user_onboarding_hidden_check/);
    await db.query(`UPDATE public.user_onboarding SET tour_outcome = 'completed', goals = ARRAY['chat','ai'] WHERE user_id = $1`, [NEW1]);
  });

  it('is server-only', async () => {
    const { rows: rls } = await db.query<{ on: boolean }>(`SELECT relrowsecurity AS on FROM pg_class WHERE oid = 'public.user_onboarding'::regclass`);
    expect(rls[0].on).toBe(true);
    const grants = await db.query<{ anon: boolean; auth: boolean; svc: boolean }>(
      `SELECT has_table_privilege('anon', 'public.user_onboarding', 'select') AS anon,
              has_table_privilege('authenticated', 'public.user_onboarding', 'select') AS auth,
              has_table_privilege('service_role', 'public.user_onboarding', 'select, insert, update, delete') AS svc`);
    expect(grants.rows[0]).toEqual({ anon: false, auth: false, svc: true });
  });

  it('Super Admin purges keep it, with everything 110 kept, and the function keeps its search_path', async () => {
    const after = (await db.query<{ t: string[] }>('SELECT public.admin_reset_identity_tables() AS t')).rows[0].t;
    expect(after).toEqual([...before110, 'user_onboarding']);
    const cfg = await db.query<{ c: string[] | null }>(`SELECT proconfig AS c FROM pg_proc WHERE proname = 'admin_reset_identity_tables'`);
    expect(cfg.rows[0].c).toEqual(['search_path=public']);
  });

  it('a second run changes nothing and keeps rows written since', async () => {
    await db.exec(M309);
    expect(await rows()).toEqual([
      { user_id: OLD1, tour_outcome: 'preexisting' },
      { user_id: NEW1, tour_outcome: 'completed' },
    ]);
    const flags = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.feature_flags WHERE key = 'onboarding_guide'`);
    expect(flags.rows[0].n).toBe(1);
    const policies = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_policies WHERE tablename = 'user_onboarding'`);
    expect(policies.rows[0].n).toBe(1);
    const after = (await db.query<{ t: string[] }>('SELECT public.admin_reset_identity_tables() AS t')).rows[0].t;
    expect(after.filter((t) => t === 'user_onboarding')).toHaveLength(1);
  });
});
