// @vitest-environment node
/**
 * Migration 379b: the help search's work is bounded, and what it finds is
 * what 280a's search found.
 *
 *   C1  kb_search_fold gives, for every character, the text 280a's gave (its
 *       function is put beside the new one from the migration file itself);
 *   C2  kb_search_folded finds the same articles in the same order as 280a's,
 *       for words, phrases, LIKE's own characters, capitals, an Arabic
 *       keyboard, drafts, hidden articles and another workspace;
 *   C3  the text of the newest articles is searched up to 16 MiB in all; an
 *       older article past that is found by its title and summary, and by its
 *       text again once there is room;
 *   C4  the file runs twice, and only service_role may run the functions.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const migration = (file: string) => readFileSync(resolve(process.cwd(), 'database/migrations', file), 'utf8');

type Row = Record<string, unknown>;

suite('379b: a help search of bounded cost (real PostgreSQL)', () => {
  let chain: FullChainDatabase;
  let owner = '';
  const q = async (sql: string, p: unknown[] = []) => (await chain.db.query(sql, p)).rows as Row[];
  const workspace = async () => {
    const id = randomUUID();
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', $2, $3)`, [id, `w-${id.slice(0, 8)}`, owner]);
    return id;
  };
  const article = (ws: string, slug: string, title: string, excerpt: string | null, content: string, extra: { status?: string; visible?: boolean; at?: string | null } = {}) =>
    q(`INSERT INTO public.knowledge_base_articles (workspace_id, slug, locale, title, excerpt, content, status, visible_in_widget, updated_at)
       VALUES ($1, $2, 'fa', $3, $4, $5, $6, $7, $8)`,
      [ws, slug, title, excerpt, content, extra.status ?? 'published', extra.visible ?? true, extra.at === undefined ? '2026-10-01T00:00:00Z' : extra.at]);
  const slugs = async (fn: string, ws: string, terms: string[], content = true, widgetOnly = false) =>
    (await q(`SELECT slug FROM ${fn}($1, $2, $3, $4)`, [ws, terms, content, widgetOnly])).map((r) => String(r.slug));

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `kb_cost379b_${Date.now()}`);
    owner = randomUUID();
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    // 280a's two functions, beside the ones under test.
    await applyMigrationSql(chain.db, migration('280a_widget_kb_search_fold.sql')
      .replaceAll('kb_search_folded', 'kb_search_folded_280a')
      .replace(/kb_search_fold(?!ed)/g, 'kb_search_fold_280a'));
  }, 600_000);
  afterAll(async () => { await chain?.drop(); });

  it('C1 every character folds as before', async () => {
    const [row] = await q(`
      SELECT count(*)::int AS n,
             count(*) FILTER (WHERE public.kb_search_fold('a' || chr(i) || 'ی') = public.kb_search_fold_280a('a' || chr(i) || 'ی'))::int AS same
      FROM generate_series(1, 70000) AS i WHERE i NOT BETWEEN 55296 AND 57343`);
    expect(row.same).toBe(row.n);
    const [fixed] = await q(`SELECT public.kb_search_fold('يىكۀ٠١٢٣٤٥٦٧٨٩۰۱۲۳۴۵۶۷۸۹ مي‌خــواهَم') AS text, public.kb_search_fold(NULL) AS none`);
    expect(fixed).toEqual({ text: 'ییکه01234567890123456789 میخواهم', none: '' });
  });

  it('C2 the same articles in the same order as before', async () => {
    const ws = await workspace();
    const other = await workspace();
    await article(ws, 'track', 'پیگیری سفارش', 'کد رهگیری را پیامک می‌کنیم', '<p>وضعیت سفارش ۱۲۳</p>', { at: '2026-10-05T00:00:00Z' });
    await article(ws, 'arabic', 'شرايط مرجوعي كالا', null, '<p>ارسال كالا</p>', { at: '2026-10-04T00:00:00Z' });
    await article(ws, 'percent', '100% off_sale', 'C:\\path', '<p>a%b_c\\d</p>', { at: '2026-10-03T00:00:00Z' });
    await article(ws, 'turkish', 'İade politikası', 'IADE', '<p>ŞIK ÜCRET ΟΔΟΣ</p>', { at: '2026-10-03T00:00:00Z' });
    await article(ws, 'undated', 'سفارش', '', '', { at: null });
    await article(ws, 'hidden', 'سفارش همکاران', '', '', { visible: false });
    await article(ws, 'draft', 'سفارش', '', 'سفارش', { status: 'draft' });
    await article(other, 'foreign', 'سفارش', '', 'سفارش');
    const searches = [
      ['سفارش'], ['پيگيري', 'كالا'], ['پيگيري سفارش'], ['میکنیم'], ['123'], ['۱۲۳'], ['%'], ['_'], ['\\'], ['a%b'], ['%_'], ['iade'], ['İADE'],
      ['şık'], ['οδοσ'], ['OFF'], ['p'], [' '], [''], [], ['سفارش', 'سفارش'], ['سفارش', ''],
    ];
    for (const terms of searches) {
      for (const [content, widgetOnly] of [[true, false], [false, false], [false, true], [true, true]]) {
        expect(await slugs('public.kb_search_folded', ws, terms, content, widgetOnly), JSON.stringify([terms, content, widgetOnly]))
          .toEqual(await slugs('public.kb_search_folded_280a', ws, terms, content, widgetOnly));
      }
    }
    // (And they do find: the comparison is not of empty lists.)
    expect(await slugs('public.kb_search_folded', ws, ['سفارش'])).toEqual(['track', 'hidden', 'undated']);
    expect(await slugs('public.kb_search_folded', ws, ['123'])).toEqual(['track']);
  });

  it('C3 the newest articles\' text up to 16 MiB; past it, title and summary', async () => {
    const ws = await workspace();
    // 40 articles of 480,000 characters: more than one search reads.
    await q(`INSERT INTO public.knowledge_base_articles (workspace_id, slug, locale, title, excerpt, content, status, updated_at)
             SELECT $1, 'big-' || g, 'fa', 'title ' || g, 'summary ' || g, repeat('word ', 96000) || 'needle', 'published', '2026-10-01T00:00:00Z'::timestamptz - g * interval '1 day'
             FROM generate_series(1, 40) AS g`, [ws]);
    const inText = await slugs('public.kb_search_folded', ws, ['needle']);
    const fits = Math.floor((16 * 1024 * 1024) / 480_006);
    expect(fits).toBeLessThan(40);
    expect(inText).toEqual(Array.from({ length: fits }, (_, i) => `big-${i + 1}`));
    // The oldest one, by its title and by its summary.
    expect(await slugs('public.kb_search_folded', ws, ['title 40'])).toEqual(['big-40']);
    expect(await slugs('public.kb_search_folded', ws, ['summary 40'])).toEqual(['big-40']);
    // An article that is not searched uses none of the room.
    await q(`UPDATE public.knowledge_base_articles SET status = 'draft' WHERE workspace_id = $1 AND slug <> 'big-40'`, [ws]);
    expect(await slugs('public.kb_search_folded', ws, ['needle'])).toEqual(['big-40']);
  }, 120_000);

  it('C4 the file runs twice; only service_role may run the functions', async () => {
    await applyMigrationSql(chain.db, migration('379b_kb_search_bounded_cost.sql'));
    const rows = await q(`
      SELECT p.proname, r.rolname, has_function_privilege(r.oid, p.oid, 'EXECUTE') AS may
      FROM pg_proc p JOIN pg_namespace n ON n.oid = p.pronamespace
      CROSS JOIN pg_roles r
      WHERE n.nspname = 'public' AND p.proname IN ('kb_search_fold', 'kb_search_folded') AND r.rolname IN ('anon', 'authenticated', 'service_role')`);
    expect(rows).toHaveLength(6);
    for (const row of rows) expect(row.may, `${row.proname} ${row.rolname}`).toBe(row.rolname === 'service_role');
  });
});
