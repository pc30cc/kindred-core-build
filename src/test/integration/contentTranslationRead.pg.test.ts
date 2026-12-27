// @vitest-environment node
/**
 * Who reads what of the workspace's own texts, on a real PostgreSQL
 * (docs/visitor-widget/P2D.md §4-§5, §8): a visitor gets published texts of a
 * language the widget offers and nothing else, whatever fails; the editor
 * gets the counts per language and state, each person of what they may edit.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash, randomUUID } from 'node:crypto';
import { createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';
import type * as Resolve from '../../../server/services/contentTranslation/resolve';
import type * as Languages from '../../../server/services/contentTranslation/languages';

// A build with the files of every pack language but Japanese.
vi.mock('../../../server/services/widget/manifest.js', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  visitorLanguageAssets: (id: string) => (id === 'ja' ? { runtime: null, pack: null } : { runtime: 'r.js', pack: 'p.js' }),
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

suite('content translations, read (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let resolve: typeof Resolve;
  let languages: typeof Languages;
  let sales: string;

  const put = (kind: string, itemId: string, field: string, language: string, source: string, text: string, live = true) => world.q(
    live
      ? `INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, published_text, published_origin, published_source_hash, published_at)
         VALUES ($1, $2, $3, $4, $5, $6, 'manual', $7, now())`
      : `INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, draft_text, draft_state, draft_origin, draft_source_hash)
         VALUES ($1, $2, $3, $4, $5, $6, 'generated', 'ai', $7)`, [world.ws, kind, itemId, field, language, text, sha(source)]);
  const texts = (language: unknown) => resolve.contentTextsFor(world.config, world.ws, language);
  const policy = (value: Row) => world.q(
    `INSERT INTO public.widget_edition_settings (edition, visitor_languages) VALUES ('iran', $1), ('international', $1)
     ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`, [JSON.stringify(value)]);
  const overview = async () => (await world.get(`/api/content-translations/${world.ws}`).expect(200)).body;

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'content_translation_read');
    resolve = await import('../../../server/services/contentTranslation/resolve.js');
    languages = await import('../../../server/services/contentTranslation/languages.js');
    world.app.use('/api/content-translations', (await import('../../../server/routes/contentTranslations.js')).contentTranslationsRouter);
    sales = (await world.q(`INSERT INTO public.workspace_departments (workspace_id, name) VALUES ($1, 'Sales') RETURNING id`, [world.ws]))[0].id as string;
    await world.q(`UPDATE public.widget_settings SET locale = 'en' WHERE workspace_id = $1`, [world.ws]);
  }, 600_000);
  afterAll(() => world?.close());
  beforeEach(async () => {
    await world.q('DELETE FROM public.workspace_content_translations');
    await policy({ enabled: ['en', 'de', 'tr', 'ja'], fallback: 'en', preview: ['fr'] });
    await world.forget();
  });

  it('gives the published text of the asked language, else the original as it is', async () => {
    await put('department', sales, 'name', 'de', 'Sales', 'Vertrieb');
    await put('department', sales, 'name', 'tr', 'Sales', 'taslak', false);
    await put('kb_article', randomUUID(), 'title', 'de', 'x', 'nicht hier');
    const de = await texts('de');
    expect(de.text('department', sales, 'name', 'Sales')).toBe('Vertrieb');
    expect(de.text('department', randomUUID(), 'name', 'Support')).toBe('Support');
    expect(['', null, undefined].map((v) => de.text('department', sales, 'name', v))).toEqual(['', null, undefined]);
    // A draft is nobody's text yet; no language, no translation: the caller's old path.
    for (const other of ['tr', 'fa', 'nope', null]) expect(await texts(other)).toBe(resolve.NO_CONTENT_TEXTS);
  });

  it('an outdated translation goes on, the consent sentence does not', async () => {
    await put('department', sales, 'name', 'de', 'Selling', 'Verkauf');
    await put('call_text', '', 'consent_required', 'de', 'We record.', 'Wir zeichnen auf.');
    const de = await texts('de');
    expect(de.text('department', sales, 'name', 'Sales')).toBe('Verkauf');
    expect(de.find('call_text', '', 'consent_required', 'We record.')).toBe('Wir zeichnen auf.');
    expect(de.find('call_text', '', 'consent_required', 'We record and keep it.')).toBeNull();
  });

  it('one that says another number, price or date than its original does now is not read; one in other words is', async () => {
    const [before, now] = ['We answer until 17:00.', 'We answer until 18:00.'];
    await put('widget_text', '', 'welcome', 'de', before, 'Wir antworten bis 17 Uhr.');
    await put('widget_text', '', 'offline', 'de', 'Back on Monday, orders from €20.', 'Montag wieder da, Bestellungen ab 20 €.');
    const de = await texts('de');
    expect(de.text('widget_text', '', 'welcome', before)).toBe('Wir antworten bis 17 Uhr.');
    expect(de.text('widget_text', '', 'welcome', 'You get an answer until 5 pm.')).toBe('Wir antworten bis 17 Uhr.');
    expect(de.text('widget_text', '', 'welcome', now)).toBe(now);
    expect(de.outOfDate('widget_text', '', 'welcome', now)).toBe(true);
    expect(de.text('widget_text', '', 'offline', 'Closed. Back on Monday, orders from €20.')).toBe('Montag wieder da, Bestellungen ab 20 €.');
    for (const changed of ['Back on Monday, orders from €25.', 'Back on Tuesday, orders from €20.']) {
      expect([changed, de.text('widget_text', '', 'offline', changed)]).toEqual([changed, changed]);
    }
  });

  it('a publish shows after its announcement, and what is kept is one language of one workspace', async () => {
    const { invalidateLocal } = await import('../../../server/lib/cacheBus.js');
    expect(await texts('de')).toBe(resolve.NO_CONTENT_TEXTS);
    await put('department', sales, 'name', 'de', 'Sales', 'Vertrieb');
    expect(await texts('de')).toBe(resolve.NO_CONTENT_TEXTS);
    invalidateLocal(resolve.contentCacheScopes(world.ws));
    expect((await texts('de')).text('department', sales, 'name', 'Sales')).toBe('Vertrieb');
    expect(await resolve.contentTextsFor(world.config, randomUUID(), 'de')).toBe(resolve.NO_CONTENT_TEXTS);
    expect(await resolve.contentTextsFor(world.config, world.ws, 'de', { allowed: false })).toBe(resolve.NO_CONTENT_TEXTS);
  });

  it('a request may name only a language the widget offers: none in preview, none the workspace left out, no other spelling of its own', async () => {
    const asked = async (values: unknown[]) => Promise.all(values.map((v) => languages.visitorContentLanguage(world.config, world.ws, v)));
    expect(await asked(['de', 'DE', 'fr', 'ja', 'de-AT', '', undefined, 7])).toEqual(['de', 'de', null, null, null, null, null, null]);
    await world.q(`UPDATE public.widget_settings SET widget_languages = '{en}' WHERE workspace_id = $1`, [world.ws]);
    await world.forget();
    expect(await asked(['en', 'de'])).toEqual(['en', null]);
    expect(await languages.contentLanguages(world.config, world.ws)).toEqual({ languages: ['en'], sourceLanguage: 'en' });
    // Fixed to one language: held to the platform's, not to the list the widget had before.
    await world.q(`UPDATE public.widget_settings SET widget_language = 'de' WHERE workspace_id = $1`, [world.ws]);
    await world.forget();
    expect(await asked(['de', 'fr'])).toEqual(['de', null]);
    expect((await languages.contentLanguages(world.config, world.ws)).languages).toContain('de');
    await world.q(`UPDATE public.widget_settings SET widget_language = 'auto', widget_languages = NULL WHERE workspace_id = $1`, [world.ws]);
  });

  it('the overview counts each language\'s texts by state, without a text in it', async () => {
    await put('department', sales, 'name', 'de', 'Sales', 'Vertrieb');
    await put('department', sales, 'name', 'tr', 'Selling', 'Satış');
    const body = await overview();
    expect(body).toMatchObject({ ready: true, allowed: true, ai: true, languages: ['en', 'de', 'tr'], source_language: 'en' });
    expect(body.kinds.find((k: Row) => k.id === 'department')).toEqual({
      id: 'department', group: 'team', can_publish: true, total: 1, counts: { en: { original: 1 }, de: { published: 1 }, tr: { outdated: 1 } },
    });
    expect(JSON.stringify(body)).not.toMatch(/Vertrieb|Sales/);
  });

  it('a member without a right to edit anything is refused, a stranger too', async () => {
    const [{ role }] = await world.q('SELECT role::text AS role FROM public.workspace_members WHERE workspace_id = $1 AND user_id = $2', [world.ws, world.owner]);
    try {
      await world.q(`UPDATE public.workspace_members SET role = 'agent' WHERE workspace_id = $1 AND user_id = $2`, [world.ws, world.owner]);
      expect((await world.get(`/api/content-translations/${world.ws}`)).body).toEqual({ error: 'content_permission_required', code: 'content_permission_required' });
    } finally {
      await world.q(`UPDATE public.workspace_members SET role = $3 WHERE workspace_id = $1 AND user_id = $2`, [world.ws, world.owner, role]);
    }
    expect((await world.get(`/api/content-translations/${randomUUID()}`)).status).toBe(403);
  });

  it('a plan without the key: visitors read the originals, the editor sees the counts and that it is locked', async () => {
    await put('department', sales, 'name', 'de', 'Sales', 'Vertrieb');
    process.env.SELF_HOST_BILLING_MODE = 'plans';
    world.config.selfHostBillingUnlimited = false;
    try {
      const [plan] = await world.q(`INSERT INTO public.billing_plans (name, slug, prices, limits, is_active) VALUES ('P', 'content-test', '{}', '{}', true) RETURNING id`);
      await world.q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
        VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
        ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [world.ws, plan.id]);
      const on = async (entitlements: Row) => {
        await world.q(`UPDATE public.billing_plans SET entitlements = $2 WHERE id = $1`, [plan.id, JSON.stringify({ widget_visitor_languages: true, ...entitlements })]);
        await world.forget();
      };
      await on({ ai_assistant: true });
      expect(await texts('de')).toBe(resolve.NO_CONTENT_TEXTS);
      expect(await overview()).toMatchObject({ allowed: false, ai: false, kinds: [{ id: 'department', counts: { de: { published: 1 } } }] });
      await on({ content_translation: true });
      expect((await texts('de')).text('department', sales, 'name', 'Sales')).toBe('Vertrieb');
      expect(await overview()).toMatchObject({ allowed: true, ai: false });
      await on({ content_translation: true, ai_assistant: true });
      expect(await overview()).toMatchObject({ allowed: true, ai: true });
      // Without visitor languages: the region's only; the German text waits.
      await on({ content_translation: true, widget_visitor_languages: false });
      expect(await overview()).toMatchObject({ allowed: true, languages: expect.not.arrayContaining(['de']) });
      await on({ content_translation: true });
      expect((await texts('de')).text('department', sales, 'name', 'Sales')).toBe('Vertrieb');
    } finally {
      process.env.SELF_HOST_BILLING_MODE = 'unlimited';
      world.config.selfHostBillingUnlimited = true;
    }
  });

  it('before 449d visitors read the originals and the editor is told', async () => {
    await world.q('ALTER TABLE public.workspace_content_translations RENAME TO wct_away');
    try {
      await world.forget();
      expect(await texts('de')).toBe(resolve.NO_CONTENT_TEXTS);
      expect(await resolve.publishedItemTexts(world.config, { workspaceId: world.ws, language: 'de', kind: 'kb_article', itemIds: ['x'] })).toBe(resolve.NO_CONTENT_TEXTS);
      expect(await overview()).toMatchObject({ ready: false, kinds: [{ id: 'department', counts: { de: { missing: 1 } } }] });
    } finally {
      await world.q('ALTER TABLE public.wct_away RENAME TO workspace_content_translations');
    }
  });
});
