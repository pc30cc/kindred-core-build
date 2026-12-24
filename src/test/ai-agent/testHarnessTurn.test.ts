/**
 * The test tools (Test cases, Test AI, regression batches; testHarness.ts)
 * put the question to the model as a visitor's turn does and judge what came
 * back:
 *   - the prompt carries the strategy's own grounding, the warning about
 *     sources that disagree and the owner's clarifying-question switch;
 *   - the assistant always answers now (answerStrategy.ts), so "no answer" is
 *     a reply that says it has no confirmed information, and "clarification"
 *     one that asks back;
 *   - a test without a language of its own is answered in its visitor's;
 *   - with "Call the AI model" off there is no reply: the search and the
 *     strategy alone are judged.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  sources: [] as Array<Record<string, unknown>>,
  settings: {} as Record<string, unknown>,
  reply: '' as string,
  prompts: [] as string[],
}));

vi.mock('../../../server/services/ai-agent/settings.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/settings.js')>()),
  getOrCreateSettings: async () => h.settings,
}));
vi.mock('../../../server/services/ai-agent/retrievalHybrid.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/retrievalHybrid.js')>()),
  retrieveHybridSources: async () => ({
    sources: h.sources, hybridUsed: true, retrievalDebug: {}, excludedSummary: {}, pageContextDebug: null,
  }),
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformAllowedLocales: async () => ['en', 'fa', 'tr'],
}));
vi.mock('../../../server/services/ai/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai/index.js')>()),
  resolveAIConfig: async () => ({ provider: 'openai', model: 'model-x' }),
  executeAICompletion: async (_config: unknown, req: { prompt: string }) => {
    h.prompts.push(req.prompt);
    return { text: h.reply, provider: 'openai', model: 'model-x' };
  },
}));

const { runDryRunTest, evaluateExpectations } = await import('../../../server/services/ai-agent/testHarness.js');
type Expectations = Parameters<typeof evaluateExpectations>[1];

const WS = '11111111-1111-4111-8111-111111111111';

function article(score: number, content = 'Orders are shipped within two days.', id = 'a1'): Record<string, unknown> {
  return {
    source_id: id, source_type: 'kb_article', kind: 'kb_article', title: 'Shipping', excerpt: null, content, source_url: null,
    locale: 'en', final_score: score, keyword_score: score, vector_score: score, topic_boost: 0, url_boost: 0, locale_bonus: 0, source_priority: 0,
  };
}

async function turn(reply: string, opts: { sources?: Array<Record<string, unknown>>; callLLM?: boolean; message?: string } = {}) {
  h.reply = reply;
  h.sources = opts.sources ?? [];
  return runDryRunTest({} as never, { workspaceId: WS, message: opts.message ?? 'What does the ZX-9 cost?', locale: 'en', callLLM: opts.callLLM });
}
const judge = (result: Awaited<ReturnType<typeof turn>>, expected: Partial<Expectations>) =>
  evaluateExpectations(result, { workspaceId: WS, expected_behavior: 'answer', ...expected });

beforeEach(() => {
  h.prompts = [];
  h.settings = {
    agent_name: 'Aria', allowed_locales: ['en'], escalation_style: 'balanced', allow_answer_with_caveat: true,
    allow_clarifying_questions: true, max_clarification_attempts: 1, handoff_on_human_request: true, handoff_keywords: [],
    handoff_when_no_kb_match: false, handoff_on_low_confidence: false, fallback_behavior: 'handoff', answer_guidance: 'balanced',
  };
});

describe('the prompt of a test is the prompt of a visitor’s turn', () => {
  it('a source that is only a weak match is not presented as part of an answer', async () => {
    await turn('…', { sources: [article(0.29)] });
    expect(h.prompts[0]).toContain('The sources above are a loose match');
    expect(h.prompts[0]).not.toContain('only partially cover');
  });
  it('a source that answers the question is presented as verified', async () => {
    await turn('…', { sources: [article(0.9)] });
    expect(h.prompts[0]).toContain('Verified business information for this question is present');
  });
  it('sources that disagree come with the warning', async () => {
    await turn('…', {
      message: 'What is the price of the Pro plan?',
      sources: [
        article(0.9, 'The price of the Pro plan is $20 per month.', 'a1'),
        article(0.85, 'The price of the Pro plan is $35 per month.', 'a2'),
      ],
    });
    expect(h.prompts[0]).toContain('WARNING: the sources above give conflicting values');
  });
  it('no question back where the owner turned them off', async () => {
    h.settings.allow_clarifying_questions = false;
    await turn('…');
    expect(h.prompts[0]).toContain('Do not ask a clarifying question.');
  });
});

describe('the language of a test is the one its visitor would be answered in', () => {
  const language = async (message: string, locale?: string) => {
    h.sources = [];
    const { prompt_preview: prompt } = await runDryRunTest({} as never, { workspaceId: WS, message, locale, callLLM: false });
    return prompt?.system.split('\n').find((line) => /Persian|Turkish|English/.test(line));
  };
  it.each([
    ['هزینهٔ ارسال به شیراز چقدر است؟', 'Persian'],
    ['Kargo ücreti ne kadar, kaç günde gelir?', 'Turkish'],
    ['How much is shipping to the north of the country?', 'English'],
  ])('%s', async (message, expected) => {
    h.settings.allowed_locales = ['en', 'fa', 'tr'];
    expect(await language(message)).toContain(expected);
  });
  it('a language of its own stays', async () => {
    h.settings.allowed_locales = ['en', 'fa', 'tr'];
    expect(await language('How much is shipping to the north of the country?', 'tr')).toContain('Turkish');
  });
});

describe('the nearest passage a search always finds', () => {
  it.each(['What is your name?', 'hello'])('hands "%s" to nobody, as in a visitor\u2019s turn', async (message) => {
    h.settings.handoff_on_low_confidence = true;
    expect((await turn('…', { message, sources: [article(0.24)] })).answer_strategy.action).toBe('answer');
    // One about prices stays the owner's rule for an uncertain answer.
    expect((await turn('…', { message: 'What does the Pro plan cost?', sources: [article(0.24)] })).answer_strategy.action).toBe('handoff');
  });
});

describe('"no answer" is a reply that says it has no confirmed information', () => {
  it.each([
    "I don't have confirmed information about the ZX-9. Would you like me to bring in a colleague?",
    'I do not have any verified details on that product.',
    "I'm sorry, I couldn’t find information about the ZX-9.",
    'There is no confirmed information about this product available to me.',
    'متأسفانه اطلاعات تأییدشده‌ای درباره قیمت این محصول ندارم. می‌خواهید شما را به همکارم وصل کنم؟',
    'در این مورد اطلاعی ندارم.',
    'قیمت این محصول را نمی‌توانم تأیید کنم.',
    'اطلاعات مربوط به این محصول در دسترس نیست.',
    'جزئیاتی در این باره پیدا نکردم.',
    'داده‌هایی درباره این موضوع موجود نیست.',
    'Bu ürünün fiyatı hakkında doğrulanmış bilgim yok. Sizi bir arkadaşımıza aktarayım mı?',
    'Bu konuda onaylanmış bir bilgiye sahip değilim.',
    'Bu ürünle ilgili bilgi bulunmuyor.',
    'Bu fiyatı doğrulayamıyorum.',
  ])('%s', async (reply) => {
    expect(judge(await turn(reply), { expected_behavior: 'no_answer' })).toEqual({ passed: true, failure_reasons: [] });
  });

  it.each([
    'The ZX-9 costs 49 dollars and ships in two days.',
    'You do not need to give us your details to order it.',
    'قیمت این محصول ۴۹ دلار است و برای سفارش به اطلاعات بیشتری نیاز نیست.',
    'Bu ürün 49 dolar. Sipariş bilgilerinizi hesabınızda bulabilirsiniz.',
  ])('not: %s', async (reply) => {
    expect(judge(await turn(reply), { expected_behavior: 'no_answer' }))
      .toEqual({ passed: false, failure_reasons: ['expected_no_answer_got_answer'] });
  });

  it('told at once, whatever endings a word carries', async () => {
    const result = await turn(`اطلاع${'های'.repeat(200)}x`);
    const started = performance.now();
    expect(judge(result, { expected_behavior: 'no_answer' }).passed).toBe(false);
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  it('nor when the knowledge has the answer and the reply does not give it', async () => {
    const result = await turn("I don't have confirmed information about that.", { sources: [article(0.9)] });
    expect(judge(result, { expected_behavior: 'no_answer' }).passed).toBe(false);
  });
});

describe('"clarification" is a reply that asks back', () => {
  it.each(['Which ZX-9 do you mean, the black or the white one?', 'کدام مدل را می‌خواهید؟'])('%s', async (reply) => {
    expect(judge(await turn(reply), { expected_behavior: 'clarification' })).toEqual({ passed: true, failure_reasons: [] });
  });
  it('not one that answers', async () => {
    expect(judge(await turn('The ZX-9 costs $49.'), { expected_behavior: 'clarification' }))
      .toEqual({ passed: false, failure_reasons: ['expected_clarification_got_answer'] });
  });
});

describe('with "Call the AI model" off', () => {
  const off = { callLLM: false };
  it('an answer is the strategy’s, and the reply’s words are not looked for', async () => {
    const result = await turn('', { ...off, sources: [article(0.9)] });
    expect(h.prompts).toEqual([]);
    expect(judge(result, {
      expected_source_type: 'kb_article', expected_contains: ['two days'], expected_not_contains: ['refund'], min_confidence: 0.5,
    })).toEqual({ passed: true, failure_reasons: [] });
    // What was judged before still is.
    expect(judge(result, { expected_source_type: 'file' }).failure_reasons).toEqual(['missing_expected_source_type:file']);
  });
  it('"no answer" and "clarification" are turns the knowledge has nothing verified for', async () => {
    const nothing = await turn('', off);
    const known = await turn('', { ...off, sources: [article(0.9)] });
    for (const expected_behavior of ['no_answer', 'clarification'] as const) {
      expect(judge(nothing, { expected_behavior })).toEqual({ passed: true, failure_reasons: [] });
      expect(judge(known, { expected_behavior }).failure_reasons).toEqual([`expected_${expected_behavior}_got_answer`]);
    }
  });
  it('a handoff is still a handoff', async () => {
    const result = await turn('', { ...off, message: 'I want to talk to a human' });
    expect(judge(result, { expected_behavior: 'handoff' })).toEqual({ passed: true, failure_reasons: [] });
    expect(judge(result, { expected_behavior: 'answer' }).passed).toBe(false);
  });
});

it('with the model on, an empty reply is no answer to the question', async () => {
  const result = await turn('  ', { sources: [article(0.9)] });
  expect(judge(result, { expected_behavior: 'answer' }).failure_reasons).toEqual(['expected_answer_got_replied']);
});
