// @vitest-environment node
/**
 * The check after an answer (docs/visitor-widget/P2E.md §6), through the whole
 * turn: a wrong price is written again once, then left out, then the safe line
 * is said; nothing false reaches the visitor, and nothing of it is remembered.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATION, NOW, createTurnWorld, visitorSays, type KnowledgeArticle } from './turnWorld';
import { control, corrects, modelThat, reads, type Held } from './answerMocks';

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
const { aiFixedLine } = await import('../../../../server/services/ai-agent/fixedLines.js');
const { __resetKnowledgeLanguagesForTests } = await import('../../../../server/services/ai-agent/knowledgeLanguages.js');

const SHIPPING: KnowledgeArticle = {
  id: 'kb-ship', slug: 'shipping', locale: 'en', title: 'Shipping and delivery times', similarity: 0.8,
  content: 'Delivery to Austria takes 4 to 6 days and costs EUR 7.90. Orders over EUR 80 ship free. See https://northwind.example/shipping for every country.',
};
const ASKED = 'Was kostet der Versand nach Österreich und wie lange dauert er?';
const READ = { language: 'de', english: 'What does shipping to Austria cost and how long does it take?', search: { en: 'shipping cost Austria delivery days' } };
const TRUE = 'Der Versand nach Österreich kostet EUR 7.90 und dauert 4 bis 6 Tage. Mehr dazu: https://northwind.example/shipping';
const WRONG = 'Der Versand nach Österreich dauert in der Regel 4 bis 6 Tage. Er kostet EUR 12.50.';

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});
beforeEach(() => { __resetKnowledgeLanguagesForTests(); w.plan = true; });

async function turn(first: string, second?: string, options: { settings?: Record<string, unknown>; says?: string; articles?: KnowledgeArticle[] } = {}) {
  w.world = createTurnWorld({
    articles: options.articles ?? [SHIPPING], model: modelThat(READ, first, second), settings: { multilingual_answers: true, handoff_on_low_confidence: false, ...options.settings },
  });
  const result = await maybeRunAiAssistantAfterVisitorMessage({} as never, visitorSays(w.world, options.says ?? ASKED, { ui_language: 'de' }) as never);
  const tables = w.world.db.tables;
  const run = (tables.ai_agent_runs ?? []).at(-1) as { metadata: { answer_check?: { missing: string[] } & Record<string, unknown> }; status: string } | undefined;
  return {
    result, run,
    sent: tables.conversation_messages.filter((m) => m.sender_type === 'ai').map((m) => String(m.body)),
    corrections: w.world.requests.filter(corrects),
    answers: w.world.requests.filter((r) => !reads(r)),
    conversation: tables.conversations.find((c) => c.id === CONVERSATION)!,
    runs: w.world.trace.filter((t) => t.run === 'begin').length,
  };
}

describe('the check after an answer', () => {
  it('a true answer goes as it is, after one generation', async () => {
    const t = await turn(control(TRUE, { reply_language: 'de', no_confirmed_answer: false }));
    expect(t.sent).toEqual([TRUE]);
    expect(t.answers).toHaveLength(1);
    expect(t.run?.metadata.answer_check).toMatchObject({ missing: [], regenerated: false, dropped: false });
  });

  it('a wrong price is written again once, in the same run, and the true answer is sent', async () => {
    const t = await turn(WRONG, TRUE);
    expect(t.sent).toEqual([TRUE]);
    expect(t.corrections).toHaveLength(1);
    expect(t.corrections[0].requestId).toBe('run-1:facts');
    expect(t.corrections[0].prompt).toContain('EUR 12.50');
    expect(t.corrections[0].prompt).toContain('German (Deutsch)');
    expect(t.runs).toBe(1);
    expect(t.run?.metadata.answer_check).toMatchObject({ missing: ['money'], regenerated: true, dropped: false });
  });

  it('still wrong: its sentence goes, the true one stays, and there is no third generation', async () => {
    const t = await turn(WRONG, WRONG.replace('12.50', '13.00'));
    expect(t.sent).toEqual(['Der Versand nach Österreich dauert in der Regel 4 bis 6 Tage.']);
    expect(t.answers).toHaveLength(2);
    expect(t.run?.metadata.answer_check).toMatchObject({ regenerated: true, dropped: true });
  });

  it('the second attempt failed: the first without its wrong sentence', async () => {
    const t = await turn(WRONG, 'fails');
    expect(t.sent).toEqual(['Der Versand nach Österreich dauert in der Regel 4 bis 6 Tage.']);
    expect(t.run?.metadata.answer_check).toMatchObject({ regenerated: false, dropped: true });
  });

  it('nothing true is left: the built-in line in the visitor\'s language, and the chat stays the AI\'s', async () => {
    const t = await turn('Er kostet EUR 12.50.', 'Er kostet EUR 13.00.');
    expect(t.sent).toEqual([aiFixedLine('noConfirmed', 'de')]);
    expect(t.result).toMatchObject({ action: 'replied' });
  });

  it('nothing true is left and the owner hands over on doubt: the team gets the chat', async () => {
    const t = await turn('Er kostet EUR 12.50.', 'Er kostet EUR 13.00.', { settings: { handoff_on_low_confidence: true } });
    expect(t.result).toMatchObject({ action: 'handoff', reason: 'answer_not_confirmed' });
    expect(t.sent.join('\n')).not.toMatch(/12\.50|13\.00/);
    expect((t.conversation.metadata as Record<string, unknown>).ai_state).toBe('needs_human');
  });

  it('an invented link is a wrong fact too', async () => {
    const t = await turn('Der Versand dauert 4 bis 6 Tage, siehe https://northwind.example/versand-at für alles.', TRUE);
    expect(t.sent).toEqual([TRUE]);
    expect(t.run?.metadata.answer_check?.missing).toEqual(['link']);
  });

  it('an answer in another language is written again once; still in it, it is sent and recorded', async () => {
    const persian = 'هزینه ارسال به اتریش EUR 7.90 است و چهار تا شش روز طول می‌کشد، برای هر کشور دیگر هم بپرسید.';
    const again = await turn(persian, TRUE);
    expect(again.sent).toEqual([TRUE]);
    expect(again.corrections).toHaveLength(1);
    const still = await turn(persian, persian);
    expect(still.sent).toEqual([persian]);
    expect(still.run?.metadata.answer_check).toMatchObject({ regenerated: true, dropped: false, language: 'other' });
  });

  it('the record names kinds, never a value', async () => {
    const t = await turn(WRONG, WRONG);
    expect(JSON.stringify(t.run?.metadata.answer_check)).not.toMatch(/12\.50|EUR/);
  });

  it('what the refused answer proposed is not remembered', async () => {
    const t = await turn(control(WRONG, { proposed_solution: 'Shipping costs EUR 12.50', entities: ['EUR 12.50'] }), TRUE);
    expect(t.sent).toEqual([TRUE]);
    expect(JSON.stringify(t.conversation.metadata)).not.toContain('12.50');
  });

  it('the model says it has no confirmed answer, in German: judged as English words for it are', async () => {
    const t = await turn(control('Dazu habe ich leider keine gesicherten Angaben für Sie.', { reply_language: 'de', no_confirmed_answer: true }));
    expect(t.result).toMatchObject({ action: 'handoff' });
    // Nothing was found and the owner does not hand over for that: saying so is an answer.
    const kept = await turn(control('Dazu habe ich leider keine gesicherten Angaben für Sie.', { reply_language: 'de', no_confirmed_answer: true }), undefined, {
      settings: { handoff_when_no_kb_match: false }, articles: [],
    });
    expect(kept.result).toMatchObject({ action: 'replied' });
  });

  it('off: the same wrong answer goes out as today, unchecked and unasked', async () => {
    const t = await turn(WRONG, TRUE, { settings: { multilingual_answers: false }, says: 'What does shipping to Austria cost?' });
    expect(t.sent).toEqual([WRONG]);
    expect(t.answers).toHaveLength(1);
    expect(t.answers[0].systemPrompt).not.toMatch(/FACTS STAY EXACT|reply_language|no_confirmed_answer/);
    expect(t.run?.metadata).not.toHaveProperty('answer_check');
  });
});
