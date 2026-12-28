// @vitest-environment node
/**
 * The visitor widgets' reads of the workspace's published texts, on a real
 * PostgreSQL and PostgREST (docs/visitor-widget/P2D.md §5.3-§5.4): which
 * languages the call widget's bootstrap names, and the department list in the
 * visitor's language.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { createTranslationPgWorld, type TranslationPgWorld } from './translationPgWorld';
import type * as Resolve from '../../../server/services/contentTranslation/resolve';
import type * as CallContent from '../../../server/services/callCenter/widgetContent';

vi.mock('../../../server/services/widget/manifest.js', async (actual) => ({
  ...(await actual<Record<string, unknown>>()),
  visitorLanguageAssets: () => ({ runtime: 'r.js', pack: 'p.js' }),
}));

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');

suite('content translations, the widgets\' reads (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let resolve: typeof Resolve;
  let call: typeof CallContent;
  const put = (kind: string, itemId: string, field: string, language: string, source: string, text: string, live = true) => world.q(
    `INSERT INTO public.workspace_content_translations (workspace_id, kind, item_id, field, language, ${live ? 'published_text, published_origin, published_source_hash, published_at' : 'draft_text, draft_state, draft_origin, draft_source_hash'})
     VALUES ($1, $2, $3, $4, $5, ${live ? `$6, 'manual', $7, now()` : `$6, 'generated', 'ai', $7`})`, [world.ws, kind, itemId, field, language, text, sha(source)]);
  const languages = (departments = true) => call.callContentLanguages(world.config, world.ws, { available: ['en', 'de', 'tr', 'fr'], defaultLocale: 'en', departments });

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'content_translation_widget');
    resolve = await import('../../../server/services/contentTranslation/resolve.js');
    call = await import('../../../server/services/callCenter/widgetContent.js');
    await world.q(`UPDATE public.widget_settings SET locale = 'tr' WHERE workspace_id = $1`, [world.ws]);
    await world.q(
      `INSERT INTO public.widget_edition_settings (edition, visitor_languages) VALUES ('iran', $1), ('international', $1)
       ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`,
      [JSON.stringify({ enabled: ['en', 'de', 'tr'], fallback: 'en', preview: ['fr'] })]);
  }, 600_000);
  afterAll(() => world?.close());
  beforeEach(async () => {
    await world.q('DELETE FROM public.workspace_content_translations');
    await world.forget();
  });

  it('names the languages with a published call text that visitors are offered: no draft, no preview, no other kind', async () => {
    expect(await languages()).toBeNull();
    await put('call_form', 'topic', 'label', 'de', 'Topic', 'Thema');
    await put('call_form', 'topic', 'placeholder', 'de', 'Hint', 'Hinweis');
    await put('call_form', 'topic', 'label', 'tr', 'Topic', 'taslak', false);
    await put('call_form', 'topic', 'label', 'fr', 'Topic', 'aperçu');
    await put('widget_text', '', 'welcome', 'en', 'x', 'hello');
    expect((await resolve.publishedContentLanguages(world.config, world.ws, ['call_form'])).sort()).toEqual(['de', 'fr']);
    expect(await languages()).toEqual({ languages: ['de'], originals: ['tr', 'en'] });
  });

  it('a department\'s name counts only where the widget offers the choice', async () => {
    await put('department', 'd1', 'name', 'de', 'Sales', 'Vertrieb');
    expect((await languages())?.languages).toEqual(['de']);
    expect(await languages(false)).toBeNull();
  });
});
