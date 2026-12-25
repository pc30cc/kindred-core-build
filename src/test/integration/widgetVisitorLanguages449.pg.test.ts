// @vitest-environment node
/**
 * 449 — the visitor languages' columns and the call center's default
 * language, against a database built by the whole migration chain: the
 * defaults change nothing, what the checks take and refuse, and the file run
 * twice more.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/449_widget_visitor_languages.sql'), 'utf8');

suite('449 — visitor languages (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  const ws = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await base.db.query(sql, p)).rows as Array<Record<string, unknown>>;
  const refused = (sql: string, p: unknown[] = []) => expect(q(sql, p)).rejects.toMatchObject({ code: '23514' });
  const checks = async () => (await q(
    `SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint
      WHERE conname ~ 'widget_default_locale_check|visitor_languages_check|widget_languages_check' ORDER BY conname`,
  ));

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `visitor_languages_449_${Date.now()}`);
    const owner = randomUUID();
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner449@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner449@example.test') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', 'w-449', $2)`, [ws, owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING`, [ws]);
    await q(`INSERT INTO public.call_center_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING`, [ws]);
    await q(`INSERT INTO public.widget_edition_settings (edition, chat_templates) VALUES ('international', '{}'::jsonb) ON CONFLICT DO NOTHING`);
  }, 600_000);
  afterAll(async () => { await base?.drop(); });

  it('at their defaults, nothing is set up', async () => {
    expect(await q('SELECT DISTINCT visitor_languages FROM public.widget_edition_settings')).toEqual([{ visitor_languages: {} }]);
    expect(await q('SELECT widget_languages, widget_language FROM public.widget_settings WHERE workspace_id = $1', [ws]))
      .toEqual([{ widget_languages: null, widget_language: 'auto' }]);
  });

  it('the Super Admin\'s list is an object, a workspace\'s own has one language or more', async () => {
    await q(`UPDATE public.widget_edition_settings SET visitor_languages = $1`, [JSON.stringify({ enabled: VISITOR_LANGUAGE_IDS, fallback: 'zh-Hans' })]);
    await refused(`UPDATE public.widget_edition_settings SET visitor_languages = '[]'`);
    await refused(`UPDATE public.widget_edition_settings SET visitor_languages = jsonb_build_object('x', repeat('a', 5000))`);
    await q('UPDATE public.widget_settings SET widget_languages = $1 WHERE workspace_id = $2', [[...VISITOR_LANGUAGE_IDS], ws]);
    await refused(`UPDATE public.widget_settings SET widget_languages = '{}' WHERE workspace_id = $1`, [ws]);
    await refused(`UPDATE public.widget_settings SET widget_languages = ARRAY['de', NULL] WHERE workspace_id = $1`, [ws]);
    await q('UPDATE public.widget_settings SET widget_languages = NULL WHERE workspace_id = $1', [ws]);
  });

  it('the call center\'s default language is any language tag, and still no free text', async () => {
    await q(`INSERT INTO public.platform_call_center_settings DEFAULT VALUES ON CONFLICT DO NOTHING`);
    for (const id of VISITOR_LANGUAGE_IDS) {
      await q('UPDATE public.call_center_settings SET widget_default_locale = $1 WHERE workspace_id = $2', [id, ws]);
      await q('UPDATE public.platform_call_center_settings SET widget_default_locale = $1', [id]);
    }
    for (const bad of ['', 'English', 'de; drop', 'de_AT', 'd']) {
      await refused('UPDATE public.call_center_settings SET widget_default_locale = $1 WHERE workspace_id = $2', [bad, ws]);
      await refused('UPDATE public.platform_call_center_settings SET widget_default_locale = $1', [bad]);
    }
    await q('UPDATE public.call_center_settings SET widget_default_locale = NULL WHERE workspace_id = $1', [ws]);
  });

  it('run twice more, it changes nothing', async () => {
    const before = [await checks(), await q('SELECT * FROM public.widget_settings'), await q('SELECT * FROM public.widget_edition_settings')];
    expect(before[0]).toHaveLength(4);
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect([await checks(), await q('SELECT * FROM public.widget_settings'), await q('SELECT * FROM public.widget_edition_settings')]).toEqual(before);
  });

  it('gives no visitor\'s role a new way in', async () => {
    const open = await q(
      `SELECT r.rolname FROM pg_roles r WHERE r.rolname IN ('anon', 'authenticated')
        AND has_table_privilege(r.rolname, 'public.widget_edition_settings', 'SELECT')
        AND NOT (SELECT relrowsecurity FROM pg_class WHERE oid = 'public.widget_edition_settings'::regclass)`,
    );
    expect(open).toEqual([]);
  });
});
