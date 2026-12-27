// @vitest-environment node
/**
 * 462 — the widget's forms, against a database built by the whole migration
 * chain: one pre-chat form per workspace, a retry that writes nothing twice,
 * translations that go with what they translate, erasure with the contact and the conversation, and
 * the file run again.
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
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/462_widget_forms.sql'), 'utf8');
const TABLES = ['widget_forms', 'widget_form_submissions'];
type Row = Record<string, unknown>;

suite('462 — forms (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  const ws = randomUUID();
  const owner = randomUUID();
  const q = async (sql: string, p: unknown[] = []) => (await base.db.query(sql, p)).rows as Row[];
  const form = async (placement: string, fields: unknown[] = []) => (await q(
    `INSERT INTO public.widget_forms (workspace_id, placement, name, document) VALUES ($1, $2, 'Order help', $3) RETURNING id`,
    [ws, placement, JSON.stringify({ title: '', intro: '', fields })]))[0].id as string;
  const submit = (formId: string, over: Row = {}) => {
    const row = { visitor_id: 'v1', client_submission_id: randomUUID(), contact_id: null, conversation_id: null, ...over };
    return q(`INSERT INTO public.widget_form_submissions
        (workspace_id, form_id, placement, form_name, form_revision, client_submission_id, visitor_id, contact_id, conversation_id, answers, request_hash, language)
      VALUES ($1, $2, 'chat', 'Order help', 1, $3, $4, $5, $6, '[]', repeat('a', 64), 'fa') RETURNING id`,
    [ws, formId, row.client_submission_id, row.visitor_id, row.contact_id, row.conversation_id]);
  };
  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `widget_forms_462_${Date.now()}`);
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner462@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner462@example.test') ON CONFLICT DO NOTHING`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', 'w-462', $2)`, [ws, owner]);
    await q(`INSERT INTO public.widget_settings (workspace_id) VALUES ($1) ON CONFLICT DO NOTHING`, [ws]);
  }, 600_000);
  afterAll(async () => { await base?.drop(); });

  it('is the server\'s alone', async () => {
    for (const table of TABLES) {
      const [row] = await q(`SELECT relrowsecurity AS rls, has_table_privilege('service_role', c.oid, 'INSERT') AS server,
        has_table_privilege('anon', c.oid, 'SELECT') AS anon, has_table_privilege('authenticated', c.oid, 'SELECT') AS member
        FROM pg_class c WHERE c.oid = $1::regclass`, [`public.${table}`]);
      expect(row, table).toEqual({ rls: true, server: true, anon: false, member: false });
    }
  });

  it('keeps one pre-chat form and any number of chat forms', async () => {
    await form('prechat');
    await expect(form('prechat')).rejects.toThrow(/widget_forms_one_per_place/);
    await form('chat');
    await form('chat');
  });

  it('takes one submission of a visitor\'s retry', async () => {
    const id = await form('chat');
    const client = randomUUID();
    await submit(id, { client_submission_id: client });
    await expect(submit(id, { client_submission_id: client })).rejects.toThrow(/widget_form_submissions_once/);
    // Another visitor's key is their own.
    await submit(id, { client_submission_id: client, visitor_id: 'v2' });
  });

  it('keeps the answers of a deleted form, and lets them go with the conversation and the contact', async () => {
    const id = await form('chat');
    const contact = (await q(`INSERT INTO public.contacts (workspace_id, name) VALUES ($1, 'C') RETURNING id`, [ws]))[0].id;
    const conversation = (await q('INSERT INTO public.conversations (workspace_id) VALUES ($1) RETURNING id', [ws]))[0].id;
    const [mine] = await submit(id, { contact_id: contact });
    const [there] = await submit(id, { conversation_id: conversation });
    await q('DELETE FROM public.widget_forms WHERE id = $1', [id]);
    expect(await q('SELECT form_id, form_name FROM public.widget_form_submissions WHERE id = ANY($1)', [[mine.id, there.id]]))
      .toEqual([{ form_id: null, form_name: 'Order help' }, { form_id: null, form_name: 'Order help' }]);
    await q('DELETE FROM public.conversations WHERE id = $1', [conversation]);
    await q('DELETE FROM public.contacts WHERE id = $1', [contact]);
    expect(await q('SELECT id FROM public.widget_form_submissions WHERE id = ANY($1)', [[mine.id, there.id]])).toEqual([]);
  });

  it('drops the translations of a field, an option and a form that are gone, and no others', async () => {
    const choice = { id: 'choice01', type: 'radio', label: 'Size', state: 'optional', options: [{ id: 'small001', label: 'S' }, { id: 'large001', label: 'L' }] };
    const id = await form('chat', [choice, { id: 'orderno1', type: 'short_text', label: 'Order', state: 'optional' }]);
    const other = await form('chat', [choice]);
    const translated = async (item: string, field: string) => q(
      `INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, draft_text, draft_state, draft_origin, draft_source_hash)
       VALUES ($1, 'widget_form', $2, $3, 'de', 'x', 'reviewed', 'manual', repeat('a', 64))`, [ws, item, field]);
    for (const [item, field] of [[id, 'title'], [`${id}.choice01`, 'label'], [`${id}.choice01`, 'o.small001'], [`${id}.choice01`, 'o.large001'],
      [`${id}.orderno1`, 'label'], [other, 'title'], [`${other}.choice01`, 'o.small001']]) await translated(item, field);
    const left = async () => (await q(`SELECT item_id, field FROM public.workspace_content_translations WHERE kind = 'widget_form' ORDER BY item_id, field`))
      .map((r) => `${String(r.item_id).replace(id, 'ID').replace(other, 'OTHER')} ${r.field}`).sort();
    await q('UPDATE public.widget_forms SET document = $2 WHERE id = $1', [id, JSON.stringify({ title: 'T', intro: '', fields: [{ ...choice, options: [choice.options[1]] }] })]);
    expect(await left()).toEqual(['ID title', 'ID.choice01 label', 'ID.choice01 o.large001', 'OTHER title', 'OTHER.choice01 o.small001']);
    await q('DELETE FROM public.widget_forms WHERE id = $1', [id]);
    expect(await left()).toEqual(['OTHER title', 'OTHER.choice01 o.small001']);
  });

  it('says how long answers are kept and deletes nothing, and names every table in a purge list', async () => {
    expect(await q(`SELECT policy_key, hot_retention_days, enabled, workspace_overridable FROM public.data_retention_policies
                    WHERE policy_key = ANY($1) ORDER BY policy_key`, [TABLES])).toEqual([
      { policy_key: 'widget_form_submissions', hot_retention_days: 730, enabled: false, workspace_overridable: false },
    ]);
    const [lists] = await q('SELECT public.admin_reset_settings_tables() AS settings, public.admin_reset_operational_tables() AS data');
    expect(lists.settings).toContain('widget_forms');
    expect(lists.data).toContain('widget_form_submissions');
  });

  it('runs again without changing anything', async () => {
    const state = async () => ({
      lists: await q('SELECT public.admin_reset_settings_tables() AS a, public.admin_reset_operational_tables() AS b'),
      rows: await q('SELECT count(*)::int AS n, max(updated_at) AS at FROM public.data_retention_policies'),
      triggers: await q(`SELECT tgname FROM pg_trigger WHERE tgname LIKE 'trg_%widget%' ORDER BY 1`),
      settings: await q('SELECT * FROM public.widget_settings WHERE workspace_id = $1', [ws]),
      forms: await q('SELECT count(*)::int AS n FROM public.widget_forms'),
    });
    const before = await state();
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect(await state()).toEqual(before);
  });
});
