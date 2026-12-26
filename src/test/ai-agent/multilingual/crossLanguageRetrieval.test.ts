// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- stored run metadata is read loosely. */
/**
 * A question in any visitor language finds the article that answers it in the
 * language the shop wrote it in (docs/visitor-widget/P2E.md §4), through the
 * whole engine, and the part of the article the answer model gets holds the
 * answer. The vectors and what the model reads in a question are fakes
 * (corpus.ts); the search, the scores and the cut are the real ones.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { VISITOR_LANGUAGE_IDS } from '../../../../shared/visitorLanguages';
import { NOW, createTurnWorld, visitorSays, type TurnWorld } from './turnWorld';
import { ARTICLES, QUESTIONS, articlesFor, readingOf, type Question } from './corpus';

const w = vi.hoisted(() => ({ world: null as unknown as TurnWorld }));
const later = (of: () => Record<string, unknown>) => new Proxy({}, {
  get: (_t, key) => (key === 'then' ? undefined : (...args: unknown[]) => (of()[key as string] as (...a: unknown[]) => unknown)(...args)),
}) as Record<string, never>;

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => w.world.client }));
vi.mock('../../../../server/services/ai/index.js', () => {
  const ai = later(() => w.world.ai);
  return { resolveAIConfig: ai.resolveAIConfig, executeAICompletion: ai.executeAICompletion, executeAICompletionWithConfig: ai.executeAICompletionWithConfig };
});
vi.mock('../../../../server/services/ai-agent/embeddings/index.js', async (original) => ({
  ...(await original<object>()),
  resolveEmbeddingProvider: async () => (w.world.vectors ? w.world.embeddings : { name: 'noop', model: 'noop', dimensions: 0, embedTexts: async () => [] }),
}));
vi.mock('../../../../server/services/ai-billing/runContext.js', async (original) => {
  const billing = later(() => w.world.billing);
  return { ...(await original<object>()), beginAiRunGuarded: billing.beginAiRunGuarded, settleAiRun: billing.settleAiRun, failAiRun: billing.failAiRun };
});
vi.mock('../../../../server/services/ai-agent/coalescing.js', async (original) => ({
  ...(await original<object>()), coalesceVisitorBurst: async () => ({ proceed: true, waitedMs: 0, supersededByMessageId: null }),
}));
vi.mock('../../../../server/services/ai-agent/settings.js', async (original) => ({
  ...(await original<object>()), getOrCreateSettings: async () => w.world.settings,
}));
vi.mock('../../../../server/services/ai-agent/platformGuards.js', () => ({ isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }) }));
vi.mock('../../../../server/services/platformRegion.js', async (original) => ({
  ...(await original<object>()), getPlatformAllowedLocales: async () => w.world.platformLocales, getPlatformEditionOrNull: async () => 'international',
}));
vi.mock('../../../../server/middleware/featureGating.js', async (original) => ({
  ...(await original<object>()), checkEntitlementFromDB: async () => ({ allowed: true }),
}));
vi.mock('../../../../server/services/widget/configSnapshot.js', async (original) => ({
  ...(await original<object>()), getWidgetPlatformSnapshot: async () => ({}), editionVisitorLanguagePolicy: () => ({ enabled: [...VISITOR_LANGUAGE_IDS], fallback: null }),
}));
vi.mock('../../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => {} }));

const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../../server/services/ai-agent/engine.js');
const { __resetKnowledgeLanguagesForTests } = await import('../../../../server/services/ai-agent/knowledgeLanguages.js');

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const reads = (request: { requestId?: string }) => request.requestId?.endsWith(':understand') === true;

/** One question asked, and what the answer model was given for it. */
async function ask(question: Question, language: string, { vectors, text, tag }: { vectors: boolean; text?: string; tag?: string | null }) {
  __resetKnowledgeLanguagesForTests();
  // The same meaning in the same language is nearer than in another one.
  const near = ARTICLES.find((a) => a.id === question.article)!.locale === language ? 0.55 : 0.41;
  w.world = createTurnWorld({
    articles: vectors ? articlesFor(question, near) : ARTICLES.map((a) => ({ ...a, similarity: 0 })), vectors,
    settings: { multilingual_answers: true },
    model: (r) => (reads(r) ? readingOf(question, tag === undefined ? language : tag) : 'Answer.'),
  });
  await maybeRunAiAssistantAfterVisitorMessage({} as never, visitorSays(w.world, text ?? question.asked[language], { ui_language: 'en' }) as never);
  const answer = w.world.requests.find((r) => !reads(r));
  const first = /BEGIN SOURCES[\s\S]*?\[1\] \(\w+\)[^\n]*\n([\s\S]*?)\n---/.exec(answer?.prompt ?? '')?.[1] ?? '';
  const run = w.world.db.tables.ai_agent_runs?.at(-1) as { metadata: Record<string, any> } | undefined;
  const sources = (run?.metadata.retrieval.selected_sources ?? []) as Array<{ id: string; vector_score: number; final_score: number }>;
  return { read: w.world.requests.filter(reads).length, first, sources, meta: run?.metadata ?? {}, prompt: answer?.prompt ?? '' };
}

const BANDS = ['none', 'weak', 'medium', 'strong'];
const band = (meta: Record<string, any>) => BANDS.indexOf(meta.retrieval_strength ?? meta.answer_strategy?.retrieval_strength ?? 'none');

const cases = Object.entries(QUESTIONS).flatMap(([name, q]) => VISITOR_LANGUAGE_IDS.map((id) => [name, id, q] as const));

describe.each([['with vectors', true], ['without an embedding provider', false]])('%s', (_name, vectors) => {
  it.each(cases.filter(([, id]) => !['en', 'fa', 'tr'].includes(id)))('%s asked in %s', async (_q, id, question) => {
    const turn = await ask(question, id, { vectors });
    expect(turn.read).toBe(1);
    expect(turn.sources[0]?.id).toBe(question.article);
    expect(turn.first).toContain(question.answer);
    expect(turn.sources.length).toBeGreaterThanOrEqual(vectors ? 3 : 1);
    expect(turn.meta.retrieval.gloss).toBe(true);
    // As good as when it is asked in the article's own language.
    const own = ARTICLES.find((a) => a.id === question.article)!.locale;
    const same = await ask(question, own, { vectors });
    expect(same.read).toBe(0);
    expect(same.sources[0]?.id).toBe(question.article);
    expect(band(turn.meta)).toBeGreaterThanOrEqual(band(same.meta));
  });
});

describe('a question the rules read themselves', () => {
  const RULED = ['en', 'fa', 'tr'];
  it.each(Object.entries(QUESTIONS))('%s in the article\'s language asks no model, with and without vectors', async (_n, question) => {
    const own = ARTICLES.find((a) => a.id === question.article)!.locale;
    for (const vectors of [true, false]) {
      const turn = await ask(question, own, { vectors });
      expect(turn.read).toBe(0);
      expect(turn.sources[0].id).toBe(question.article);
      expect(turn.first).toContain(question.answer);
      expect(turn.meta.retrieval).not.toHaveProperty('gloss');
    }
  });
  it.each(Object.entries(QUESTIONS))('%s in another of the three is found by its meaning, as today', async (_n, question) => {
    const own = ARTICLES.find((a) => a.id === question.article)!.locale;
    for (const id of RULED.filter((l) => l !== own)) {
      const turn = await ask(question, id, { vectors: true });
      expect([id, turn.read, turn.sources.map((s) => s.id).includes(question.article)]).toEqual([id, 0, true]);
    }
  });
});

describe('languages that are nearly another', () => {
  const { shipping, refund } = QUESTIONS;
  it.each([
    // What the model says, what the widget answers in.
    ['European Portuguese', shipping, 'Quanto tempo demora a encomenda a chegar à Áustria?', 'pt-PT', 'pt-BR'],
    // Not a language the widget speaks: understood and found, answered as today.
    ['Traditional Chinese', refund, '請問我有多少天可以申請退款？', 'zh-Hant', 'en'],
    ['Chinese by its plain tag', refund, '多少天内可以退款', 'zh', 'zh-Hans'],
    ['Urdu', refund, 'رقم کی واپسی کے لیے کتنے دن ہیں؟', 'ur', 'ur'],
    ['Arabic', refund, 'كم يوما لدي لاسترداد المبلغ؟', 'ar', 'ar'],
  ] as const)('%s', async (_name, question, text, tag, answered) => {
    const turn = await ask(question, '', { vectors: false, text, tag });
    expect(turn.read).toBe(1);
    expect(turn.sources[0].id).toBe(question.article);
    expect(turn.first).toContain(question.answer);
    expect(turn.meta.locale).toBe(answered);
  });
  it('Persian stays Persian beside them, and asks nobody', async () => {
    const turn = await ask(refund, 'fa', { vectors: false });
    expect([turn.read, turn.meta.locale]).toEqual([0, 'fa']);
  });
  it('a message in two languages is answered in its main one', async () => {
    const turn = await ask(shipping, 'de', { vectors: false, text: 'Hi, quick question: wie lange dauert der Versand nach Österreich, please?' });
    expect([turn.read, turn.meta.locale, turn.sources[0].id]).toEqual([1, 'de', 'en-shipping']);
  });
});

it('when nothing could read the question, its meaning still finds the article, and the turn answers', async () => {
  const question = QUESTIONS.shipping;
  __resetKnowledgeLanguagesForTests();
  w.world = createTurnWorld({
    articles: articlesFor(question, 0.55), settings: { multilingual_answers: true },
    model: (r) => { if (reads(r)) throw new Error('down'); return 'Antwort.'; },
  });
  const result = await maybeRunAiAssistantAfterVisitorMessage({} as never, visitorSays(w.world, question.asked.de, { ui_language: 'de' }) as never);
  expect(result).toMatchObject({ ran: true, action: 'replied' });
  const { metadata } = w.world.db.tables.ai_agent_runs.at(-1) as { metadata: Record<string, any> };
  expect(metadata.language).toMatchObject({ understood_by: 'failed', response_language: 'de', search_languages: [] });
  expect(metadata.retrieval.selected_sources[0].id).toBe('en-shipping');
  expect(metadata.retrieval).not.toHaveProperty('gloss');
});
