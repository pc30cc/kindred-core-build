// @vitest-environment node
/**
 * Answers in every visitor language are off (docs/visitor-widget/P2E.md §2):
 * then a turn is today's, to the byte. Ten turns through the real engine; each
 * query, RPC, embedding input, model request, run key and stored row in order,
 * compared with what was recorded before the feature existed
 * (__golden__/off.json), in the three ways it can be off: a database before
 * migration 461e, a plan without the key, a switch that is off.
 *
 * The recording is today's behaviour, not a wish: a change of the AI that is
 * meant for everyone re-records it (vitest -u) and says so.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { NOW, createTurnWorld, traceText, visitorSays, type KnowledgeArticle, type TurnWorld, type TurnWorldOptions } from './turnWorld';

const w = vi.hoisted(() => ({ world: null as unknown as TurnWorld }));
const later = (of: () => Record<string, unknown>) => new Proxy({}, {
  get: (_t, key) => (key === 'then' ? undefined : (...args: unknown[]) => (of()[key as string] as (...a: unknown[]) => unknown)(...args)),
}) as Record<string, never>;

vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => w.world.client }));
vi.mock('../../../../server/services/ai/index.js', () => {
  const ai = later(() => w.world.ai);
  return {
    resolveAIConfig: ai.resolveAIConfig, executeAICompletion: ai.executeAICompletion, executeAICompletionWithConfig: ai.executeAICompletionWithConfig,
  };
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
  ...(await original<object>()), getPlatformAllowedLocales: async () => w.world.platformLocales,
}));
// A plan without the key: the one question the switch may ask while it does nothing (cached 60 s in production).
vi.mock('../../../../server/middleware/featureGating.js', async (original) => ({
  ...(await original<object>()), checkEntitlementFromDB: async () => ({ allowed: false, reason: 'not_in_plan', plan: 'startup' }),
}));
vi.mock('../../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => {} }));

const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../../server/services/ai-agent/engine.js');

const SHIPPING: KnowledgeArticle = {
  id: 'kb-ship', slug: 'shipping', locale: 'en', title: 'Shipping and delivery times', similarity: 0.42,
  content: 'We ship from Monday to Friday. Delivery to Austria takes 4 to 6 days and costs EUR 7.90. Orders over EUR 80 ship free. See https://northwind.example/shipping for every country.',
};
const REFUND: KnowledgeArticle = {
  id: 'kb-refund', slug: 'refund', locale: 'fa', title: 'بازگشت وجه', similarity: 0.35,
  content: 'تا ۱۴ روز پس از دریافت کالا می‌توانید درخواست بازگشت وجه بدهید. مبلغ ظرف ۵ روز کاری به کارت شما برمی‌گردد.',
};
const KNOWLEDGE = [SHIPPING, REFUND];

interface Turn { says: string; shown?: string; ui?: string; world?: TurnWorldOptions }
const TURNS: Record<string, Turn> = {
  english: { says: 'How long does delivery to Austria take?' },
  persian: { says: 'چند روز بعد از دریافت کالا می‌توانم درخواست بازگشت وجه بدهم؟' },
  turkish: { says: 'Avusturya için kargo kaç günde gelir?' },
  german: { says: 'Wie lange dauert der Versand nach Österreich?', shown: 'en', ui: 'de' },
  urdu: { says: 'آسٹریا تک ترسیل میں کتنے دن لگتے ہیں؟', ui: 'ur' },
  ok: { says: 'ok', world: { history: [{ from: 'visitor', body: 'Kargo kaç günde gelir?', ui_language: 'tr' }, { from: 'ai', body: '4 ila 6 gün.' }] } },
  followUp: { says: 'and to Germany?', world: { history: [{ from: 'visitor', body: 'How long does delivery to Austria take?' }, { from: 'ai', body: '4 to 6 days.' }] } },
  person: { says: 'I want to talk to a human' },
  order: { says: 'Where is my order SP-10482?' },
  emptyKnowledge: { says: 'Do you repair old lamps?', world: { articles: [], vectors: false } },
};

/** How it can be off: what the settings row says, and what a plan would. */
const OFF: Record<string, Record<string, unknown>> = {
  'before migration 461e': {},
  'the switch is off': { multilingual_answers: false, answer_languages: ['de', 'ur'] },
  'the plan has no key': { multilingual_answers: true, answer_languages: ['de', 'ur'] },
};

const quiet = ['log', 'warn', 'error'] as const;
beforeAll(async () => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  for (const k of quiet) vi.spyOn(console, k).mockImplementation(() => {});
  // What a process keeps between turns (the runtime configuration, the platform's settings) is read before the first recorded one.
  for (const turn of Object.values(TURNS)) await run(turn, {});
  for (const name of Object.keys(prompts)) delete prompts[name];
});
afterAll(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

const prompts: Record<string, string> = {};
/** Prompts are long and mostly the same: written once, named by their hash. */
function short(world: TurnWorld): unknown {
  const steps = JSON.parse(traceText(world)) as Array<{ model?: Record<string, unknown> }>;
  for (const { model } of steps) {
    for (const [key, text] of Object.entries(model ?? {})) {
      if (typeof text !== 'string' || text.length < 400) continue;
      const name = `prompt:${createHash('sha256').update(text).digest('hex').slice(0, 12)}`;
      prompts[name] = text;
      model![key] = name;
    }
  }
  return steps;
}

async function run(turn: Turn, settings: Record<string, unknown>) {
  w.world = createTurnWorld({ articles: KNOWLEDGE, model: () => 'Delivery to Austria takes 4 to 6 days.', ...turn.world, settings });
  const result = await maybeRunAiAssistantAfterVisitorMessage({} as never, visitorSays(w.world, turn.says, { shownLocale: turn.shown ?? null, ui_language: turn.ui }) as never);
  return {
    result: JSON.parse(JSON.stringify(result).replace(/[0-9a-f]{8}-[0-9a-f-]{27}/g, '<uuid>')) as unknown,
    trace: short(w.world),
  };
}

describe('off is today, to the byte', () => {
  const states = Object.entries(OFF);
  const recorded: Record<string, unknown> = {};
  beforeEach(() => { vi.setSystemTime(new Date(NOW)); });

  it.each(Object.keys(TURNS))('%s: the same in all three ways to be off', async (name) => {
    const [first, ...rest] = states;
    const turn = await run(TURNS[name], first[1]);
    // The turn did what a turn does: this is not a recording of nothing.
    expect(turn.result).toMatchObject({ ran: true });
    recorded[name] = turn;
    for (const [state, settings] of rest) expect(await run(TURNS[name], settings), state).toEqual(turn);
  });

  it('as it was recorded before the feature', async () => {
    expect(Object.keys(recorded)).toEqual(Object.keys(TURNS));
    const sorted = Object.fromEntries(Object.entries(prompts).sort(([a], [b]) => (a < b ? -1 : 1)));
    await expect(`${JSON.stringify({ turns: recorded, prompts: sorted }, null, 1)}\n`).toMatchFileSnapshot('./__golden__/off.json');
  });
});
