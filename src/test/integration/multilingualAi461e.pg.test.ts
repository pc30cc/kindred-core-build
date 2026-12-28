// @vitest-environment node
/**
 * 461e — answers in every visitor language and the reply e-mail in them,
 * against a database built by the whole migration chain: everything off at its
 * default, what the list takes and refuses, one template per language and
 * edition, the Super Admin's own wording kept, and the file run twice more.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import { VISITOR_LANGUAGE_IDS, visitorLanguage } from '../../../shared/visitorLanguages';
import { VISITOR_MAIL_WORDS, visitorReplyTemplateRow, type VisitorMailWords } from '../../../shared/visitorMailWords';
import { visitorPackWords } from '../../../server/services/widget/visitorLanguages';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/461e_multilingual_ai_and_visitor_mail.sql'), 'utf8');

suite('461e — multilingual answers and visitor mail (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  const ws = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await base.db.query(sql, p)).rows as Array<Record<string, unknown>>;
  const list = (value: string[] | null) => q('UPDATE public.ai_agent_settings SET answer_languages = $1 WHERE workspace_id = $2 RETURNING answer_languages', [value, ws]);

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `multilingual_461e_${Date.now()}`);
    const owner = randomUUID();
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner461e@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner461e@example.test') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', 'w-461e', $2)`, [ws, owner]);
    await q(`INSERT INTO public.ai_agent_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING`, [ws]);
    await q(`INSERT INTO public.widget_edition_settings (edition, chat_templates) VALUES ('international', '{}'::jsonb) ON CONFLICT DO NOTHING`);
  }, 600_000);
  afterAll(async () => { await base?.drop(); });

  it('at their defaults, nothing is on', async () => {
    expect(await q('SELECT multilingual_answers, answer_languages FROM public.ai_agent_settings WHERE workspace_id = $1', [ws]))
      .toEqual([{ multilingual_answers: false, answer_languages: null }]);
    expect(await q('SELECT DISTINCT visitor_mail_languages FROM public.widget_edition_settings')).toEqual([{ visitor_mail_languages: false }]);
  });

  it('a list is null or holds languages; an empty one and a hole are refused', async () => {
    expect(await list(['de', 'pt-BR', 'zh-Hans'])).toEqual([{ answer_languages: ['de', 'pt-BR', 'zh-Hans'] }]);
    for (const bad of [[], ['de', null as unknown as string], Array.from({ length: 61 }, () => 'de')]) {
      await expect(list(bad)).rejects.toMatchObject({ code: '23514' });
    }
    expect(await list(null)).toEqual([{ answer_languages: null }]);
  });

  it('the reply e-mail has one row per visitor language and edition, in the words of the packs', async () => {
    const rows = await q(`SELECT edition, locale, subject, html_body, text_body, is_active FROM public.email_templates
      WHERE slug = 'visitor_reply_notice' AND workspace_id IS NULL`);
    expect(rows).toHaveLength(40);
    for (const edition of ['iran', 'international']) {
      for (const id of VISITOR_LANGUAGE_IDS) {
        const words = (VISITOR_MAIL_WORDS as Record<string, VisitorMailWords>)[id] ?? (visitorPackWords(id, 'mail') as unknown as VisitorMailWords);
        const { subject, html, text } = visitorReplyTemplateRow(words, id !== 'fa' && visitorLanguage(id)!.dir === 'rtl');
        expect(rows.filter((r) => r.edition === edition && r.locale === id), `${edition} ${id}`)
          .toEqual([{ edition, locale: id, subject, html_body: html, text_body: text, is_active: true }]);
      }
    }
  });

  it('run twice more, it changes nothing: the Super Admin\'s wording and a switched-off row stay', async () => {
    await q(`UPDATE public.email_templates SET subject = 'Own words {site}', is_active = false WHERE slug = 'visitor_reply_notice' AND locale = 'de' AND edition = 'iran'`);
    await q(`UPDATE public.ai_agent_settings SET multilingual_answers = true, answer_languages = '{de}' WHERE workspace_id = $1`, [ws]);
    const all = async () => [
      await q(`SELECT conname, pg_get_constraintdef(oid) AS def FROM pg_constraint WHERE conname = 'ai_agent_settings_answer_languages_check'`),
      await q('SELECT * FROM public.ai_agent_settings'), await q('SELECT * FROM public.widget_edition_settings ORDER BY edition'),
      await q('SELECT * FROM public.email_templates ORDER BY id'),
    ];
    const before = await all();
    expect(before[0]).toHaveLength(1);
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect(await all()).toEqual(before);
  });

  it('a visitor\'s role reads neither table\'s switches', async () => {
    expect(await q(`SELECT c.relname FROM pg_class c WHERE c.oid IN ('public.ai_agent_settings'::regclass, 'public.widget_edition_settings'::regclass) AND NOT c.relrowsecurity`)).toEqual([]);
  });
});
