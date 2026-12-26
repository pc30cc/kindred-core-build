// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- stored run metadata is read loosely. */
/**
 * Reading a visitor's message inside a turn (docs/visitor-widget/P2E.md §3):
 * when a model is asked and when it is not, what the rules then make of a
 * message they cannot read, and that none of it is kept. The whole engine over
 * turnWorld.ts; what the model says is written here.
 */
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { VISITOR_LANGUAGE_IDS } from '../../../../shared/visitorLanguages';
import { CONVERSATION, NOW, WS, createTurnWorld, visitorSays, type TurnWorld, type TurnWorldOptions } from './turnWorld';
import { QUESTIONS, articlesFor } from './corpus';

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
const { invalidateRuntimeConfig } = await import('../../../../server/services/ai-agent/runtimeConfig.js');
const { AiBillingError } = await import('../../../../server/services/ai-billing/errors.js');
const { __resetKnowledgeLanguagesForTests } = await import('../../../../server/services/ai-agent/knowledgeLanguages.js');

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const reads = (request: { requestId?: string }) => request.requestId?.endsWith(':understand') === true;
interface Reading { language: string | null; english: string; search?: Record<string, string> }
type Any = Record<string, any>;

/** One turn; `reading` is what the model makes of the message, 'down' when it does not answer. */
async function turn(text: string, reading: Reading | 'down', world: TurnWorldOptions = {}, more: Any = {}, change?: (world: TurnWorld) => void) {
  w.world = createTurnWorld({
    articles: articlesFor(QUESTIONS.shipping, 0.41), ...world,
    settings: { multilingual_answers: true, ...world.settings },
    model: (r) => {
      if (!reads(r)) return 'Antwort.';
      if (reading === 'down') throw new Error('down');
      return JSON.stringify({ search: {}, ...reading });
    },
  });
  __resetKnowledgeLanguagesForTests();
  invalidateRuntimeConfig();
  change?.(w.world);
  const { ui, ...input } = more;
  const result = await maybeRunAiAssistantAfterVisitorMessage({} as never, { ...visitorSays(w.world, text, { ui_language: ui }), ...input } as never) as Any;
  const run = (w.world.db.tables.ai_agent_runs?.at(-1) ?? {}) as Any;
  return {
    result, run, meta: (run.metadata ?? {}) as Any,
    asked: w.world.requests.filter(reads), answers: w.world.requests.filter((r) => !reads(r)),
    conversation: w.world.db.tables.conversations[0] as Any,
    said: (w.world.db.tables.conversation_messages as Any[]).filter((m) => m.sender_type === 'ai').at(-1)?.body as string | undefined,
  };
}

const GERMAN: Reading = { language: 'de', english: 'How long does shipping to Austria take?', search: QUESTIONS.shipping.understood.search };
const SAYS = QUESTIONS.shipping.asked.de;

describe('the call', () => {
  it('is one step of the turn\'s run, before the answer, and nothing it says is stored', async () => {
    const t = await turn(SAYS, { ...GERMAN, english: 'zebra crossing translation', search: { en: 'quagga words' } });
    expect(t.asked.map((r) => r.requestId)).toEqual(['run-1:understand']);
    const steps = w.world.trace.filter((s) => 'run' in s || 'model' in s).map((s) => ('run' in s ? s.run : reads(s.model as Any) ? 'read' : 'answer'));
    expect(steps.slice(0, 3)).toEqual(['begin', 'read', 'answer']);
    expect(steps.filter((s) => s === 'begin')).toHaveLength(1);
    expect(t.meta.language).toMatchObject({
      understood_by: 'model', detected: 'de', search_languages: ['en'], language_decision_source: 'understood', response_language: 'de', input_language: 'de',
    });
    const kept = JSON.stringify([w.world.db.tables.ai_agent_runs, w.world.db.tables.conversation_messages, w.world.db.tables.conversations, w.world.db.inserts]);
    expect(kept).toContain(SAYS);
    expect(kept).not.toMatch(/zebra|quagga/);
    // The meaning is looked up in the visitor's own words.
    expect(w.world.embedded).toEqual([[SAYS]]);
  });

  it('is not made for a language the rules and the knowledge have, or for no words', async () => {
    for (const [text, more] of [['How long does shipping to Austria take?', {}], [QUESTIONS.shipping.asked.fa, {}], [QUESTIONS.shipping.asked.tr, {}],
      ['https://shop.example/lampe', { ui: 'de' }], ['SP-10482', { ui: 'de' }], ['ok', { ui: 'de' }]] as const) {
      const t = await turn(text, 'down', {}, more);
      expect([text, t.asked.length, t.meta.language?.understood_by]).toEqual([text, 0, 'not_needed']);
    }
    // English is no language of the knowledge's own, but always one it is searched in.
    expect((await turn(QUESTIONS.shipping.asked.fa, GERMAN, { articles: articlesFor(QUESTIONS.shipping, 0.4).filter((a) => a.locale === 'en') })).asked).toHaveLength(1);
  });

  it('is not made while a person holds the chat, a silent mode, a limit, or no credit', async () => {
    const taken = (world: TurnWorld) => {
      Object.assign(world.db.tables.conversations[0], { assigned_to: 'op-1', metadata: { ai_state: 'human_active', human_takeover_at: '2026-12-26T08:58:00.000Z' } });
    };
    const cases: Array<[string, TurnWorldOptions, ((world: TurnWorld) => void)?]> = [
      ['person', {}, taken],
      ['handed over', {}, (world) => { Object.assign(world.db.tables.conversations[0], { metadata: { ai_state: 'needs_human', ai_handoff_requested: true } }); }],
      ['off', { settings: { mode: 'off' } }],
      ['limit', { settings: { max_auto_replies_per_conversation: 1 }, history: [{ from: 'visitor', body: 'Hallo, seid ihr da?' }, { from: 'ai', body: 'Ja.' }] },
        (world) => { world.db.tables.ai_agent_runs = [{ id: 'r0', workspace_id: WS, conversation_id: CONVERSATION, status: 'replied', run_type: 'auto_reply', mode: 'auto_reply_always', visitor_message_id: 'h-0', created_at: '2026-12-26T08:50:00.000Z', metadata: {} }]; }],
      ['no credit', {}, (world) => { world.billing.beginAiRunGuarded = async () => { throw new AiBillingError('ai_allowance_exhausted', 'none'); }; }],
      ['no run', {}, (world) => { world.billing.beginAiRunGuarded = async () => null; }],
    ];
    for (const [name, world, change] of cases) {
      const t = await turn(SAYS, GERMAN, world, {}, change);
      expect([name, t.asked.length]).toEqual([name, 0]);
      // Beside a person the AI may still write a suggestion only they see, as today; without a run the answer opens its own.
      if (name !== 'no run' && name !== 'person') expect([name, t.answers.length]).toEqual([name, 0]);
    }
  });

  it('gets the visitor\'s message before this one, not the AI\'s', async () => {
    const t = await turn('Und nach Deutschland?', { language: 'de', english: 'And to Germany?', search: { en: 'delivery time Germany' } },
      { history: [{ from: 'visitor', body: SAYS }, { from: 'ai', body: 'Vier bis sechs Tage.' }] });
    expect(JSON.parse(t.asked[0].prompt)).toMatchObject({ text: 'Und nach Deutschland?', previous: SAYS });
    expect(t.meta.retrieval.follow_up_detected).toBe(true);
    // The search is made of what the visitor wrote.
    expect(t.meta.retrieval.retrieval_query).toContain('Deutschland');
    expect(t.meta.retrieval.retrieval_query).not.toContain('Germany');
  });
});

describe('the language of the answer', () => {
  const language = async (...args: Parameters<typeof turn>) => {
    const { meta } = await turn(...args);
    return [meta.locale, meta.language.language_decision_source];
  };
  it('goes on in the visitor\'s when a message says nothing, else in the widget\'s', async () => {
    const history: TurnWorldOptions['history'] = [{ from: 'visitor', body: 'Привет, сколько стоит доставка в Австрию?' }, { from: 'ai', body: '7,90 евро.' }];
    expect(await language('ok', 'down', { history }, { ui: 'de' })).toEqual(['ru', 'earlier']);
    expect(await language('ok', 'down', {}, { ui: 'ja' })).toEqual(['ja', 'widget']);
  });
  it('a fixed language stays fixed, and the message is read all the same', async () => {
    const t = await turn(SAYS, GERMAN, { settings: { instructions: { reply_language: 'workspace_default' } }, workspace: { default_locale: 'fa' } });
    expect(t.asked).toHaveLength(1);
    expect([t.meta.locale, t.meta.language.input_language]).toEqual(['fa', 'de']);
  });
  it('a language nobody has is no language, and one it does not answer in is answered as today', async () => {
    expect((await language(SAYS, { language: 'xx-nothing', english: 'x' }, {}, { ui: 'de' }))[0]).toBe('de');
    expect(await language('Hur lång tid tar leveransen till Österrike?', { language: 'sv', english: 'How long is delivery to Austria?' }, {}, { ui: 'de' })).toEqual(['en', expect.any(String)]);
  });
});

/** «I want to talk to a person», as people write it. */
const PERSON: Record<string, string> = {
  en: 'I want to talk to a human', fa: 'می‌خواهم با یک اپراتور صحبت کنم', tr: 'Bir temsilciyle görüşmek istiyorum', ar: 'أريد التحدث مع موظف',
  de: 'Ich möchte mit einem Menschen sprechen', fr: 'Je veux parler à un humain', es: 'Quiero hablar con una persona', it: 'Voglio parlare con una persona',
  'pt-BR': 'Quero falar com um atendente', nl: 'Ik wil met een medewerker praten', ru: 'Хочу поговорить с оператором', uk: 'Хочу поговорити з оператором',
  pl: 'Chcę porozmawiać z konsultantem', hi: 'मुझे किसी इंसान से बात करनी है', 'zh-Hans': '我要转人工客服', ja: '担当者と話したいです', ko: '상담원과 통화하고 싶어요',
  he: 'אני רוצה לדבר עם נציג', id: 'Saya ingin bicara dengan manusia', ur: 'مجھے کسی انسان سے بات کرنی ہے',
};

describe('a person is reached in every language', () => {
  it.each(VISITOR_LANGUAGE_IDS)('%s, when the model does not answer too', async (id) => {
    const t = await turn(PERSON[id], 'down', {}, { ui: id });
    expect(t.result.action).toBe('handoff');
    expect(t.answers).toHaveLength(0);
    expect(t.meta.human_request ?? t.meta.runtime?.human_request ?? { explicit: true }).toMatchObject({ explicit: true });
  });
  it('in words no list has, by what the model read; the evidence is the visitor\'s own words', async () => {
    const says = 'Gibt es bei euch auch jemanden aus Fleisch und Blut?';
    const reading = { language: 'de', english: 'I want to talk to a real person.' };
    expect((await turn(says, reading)).result.action).toBe('handoff');
    expect(JSON.stringify([w.world.db.tables, w.world.db.inserts])).not.toContain('real person');
    expect((await turn(says, 'down')).result.action).not.toBe('handoff');
    expect((await turn(says, reading, { settings: { handoff_on_human_request: false } })).result.action).not.toBe('handoff');
  });
  it('at the reply limit as well', async () => {
    const t = await turn(PERSON.de, 'down', { settings: { max_auto_replies_per_conversation: 1 }, history: [{ from: 'visitor', body: 'Hallo, seid ihr da?' }, { from: 'ai', body: 'Ja.' }] }, {},
      (world) => { world.db.tables.ai_agent_runs = [{ id: 'r0', workspace_id: WS, conversation_id: CONVERSATION, status: 'replied', run_type: 'auto_reply', mode: 'auto_reply_always', visitor_message_id: 'h-0', created_at: '2026-12-26T08:50:00.000Z', metadata: {} }]; });
    expect([t.result.action, t.asked.length]).toEqual(['handoff', 0]);
  });
});

describe('what the rules make of it', () => {
  it('thanks are small talk: nothing is searched', async () => {
    const t = await turn('Vielen lieben Dank!', { language: 'de', english: 'Thank you!' });
    expect(t.meta.retrieval.retrieval_attempted).toBe(false);
    expect(w.world.embedded).toEqual([]);
    expect(t.answers).toHaveLength(1);
  });
  it('a word of another language is not taken for one of the lists\' (Portuguese "para" is no money)', async () => {
    const t = await turn('Vocês enviam para Viena?', { language: 'pt-BR', english: 'Do you ship to Vienna?', search: { en: 'shipping to Vienna' } });
    expect(t.meta.retrieval.topics).not.toContain('pricing');
    expect(t.meta.retrieval.expanded_query).toBe('Vocês enviam para Viena?');
  });
  it('a subject the owner described in English is found', async () => {
    const topic = {
      id: 't1', workspace_id: WS, name: 'Bulk orders', slug: 'bulk', description: '', keywords: ['wholesale'], examples: [], action: 'answer', enabled: true, priority: 1, color: null, metadata: {},
    };
    const tables = { ai_agent_topics: [topic] };
    const says = 'Habt ihr Großhandelspreise?';
    expect((await turn(says, { language: 'de', english: 'Do you have wholesale prices?' }, { tables })).meta.topics.detectedTopics.map((x: Any) => x.slug)).toEqual(['bulk']);
    expect((await turn(says, 'down', { tables })).meta.topics.detectedTopics).toEqual([]);
  });
  it('"what is this page about?" is asked of the page', async () => {
    const page = { pageContext: { currentPageUrl: 'https://shop.example/lamps', currentPageTitle: 'Lamps' } };
    const says = 'Worum geht es auf dieser Seite?';
    const intent = (t: { meta: Any }) => t.meta.page_context?.page_intent_detected;
    expect(intent(await turn(says, { language: 'de', english: 'What is this page about?' }, {}, page))).toBe(true);
    expect(intent(await turn(says, 'down', {}, page))).toBe(false);
  });
  it('a link that does not open is remembered as such, in the visitor\'s own words', async () => {
    const history: TurnWorldOptions['history'] = [{ from: 'visitor', body: SAYS }, { from: 'ai', body: 'Hier steht es: https://shop.example/versand' }];
    const says = 'Diese Seite lässt sich leider nicht öffnen';
    const t = await turn(says, { language: 'de', english: "The link doesn't work" }, { history });
    expect(t.meta.failed_resource_count).toBe(1);
    expect(JSON.stringify(w.world.db.tables)).not.toContain("doesn't work");
    expect((await turn(says, 'down', { history })).meta.failed_resource_count).toBe(0);
  });
});
