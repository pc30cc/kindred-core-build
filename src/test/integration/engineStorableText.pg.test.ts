// @vitest-environment node
/**
 * Text PostgreSQL cannot hold, written through the in-process PostgREST
 * engine: half of a character (what a cut through an emoji leaves) and a NUL.
 * Both are valid in a JavaScript string and refused by the server, so one such
 * character made the whole write fail, for ever: the same text comes again on
 * every retry. The engine stores U+FFFD in its place, in every kind of write,
 * and finds the row again by the text it was written with.
 *
 * Real PostgreSQL, no mocks. Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import pg from 'pg';
import { createClient, type SupabaseClient } from '@supabase/supabase-js';
import { DatabasePool, databaseSettings } from '../../../server/db/pool';
import { PostgrestEngine } from '../../../server/db/postgrest/engine';
import { SchemaCache } from '../../../server/db/postgrest/schemaCache';
import { createPgFetch } from '../../../server/db/pgFetch';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SCHEMA = 'engine_storable_text';

// 'سلام 😀' cut one unit short, and a NUL.
const HALF = 'سلام 😀'.slice(0, -1);
const NUL = 'a\u0000b';
const LITERAL = 'path\\u0000 and \\ud83d, "quoted"\n😀';

suite('engine: text PostgreSQL cannot hold does not fail the write', () => {
  let admin: pg.Client;
  let pool: DatabasePool;
  let sb: Pick<SupabaseClient, 'from' | 'rpc'>;

  const stored = async () => (await admin.query(`SELECT body, meta FROM ${SCHEMA}.notes ORDER BY id`)).rows;

  beforeAll(async () => {
    admin = new pg.Client({ connectionString: DSN });
    await admin.connect();
    await admin.query(`
      DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE;
      CREATE SCHEMA ${SCHEMA};
      CREATE TABLE ${SCHEMA}.notes (
        id serial PRIMARY KEY, body text UNIQUE, meta jsonb NOT NULL DEFAULT '{}'::jsonb
      );
      CREATE FUNCTION ${SCHEMA}.keep_note(_body text, _meta jsonb) RETURNS text LANGUAGE sql AS $$
        INSERT INTO ${SCHEMA}.notes (body, meta) VALUES (_body, _meta) RETURNING body
      $$;
      GRANT USAGE ON SCHEMA ${SCHEMA} TO PUBLIC;
      GRANT ALL ON ALL TABLES IN SCHEMA ${SCHEMA} TO PUBLIC;
      GRANT ALL ON ALL SEQUENCES IN SCHEMA ${SCHEMA} TO PUBLIC;
    `);
    const settings = databaseSettings({ DATABASE_URL: DSN, DATABASE_SCHEMAS: SCHEMA, DATABASE_ROLE: 'none' })!;
    pool = new DatabasePool(settings);
    const engine = new PostgrestEngine(pool, new SchemaCache(pool, settings.schemas), { maxRows: settings.maxRows });
    sb = createClient('http://direct-database.invalid', 'direct-database', {
      auth: { persistSession: false, autoRefreshToken: false },
      db: { schema: SCHEMA },
      global: { fetch: createPgFetch(engine) },
    }) as unknown as Pick<SupabaseClient, 'from' | 'rpc'>;
  });

  beforeEach(async () => {
    await admin.query(`TRUNCATE ${SCHEMA}.notes RESTART IDENTITY`);
  });

  afterAll(async () => {
    await pool?.end();
    await admin?.query(`DROP SCHEMA IF EXISTS ${SCHEMA} CASCADE`);
    await admin?.end();
  });

  it('insert: half a character and a NUL become U+FFFD, in columns, JSON values and JSON keys', async () => {
    const r = await sb.from('notes').insert([
      { body: HALF, meta: { [HALF]: [NUL] } },
      { body: NUL, meta: {} },
    ]);
    expect(r.error).toBeNull();
    expect(await stored()).toEqual([
      { body: 'سلام \ufffd', meta: { 'سلام \ufffd': ['a\ufffdb'] } },
      { body: 'a\ufffdb', meta: {} },
    ]);
  });

  it('insert with column defaults, upsert and update do the same', async () => {
    expect((await sb.from('notes').insert([{ body: HALF }], { defaultToNull: false })).error).toBeNull();
    expect((await sb.from('notes').upsert({ body: HALF, meta: { v: NUL } }, { onConflict: 'body' })).error).toBeNull();
    expect(await stored()).toEqual([{ body: 'سلام \ufffd', meta: { v: 'a\ufffdb' } }]);
    expect((await sb.from('notes').update({ body: NUL }).eq('id', 1)).error).toBeNull();
    expect((await stored())[0].body).toBe('a\ufffdb');
  });

  it('a function argument does the same', async () => {
    const r = await sb.rpc('keep_note', { _body: HALF, _meta: { v: NUL } });
    expect(r.error).toBeNull();
    expect(r.data).toBe('سلام \ufffd');
    expect(await stored()).toEqual([{ body: 'سلام \ufffd', meta: { v: 'a\ufffdb' } }]);
  });

  it('a filter with the text as it was sent finds the row', async () => {
    await sb.from('notes').insert([{ body: HALF, meta: {} }, { body: NUL, meta: {} }]);
    for (const text of [HALF, NUL]) {
      const one = await sb.from('notes').select('body').eq('body', text).maybeSingle();
      expect(one.error).toBeNull();
      expect(one.data).not.toBeNull();
    }
    const both = await sb.from('notes').select('id').in('body', [HALF, NUL]);
    expect(both.error).toBeNull();
    expect(both.data).toHaveLength(2);
  });

  it('everything else is stored as written, a backslash before "u0000" included', async () => {
    expect((await sb.from('notes').insert({ body: LITERAL, meta: { v: LITERAL } })).error).toBeNull();
    expect(await stored()).toEqual([{ body: LITERAL, meta: { v: LITERAL } }]);
  });
});
