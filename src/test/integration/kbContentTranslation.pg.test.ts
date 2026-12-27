// @vitest-environment node
/**
 * The help center in the visitor's language on a real PostgreSQL, through the
 * routes the widget and the help pages call (docs/visitor-widget/P2D.md §5.5):
 * published translations are read, found and opened under the original's
 * address; without the plan, a row, the table or an offered language every
 * answer has the bytes it had; and a translation is never an article.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import { createTranslationPgWorld, everyPlanKeyBut, type Row, type TranslationPgWorld } from './translationPgWorld';
import type { ContentKind, ContentText } from '../../../server/services/contentTranslation/registry';
import type * as Suggest from '../../../server/services/knowledge-base/widgetSuggest';

// A build with every language's files.
vi.mock('../../../server/services/widget/manifest.js', async (actual) => ({
  ...(await actual<Record<string, unknown>>()), visitorLanguageAssets: () => ({ runtime: 'r.js', pack: 'p.js' }),
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const HOST = 'help.shop.example';

suite('the help center in several languages (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let suggest: typeof Suggest;
  let category: string;
  const ids: Record<string, string> = {};

  const put = (kind: string, itemId: string, texts: Row, language = 'de', live = true) => Promise.all(Object.entries(texts).map(([field, text]) => world.q(
    live
      ? `INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, published_text, published_origin, published_source_hash, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7, now())`
      : `INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, draft_text, draft_state, draft_origin, draft_source_hash)
         VALUES ($1, $2, $3, $4, $5, $6, 'generated', 'ai', $7)`,
    [world.ws, kind, itemId, field, language, text, sha('x')])));
  const read = (path: string, query: Row = {}) => request(world.app).get(path).set('Host', HOST).query({ workspace_id: world.ws, ...query });
  const kb = async (path: string, query: Row = {}) => (await read(`/api/widget/kb/${path}`, query).expect(200)).body;
  const article = async (slug: string, locale?: string) => (await kb('article', { slug, ...(locale ? { locale } : {}) })).article;
  const search = async (q: string, locale: string, match?: string) => (await kb('search', { q, locale, ...(match ? { match } : {}) })).results as Row[];
  const instant = async (q: string, locale: string) => (await read('/kb-suggest', { q, locale }).expect(200)).body.results as Row[];
  /** Every answer a visitor gets, as text. */
  const answers = async (locale: string) => Promise.all([
    ['categories', { locale, featured: 'returns,sizes' }], ['articles', { locale }], ['articles', { locale, category_id: category, limit: 1 }],
    ['category-articles', { locale, slug: 'orders' }], ['article', { locale, slug: 'returns' }], ['article', { locale, slug: 'returns', meta: '1' }],
    ['search', { locale, q: 'returns' }], ['search', { locale, q: 'returns order', match: 'words' }],
  ].map(async ([path, query]) => (await read(`/api/widget/kb/${path}`, query as Row)).text)
    .concat((async () => JSON.stringify(await instant('returns', locale)))()));
  const german = async () => {
    await put('kb_article', ids.returns, { title: 'Rückgabe', excerpt: 'So senden Sie Ware zurück', content: '<h2>Rückgabe</h2><p>Vierzehn Tage.</p>' });
    await put('kb_category', category, { name: 'Bestellungen', description: 'Alles zur Bestellung' });
    await world.forget();
    suggest.__resetKbSuggestCachesForTests();
  };

  /** The workspace on a plan of these keys, for one block. */
  const onPlan = async (entitlements: Row, run: () => Promise<void>) => {
    const forget = async () => { await world.forget(); suggest.__resetKbSuggestCachesForTests(); };
    process.env.SELF_HOST_BILLING_MODE = 'plans';
    world.config.selfHostBillingUnlimited = false;
    try {
      const [plan] = await world.q(`INSERT INTO public.billing_plans (name, slug, prices, limits, entitlements, is_active) VALUES ('P', $1, '{}', '{}', $2, true) RETURNING id`, [`p-${randomUUID()}`, JSON.stringify(entitlements)]);
      await world.q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
        VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
        ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [world.ws, plan.id]);
      await forget();
      await run();
    } finally {
      process.env.SELF_HOST_BILLING_MODE = 'unlimited';
      world.config.selfHostBillingUnlimited = true;
      await forget();
    }
  };

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'kb_content_translation');
    const { widgetKbRouter } = await import('../../../server/routes/kb.js');
    const { handleKbSuggest } = await import('../../../server/routes/widgetKbSuggest.js');
    suggest = await import('../../../server/services/knowledge-base/widgetSuggest.js');
    world.app.use('/api/widget/kb', widgetKbRouter);
    world.app.get('/kb-suggest', (req, res) => { void handleKbSuggest(req, res); });
    await world.q(`INSERT INTO public.workspace_domains (workspace_id, domain, verified) VALUES ($1, $2, true)`, [world.ws, HOST]);
    await world.q(
      `INSERT INTO public.widget_edition_settings (edition, visitor_languages) VALUES ('iran', $1), ('international', $1)
       ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`,
      [JSON.stringify({ enabled: ['en', 'de', 'tr'], fallback: 'en', preview: ['fr'] })]);
    await world.q(`UPDATE public.widget_settings SET locale = 'en' WHERE workspace_id = $1`, [world.ws]);
    category = (await world.q(
      `INSERT INTO public.knowledge_base_categories (workspace_id, name, slug, description, locale) VALUES ($1, 'Orders', 'orders', 'All about orders', 'en') RETURNING id`, [world.ws]))[0].id as string;
    let day = 1;
    for (const [slug, title, excerpt, content, locale, status] of [
      ['returns', 'Returns', 'How to send an order back', '<h2>Returns</h2><p>Fourteen days.</p>', 'en', 'published'],
      ['sizes', 'Sizes', '', '<p>Measure your foot. No returns.</p>', 'en', 'published'],
      ['kargo', 'Kargo', 'Teslimat', '<p>Üç gün.</p>', 'tr', 'published'],
      ['secret', 'Secret returns', 'Not ready', '<p>x</p>', 'en', 'draft'],
      ['old', 'Old', '', '<p>x</p>', 'en', 'archived'],
    ]) {
      ids[slug] = (await world.q(
        `INSERT INTO public.knowledge_base_articles (workspace_id, category_id, slug, title, excerpt, content, locale, status, visible_in_widget, created_at)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8::article_status, true, $9) RETURNING id`,
        [world.ws, category, slug, title, excerpt, content, locale, status, `2026-10-${String(day++).padStart(2, '0')}T00:00:00Z`]))[0].id as string;
    }
  }, 600_000);
  afterAll(() => world?.close());
  beforeEach(async () => {
    await world.q('DELETE FROM public.workspace_content_translations');
    await world.forget();
    suggest.__resetKbSuggestCachesForTests();
  });

  it('reads the published translation in every answer, at the original\'s address and place', async () => {
    const before = await kb('categories', { locale: 'de', featured: 'returns,sizes' });
    await german();
    const after = await kb('categories', { locale: 'de', featured: 'returns,sizes' });
    const returns = { title: 'Rückgabe', excerpt: 'So senden Sie Ware zurück' };
    expect(after).toEqual({
      ...before,
      categories: [{ ...before.categories[0], name: 'Bestellungen', description: 'Alles zur Bestellung' }],
      articles: before.articles.map((a: Row) => (a.slug === 'returns' ? { ...a, ...returns, locale: 'de' } : a)),
      featured: [{ slug: 'returns', ...returns }, before.featured[1]],
    });
    expect((await kb('articles', { locale: 'de' })).articles).toEqual(after.articles);
    const listed = (await kb('category-articles', { locale: 'de', slug: 'orders' })).articles as Row[];
    expect(listed.find((a) => a.slug === 'returns')).toEqual({ slug: 'returns', ...returns });
    expect(listed.every((a) => !('id' in a) && !('locale' in a))).toBe(true);
    expect(await article('returns', 'de')).toEqual({
      ...(await article('returns')), ...returns, content: '<h2>Rückgabe</h2><p>Vierzehn Tage.</p>', locale: 'de',
    });
    expect(await kb('article', { slug: 'returns', locale: 'de', meta: '1' })).toMatchObject({ article: { title: 'Rückgabe', author_name: null } });
    // Nothing translated: as it was written, and never half.
    expect(await article('sizes', 'de')).toEqual(await article('sizes'));
  });

  it('is found by the words of its translation and of its original, once, and shown in the visitor\'s language', async () => {
    await german();
    for (const match of [undefined, 'words']) {
      expect((await search('RÜCKGABE', 'de', match)).map((r) => [r.slug, r.title, r.locale])).toEqual([['returns', 'Rückgabe', 'de']]);
      expect((await search('vierzehn', 'de', match)).map((r) => r.slug)).toEqual(['returns']);
      const both = await search('returns', 'de', match);
      expect(both.map((r) => r.slug).sort()).toEqual(['returns', 'sizes']);
      expect(both.find((r) => r.slug === 'returns')!.title).toBe('Rückgabe');
      expect(await search('rückgabe', 'en', match)).toEqual([]);
    }
    expect(await search('zurück ware', 'de', 'words')).toMatchObject([{ slug: 'returns', snippet: 'So senden Sie Ware zurück', matches: ['zurück', 'ware'] }]);
    // The original's title holds the word: first, though only its original does.
    expect((await search('returns', 'de', 'words'))[0].slug).toBe('returns');
    expect((await kb('search', { q: 'returns', locale: 'de', limit: 1 })).results).toHaveLength(1);
  });

  it('instant answers do the same, with the translation\'s reading time', async () => {
    await put('kb_article', ids.returns, { title: 'Rückgabe', excerpt: 'So senden Sie Ware zurück', content: `<p>${'Wort '.repeat(600)}</p>` });
    await put('kb_article', ids.secret, { title: 'Rückgabe geheim', excerpt: 'x', content: '<p>x</p>' });
    await world.forget();
    const answer = { slug: 'returns', title: 'Rückgabe', snippet: 'So senden Sie Ware zurück', readingMinutes: 3 };
    expect(await instant('Wie geht die Rückgabe?', 'de')).toEqual([{ ...answer, matches: ['rückgabe'] }]);
    expect(await instant('returns', 'de')).toEqual([{ ...answer, matches: [] }]);
    expect(await instant('returns', 'en')).toMatchObject([{ slug: 'returns', title: 'Returns', readingMinutes: 1, matches: ['returns'] }]);
    expect(await instant('Rückgabe', 'en')).toEqual([]);
  });

  it('never gives a draft, a preview language, half an article, or unclean text; an outdated one goes on', async () => {
    const written = await answers('de');
    await put('kb_article', ids.returns, { title: 'Entwurf', excerpt: 'Entwurf', content: '<p>Entwurf</p>' }, 'de', false);
    await put('kb_article', ids.returns, { title: 'Retours', excerpt: 'Retours', content: '<p>Retours</p>' }, 'fr');
    await put('kb_article', ids.kargo, { title: 'Doppelt', excerpt: 'x', content: '<p>x</p>' }, 'tr');
    expect(await answers('de')).toEqual(written);
    for (const locale of ['fr', 'de-AT', 'xx']) expect(await answers(locale), locale).toEqual(written);
    // Written in the visitor's language: its own words.
    expect((await article('kargo', 'tr')).title).toBe('Kargo');
    // A title alone leaves the article as it was written; the summary alone may be missing.
    await world.q('DELETE FROM public.workspace_content_translations');
    await put('kb_article', ids.returns, { title: 'Rückgabe' });
    expect(await article('returns', 'de')).toEqual(await article('returns'));
    await put('kb_article', ids.returns, { content: '<p onclick="x()">Tage</p><script>alert(1)</script><img src="x" onerror="y()">' });
    const clean = await article('returns', 'de');
    expect(clean).toMatchObject({ title: 'Rückgabe', excerpt: null, locale: 'de' });
    expect(clean.content).toContain('<p>Tage</p>');
    expect(clean.content).not.toMatch(/script|onclick|onerror/);
  });

  it('an article that states another number since is read as it was written, all of it; other words change nothing', async () => {
    const original = { title: 'Returns', excerpt: 'How to send an order back', content: '<h2>Returns</h2><p>Fourteen days.</p>' };
    const write = async (parts: Partial<typeof original>) => {
      const next = { ...original, ...parts };
      await world.q('UPDATE public.knowledge_base_articles SET title = $2, excerpt = $3, content = $4 WHERE id = $1', [ids.returns, next.title, next.excerpt, next.content]);
      await world.forget();
      suggest.__resetKbSuggestCachesForTests();
    };
    await german();
    try {
      await write({ content: '<h2>Returns</h2><p>You have fourteen days.</p>' });
      expect(await article('returns', 'de')).toMatchObject({ title: 'Rückgabe', content: '<h2>Rückgabe</h2><p>Vierzehn Tage.</p>', locale: 'de' });
      await write({ content: '<h2>Returns</h2><p>30 days.</p>' });
      expect(await article('returns', 'de')).toEqual(await article('returns'));
      expect((await article('returns', 'de')).content).toBe('<h2>Returns</h2><p>30 days.</p>');
      // The summary alone moved on: no half article, in the page or in a list.
      await write({ excerpt: 'How to send an order back within 30 days' });
      expect(await article('returns', 'de')).toEqual(await article('returns'));
      expect((await kb('articles', { locale: 'de' })).articles).toEqual((await kb('articles', { locale: 'nl' })).articles);
      expect((await search('rückgabe', 'de')).map((r) => r.title)).toEqual(['Returns']);
    } finally {
      await write({});
    }
    expect((await article('returns', 'de')).title).toBe('Rückgabe');
  });

  it('a category whose description states another number since is read as it was written, its name too', async () => {
    const [was] = await world.q('SELECT description FROM public.knowledge_base_categories WHERE id = $1', [category]);
    const named = async () => {
      await world.forget();
      const [row] = ((await kb('categories', { locale: 'de' })).categories as Row[]).filter((c) => c.id === category);
      return [row.name, row.description];
    };
    const [name] = await named();
    await put('kb_category', category, { name: 'Bestellungen', description: 'Alles zur Bestellung' });
    try {
      expect(await named()).toEqual(['Bestellungen', 'Alles zur Bestellung']);
      await world.q('UPDATE public.knowledge_base_categories SET description = $2 WHERE id = $1', [category, 'Orders within 30 days']);
      expect(await named()).toEqual([name, 'Orders within 30 days']);
    } finally {
      await world.q('UPDATE public.knowledge_base_categories SET description = $2 WHERE id = $1', [category, was.description]);
    }
  });

  it('without a row, the table, its functions or the plan, every answer has the bytes it had', async () => {
    const written = await answers('nl');
    expect(await answers('de')).toEqual(written);
    await german();
    expect(await answers('de')).not.toEqual(written);
    const away = async (sql: string, back: string) => {
      await world.q(sql);
      try {
        await world.forget();
        suggest.__resetKbSuggestCachesForTests();
        expect(await answers('de'), sql).toEqual(written);
      } finally {
        await world.q(back);
      }
    };
    await away('ALTER TABLE public.workspace_content_translations RENAME TO wct_away', 'ALTER TABLE public.wct_away RENAME TO workspace_content_translations');
    // Only the search of translations fails: the lists are German, the originals are still found.
    await world.q('ALTER FUNCTION public.content_translation_kb_search(uuid, text, text[], boolean, boolean) RENAME TO search_away');
    try {
      expect((await search('returns', 'de')).map((r) => r.slug).sort()).toEqual(['returns', 'sizes']);
      expect(await search('rückgabe', 'de')).toEqual([]);
    } finally {
      await world.q('ALTER FUNCTION public.search_away(uuid, text, text[], boolean, boolean) RENAME TO content_translation_kb_search');
    }
    await onPlan({}, async () => { expect(await answers('de')).toEqual(written); });
  });

  it('a plan with every key but this one: the originals, and neither of the two places that ask the plan gives a text', async () => {
    const written = await answers('nl');
    await german();
    const { kbContentLanguage } = await import('../../../server/services/knowledge-base/contentOverlay.js');
    const { publishedItemTexts } = await import('../../../server/services/contentTranslation/resolve.js');
    const asked = async () => {
      const texts = await publishedItemTexts(world.config, { workspaceId: world.ws, language: 'de', kind: 'kb_article', itemIds: [ids.returns], fields: ['title'] });
      return [await kbContentLanguage(world.config, world.ws, 'de'), texts.find('kb_article', ids.returns, 'title', 'Returns')];
    };
    const without = everyPlanKeyBut('content_translation');
    await onPlan(without, async () => {
      expect(await answers('de')).toEqual(written);
      expect(await asked()).toEqual([null, null]);
    });
    await onPlan({ ...without, content_translation: true }, async () => {
      expect(await answers('de')).not.toEqual(written);
      expect(await asked()).toEqual(['de', 'Rückgabe']);
    });
  });

  it('a translation is no article: nothing counted, nothing for the AI to index, and it goes with its article', async () => {
    const state = async () => (await world.q(
      `SELECT (SELECT count(*) FROM public.knowledge_base_articles)::int AS articles, (SELECT count(*) FROM public.knowledge_base_change_events)::int AS events,
              (SELECT max(updated_at) FROM public.knowledge_base_articles)::text AS changed`))[0];
    const before = await state();
    await german();
    expect(await state()).toEqual(before);
    expect((await kb('categories', { locale: 'de' })).article_total).toBe(3);
    const [{ id }] = await world.q(`INSERT INTO public.knowledge_base_articles (workspace_id, slug, title, content, locale) VALUES ($1, 'gone', 'Gone', '<p>x</p>', 'en') RETURNING id`, [world.ws]);
    await put('kb_article', String(id), { title: 'Weg' });
    await world.q('DELETE FROM public.knowledge_base_articles WHERE id = $1', [id]);
    expect(await world.count('SELECT count(*) AS n FROM public.workspace_content_translations WHERE item_id = $1', [id])).toBe(0);
  });

  describe('what an editor translates', () => {
    let kind: (id: string) => ContentKind;
    beforeAll(async () => {
      await import('../../../server/services/contentTranslation/kinds/index.js');
      const registry = await import('../../../server/services/contentTranslation/registry.js');
      kind = (id) => registry.contentKind(id)!;
    });
    const list = (id: string, over: Row = {}) => kind(id).list({ config: world.config, workspaceId: world.ws, limit: 200, ...over });
    const short = (t: ContentText) => [Object.entries(ids).find(([, id]) => id === t.itemId)?.[0] ?? t.itemId, t.field, t.source, t.format, t.max, t.sourceLanguage];

    it('every article but an archived one, the text as a hash in a list and whole for its own item', async () => {
      const { texts, next } = await list('kb_article');
      expect(next).toBeUndefined();
      expect(texts.map(short)).toEqual([
        ['returns', 'title', 'Returns', 'text', 300, 'en'], ['returns', 'excerpt', 'How to send an order back', 'text', 2000, 'en'], ['returns', 'content', null, 'html', 500_000, 'en'],
        ['sizes', 'title', 'Sizes', 'text', 300, 'en'], ['sizes', 'content', null, 'html', 500_000, 'en'],
        ['kargo', 'title', 'Kargo', 'text', 300, 'tr'], ['kargo', 'excerpt', 'Teslimat', 'text', 2000, 'tr'], ['kargo', 'content', null, 'html', 500_000, 'tr'],
        ['secret', 'title', 'Secret returns', 'text', 300, 'en'], ['secret', 'excerpt', 'Not ready', 'text', 2000, 'en'], ['secret', 'content', null, 'html', 500_000, 'en'],
      ]);
      const own = (await list('kb_article', { itemId: ids.returns })).texts;
      expect(own.map((t) => t.source)).toEqual(['Returns', 'How to send an order back', '<h2>Returns</h2><p>Fourteen days.</p>']);
      expect(texts[2].sourceHash).toBe(sha(own[2].source!));
      expect((await list('kb_article', { itemId: ids.old })).texts).toHaveLength(2);
      for (const itemId of [randomUUID(), 'nope', '']) {
        expect((await list('kb_article', { itemId })).texts.length, itemId).toBe(itemId === '' ? 11 : 0);
      }
    });

    it('page by page, each article once', async () => {
      const seen: string[] = [];
      let after: string | undefined;
      let pages = 0;
      do {
        const page = await list('kb_article', { limit: 3, after });
        seen.push(...page.texts.filter((t) => t.field === 'title').map((t) => t.source!));
        after = page.next;
        pages++;
      } while (after);
      expect([pages, seen]).toEqual([2, ['Returns', 'Sizes', 'Kargo', 'Secret returns']]);
    });

    it('categories; and before 449d both still list, with no translation to compare', async () => {
      expect((await list('kb_category')).texts.map(short)).toEqual([
        [category, 'name', 'Orders', 'label', 200, 'en'], [category, 'description', 'All about orders', 'text', 2000, 'en'],
      ]);
      expect((await list('kb_category', { itemId: 'nope' })).texts).toEqual([]);
      await world.q('ALTER FUNCTION public.content_translation_article_hashes(uuid, uuid[]) RENAME TO hashes_away');
      try {
        expect((await list('kb_article')).texts.filter((t) => t.field === 'content')).toHaveLength(4);
      } finally {
        await world.q('ALTER FUNCTION public.hashes_away(uuid, uuid[]) RENAME TO content_translation_article_hashes');
      }
    });

    it('an article over the plan\'s limit is not listed: it is read-only and no visitor reads it', async () => {
      const state = await import('../../../server/services/billing/locks/state.js');
      const spy = vi.spyOn(state, 'resolveLockState').mockResolvedValue({
        ...state.unlockedState(), enabled: true,
        kb: { cut: { ts: '2026-10-02T00:00:00Z', id: ids.sizes }, locked: 3, limit: 2, ids: [ids.kargo, ids.secret, ids.old] },
      } as never);
      try {
        expect([...new Set((await list('kb_article')).texts.map((t) => short(t)[0]))]).toEqual(['returns', 'sizes']);
        expect((await list('kb_article', { itemId: ids.kargo })).texts).toEqual([]);
        await put('kb_article', ids.kargo, { title: 'Versand', excerpt: 'Lieferung', content: '<p>Drei Tage</p>' });
        expect(await search('versand', 'de')).toEqual([]);
      } finally {
        spy.mockRestore();
      }
    });
  });
});
