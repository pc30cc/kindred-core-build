// @vitest-environment node
/**
 * The AI assistant's own words on the translations page
 * (server/services/contentTranslation/kinds/aiAssistant.ts;
 * docs/visitor-widget/P2E.md §9): only what the owner wrote, in the language
 * it was written in, within the limit the settings hold it to, each with a
 * label in the panel's languages. Saving and publishing them:
 * src/test/integration/contentTranslationEdit.pg.test.ts.
 */
import { beforeEach, expect, it, vi } from 'vitest';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { DEFAULT_AI_FALLBACK_MESSAGE } from '../../../shared/systemMessages';

const db = vi.hoisted(() => ({ settings: null as Record<string, unknown> | null, locale: 'en' as string | null, error: null as { message: string } | null }));
vi.mock('../../../server/supabase', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const b: Record<string, unknown> = {
        select: () => b, eq: () => b,
        maybeSingle: async () => (table === 'ai_agent_settings' ? { data: db.error ? null : db.settings, error: db.error } : { data: { locale: db.locale }, error: null }),
      };
      return b;
    },
  }),
  getSupabaseClient: () => null,
}));
await import('../../../server/services/contentTranslation/kinds/aiAssistant');
const { contentKind } = await import('../../../server/services/contentTranslation/registry');
const list = async () => (await contentKind('ai_text')!.list({ config: {} as never, workspaceId: 'ws', limit: 100 })).texts;

const NOTHING = { intro_message: null, intro_message_localized: {}, handoff_message_localized: {}, handoff_prechat_message_localized: {}, fallback_message: DEFAULT_AI_FALLBACK_MESSAGE };
beforeEach(() => { Object.assign(db, { settings: { ...NOTHING }, locale: 'en', error: null }); });

it('what the owner did not write is not listed: the built-in lines have their own languages', async () => {
  expect(await list()).toEqual([]);
  db.settings = { ...NOTHING, intro_message: '  ', intro_message_localized: { en: '' }, fallback_message: ` ${DEFAULT_AI_FALLBACK_MESSAGE} ` };
  expect(await list()).toEqual([]);
  db.settings = null;
  expect(await list()).toEqual([]);
});

it('lists the greeting, the two handoff lines and the fallback, with the languages the owner wrote', async () => {
  db.settings = {
    intro_message: 'An old greeting', intro_message_localized: { tr: 'Merhaba', en: 'Hello' }, handoff_message_localized: { fa: 'وصل می‌کنم' },
    handoff_prechat_message_localized: { en: 'Your details, please' }, fallback_message: 'Let me ask a colleague.',
  };
  const texts = await list();
  expect(texts.map(({ itemId, field, source, sourceLanguage, max, format }) => ({ itemId, field, source, sourceLanguage, max, format }))).toEqual([
    { itemId: '', field: 'intro', source: 'Hello', sourceLanguage: 'en', max: 1_000, format: 'text' },
    { itemId: '', field: 'handoff', source: 'وصل می‌کنم', sourceLanguage: 'fa', max: 1_000, format: 'text' },
    { itemId: '', field: 'handoff_prechat', source: 'Your details, please', sourceLanguage: 'en', max: 1_000, format: 'text' },
    { itemId: '', field: 'fallback', source: 'Let me ask a colleague.', sourceLanguage: undefined, max: 500, format: 'text' },
  ]);
  expect(texts[0].own).toMatchObject({ tr: 'Merhaba' });
  expect(texts[0].own).not.toHaveProperty('en');
  for (const { label } of texts) {
    for (const words of [en, fa, tr]) expect(label.key.split('.').reduce<unknown>((at, key) => (at as Record<string, unknown>)?.[key], words), label.key).toEqual(expect.any(String));
  }
});

it('a greeting from before the languages is one text of no known language', async () => {
  db.settings = { ...NOTHING, intro_message: 'An old greeting' };
  expect(await list()).toMatchObject([{ field: 'intro', source: 'An old greeting' }]);
  expect((await list())[0]).not.toHaveProperty('sourceLanguage');
});

it('settings that cannot be read are an error, never an empty list', async () => {
  db.error = { message: 'down' };
  await expect(list()).rejects.toThrow('down');
});
