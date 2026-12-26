// @vitest-environment node
/**
 * Three things that are each switched on their own (docs/visitor-widget/P2E.md
 * §2.3): the language the widget speaks, the languages the AI answers in, and
 * the translation of messages between the visitor and an operator. All eight
 * combinations: each switch moves its own result and no other.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { widgetVisitorLanguage } from '../../../../shared/visitorLanguages';
import { CONVERSATION, NOW, WS, createTurnWorld, visitorSays } from './turnWorld';
import { modelThat, reads, type Held } from './answerMocks';

const w = vi.hoisted(() => ({ world: null, plan: true, published: [] }) as never) as Held;
vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => w.world.client }));
vi.mock('../../../../server/services/ai/index.js', async () => (await import('./answerMocks')).ai(w));
vi.mock('../../../../server/services/ai-agent/embeddings/index.js', async (o) => (await import('./answerMocks')).embeddings(w, o as never));
vi.mock('../../../../server/services/ai-billing/runContext.js', async (o) => (await import('./answerMocks')).billing(w, o as never));
vi.mock('../../../../server/services/ai-agent/settings.js', async (o) => (await import('./answerMocks')).settings(w, o as never));
vi.mock('../../../../server/services/platformRegion.js', async (o) => (await import('./answerMocks')).region(w, o as never));
vi.mock('../../../../server/middleware/featureGating.js', async (o) => (await import('./answerMocks')).plan(w, o as never));
vi.mock('../../../../server/services/widget/configSnapshot.js', async (o) => (await import('./answerMocks')).published(w, o as never));
vi.mock('../../../../server/services/ai-agent/platformGuards.js', () => ({ isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }) }));
vi.mock('../../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => {} }));
vi.mock('../../../../server/services/ai-agent/coalescing.js', async (o) => ({
  ...(await o<object>()), coalesceVisitorBurst: async () => ({ proceed: true, waitedMs: 0, supersededByMessageId: null }),
}));

const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../../server/services/ai-agent/engine.js');
const { __resetKnowledgeLanguagesForTests } = await import('../../../../server/services/ai-agent/knowledgeLanguages.js');
const { readTranslationSettings, translationFeature } = await import('../../../../server/services/translation/settings.js');

const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as never;
const ASKED = 'Was kostet der Versand nach Österreich und wie lange dauert er?';
const READ = { language: 'de', english: 'What does shipping to Austria cost and how long does it take?', search: { en: 'shipping Austria' } };

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});
beforeEach(() => { __resetKnowledgeLanguagesForTests(); w.published = ['en', 'fa', 'tr', 'de']; });

const COMBINATIONS = [false, true].flatMap((widget) => [false, true].flatMap((ai) => [false, true].map((translation) => ({ widget, ai, translation }))));

async function outcome({ widget, ai, translation }: (typeof COMBINATIONS)[number]) {
  w.plan = { without: [...(ai ? [] : ['ai_multilingual_answers']), ...(translation ? [] : ['ai_message_translation'])] };
  w.world = createTurnWorld({
    articles: [{ id: 'kb-ship', slug: 'shipping', locale: 'en', title: 'Shipping', similarity: 0.8, content: 'Delivery to Austria takes 4 to 6 days and costs EUR 7.90.' }],
    model: modelThat(READ, 'EUR 7.90.'),
    settings: { multilingual_answers: ai, handoff_on_low_confidence: false },
    widget: { widget_languages: widget ? null : ['en', 'tr'], locale: 'en' },
    tables: { conversation_translation_settings: [{ conversation_id: CONVERSATION, workspace_id: WS, enabled: translation, visitor_language: 'de' }] },
  });
  const speaks = widgetVisitorLanguage({
    policy: { enabled: [...w.published], fallback: null }, workspace: w.world.db.tables.widget_settings[0], header: 'de-DE,de;q=0.9',
  })?.id ?? null;
  await maybeRunAiAssistantAfterVisitorMessage(CONFIG, visitorSays(w.world, ASKED, { ui_language: speaks ?? undefined }) as never);
  const answer = w.world.requests.find((r) => !reads(r));
  const row = await readTranslationSettings(CONFIG, CONVERSATION);
  return {
    widget: speaks,
    answersInGerman: !!answer?.systemPrompt?.includes('German (Deutsch)'),
    readings: w.world.requests.filter(reads).length,
    translation: row?.enabled === true && await translationFeature(CONFIG, WS) === 'on',
    translationTouched: w.world.trace.some((t) => /message_translations/.test(String(t.query ?? '')) || /translation/.test(String(t.entryPoint ?? ''))),
  };
}

describe('the widget\'s language, the AI\'s answers and the translation of messages', () => {
  it.each(COMBINATIONS)('widget German $widget, AI in every language $ai, translation $translation', async (on) => {
    expect(await outcome(on)).toEqual({
      widget: on.widget ? 'de' : 'en',
      answersInGerman: on.ai,
      readings: on.ai ? 1 : 0,
      translation: on.translation,
      translationTouched: false,
    });
  });

  it('the AI\'s turn never loads the translation of messages: only the operator\'s draft asks who reads it', () => {
    const root = 'server/services/ai-agent';
    const files = (readdirSync(root, { recursive: true }) as string[]).filter((f) => f.endsWith('.ts'));
    expect(files.length).toBeGreaterThan(50);
    expect(files.filter((f) => /(?:from|import\()\s*'[^']*\/translation\//.test(readFileSync(`${root}/${f}`, 'utf8')))).toEqual([]);
    const translation = readdirSync('server/services/translation').filter((f) => f.endsWith('.ts'));
    expect(translation.filter((f) => /ai-agent\/(?:answerLanguages|engine|understand)/.test(readFileSync(`server/services/translation/${f}`, 'utf8')))).toEqual([]);
  });
});
