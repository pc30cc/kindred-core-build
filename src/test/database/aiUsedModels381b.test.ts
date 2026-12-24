// @vitest-environment node
/**
 * Migration 381b in real PostgreSQL (PGlite): ai_billing_used_models() names
 * every provider/model pair that ran, however many rows there are, by the
 * model that answered (else the one asked for), for the server only.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { PGlite } from '@electric-sql/pglite';

const SQL = readFileSync('database/migrations/381b_ai_used_models.sql', 'utf8');
const CODE = SQL.split('\n').filter((line) => !line.trim().startsWith('--')).join('\n');

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role;
    CREATE TABLE public.ai_usage_events (provider text NOT NULL, requested_model text, actual_model text);
    CREATE TABLE public.ai_usage_logs (provider_name text NOT NULL, model text);
    INSERT INTO public.ai_usage_events SELECT 'openai', 'gpt-main', 'gpt-main' FROM generate_series(1, 3000);
    INSERT INTO public.ai_usage_events VALUES
      ('openai', 'gpt-main', 'gpt-rare'), ('openai', 'gpt-asked', NULL), ('openai', 'gpt-asked', ''), ('openai', NULL, NULL);
    INSERT INTO public.ai_usage_logs SELECT 'openai', 'gpt-main' FROM generate_series(1, 3000);
    INSERT INTO public.ai_usage_logs VALUES ('other', 'old-model'), ('other', NULL);
  `);
  await db.exec(SQL);
  await db.exec(SQL);
}, 60_000);

afterAll(async () => { await db.close(); });

describe('migration 381b: the models that ran', () => {
  it('names each pair once, over all rows', async () => {
    const { rows } = await db.query('SELECT * FROM public.ai_billing_used_models()');
    expect(rows).toEqual([
      { provider: 'openai', model: 'gpt-asked', source: 'usage_event' },
      { provider: 'openai', model: 'gpt-main', source: 'usage_event' },
      { provider: 'openai', model: 'gpt-rare', source: 'usage_event' },
      { provider: 'openai', model: 'gpt-main', source: 'legacy_log' },
      { provider: 'other', model: 'old-model', source: 'legacy_log' },
    ]);
  });

  it('is for the server only, and writes nothing', async () => {
    const { rows } = await db.query<Record<string, boolean>>(
      `SELECT has_function_privilege('anon', 'public.ai_billing_used_models()', 'EXECUTE') AS anon,
              has_function_privilege('authenticated', 'public.ai_billing_used_models()', 'EXECUTE') AS auth,
              has_function_privilege('service_role', 'public.ai_billing_used_models()', 'EXECUTE') AS svc`);
    expect(rows[0]).toEqual({ anon: false, auth: false, svc: true });
    expect(CODE).toMatch(/SET lock_timeout = '5s'/);
    expect(CODE).not.toMatch(/\b(INSERT\s+INTO|UPDATE\s+public\.|DELETE\s+FROM|TRUNCATE|DROP)\b|\bBEGIN\s*;|\bCOMMIT\b/i);
  });
});
