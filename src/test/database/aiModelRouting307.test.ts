// @vitest-environment node
/**
 * Migration 307 in real PostgreSQL (PGlite): the AI providers, the catalog's
 * columns on ai_models and the health memory (docs/operations/AI_MODELS.md).
 *
 * Over 073's ai_models (with one existing row) and 268's
 * admin_reset_settings_tables(), 307's file as-is. Proven: it writes no data,
 * an existing model reads active / not selectable, the CHECKs refuse unknown
 * values, both new tables are server-only (RLS on, nothing for PUBLIC, anon
 * or authenticated), Super Admin's data reset keeps the providers (and every
 * table 268 kept) but not the health memory, and a second run changes
 * nothing.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const M307 = readFileSync('database/migrations/307_ai_model_routing.sql', 'utf8');
const M268 = readFileSync('database/migrations/268_billing_v2_archive.sql', 'utf8');

/** 268's admin_reset_settings_tables(), cut out of its file. */
function resetFunctionOf(sql: string): string {
  const start = sql.indexOf('CREATE OR REPLACE FUNCTION public.admin_reset_settings_tables()');
  const end = sql.indexOf('$$;', start);
  return sql.slice(start, end + 3);
}

/** The statements of 307 without its comments. */
const CODE = M307.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');

let db: PGlite;
let before268: string[];

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.ai_models (
      id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
      provider text NOT NULL,
      model_key text NOT NULL,
      display_name text,
      is_active boolean NOT NULL DEFAULT true,
      created_at timestamptz NOT NULL DEFAULT now(),
      updated_at timestamptz NOT NULL DEFAULT now(),
      UNIQUE (provider, model_key)
    );
    INSERT INTO public.ai_models (provider, model_key) VALUES ('openai', 'gpt-5.4-nano');
  `);
  await db.exec(resetFunctionOf(M268));
  before268 = (await db.query<{ t: string[] }>('SELECT public.admin_reset_settings_tables() AS t')).rows[0].t;
  await db.exec(M307);
});

afterAll(async () => { await db.close(); });

const count = async (table: string) =>
  (await db.query<{ n: number }>(`SELECT count(*)::int AS n FROM public.${table}`)).rows[0].n;

describe('migration 307 — AI providers, catalog, health', () => {
  it('writes no data and creates only with IF NOT EXISTS', async () => {
    expect(await count('ai_platform_providers')).toBe(0);
    expect(await count('ai_model_health')).toBe(0);
    expect(await count('ai_models')).toBe(1);
    expect(CODE).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+public\.|DELETE\s+FROM|TRUNCATE|DROP\s+(TABLE|SCHEMA|COLUMN))\b/i);
    for (const m of CODE.matchAll(/CREATE TABLE\s+(\S+\s+\S+\s+\S+)/gi)) expect(m[1]).toMatch(/^IF NOT EXISTS/i);
    for (const m of CODE.matchAll(/ADD COLUMN\s+(\S+\s+\S+\s+\S+)/gi)) expect(m[1]).toMatch(/^IF NOT EXISTS/i);
    expect(CODE).not.toMatch(/\bBEGIN\s*;|\bCOMMIT\b/i);
    expect(CODE).not.toMatch(/SECURITY DEFINER/i);
    expect(CODE).toMatch(/SET lock_timeout = '5s'/);
  });

  it('an existing model reads active, not selectable, not offered to workspaces', async () => {
    const { rows } = await db.query<Record<string, unknown>>(
      `SELECT lifecycle, selectable, workspace_selectable, capabilities, source, provider_seen_at FROM public.ai_models`);
    expect(rows[0]).toEqual({
      lifecycle: 'active', selectable: false, workspace_selectable: false, capabilities: {}, source: 'rate_card', provider_seen_at: null,
    });
  });

  it('refuses an unknown lifecycle, source or provider id', async () => {
    await expect(db.query(`UPDATE public.ai_models SET lifecycle = 'gone'`)).rejects.toThrow(/ai_models_lifecycle_check/);
    await expect(db.query(`UPDATE public.ai_models SET source = 'web'`)).rejects.toThrow(/ai_models_source_check/);
    await expect(db.query(`INSERT INTO public.ai_platform_providers (provider) VALUES ('Open AI')`))
      .rejects.toThrow(/ai_platform_providers_provider_check/);
    await expect(db.query(`INSERT INTO public.ai_model_health (provider, model_key, state) VALUES ('openai', '*', 'sick')`))
      .rejects.toThrow(/ai_model_health_state_check/);
  });

  it('the health memory carries the alert slot (decision 8)', async () => {
    const { rows } = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM information_schema.columns WHERE table_name = 'ai_model_health' AND column_name = 'last_alerted_at'`);
    expect(rows[0].n).toBe(1);
  });

  it('both new tables are server-only: no privilege at all for PUBLIC, anon or authenticated; everything for service_role', async () => {
    const NONE = ['SELECT', 'INSERT', 'UPDATE', 'DELETE', 'TRUNCATE', 'REFERENCES', 'TRIGGER'];
    for (const table of ['ai_platform_providers', 'ai_model_health']) {
      const { rows } = await db.query<{ on: boolean }>(
        `SELECT relrowsecurity AS on FROM pg_class WHERE oid = $1::regclass`, [`public.${table}`]);
      expect(rows[0].on, table).toBe(true);
      // One privilege at a time: has_table_privilege with a list is true when ANY is held.
      for (const role of ['anon', 'authenticated']) {
        for (const priv of NONE) {
          const r = await db.query<{ has: boolean }>('SELECT has_table_privilege($1, $2, $3) AS has', [role, `public.${table}`, priv]);
          expect(r.rows[0].has, `${role} ${priv} ${table}`).toBe(false);
        }
      }
      // PUBLIC holds nothing in the table's ACL.
      const acl = await db.query<{ grantee: string; privilege_type: string }>(
        `SELECT grantee, privilege_type FROM information_schema.role_table_grants WHERE table_schema = 'public' AND table_name = $1`, [table]);
      expect(acl.rows.filter((g) => ['PUBLIC', 'anon', 'authenticated'].includes(g.grantee)), table).toEqual([]);
      for (const priv of ['SELECT', 'INSERT', 'UPDATE', 'DELETE']) {
        const r = await db.query<{ has: boolean }>('SELECT has_table_privilege($1, $2, $3) AS has', ['service_role', `public.${table}`, priv]);
        expect(r.rows[0].has, `service_role ${priv} ${table}`).toBe(true);
      }
      const policy = await db.query<{ roles: string[]; cmd: string; qual: string; with_check: string }>(
        `SELECT roles::text[] AS roles, cmd, qual, with_check FROM pg_policies WHERE schemaname = 'public' AND tablename = $1`, [table]);
      expect(policy.rows, table).toEqual([{ roles: ['service_role'], cmd: 'ALL', qual: 'true', with_check: 'true' }]);
    }
  });

  it('Super Admin data reset keeps the providers and everything 268 kept, not the health memory', async () => {
    const after = (await db.query<{ t: string[] }>('SELECT public.admin_reset_settings_tables() AS t')).rows[0].t;
    expect(after).toEqual([...before268, 'ai_platform_providers']);
    expect(after).not.toContain('ai_model_health');
  });

  it('a second run changes nothing', async () => {
    await db.query(`INSERT INTO public.ai_platform_providers (provider, enabled) VALUES ('openai', true)`);
    await db.query(`UPDATE public.ai_models SET selectable = true`);
    await db.exec(M307);
    expect(await count('ai_platform_providers')).toBe(1);
    const { rows } = await db.query<{ selectable: boolean }>('SELECT selectable FROM public.ai_models');
    expect(rows[0].selectable).toBe(true);
    const policies = await db.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM pg_policies WHERE tablename IN ('ai_platform_providers', 'ai_model_health')`);
    expect(policies.rows[0].n).toBe(2);
  });
});
