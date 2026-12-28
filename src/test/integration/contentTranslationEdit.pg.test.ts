// @vitest-environment node
/**
 * An editor's work on the workspace's own texts, through the real routes on a
 * real PostgreSQL (docs/visitor-widget/P2D.md §6, §8): what each kind lists,
 * saving, reading, publishing and taking back; two editors at once lose
 * nothing; what nobody read is never published; an edited topic keeps its
 * translations; no original is ever changed.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { CONTENT_FIELD, CONTENT_ITEM_ID, CONTENT_KINDS, type ContentTextView } from '../../../shared/contentTranslation';
import { contentTranslationEn } from '@/i18n/contentTranslation';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

const words = { contentTranslation: contentTranslationEn };
const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

suite('content translations, edited (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let base: string;
  let sales: string;
  let rule: string;
  let article: string;

  const card = 'card-one';
  const list = async (kind: string, language = 'tr', query = '') =>
    (await world.get(`${base}/texts?kind=${kind}&language=${language}${query}`).expect(200)).body as { texts: ContentTextView[]; next: string | null };
  const one = async (kind: string, field: string, item?: string, language = 'tr') =>
    (await list(kind, language, item ? `&item=${item}` : '')).texts.find((t) => t.field === field)!;
  const save = (view: ContentTextView, text: string, over: Row = {}) => world.send('put', `${base}/texts`, {
    kind: view.kind, item_id: view.item_id, field: view.field, language: 'tr', text, source_hash: view.source_hash, id: view.id, revision: view.revision, ...over,
  });
  const rowsOf = (...views: ContentTextView[]) => ({ rows: views.map((v) => ({ id: v.id, revision: v.revision })) });
  /** What the AI would have left: a draft nobody read. */
  const generated = async (view: ContentTextView, text: string, language = 'tr') => (await world.q(
    `SELECT public.content_translation_save($1, $2, $3) AS row`,
    [JSON.stringify({ id: view.id, workspace_id: world.ws, kind: view.kind, item_id: view.item_id, field: view.field, language, text, state: 'generated', origin: 'ai', source_hash: view.source_hash }), view.revision, world.owner]))[0].row as Row;
  const stored = () => world.q('SELECT * FROM public.workspace_content_translations WHERE workspace_id = $1 ORDER BY id', [world.ws]);
  const refusal = (res: { status: number; body: Row }) => [res.status, res.body.code];
  const role = (value: string) => world.q(`UPDATE public.workspace_members SET role = $3 WHERE workspace_id = $1 AND user_id = $2`, [world.ws, world.owner, value]);

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'content_translation_edit');
    base = `/api/content-translations/${world.ws}`;
    world.app.use('/api/content-translations', (await import('../../../server/routes/contentTranslations.js')).contentTranslationsRouter);
    world.app.use('/api/widget-settings', (await import('../../../server/routes/widgetSettings.js')).widgetSettingsRouter);
    await world.q(
      `INSERT INTO public.widget_edition_settings (edition, visitor_languages, chat_templates) VALUES ('iran', $1, $2), ('international', $1, $2)
       ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages, chat_templates = excluded.chat_templates`,
      [JSON.stringify({ enabled: ['en', 'fa', 'tr'], fallback: 'en' }), JSON.stringify({ items: { 't2-intl': { enabled: true } } })]);
    sales = (await world.q(`INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, 'Sales') RETURNING id`, [world.ws]))[0].id as string;
    await world.q(
      `UPDATE public.widget_settings SET locale = 'en', widget_template_id = 't2-intl', welcome_message = 'Welcome to our shop', reply_time_text = 'Within the hour', placeholder_text = 'Write to us',
         fab_label = 'Ask us', offline_message_localized = $2, availability_labels = $3, home_cards = $4, widget_template_options = $5 WHERE workspace_id = $1`,
      [world.ws, JSON.stringify({ en: 'We are closed', fa: 'بسته‌ایم' }), JSON.stringify({ en: { online: 'Here', offline: 'Away' }, tr: { online: 'Buradayız' } }),
        JSON.stringify([{ id: card, type: 'video', enabled: true, video_url: 'https://cdn.example/a.mp4', title: { en: 'See how', tr: 'Nasıl' } }]),
        JSON.stringify({ topics: [{ label: 'Delivery', icon: 'truck', kind: 'link', url: 'https://shop.example/delivery', fallback: 'When it comes' }, { label: 'Returns', icon: 'box' }], askExamples: ['Where is my order?'] })]);
    rule = (await world.q(
      `INSERT INTO public.widget_smart_rules (workspace_id, name, status, published_version, published_content_config)
       VALUES ($1, 'Pricing help', 'paused', 1, $2) RETURNING id`,
      [world.ws, JSON.stringify({ default_locale: 'en', locales: { en: { title: 'Hello', body: 'Hi {{contact.name}}, questions?', cta_label: 'Chat' }, tr: { body: 'Merhaba' } } })]))[0].id as string;
    await world.q(`INSERT INTO public.widget_smart_rules (workspace_id, name, status, published_version, published_content_config) VALUES ($1, 'Unborn', 'draft', 0, '{}')`, [world.ws]);
    await world.q(`INSERT INTO public.ai_agent_settings (workspace_id, handoff_prechat_message_localized) VALUES ($1, $2)
      ON CONFLICT (workspace_id) DO UPDATE SET handoff_prechat_message_localized = excluded.handoff_prechat_message_localized`, [world.ws, JSON.stringify({ en: 'A colleague will help you' })]);
    await world.q(`INSERT INTO public.call_center_settings (workspace_id, display_name, widget_default_locale, widget_custom_texts, pre_call_form_schema) VALUES ($1, 'Shop calls', 'en', $2, $3)
      ON CONFLICT (workspace_id) DO UPDATE SET display_name = excluded.display_name, widget_custom_texts = excluded.widget_custom_texts, pre_call_form_schema = excluded.pre_call_form_schema`,
    [world.ws, JSON.stringify({ en: { consent_required: 'We record this call.', start_call: 'Call us' }, tr: { start_call: 'Ara' } }),
      JSON.stringify([{ id: 'topic', type: 'select', label: 'Topic', placeholder: 'Choose', options: [{ value: 'a', label: 'Order' }, { value: 'b', label: 'Refund' }] }])]);
    article = (await world.q(
      `INSERT INTO public.knowledge_base_articles (workspace_id, title, slug, excerpt, content, status, locale) VALUES ($1, 'Shipping', 'shipping', 'How we ship', '<p>We ship on Monday.</p>', 'published', 'en') RETURNING id`, [world.ws]))[0].id as string;
    await world.q(`INSERT INTO public.knowledge_base_categories (workspace_id, name, slug, locale) VALUES ($1, 'Orders', 'orders', 'en')`, [world.ws]);
  }, 600_000);
  afterAll(() => world?.close());
  beforeEach(async () => {
    await world.q('DELETE FROM public.workspace_content_translations');
    await world.q(`DELETE FROM public.audit_logs WHERE action LIKE 'content_translation%'`);
    await world.forget();
  });

  it('every kind lists its texts: one key each, ids the table takes, within the original\'s limit, with a word for each label', async () => {
    const found: Record<string, string[]> = {};
    for (const { id } of CONTENT_KINDS) {
      const { texts } = await list(id, 'fa');
      found[id] = texts.map((t) => t.field);
      expect(new Set(texts.map((t) => `${t.item_id} ${t.field}`)).size, id).toBe(texts.length);
      for (const t of texts) {
        expect(t.item_id).toMatch(CONTENT_ITEM_ID);
        expect(t.field).toMatch(CONTENT_FIELD);
        if (t.source !== null) {
          expect(t.source.trim()).not.toBe('');
          expect(t.source_hash).toBe(sha(t.source));
          expect(t.source.length).toBeLessThanOrEqual(t.max);
        }
        const word = t.label.key.split('.').reduce<unknown>((at, key) => (at as Row | undefined)?.[key], words);
        expect(typeof word, t.label.key).toBe('string');
        for (const [, name] of String(word).matchAll(/\{\{?(\w+)\}?\}/g)) expect(t.label.params, t.label.key).toHaveProperty(name);
        expect(t.screen).toMatch(/^[a-z]/);
      }
    }
    expect(found).toMatchObject({
      widget_text: ['welcome', 'reply_time', 'placeholder', 'launcher_label', 'offline', 'label_online', 'label_offline'],
      home_card: ['title'], topic: ['label', 'fallback', 'label'], ask_example: ['text'], smart_rule: ['title', 'body', 'cta'], ai_text: ['handoff_prechat'], department: ['name'],
      call_text: ['start_call', 'consent_required'], call_name: ['display_name'], kb_article: ['title', 'excerpt', 'content'], kb_category: ['name'],
    });
    expect(found.call_form).toHaveLength(4);
    // The body of an article is read for the one that is opened.
    expect((await one('kb_article', 'content', undefined, 'fa')).source).toBeNull();
    expect((await one('kb_article', 'content', article, 'fa')).source).toBe('<p>We ship on Monday.</p>');
  });

  it('the words a screen has of its own are shown, and are not this page\'s to write', async () => {
    const offline = await one('widget_text', 'offline', undefined, 'fa');
    expect(offline).toMatchObject({ status: 'own', own: 'بسته‌ایم', source: 'We are closed', source_language: 'en', screen: 'widget?tab=availability' });
    expect(refusal(await save(offline, 'x', { language: 'fa' }))).toEqual([409, 'content_has_own_words']);
    expect((await one('home_card', 'title', card)).own).toBe('Nasıl');
    expect((await one('smart_rule', 'body', rule)).status).toBe('own');
    expect((await one('smart_rule', 'title', rule)).status).toBe('missing');
    expect(await stored()).toEqual([]);
  });

  it('a text is saved as read, published at once when asked, and can be found by its words', async () => {
    const view = await one('widget_text', 'welcome');
    expect(view.status).toBe('missing');
    const draft = (await save(view, '  Mağazamıza hoş geldiniz ').expect(200)).body.text as ContentTextView;
    expect(draft).toMatchObject({ status: 'draft_reviewed', revision: 1, draft: { text: 'Mağazamıza hoş geldiniz', origin: 'manual' }, published: null });
    const live = (await save(draft, 'Hoş geldiniz', { publish: true }).expect(200)).body.text as ContentTextView;
    expect(live).toMatchObject({ status: 'published', draft: null, published: { text: 'Hoş geldiniz', origin: 'manual', outdated: false, served: true } });
    expect((await list('widget_text', 'tr', '&q=HOŞ%20geldin')).texts.map((t) => t.field)).toEqual(['welcome']);
    expect((await list('widget_text', 'tr', '&status=published')).texts).toHaveLength(1);
    // The original is nobody's to change here.
    expect((await world.q('SELECT welcome_message FROM public.widget_settings WHERE workspace_id = $1', [world.ws]))[0].welcome_message).toBe('Welcome to our shop');
    const audit = await world.q(`SELECT action, new_value FROM public.audit_logs WHERE workspace_id = $1 AND action LIKE 'content_translation%'`, [world.ws]);
    expect(audit).toEqual([{ action: 'content_translation.published', new_value: { kind: 'widget_text', language: 'tr', texts: 1 } }]);
  });

  it('two editors: the second is told, sees what is there, and nothing is lost', async () => {
    const view = await one('department', 'name', sales);
    const [a, b] = await Promise.all([save(view, 'Satış'), save(view, 'Satışlar')]);
    const [won, lost] = a.status === 200 ? [a, b] : [b, a];
    expect(won.status).toBe(200);
    expect(refusal(lost)).toEqual([409, 'translation_changed']);
    expect(lost.body.text.draft.text).toBe(won.body.text.draft.text);
    expect(await stored()).toHaveLength(1);
    // The same for a list: one row that moved on refuses all of them.
    const welcome = (await save(await one('widget_text', 'welcome'), 'Merhaba').expect(200)).body.text as ContentTextView;
    const name = won.body.text as ContentTextView;
    await save(name, 'Satış ekibi').expect(200);
    expect(refusal(await world.post(`${base}/publish`, rowsOf(welcome, name)))).toEqual([409, 'translation_changed']);
    expect((await stored()).every((r) => r.published_text === null)).toBe(true);
  });

  it('a draft that was deleted and written anew by a colleague is not the one that was seen', async () => {
    const seen = await generated(await one('widget_text', 'welcome'), 'Yapay taslak').then(() => one('widget_text', 'welcome'));
    await world.send('delete', `${base}/texts`, rowsOf(seen).rows[0]).expect(200);
    const theirs = (await save(await one('widget_text', 'welcome'), 'Onların metni').expect(200)).body.text as ContentTextView;
    expect(theirs.revision).toBe(seen.revision);
    const mine = await save(seen, 'Benim metnim');
    expect(refusal(mine)).toEqual([409, 'translation_changed']);
    expect(mine.body.text.draft.text).toBe('Onların metni');
    expect(refusal(await save(seen, 'Benim metnim', { id: null }))).toEqual([400, 'invalid_request']);
    expect((await stored()).map((r) => r.draft_text)).toEqual(['Onların metni']);
    await save(mine.body.text, 'Benim metnim').expect(200);
  });

  it('what is refused is not written: an empty text, a longer one, a language that is not offered, an original that changed, a text that is gone', async () => {
    const view = await one('department', 'name', sales);
    const at = async (text: string, over: Row = {}) => refusal(await save(view, text, over));
    expect(await at(' \u202e ')).toEqual([400, 'translation_empty']);
    expect(await at('x'.repeat(view.max + 1))).toEqual([400, 'translation_too_long']);
    expect(await at('Ventas', { language: 'nl' })).toEqual([400, 'invalid_language']);
    expect(await at('Satış', { source_hash: sha('Selling') })).toEqual([409, 'source_changed']);
    expect(await at('Satış', { item_id: randomUUID() })).toEqual([404, 'content_not_found']);
    expect(await at('Satış', { kind: 'nothing' })).toEqual([404, 'content_not_found']);
    expect(await at('Satış', { extra: 1 })).toEqual([400, 'invalid_request']);
    expect(await stored()).toEqual([]);
  });

  it('what the AI wrote is published by nobody before it was read: not by the route, not by the database', async () => {
    const view = await one('widget_text', 'welcome');
    await generated(view, 'Mağazaya hoş geldiniz', 'tr');
    const draft = await one('widget_text', 'welcome');
    expect(draft.status).toBe('draft_generated');
    expect(refusal(await world.post(`${base}/publish`, rowsOf(draft)))).toEqual([409, 'not_reviewed']);
    await expect(world.q('SELECT public.content_translation_publish($1, $2, $3)', [world.ws, JSON.stringify([{ id: draft.id, revision: draft.revision }]), world.owner])).rejects.toThrow();
    expect((await world.post(`${base}/review`, rowsOf(draft)).expect(200)).body).toEqual({ reviewed: 1 });
    const read = await one('widget_text', 'welcome');
    expect((await world.post(`${base}/publish`, rowsOf(read)).expect(200)).body).toEqual({ published: 1 });
    const live = await one('widget_text', 'welcome');
    expect(live.published).toMatchObject({ origin: 'ai', text: 'Mağazaya hoş geldiniz' });
    // "Still right", said of the same words, leaves them the AI's; other words are a person's.
    expect((await save(live, 'Mağazaya hoş geldiniz').expect(200)).body.text.draft.origin).toBe('ai');
  });

  it('a draft that is too long for its place, or older than its original, is not let through', async () => {
    const view = await one('department', 'name', sales);
    await generated(view, 'S'.repeat(view.max + 1), 'tr');
    const long = await one('department', 'name', sales);
    expect(long.draft?.too_long).toBe(true);
    expect(refusal(await world.post(`${base}/review`, rowsOf(long)))).toEqual([400, 'translation_too_long']);
    const ready = (await save(long, 'Satış').expect(200)).body.text as ContentTextView;
    await world.q(`UPDATE public.workspace_departments SET name = 'Selling' WHERE id = $1`, [sales]);
    try {
      expect((await one('department', 'name', sales)).status).toBe('outdated');
      expect(refusal(await world.post(`${base}/publish`, rowsOf(ready)))).toEqual([409, 'source_changed']);
    } finally {
      await world.q(`UPDATE public.workspace_departments SET name = 'Sales' WHERE id = $1`, [sales]);
    }
  });

  it('what visitors get in the original is said so, until somebody says that the translation is right or writes another', async () => {
    const { contentTextsFor } = await import('../../../server/services/contentTranslation/resolve.js');
    const read = async () => {
      const [{ name }] = await world.q('SELECT name FROM public.workspace_departments WHERE id = $1', [sales]);
      await world.forget();
      return (await contentTextsFor(world.config, world.ws, 'tr')).text('department', sales, 'name', name as string);
    };
    const rename = (name: string) => world.q('UPDATE public.workspace_departments SET name = $2 WHERE id = $1', [sales, name]);
    try {
      await rename('Sales, 9:00 to 17:00');
      await save(await one('department', 'name', sales), 'Satış, 09.00-17.00', { publish: true }).expect(200);
      expect(await read()).toBe('Satış, 09.00-17.00');
      // Other words: still read, with the mark.
      await rename('Our sales team, 9:00 to 17:00');
      expect((await one('department', 'name', sales))).toMatchObject({ status: 'outdated', published: { outdated: true, served: true } });
      expect(await read()).toBe('Satış, 09.00-17.00');
      // Another hour: the original, and the page says so.
      await rename('Our sales team, 9:00 to 18:00');
      const other = await one('department', 'name', sales);
      expect(other).toMatchObject({ status: 'outdated', published: { outdated: true, served: false } });
      expect(await read()).toBe('Our sales team, 9:00 to 18:00');
      const live = (await save(other, 'Satış, 09.00-18.00', { publish: true }).expect(200)).body.text as ContentTextView;
      expect(live).toMatchObject({ status: 'published', published: { outdated: false, served: true } });
      expect(await read()).toBe('Satış, 09.00-18.00');
      // "Still right" is a person's word, whatever the numbers say.
      await rename('Our sales team, 8:00 to 18:00');
      const right = (await save(await one('department', 'name', sales), 'Satış, 09.00-18.00', { publish: true }).expect(200)).body.text as ContentTextView;
      expect(right).toMatchObject({ status: 'published', published: { served: true } });
      expect(await read()).toBe('Satış, 09.00-18.00');
    } finally {
      await rename('Sales');
    }
  });

  it('a dropped draft leaves what is published; a row that was only a draft is gone', async () => {
    const live = (await save(await one('department', 'name', sales), 'Satış', { publish: true }).expect(200)).body.text as ContentTextView;
    expect(refusal(await world.send('delete', `${base}/texts`, rowsOf(live).rows[0]))).toEqual([409, 'still_published']);
    const draft = (await save(live, 'Satış birimi').expect(200)).body.text as ContentTextView;
    expect(refusal(await world.send('delete', `${base}/texts`, rowsOf(live).rows[0]))).toEqual([409, 'translation_changed']);
    const after = (await world.send('delete', `${base}/texts`, rowsOf(draft).rows[0]).expect(200)).body.text as ContentTextView;
    expect(after).toMatchObject({ status: 'published', draft: null, published: { text: 'Satış' } });
    expect((await world.post(`${base}/unpublish`, rowsOf(after)).expect(200)).body).toEqual({ unpublished: 1 });
    const kept = await one('department', 'name', sales);
    expect(kept.published).toBeNull();
    if (kept.id) await world.send('delete', `${base}/texts`, rowsOf(kept).rows[0]).expect(200);
    expect(await stored()).toEqual([]);
  });

  it('an article goes live whole, cleaned, and is taken back whole', async () => {
    const text = (field: string) => one('kb_article', field, article);
    const title = (await save(await text('title'), 'Kargo').expect(200)).body.text as ContentTextView;
    const refused = await world.post(`${base}/publish`, rowsOf(title));
    expect(refusal(refused)).toEqual([409, 'item_incomplete']);
    expect(refused.body.text.field).toBe('excerpt');
    expect(refusal(await save(title, 'Kargo', { publish: true }))).toEqual([409, 'item_incomplete']);
    const excerpt = (await save(await text('excerpt'), 'Nasıl göndeririz').expect(200)).body.text as ContentTextView;
    const content = (await save(await text('content'), '<p onclick="x()">Pazartesi <b>göndeririz</b>.</p><script>alert(1)</script><a href="javascript:x">y</a>').expect(200)).body.text as ContentTextView;
    expect(content.draft?.text).not.toMatch(/script|onclick/);
    expect(content.draft?.text).toContain('<b>göndeririz</b>');
    expect((await world.post(`${base}/publish`, rowsOf(title, excerpt, content)).expect(200)).body).toEqual({ published: 3 });
    // One part taken back takes the others along: visitors never read half a page.
    expect((await world.post(`${base}/unpublish`, rowsOf(await text('title'))).expect(200)).body).toEqual({ unpublished: 3 });
    expect((await stored()).every((r) => r.published_text === null)).toBe(true);
    expect(await world.count('SELECT count(*)::int AS n FROM public.knowledge_base_articles WHERE workspace_id = $1', [world.ws])).toBe(1);
  });

  it('a topic edited in its own screen keeps its translations as a draft to check; one that was removed does not move', async () => {
    const template = (await world.q('SELECT widget_template_options FROM public.widget_settings WHERE workspace_id = $1', [world.ws]))[0].widget_template_options as Row;
    const before = (await list('topic')).texts;
    const delivery = before.find((t) => t.source === 'Delivery')!;
    await save(delivery, 'Teslimat', { publish: true }).expect(200);
    const options = JSON.parse(JSON.stringify(template)) as { topics: Array<{ label: string }> };
    options.topics[0].label = 'Shipping times';
    await world.send('patch', `/api/widget-settings/${world.ws}`, { widget_template_options: options }).expect(200);
    const moved = (await list('topic')).texts.find((t) => t.source === 'Shipping times')!;
    // It may as well be another topic: visitors read the new label until somebody said which.
    expect(moved).toMatchObject({ status: 'outdated', published: null, draft: { text: 'Teslimat', state: 'reviewed', origin: 'manual', outdated: true } });
    const { contentTextsFor } = await import('../../../server/services/contentTranslation/resolve.js');
    expect((await contentTextsFor(world.config, world.ws, 'tr')).text('topic', moved.item_id, 'label', 'Shipping times')).toBe('Shipping times');
    const right = (await save(moved, 'Teslimat').expect(200)).body.text as ContentTextView;
    await world.post(`${base}/publish`, rowsOf(right)).expect(200);
    expect((await contentTextsFor(world.config, world.ws, 'tr')).text('topic', moved.item_id, 'label', 'Shipping times')).toBe('Teslimat');
    expect(moved.item_id).not.toBe(delivery.item_id);
    await world.send('patch', `/api/widget-settings/${world.ws}`, { widget_template_options: { topics: [{ label: 'Returns', icon: 'box' }] } }).expect(200);
    expect((await list('topic')).texts.map((t) => [t.source, t.status])).toEqual([['Returns', 'missing']]);
    await world.q('UPDATE public.widget_settings SET widget_template_options = $2 WHERE workspace_id = $1', [world.ws, JSON.stringify(template)]);
  });

  it('a member edits nothing without the right; an observer reads and writes nothing', async () => {
    const view = await one('department', 'name', sales);
    try {
      await role('agent');
      expect(refusal(await world.get(`${base}/texts?kind=department&language=tr`))).toEqual([403, 'content_permission_required']);
      expect(refusal(await save(view, 'Satış'))).toEqual([403, 'content_permission_required']);
      expect(refusal(await world.post(`${base}/ai/estimate`, { languages: ['tr'], kinds: ['department'] }))).toEqual([403, 'content_permission_required']);
    } finally {
      await role('owner');
    }
    expect(await stored()).toEqual([]);
  });

  it('without the plan nothing is written or published, and what is there can be taken back', async () => {
    const view = await one('department', 'name', sales);
    const live = (await save(view, 'Satış', { publish: true }).expect(200)).body.text as ContentTextView;
    process.env.SELF_HOST_BILLING_MODE = 'plans';
    world.config.selfHostBillingUnlimited = false;
    try {
      const [plan] = await world.q(`INSERT INTO public.billing_plans (name, slug, prices, limits, is_active, entitlements) VALUES ('P', 'content-edit', '{}', '{}', true, '{"ai_assistant": true, "widget_visitor_languages": true}') RETURNING id`);
      await world.q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
        VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
        ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [world.ws, plan.id]);
      await world.forget();
      expect(refusal(await save(live, 'Satışlar'))).toEqual([403, 'feature_not_available']);
      expect(refusal(await world.post(`${base}/ai/estimate`, { languages: ['tr'] }))).toEqual([403, 'feature_not_available']);
      expect((await list('department')).texts[0].status).toBe('published');
      expect((await list('department')).texts[0]).toMatchObject({ id: live.id });
      await world.post(`${base}/unpublish`, rowsOf(live)).expect(200);
    } finally {
      process.env.SELF_HOST_BILLING_MODE = 'unlimited';
      world.config.selfHostBillingUnlimited = true;
      await world.forget();
    }
  });

  it('a widget fixed to one language is translated into that one, whatever its old list says', async () => {
    const widget = (language: string, languages: string[] | null) => world.q(
      'UPDATE public.widget_settings SET widget_language = $2, widget_languages = $3 WHERE workspace_id = $1', [world.ws, language, languages]);
    await widget('auto', ['en', 'fa']);
    try {
      expect(refusal(await world.get(`${base}/texts?kind=widget_text&language=tr`))).toEqual([400, 'invalid_language']);
      await widget('tr', ['en', 'fa']);
      const live = (await save(await one('widget_text', 'welcome'), 'Hoş geldiniz', { publish: true }).expect(200)).body.text as ContentTextView;
      expect((await world.post(`${base}/unpublish`, rowsOf(live)).expect(200)).body).toEqual({ unpublished: 1 });
    } finally {
      await widget('auto', null);
    }
  });

  it('a long list comes in pages, each text once', async () => {
    await world.q(`INSERT INTO public.workspace_departments (workspace_id, name) SELECT $1, 'Team ' || lpad(n::text, 3, '0') FROM generate_series(1, 120) n`, [world.ws]);
    try {
      const first = await list('department');
      expect(first.texts).toHaveLength(100);
      const second = await list('department', 'tr', `&after=${encodeURIComponent(first.next!)}`);
      expect(second.next).toBeNull();
      expect(new Set([...first.texts, ...second.texts].map((t) => t.item_id)).size).toBe(121);
      expect((await list('department', 'tr', '&q=team%20120')).texts).toHaveLength(1);
    } finally {
      await world.q(`DELETE FROM public.workspace_departments WHERE workspace_id = $1 AND name LIKE 'Team %'`, [world.ws]);
    }
  });

  it('before 461d a list is the originals, and a save says what is missing', async () => {
    const view = await one('department', 'name', sales);
    await world.q('ALTER TABLE public.workspace_content_translations RENAME TO wct_away');
    try {
      expect((await list('department')).texts[0].status).toBe('missing');
      expect(refusal(await save(view, 'Satış'))).toEqual([409, 'content_translation_migration_required']);
    } finally {
      await world.q('ALTER TABLE public.wct_away RENAME TO workspace_content_translations');
    }
  });
});
