// @vitest-environment node
/**
 * 449d — a workspace's own texts in several languages, against a database
 * built by the whole migration chain: only a reviewed draft is published,
 * nothing is written over somebody else's change, the AI's working copies are
 * paid for once (two connections at once, a worker that went away), a deleted
 * item takes its translations along, an edited label keeps them, the help
 * search reads the published translations only, and the file run twice more.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import pg from 'pg';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { applyMigrationSql } from './pgMigrationChain';
import { contentOptionField, contentUnitRunKey } from '../../../shared/contentTranslation';
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const SQL = readFileSync(resolve(process.cwd(), 'database/migrations/449d_content_translations.sql'), 'utf8');
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

type Row = Record<string, unknown>;
type Saved = Row & { id: string; revision: number };
interface Claim { outcome: string; unit: Row & { id: string; lease_token: string; attempt: number; status: string } }

suite('449d — content translations (real PostgreSQL)', () => {
  let base: FullChainDatabase;
  let other: pg.Client;
  const ws = randomUUID();
  const elsewhere = randomUUID();
  const owner = randomUUID();

  const q = async (sql: string, p: unknown[] = [], on: pg.Client = base.db) => (await on.query(sql, p)).rows as Row[];
  const save = async (over: Row = {}, revision = 0, on?: pg.Client) => (await q(
    'SELECT public.content_translation_save($1, $2, $3) AS r',
    [JSON.stringify({ workspace_id: ws, kind: 'widget_text', item_id: '', field: 'welcome', language: 'de', text: 'Hallo', state: 'reviewed', origin: 'manual', source_hash: sha('Hello'), ...over }), revision, owner], on))[0].r as Saved | null;
  const many = (fn: string, rows: Saved[], workspace = ws) =>
    q(`SELECT public.content_translation_${fn}($1, $2, $3) AS n`, [workspace, JSON.stringify(rows.map(({ id, revision }) => ({ id, revision }))), owner]);
  const rowOf = async (id: string) => (await q('SELECT * FROM public.workspace_content_translations WHERE id = $1', [id]))[0] as Saved | undefined;
  const claim = async (hash: string, request: string, again = false, on?: pg.Client, max = 20) => (await q(
    'SELECT public.content_translation_claim($1, $2, $3, $4, $5, $6, $7, $8) AS r', [ws, hash, 'de', request, owner, again, 120, max], on))[0].r as Claim;
  const finish = async (c: Claim, text: string | null, error: string | null = null) => (await q(
    'SELECT public.content_translation_finish($1, $2, $3, $4) AS r', [c.unit.id, c.unit.lease_token, text, error]))[0].r as Row | null;
  const expire = (id: string) => q(`UPDATE public.content_translation_units SET lease_expires_at = now() - interval '1 second' WHERE id = $1`, [id]);
  const run = async (key: string, usage: boolean) => {
    const [r] = await q(
      `INSERT INTO public.ai_runs (workspace_id, entry_point, mode, operation_idempotency_key, operation_request_hash)
       VALUES ($1, 'content_translation', 'METER_ONLY', $2, 'h') RETURNING id`, [ws, key]);
    if (!usage) return;
    const [step] = await q(`INSERT INTO public.ai_run_steps (run_id, step_kind, provider, state) VALUES ($1, 'COMPLETION', 'fake', 'SUCCEEDED') RETURNING id`, [r.id]);
    await q(
      `INSERT INTO public.ai_usage_events (run_id, step_id, workspace_id, component_type, usage_event_key, payload_hash, provider, quantity)
       VALUES ($1, $2, $3, 'INPUT_TOKENS', 'u1', 'h', 'fake', 10)`, [r.id, step.id, ws]);
  };
  const article = async (title: string, over: Row = {}) => (await q(
    `INSERT INTO public.knowledge_base_articles (workspace_id, title, slug, content, excerpt, locale, status, visible_in_widget)
     VALUES ($1, $2, $3, '<p>x</p>', '', 'en', $4, $5) RETURNING id`,
    [ws, title, randomUUID(), over.status ?? 'published', over.visible ?? true]))[0].id as string;
  const publishedText = async (kind: string, item: string, field: string, text: string, language = 'de') => {
    const r = await save({ kind, item_id: item, field, text, language });
    await many('publish', [r!]);
    return r!;
  };

  beforeAll(async () => {
    base = await createFullChainDatabase(DSN!, `content_translations_449d_${Date.now()}`);
    other = new pg.Client({ connectionString: base.url });
    await other.connect();
    await q(`INSERT INTO auth.users (id, email) VALUES ($1, 'owner449d@example.test')`, [owner]);
    await q(`INSERT INTO public.profiles (id, email) VALUES ($1, 'owner449d@example.test') ON CONFLICT DO NOTHING`, [owner]);
    for (const [id, slug] of [[ws, 'w-449d'], [elsewhere, 'w-449d-2']]) {
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'W', $2, $3)`, [id, slug, owner]);
    }
  }, 600_000);
  afterAll(async () => { await other?.end().catch(() => undefined); await base?.drop(); });
  beforeEach(async () => {
    await q('DELETE FROM public.workspace_content_translations');
    await q('DELETE FROM public.content_translation_units');
  });

  it('one of two people who write the same text at the same moment is told, and nothing is overwritten', async () => {
    const both = await Promise.all([save({ text: 'Hallo' }), save({ text: 'Guten Tag' }, 0, other)]);
    const kept = both.find(Boolean)!;
    expect(both.filter(Boolean)).toHaveLength(1);
    expect(kept).toMatchObject({ revision: 1, draft_state: 'reviewed', reviewed_by: owner, published_text: null });
    const next = await save({ id: kept.id, text: 'Willkommen' }, 1);
    expect(next).toMatchObject({ id: kept.id, revision: 2, draft_text: 'Willkommen' });
    expect(await save({ id: kept.id, text: 'zu spät' }, 1)).toBeNull();
    expect((await rowOf(kept.id))!.draft_text).toBe('Willkommen');
  });

  it('a draft that was dropped and written anew is another one, although both start at revision 1', async () => {
    const seen = (await save({ text: 'Entwurf' }))!;
    await q('DELETE FROM public.workspace_content_translations WHERE id = $1', [seen.id]);
    const theirs = (await save({ text: 'Von jemand anderem' }))!;
    expect(theirs.revision).toBe(seen.revision);
    expect(await save({ id: seen.id, text: 'Meins' }, seen.revision)).toBeNull();
    expect(await save({ text: 'Meins' }, seen.revision)).toBeNull();
    expect(await rowOf(theirs.id)).toMatchObject({ draft_text: 'Von jemand anderem', revision: 1 });
  });

  it('what the AI wrote is not published before a person has read it', async () => {
    const draft = (await save({ state: 'generated', origin: 'ai' }))!;
    expect(draft).toMatchObject({ draft_state: 'generated', reviewed_by: null });
    await expect(many('publish', [draft])).rejects.toThrow('content_translation_changed');
    await many('review', [draft]);
    const read = (await rowOf(draft.id))!;
    expect(read).toMatchObject({ draft_state: 'reviewed', draft_origin: 'ai', reviewed_by: owner, revision: 2 });
    await many('publish', [read]);
    expect(await rowOf(draft.id)).toMatchObject({
      published_text: 'Hallo', published_origin: 'ai', published_source_hash: sha('Hello'), actor_id: owner, draft_text: null, draft_state: null, revision: 3,
    });
  });

  it('publishes all of them or none, of its own workspace only', async () => {
    const a = (await save())!;
    const b = (await save({ field: 'reply_time', text: 'Bald' }))!;
    await expect(many('publish', [a, { ...b, revision: 9 }])).rejects.toThrow('content_translation_changed');
    await expect(many('publish', [a, b], elsewhere)).rejects.toThrow('content_translation_changed');
    expect((await rowOf(a.id))!.published_text).toBeNull();
    expect(await many('publish', [a, b])).toEqual([{ n: 2 }]);
  });

  it('a draft beside a published text leaves what visitors read; taken back, the published text is the draft', async () => {
    const first = await publishedText('widget_text', '', 'welcome', 'Hallo');
    const edited = (await save({ id: first.id, text: 'Moin', source_hash: sha('Hi') }, 2))!;
    expect(edited).toMatchObject({ id: first.id, published_text: 'Hallo', draft_text: 'Moin' });
    await many('unpublish', [edited]);
    // The newer draft stays the draft.
    expect(await rowOf(first.id)).toMatchObject({ published_text: null, actor_id: null, published_at: null, draft_text: 'Moin', revision: 4 });
    const second = await publishedText('widget_text', '', 'offline', 'Zu');
    await many('unpublish', [(await rowOf(second.id))!]);
    expect(await rowOf(second.id)).toMatchObject({ published_text: null, draft_text: 'Zu', draft_state: 'reviewed', draft_source_hash: sha('Hello') });
  });

  it('refuses what is no translation: no text, a wrong key, an unknown state', async () => {
    for (const bad of [{ text: '  ' }, { state: 'published' }, { origin: 'somebody' }, { source_hash: 'x' }, { kind: 'Widget Text' }, { item_id: 'a b' }, { language: 'German' }, { field: '' }]) {
      await expect(save(bad), JSON.stringify(bad)).rejects.toThrow(/check constraint/);
    }
    for (const language of VISITOR_LANGUAGE_IDS) expect(await save({ language }), language).not.toBeNull();
  });

  it('an edited label takes its translations along, as drafts to check; what the new label has stays', async () => {
    const label = await publishedText('topic', 't1', 'label', 'Preise');
    const fallback = (await save({ kind: 'topic', item_id: 't1', field: 'fallback', text: 'Fragen' }))!;
    const there = (await save({ kind: 'topic', item_id: 't2', field: 'fallback', text: 'Kontakt' }))!;
    const example = (await save({ kind: 'ask_example', item_id: 't1', field: 'text', text: 'Wie?' }))!;
    expect(await q('SELECT public.content_translation_move($1, $2, $3) AS n', [ws, 'topic', JSON.stringify([{ from: 't1', to: 't2' }])])).toEqual([{ n: 1 }]);
    const items = async () => Object.fromEntries((await q('SELECT id, item_id FROM public.workspace_content_translations')).map((r) => [r.id, r.item_id]));
    expect(await items()).toEqual({ [label.id]: 't2', [fallback.id]: 't1', [there.id]: 't2', [example.id]: 't1' });
    // Nobody said it is a translation of the new label: visitors are not given it.
    expect(await rowOf(label.id)).toMatchObject({
      published_text: null, published_at: null, actor_id: null, draft_text: 'Preise', draft_state: 'reviewed', draft_origin: 'manual', draft_source_hash: sha('Hello'), revision: 3,
    });
  });

  it('gives one unit to one of two workers, and the answer to everyone after', async () => {
    const press = randomUUID();
    const asked = await Promise.all([claim(sha('u'), press), claim(sha('u'), randomUUID(), false, other)]);
    expect(asked.map((a) => a.outcome).sort()).toEqual(['claimed', 'existing']);
    const c = asked.find((a) => a.outcome === 'claimed')!;
    expect(await finish({ ...c, unit: { ...c.unit, lease_token: randomUUID() } }, 'fremd')).toBeNull();
    expect(await finish(c, 'Hallo')).toMatchObject({ status: 'ready', translated_text: 'Hallo' });
    expect(await claim(sha('u'), randomUUID())).toMatchObject({ outcome: 'existing', unit: { status: 'ready', translated_text: 'Hallo', attempt: 1 } });
    // "Translate again" is a press of its own, once.
    const again = randomUUID();
    const redo = await claim(sha('u'), again, true);
    expect(redo).toMatchObject({ outcome: 'claimed', unit: { attempt: 2, translated_text: null } });
    await finish(redo, 'Servus');
    expect(await claim(sha('u'), again, true)).toMatchObject({ outcome: 'existing', unit: { translated_text: 'Servus', attempt: 2 } });
  });

  it('a failure is tried again by the next press, not by the same one, up to the limit', async () => {
    const press = randomUUID();
    await finish(await claim(sha('f'), press), null, 'invalid_answer');
    expect(await claim(sha('f'), press)).toMatchObject({ outcome: 'existing', unit: { status: 'failed', error_code: 'invalid_answer' } });
    await finish(await claim(sha('f'), randomUUID()), null, 'ai_unavailable');
    expect(await claim(sha('f'), randomUUID(), false, undefined, 2)).toMatchObject({ outcome: 'attempts_used', unit: { attempt: 2 } });
  });

  it('a worker that went away: tried again when nothing was counted, else said to be lost and paid for only by a new press', async () => {
    const press = randomUUID();
    const free = await claim(sha('a'), press);
    await run(contentUnitRunKey(free.unit.id, 1), false);
    await expire(free.unit.id);
    expect(await claim(sha('a'), press)).toMatchObject({ outcome: 'claimed', unit: { attempt: 2 } });
    expect(await finish(free, 'spät')).toBeNull();

    const paid = await claim(sha('b'), press);
    await run(contentUnitRunKey(paid.unit.id, 1), true);
    await expire(paid.unit.id);
    expect(await claim(sha('b'), press)).toMatchObject({ outcome: 'existing', unit: { status: 'failed', error_code: 'answer_lost', attempt: 1 } });
    expect(await claim(sha('b'), randomUUID())).toMatchObject({ outcome: 'claimed', unit: { attempt: 2 } });
  });

  it('an answer that was paid for is kept, however old; a failed try of a month ago goes with the next claim of another', async () => {
    await finish(await claim(sha('old'), randomUUID()), 'alt');
    await finish(await claim(sha('bad'), randomUUID()), null, 'invalid_answer');
    await finish(await claim(sha('own'), randomUUID()), null, 'invalid_answer');
    await q(`UPDATE public.content_translation_units SET updated_at = now() - interval '900 days'`);
    // The unit that is asked for is not taken away under the claim: it knows its tries.
    expect(await claim(sha('own'), randomUUID())).toMatchObject({ outcome: 'claimed', unit: { attempt: 2 } });
    expect((await q('SELECT unit_hash FROM public.content_translation_units')).map((r) => r.unit_hash).sort()).toEqual([sha('old'), sha('own')].sort());
    expect(await claim(sha('old'), randomUUID())).toMatchObject({ outcome: 'existing', unit: { status: 'ready', translated_text: 'alt', attempt: 1 } });
  });

  it('a field or an option that leaves the call form takes its translations along, so the next one with its id starts without', async () => {
    const option = (value: string) => contentOptionField(sha(value));
    const form = (...fields: Row[]) => q(
      `INSERT INTO public.call_center_settings (workspace_id, pre_call_form_schema) VALUES ($1, $2)
       ON CONFLICT (workspace_id) DO UPDATE SET pre_call_form_schema = excluded.pre_call_form_schema`, [ws, JSON.stringify(fields)]);
    const topic = { id: 'field_1', type: 'select', label: 'Topic', options: [{ value: 'a', label: 'Order' }, { value: 'größe', label: 'Size' }] };
    const number = { id: 'field_2', type: 'text', label: 'Order number' };
    await form(topic, number);
    for (const [item_id, field] of [['field_1', 'label'], ['field_1', option('a')], ['field_1', option('größe')], ['field_2', 'label'], ['field_2', 'placeholder']]) {
      await publishedText('call_form', item_id, field, 'deutsch');
    }
    await publishedText('call_text', '', 'start_call', 'Anrufen');
    const kept = async () => (await q('SELECT item_id, field FROM public.workspace_content_translations')).map((r) => `${r.item_id}/${r.field}`).sort();
    const all = await kept();
    // Other words, another order: the same fields.
    await form({ ...number, label: 'Number of the order' }, topic);
    await q('UPDATE public.call_center_settings SET display_name = $2 WHERE workspace_id = $1', [ws, 'Shop']);
    expect(await kept()).toEqual(all);
    await form(topic);
    await form(topic, { ...number, label: 'Your city' });
    expect(await kept()).toEqual(['/start_call', 'field_1/label', `field_1/${option('a')}`, `field_1/${option('größe')}`].sort());
    await form({ ...topic, options: topic.options.slice(1) });
    expect(await kept()).toEqual(['/start_call', 'field_1/label', `field_1/${option('größe')}`].sort());
    await form({ id: 'field_1', type: 'text', label: 'Topic' });
    expect(await kept()).toEqual(['/start_call', 'field_1/label']);
    await form();
    expect(await kept()).toEqual(['/start_call']);
  });

  it('a deleted article, category, department or rule takes its translations along, and no other', async () => {
    const id = await article('Returns');
    const kept = await article('Shipping');
    const category = (await q(`INSERT INTO public.knowledge_base_categories (workspace_id, name, slug, locale) VALUES ($1, 'C', 'c', 'en') RETURNING id`, [ws]))[0].id as string;
    const department = (await q(`INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, 'Sales') RETURNING id`, [ws]))[0].id as string;
    for (const [kind, item, field] of [['kb_article', id, 'title'], ['kb_article', kept, 'title'], ['kb_category', category, 'name'], ['department', department, 'name']]) {
      await save({ kind, item_id: item, field });
    }
    await q('DELETE FROM public.knowledge_base_articles WHERE id = $1', [id]);
    await q('DELETE FROM public.knowledge_base_categories WHERE id = $1', [category]);
    await q('DELETE FROM public.workspace_departments WHERE id = $1', [department]);
    expect((await q('SELECT item_id FROM public.workspace_content_translations')).map((r) => r.item_id)).toEqual([kept]);
    expect((await q(`SELECT tgrelid::regclass::text AS t FROM pg_trigger WHERE tgname = 'trg_drop_content_translations' ORDER BY 1`)).map((r) => r.t))
      .toEqual(['knowledge_base_articles', 'knowledge_base_categories', 'widget_smart_rules', 'workspace_departments']);
  });

  it('the help search finds published translations of the language, of published articles', async () => {
    const shown = await article('Returns');
    const hidden = await article('Internal', { visible: false });
    const draft = await article('Draft', { status: 'draft' });
    const unread = await article('Unread');
    for (const id of [shown, hidden, draft]) await publishedText('kb_article', id, 'title', 'Rückgabe und كتاب');
    await publishedText('kb_article', shown, 'content', '<p>Vierzehn Tage</p>');
    await save({ kind: 'kb_article', item_id: unread, field: 'title', text: 'Rückgabe' });
    const search = async (language: string, terms: string[], content = true, widget = false) =>
      (await q('SELECT article_id FROM public.content_translation_kb_search($1, $2, $3, $4, $5)', [ws, language, terms, content, widget])).map((r) => r.article_id).sort();
    expect(await search('de', ['RÜCKGABE'])).toEqual([shown, hidden].sort());
    expect(await search('de', ['RÜCKGABE'], true, true)).toEqual([shown]);
    // The folding of the originals' search: an Arabic kaf is the Persian one.
    expect(await search('de', ['کتاب'], true, true)).toEqual([shown]);
    expect(await search('de', ['vierzehn'])).toEqual([shown]);
    expect(await search('de', ['vierzehn'], false)).toEqual([]);
    expect(await search('fr', ['Rückgabe'])).toEqual([]);
    expect(await search('de', ['', '%'])).toEqual([]);
  });

  it('hashes an article as the server hashes its text', async () => {
    const id = await article('Long');
    await q('UPDATE public.knowledge_base_articles SET content = $2 WHERE id = $1', [id, '<p>سلام – Grüße 👍</p>']);
    const empty = await article('Empty');
    await q(`UPDATE public.knowledge_base_articles SET content = '' WHERE id = $1`, [empty]);
    expect(await q('SELECT * FROM public.content_translation_article_hashes($1, $2)', [ws, [id, empty]])).toEqual([{ article_id: id, content_hash: sha('<p>سلام – Grüße 👍</p>') }]);
    expect(await q('SELECT * FROM public.content_translation_article_hashes($1, $2)', [elsewhere, [id]])).toEqual([]);
  });

  it('is the server\'s alone, in the purge lists, and the file runs again without a change', async () => {
    await save();
    const state = async () => ({
      tables: await q(`SELECT relname, relrowsecurity, has_table_privilege('service_role', oid, 'SELECT') AS service,
                              has_table_privilege('authenticated', oid, 'SELECT') OR has_table_privilege('anon', oid, 'SELECT') AS browser
                         FROM pg_class WHERE relname IN ('workspace_content_translations', 'content_translation_units') ORDER BY 1`),
      functions: await q(`SELECT p.proname, p.prosecdef, has_function_privilege('service_role', p.oid, 'EXECUTE') AS service,
                                 has_function_privilege('authenticated', p.oid, 'EXECUTE') OR has_function_privilege('anon', p.oid, 'EXECUTE') AS browser
                            FROM pg_proc p WHERE p.proname LIKE '%content_translation%' ORDER BY 1`),
      lists: await q(`SELECT admin_reset_settings_tables() AS s, admin_reset_operational_tables() AS o`),
      triggers: await q(`SELECT count(*)::int AS n FROM pg_trigger WHERE tgname IN ('trg_drop_content_translations', 'trg_drop_call_form_translations')`),
      rows: await q('SELECT * FROM public.workspace_content_translations'),
    });
    const before = await state();
    expect(before.tables).toEqual(['content_translation_units', 'workspace_content_translations'].map((relname) => ({ relname, relrowsecurity: true, service: true, browser: false })));
    expect(before.functions).toHaveLength(10);
    expect(before.triggers).toEqual([{ n: 5 }]);
    for (const f of before.functions) expect(f).toMatchObject({ service: true, browser: false, prosecdef: f.proname === 'tg_drop_content_translations' });
    expect(before.lists[0].s).toContain('workspace_content_translations');
    expect(before.lists[0].o).toContain('content_translation_units');
    await applyMigrationSql(base.db, SQL);
    await applyMigrationSql(base.db, SQL);
    expect(await state()).toEqual(before);
  });
});
