// @vitest-environment node
/**
 * Migration 308 in real PostgreSQL (PGlite): workspace_ai_model_choice
 * (docs/operations/AI_MODELS.md, "Workspace model choice").
 *
 * Over a minimal workspaces table and 307's admin_reset_settings_tables(),
 * 308's file as-is. Proven: it writes no data, one row per workspace, the
 * row goes with its workspace, the CHECKs refuse a bad provider id or an
 * empty model, the table is server-only (RLS on, nothing for PUBLIC, anon
 * or authenticated, a service_role policy), Super Admin's data-only purge
 * keeps it with everything 307 kept, no SECURITY DEFINER function, and a
 * second run changes nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const M308 = readFileSync('database/migrations/308_workspace_ai_model_choice.sql', 'utf8');
const M307 = readFileSync('database/migrations/307_ai_model_routing.sql', 'utf8');

function resetFunctionOf(sql: string): string {
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.admin_reset_settings_tables()');
  const end = sql.indexOf('$$;', start);
  return sql.slice(start, end + 3);
}

const CODE = M308.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');
const WS1 = '11111111-1111-4111-8111-111111111111';
const WS2 = '22222222-2222-4222-8222-222222222222';

let db: PGlite;
let before307: string[];

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.workspaces (id uuid PRIMARY KEY, name text);
    INSERT INTO public.workspaces (id, name) VALUES ('${WS1}', 'one'), ('${WS2}', 'two');
  `);
  await db.exec(resetFunctionOf(M307));
  before307 = (await db.query<{ t: string[] }>('SELECT public.admin_reset_settings_tables() AS t')).rows[0].t;
  await db.exec(M308);
});

afterAll(async () => { await db.close(); });

const count = async () => (await db.query<{ n: number }>('SELECT count(*)::int AS n FROM public.workspace_ai_model_choice')).rows[0].n;

describe('migration 308 — workspace_ai_model_choice', () => {
  it('writes no data and creates only with IF NOT EXISTS, in no transaction of its own, with lock_timeout', async () => {
    expect(await count()).toBe(0);
    expect(CODE).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+public\.|DELETE\s+FROM|TRUNCATE|DROP\s+(TABLE|SCHEMA|COLUMN))\b/i);
    for (const m of CODE.matchAll(/CREATE TABLE\s+(\S+\s+\S+\s+\S+)/gi)) expect(m[1]).toMatch(/^IF NOT EXISTS/i);
    expect(CODE).not.toMatch(/\bBEGIN\s*;|\bCOMMIT\b/i);
    expect(CODE).not.toMatch(/SECURITY DEFINER/i);
    expect(CODE).toMatch(/SET lock_timeout = '5s'/);
  });

  it('one row per workspace; the row goes with its workspace', async () => {
    await db.query(`INSERT INTO public.workspace_ai_model_choice (workspace_id, provider, model_key) VALUES ($1, 'openai', 'gpt-6-luna')`, [WS1]);
    await expect(db.query(`INSERT INTO public.workspace_ai_model_choice (workspace_id, provider, model_key) VALUES ($1, 'gemini', 'g')`, [WS1]))
      .rejects.toThrow(/workspace_ai_model_choice_pkey/);
    const { rows } = await db.query<{ chosen_at: Date | null }>('SELECT chosen_at FROM public.workspace_ai_model_choice');
    expect(rows[0].chosen_at).not.toBeNull();
    await db.query(`INSERT INTO public.workspace_ai_model_choice (workspace_id, provider, model_key) VALUES ($1, 'gemini', 'g')`, [WS2]);
    await db.query('DELETE FROM public.workspaces WHERE id = $1', [WS2]);
    expect(await count()).toBe(1);
  });

  it('refuses an unknown workspace, a bad provider id and an empty model', async () => {
    await expect(db.query(`INSERT INTO public.workspace_ai_model_choice (workspace_id, provider, model_key) VALUES ('33333333-3333-4333-8333-333333333333', 'openai', 'x')`))
      .rejects.toThrow(/workspace_ai_model_choice_workspace_fkey/);
    await expect(db.query(`UPDATE public.workspace_ai_model_choice SET provider = 'Open AI'`)).rejects.toThrow(/workspace_ai_model_choice_provider_check/);
    await expect(db.query(`UPDATE public.workspace_ai_model_choice SET model_key = ''`)).rejects.toThrow(/workspace_ai_model_choice_model_check/);
    // The catalog's own limit (shared/ai/modelCatalog.ts MODEL_ID_RE): 160.
    await db.query(`UPDATE public.workspace_ai_model_choice SET model_key = repeat('m', 160)`);
    await expect(db.query(`UPDATE public.workspace_ai_model_choice SET model_key = repeat('m', 161)`)).rejects.toThrow(/workspace_ai_model_choice_model_check/);
    await db.query(`UPDATE public.workspace_ai_model_choice SET model_key = 'gpt-6-luna'`);
  });

  it('is server-only', async () => {
    const { rows } = await db.query<{ on: boolean }>(`SELECT relrowsecurity AS on FROM pg_class WHERE oid = 'public.workspace_ai_model_choice'::regclass`);
    expect(rows[0].on).toBe(true);
    const grants = await db.query<{ anon: boolean; auth: boolean; svc: boolean }>(
      `SELECT has_table_privilege('anon', 'public.workspace_ai_model_choice', 'select') AS anon,
              has_table_privilege('authenticated', 'public.workspace_ai_model_choice', 'select') AS auth,
              has_table_privilege('service_role', 'public.workspace_ai_model_choice', 'select, insert, update, delete') AS svc`);
    expect(grants.rows[0]).toEqual({ anon: false, auth: false, svc: true });
  });

  it('Super Admin data-only purge keeps it, with everything 307 kept', async () => {
    const after = (await db.query<{ t: string[] }>('SELECT public.admin_reset_settings_tables() AS t')).rows[0].t;
    expect(after).toEqual([...before307, 'workspace_ai_model_choice']);
    expect(after).toContain('ai_platform_providers');
  });

  it('a second run changes nothing', async () => {
    await db.exec(M308);
    expect(await count()).toBe(1);
    const policies = await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM pg_policies WHERE tablename = 'workspace_ai_model_choice'`);
    expect(policies.rows[0].n).toBe(1);
    const after = (await db.query<{ t: string[] }>('SELECT public.admin_reset_settings_tables() AS t')).rows[0].t;
    expect(after.filter((t) => t === 'workspace_ai_model_choice')).toHaveLength(1);
  });
});
