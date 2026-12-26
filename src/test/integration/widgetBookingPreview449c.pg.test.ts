// @vitest-environment node
/**
 * 449c — the booking links and the languages in preview, against a database
 * built by the whole migration chain: nothing is set up at its defaults, what
 * the checks take and refuse, what 449 stored stays, and the file run twice
 * more.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import { parseVisitorLanguagePolicy, readVisitorLanguagePolicy } from '../../../shared/visitorLanguages';
import { parseBookingUrl } from '../../../shared/widgetBooking';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/449c_widget_booking_language_preview.sql'), 'utf8');

suite('449c — booking links and preview languages (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  const ws = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await base.db.query(sql, p)).rows as Array<Record<string, unknown>>;
  const refused = (sql: string, p: unknown[] = []) => expect(q(sql, p)).rejects.toMatchObject({ code: '23514' });
  const languages = (value: unknown): [string, unknown[]] => [
    `UPDATE public.widget_edition_settings SET visitor_languages = $1::jsonb WHERE edition = 'international'`, [JSON.stringify(value)],
  ];

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `booking_449c_${Date.now()}`);
    const owner = randomUUID();
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner449c@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner449c@example.test') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', 'w-449c', $2)`, [ws, owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING`, [ws]);
    await q(`INSERT INTO public.widget_edition_settings (edition, chat_templates) VALUES ('international', '{}'::jsonb) ON CONFLICT DO NOTHING`);
  }, 600_000);
  afterAll(async () => { await base?.drop(); });

  it('at their defaults, there is no booking page and no preview', async () => {
    expect(await q('SELECT booking_url FROM public.widget_settings WHERE workspace_id = $1', [ws])).toEqual([{ booking_url: null }]);
    expect(await q(`SELECT booking_url, visitor_languages FROM public.widget_edition_settings WHERE edition = 'international'`))
      .toEqual([{ booking_url: null, visitor_languages: {} }]);
  });

  it('a link is https on both tables, as the API stores it', async () => {
    const link = parseBookingUrl(`https://example.com/${'a'.repeat(270)}?x=1`);
    expect(link).toMatchObject({ ok: true });
    const url = (link as { url: string }).url;
    for (const table of ['widget_settings', 'widget_edition_settings']) {
      await q(`UPDATE public.${table} SET booking_url = $1`, [url]);
      for (const bad of ['http://example.com', 'javascript:alert(1)', '', 'https://', 'https://a b', `https://example.com/${'x'.repeat(2050)}`]) {
        await refused(`UPDATE public.${table} SET booking_url = $1`, [bad]);
      }
      expect(await q(`SELECT DISTINCT booking_url FROM public.${table}`)).toEqual([{ booking_url: url }]);
    }
  });

  it('the preview is a list; what 449 stored has none and is still taken', async () => {
    await q(...languages({ enabled: ['en', 'de'], fallback: 'en' }));
    const wanted = parseVisitorLanguagePolicy({ enabled: ['en'], preview: ['de', 'fr'] });
    await q(...languages((wanted as { policy: unknown }).policy));
    const [row] = await q(`SELECT visitor_languages FROM public.widget_edition_settings WHERE edition = 'international'`);
    expect(readVisitorLanguagePolicy(row.visitor_languages)).toEqual({ enabled: ['en'], preview: ['de', 'fr'], fallback: null });
    for (const bad of ['de', {}, null, 1]) await refused(...languages({ enabled: [], preview: bad }));
  });

  it('run twice more, it changes nothing', async () => {
    const all = async () => [
      await q(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname ~ 'booking_url_check|preview_check' ORDER BY conname`),
      await q('SELECT * FROM public.widget_settings'), await q('SELECT * FROM public.widget_edition_settings'),
    ];
    const before = await all();
    expect(before[0]).toHaveLength(3);
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect(await all()).toEqual(before);
  });

  it('the links and the preview stay the server\'s: no visitor\'s role reads them', async () => {
    const open = await q(
      `SELECT r.rolname FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
        AND has_table_privilege(r.rolname, 'public.widget_edition_settings', 'SELECT')
        AND NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.widget_edition_settings'::regclass)`,
    );
    expect(open).toEqual([]);
  });
});
