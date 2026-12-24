/**
 * The Playground's two tests (the full reply and the analysis) read what an
 * answer to a visitor reads (website pages, files, learned answers, Q&A,
 * articles) and decide with the same strategy (answerStrategy.ts). A turn
 * with no source is answered by the model, as in the widget; it is a handoff
 * only where the workspace's own settings make it one.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { DEFAULT_AI_FALLBACK_MESSAGE } from '../../../shared/systemMessages';

const state = vi.hoisted(() => ({
  settings: {} as Record<string, unknown>,
  hybrid: [] as Array<Record<string, unknown>>,
  hybridInput: null as Record<string, unknown> | null,
  hybridFails: false,
  topics: [] as Array<Record<string, unknown>>,
  completions: [] as Array<{ prompt?: string; temperature?: number }>,
  text: 'Delivery takes three days.',
  failure: null as Error | null,
  runs: [] as Array<Record<string, unknown>>,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: (table: string) => {
      const chain: Record<string, unknown> = {
        select: () => chain, eq: () => chain, in: () => chain, order: () => chain, limit: () => chain,
        maybeSingle: async () => ({ data: null, error: null }),
        then: (ok: (v: unknown) => unknown) => ok({ data: table === 'ai_agent_topics' ? state.topics : [], error: null }),
      };
      return chain;
    },
  }),
}));
vi.mock('../../../server/services/ai-agent/settings.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  getOrCreateSettings: async () => state.settings,
}));
vi.mock('../../../server/services/ai-agent/runtimeConfig.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  loadAiAgentRuntimeConfig: async () => ({
    topics: state.topics, guidanceRules: [], routingRules: [], messageTriggers: [], workflows: [], tools: [], warnings: [],
  }),
}));
vi.mock('../../../server/services/ai-agent/retrieval.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  // The keyword-only reader: it knows Q&A pairs and articles, never a page or a file.
  retrieveSources: async () => (state.hybridFails
    ? [{ kind: 'qna', id: 'q-1', title: 'Opening hours', content: '9 to 5', score: 0.9, locale: 'en', slug: null, excerpt: null }]
    : []),
}));
vi.mock('../../../server/services/ai-agent/retrievalHybrid.js', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  retrieveHybridSources: async (_config: unknown, input: Record<string, unknown>) => {
    state.hybridInput = input;
    if (state.hybridFails) throw new Error('down');
    return {
      sources: state.hybrid, hybridUsed: true, keywordUsed: state.hybrid.length > 0, vectorUsed: false,
      embeddingProvider: null, embeddingModel: null,
    };
  },
}));
vi.mock('../../../server/services/ai/index.js', () => ({
  resolveAIConfig: async () => ({ provider: 'openai', model: 'm-1', apiKey: 'k' }),
  executeAICompletionWithConfig: async (_config: unknown, _ai: unknown, call: Record<string, unknown>) => {
    state.completions.push(call);
    if (state.failure) throw state.failure;
    return { text: state.text, provider: 'openai', model: 'm-1', promptTokens: 1, completionTokens: 1, latencyMs: 1 };
  },
}));
vi.mock('../../../server/services/ai-agent/logs.js', () => ({
  logRun: async (_config: unknown, run: Record<string, unknown>) => { state.runs.push(run); return 'run-1'; },
}));

const { AiBillingError } = await import('../../../server/services/ai-billing/errors.js');
const { runPlayground } = await import('../../../server/services/ai-agent/playground.js');
const { runDryRun } = await import('../../../server/services/ai-agent/overview.js');

const CONFIG = {} as never;
const WS = '11111111-1111-4111-8111-111111111111';
const source = (over: Record<string, unknown> = {}) => ({
  source_id: 'page-1', source_type: 'web_page', kind: 'web_page', title: 'Shipping times',
  content: 'We deliver to Canada in three days.', excerpt: null, slug: null, locale: 'en',
  source_url: 'https://shop.example/shipping', final_score: 0.8, keyword_score: 0.8, vector_score: 0,
  topic_boost: 0, url_boost: 0, locale_bonus: 0, source_priority: 0, ...over,
});
const play = (question: string, over: Record<string, unknown> = {}) =>
  runPlayground(CONFIG, { workspaceId: WS, question, locale: 'en', ...over });
const analyse = (message: string) => runDryRun(CONFIG, { workspaceId: WS, message, visitorLocale: 'en' });

beforeEach(() => {
  state.settings = {
    mode: 'auto_reply_always', answer_guidance: 'conservative', answer_only_from_kb: true,
    handoff_when_no_kb_match: false, handoff_on_low_confidence: true, handoff_on_human_request: true,
    handoff_policy: 'immediate', handoff_keywords: [], confidence_threshold: 0.55, escalation_style: 'balanced',
    fallback_behavior: 'handoff', fallback_message: 'A colleague will reply.', allowed_locales: ['en'],
  };
  state.hybrid = [];
  state.hybridInput = null;
  state.hybridFails = false;
  state.topics = [];
  state.completions = [];
  state.text = 'Delivery takes three days.';
  state.failure = null;
  state.runs = [];
});

describe('the full reply', () => {
  it('answers from a website page and names it as one', async () => {
    state.hybrid = [source()];
    const result = await play('What are the shipping times to Canada?');
    expect(result.action).toBe('answer');
    expect(result.answer).toBe('Delivery takes three days.');
    expect(result.retrievedArticles).toEqual([{
      id: 'page-1', kind: 'kb_article', sourceType: 'web_page', title: 'Shipping times', slug: null, locale: 'en', score: 0.8,
    }]);
    expect(state.completions[0].prompt).toContain('We deliver to Canada in three days.');
    expect(state.hybridInput).toMatchObject({ workspaceId: WS, originalMessage: 'What are the shipping times to Canada?', responseLanguage: 'en' });
  });

  it('its run names the website page among the sources, and no page among the article ids', async () => {
    const article = '22222222-2222-4222-8222-222222222222';
    state.hybrid = [source(), source({ source_id: article, source_type: 'kb_article', kind: 'kb_article' })];
    await play('What are the shipping times to Canada?');
    expect(state.runs[0]).toMatchObject({
      status: 'replied', kbArticleIds: [article],
      metadata: { retrieval: { selected_sources: [{ id: 'page-1', source_type: 'web_page', title: 'Shipping times' }, { id: article, source_type: 'kb_article' }] } },
    });
  });

  it('a test without an answer says why: no credit left, or no model answered', async () => {
    state.failure = new AiBillingError('ai_allowance_exhausted', 'AI balance exhausted for this workspace', 403);
    expect(await play('hello there')).toMatchObject({ action: 'blocked', blockedReason: 'no_credits' });
    state.failure = new Error('timeout');
    expect(await play('hello there')).toMatchObject({ action: 'blocked', blockedReason: 'model_failed' });
  });

  it('a greeting with no source is answered by the model, told that nothing is verified', async () => {
    state.text = 'Hello! How can I help?';
    const result = await play('hello there');
    expect(result.action).toBe('answer');
    expect(result.answer).toBe('Hello! How can I help?');
    expect(state.completions).toHaveLength(1);
    // The turn's directive is the runtime's own for a turn without evidence.
    expect(state.completions[0].prompt).toMatch(/no verified/i);
  });

  it('a request for a person is still a handoff, with no call to the model', async () => {
    const result = await play('I want to talk to a human');
    expect(result).toMatchObject({ action: 'handoff', answer: null, fallbackMessage: 'A colleague will reply.' });
    expect(state.completions).toHaveLength(0);
    expect(state.runs[0]).toMatchObject({ runType: 'playground', status: 'handoff', skipReason: 'human_request' });
  });

  it('shows and records the answer as plain text, as the visitor gets it', async () => {
    state.hybrid = [source()];
    state.text = '**Three days**, see [Shipping](https://example.com/shipping).';
    const result = await play('What are the shipping times to Canada?');
    expect(result.answer).toBe('Three days, see Shipping: https://example.com/shipping.');
    expect(state.runs[0]).toMatchObject({ status: 'replied', outputText: result.answer });
  });

  it('the hand-over line is the one a visitor of the chosen language gets', async () => {
    const line = async (fallback_message: string, locale: string) => {
      state.settings = { ...state.settings, fallback_message };
      return (await play('I want to talk to a human', { locale })).fallbackMessage;
    };
    expect(await line(DEFAULT_AI_FALLBACK_MESSAGE, 'fa')).toBe('برای پاسخ دقیق‌تر، شما را به یک کارشناس وصل می‌کنم.');
    expect(await line(DEFAULT_AI_FALLBACK_MESSAGE, 'en')).toBe(DEFAULT_AI_FALLBACK_MESSAGE);
    expect(await line('همکارم پاسخ می‌دهد.', 'fa')).toBe('همکارم پاسخ می‌دهد.');
  });

  it("the owner's own rule for a business question nobody wrote an answer to applies here too", async () => {
    state.settings = { ...state.settings, handoff_when_no_kb_match: true };
    state.topics = [{ id: 't1', name: 'Shipping', slug: 'shipping', keywords: ['shipping'], examples: [], enabled: true, action: 'answer', priority: 1, confidence_threshold: 0.3 }];
    expect((await play('What are the shipping times to Canada?')).action).toBe('handoff');
    // A greeting is not a business question: the rule leaves it to the model.
    expect((await play('hello there')).action).toBe('answer');
  });

  it('looks up what a visitor\'s turn looks up, and a nearest passage hands nothing over there either', async () => {
    state.hybrid = [source({ final_score: 0.24 })];
    expect((await play('What is your name?')).action).toBe('answer');
    state.hybridInput = null;
    await play('hello there');
    expect(state.hybridInput).toBeNull();
  });

  it('reads the keyword index when the search itself fails, as the runtime does', async () => {
    state.hybridFails = true;
    const result = await play('opening hours');
    expect(result.action).toBe('answer');
    expect(result.retrievedArticles.map((a) => a.id)).toEqual(['q-1']);
  });

  it.each([
    ['conservative', 0.2], ['balanced', 0.4], ['creative', 0.6],
  ] as const)('the guidance picked for the test (%s) sets the temperature too', async (guidanceOverride, temperature) => {
    state.hybrid = [source()];
    await play('What are the shipping times to Canada?', { guidanceOverride });
    expect(state.completions[0].temperature).toBe(temperature);
  });

  it('without a pick the saved guidance does', async () => {
    state.settings = { ...state.settings, answer_guidance: 'creative' };
    await play('hello there');
    expect(state.completions[0].temperature).toBe(0.6);
  });
});

describe('the analysis', () => {
  // runDryRun loads its evaluators on the first call.
  beforeAll(() => analyse('warm up'), 120_000);

  it('shows the website page and the answer', async () => {
    state.hybrid = [source()];
    const result = await analyse('What are the shipping times to Canada?');
    expect(result.finalAction).toBe('answer');
    expect(result.answerStrategy).toMatchObject({ action: 'answer', reason: 'strong_kb_match' });
    expect(result.selectedSources).toEqual([{
      id: 'page-1', kind: 'kb_article', sourceType: 'web_page', title: 'Shipping times', slug: null, locale: 'en', score: 0.8,
    }]);
    expect(state.completions).toHaveLength(0);
  });

  it('a nearest passage hands nothing over here either', async () => {
    state.hybrid = [source({ final_score: 0.24 })];
    expect((await analyse('What is your name?')).finalAction).toBe('answer');
  });

  it('a greeting is an answer, a request for a person a handoff', async () => {
    expect((await analyse('hello there')).answerStrategy).toMatchObject({ action: 'answer', reason: 'no_verified_evidence' });
    expect((await analyse('I want to talk to a human')).answerStrategy).toMatchObject({ action: 'handoff', reason: 'human_request' });
  });
});
