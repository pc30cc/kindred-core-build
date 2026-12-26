// @vitest-environment node
/**
 * What reading a visitor's message costs (docs/visitor-widget/P2E.md §3.4),
 * counted on a real PostgreSQL through the real engine, billing and failover
 * with a fake AI Runtime as the only provider: it is one more step of the
 * turn's own run, settled with it, in both billing modes; asked for again in
 * that run, a language the rules read and an AI without credit pay nothing for
 * it; the attempts it may take are its own.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MODEL, NEXT_MODEL, createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';
import { understandingAsked } from '../../../e2e/harness/fakeAiRuntime';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

const GERMAN = 'Wie lange dauert der Versand nach Österreich?';
const ANSWER = 'Der Versand nach Österreich dauert 4 bis 6 Tage.';

suite('the bill of a message that had to be read (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let chat: string;
  let since: string;

  const agent = () => world.ai.agent({
    understand: () => ({ language: 'de', english: 'How long does shipping to Austria take?', search: { en: 'delivery time Austria days' } }),
    reply: () => ANSWER,
  });
  const mode = async (value: 'ENFORCED' | 'METER_ONLY') => {
    await world.q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('ai_billing_mode', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [JSON.stringify({ mode: value })]);
    await world.forget();
  };
  const settings = (multilingual: boolean) => world.q(`UPDATE public.ai_agent_settings SET multilingual_answers = $2 WHERE workspace_id = $1`, [world.ws, multilingual]);
  const wallet = async () => (await world.q(
    `SELECT coalesce(sum(reserved_amount), 0)::float AS held, coalesce(sum(lifetime_charged), 0)::float AS charged FROM public.workspace_ai_wallets WHERE workspace_id = $1`, [world.ws]))[0] as { held: number; charged: number };
  /** The runs since the test began, and the model calls booked in them. */
  const bill = async () => {
    const runs = await world.q(`SELECT id, status, entry_point, mode FROM public.ai_runs WHERE created_at > $1`, [since]);
    const steps = await world.q(
      `SELECT s.step_seq, e.actual_model, e.component_type, e.quantity::float AS n FROM public.ai_usage_events e JOIN public.ai_run_steps s ON s.id = e.step_id
       WHERE e.created_at > $1 AND e.component_type IN ('INPUT_TOKENS', 'OUTPUT_TOKENS') ORDER BY s.step_seq, e.component_type`, [since]);
    const settled = await world.count(`SELECT count(*)::int AS n FROM public.ai_run_settlements WHERE created_at > $1`, [since]);
    return { runs, steps, settled };
  };
  const ask = async (text: string, message?: string) => {
    const id = message ?? await world.says(chat, text);
    const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../server/services/ai-agent/engine.js');
    const result = await maybeRunAiAssistantAfterVisitorMessage(world.config, { workspaceId: world.ws, conversationId: chat, visitorMessageId: id, question: text });
    return { id, result };
  };
  const reads = () => world.ai.calls.filter((c) => understandingAsked(c.request)).length;

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'understanding_billing');
    await world.q(`INSERT INTO public.ai_exchange_rates (from_currency, to_currency, rate) VALUES ('USD', 'IRR', 1000000)`);
    await world.q(`INSERT INTO public.ai_sell_policies (scope, multiplier) VALUES ('GLOBAL', 2)`);
    await world.price(MODEL, '1', '2');
    await world.price(NEXT_MODEL, '100', '200');
    for (const edition of ['iran', 'international']) {
      await world.q(
        `INSERT INTO public.widget_edition_settings (edition, visitor_languages) VALUES ($1, $2) ON CONFLICT (edition) DO UPDATE SET visitor_languages = excluded.visitor_languages`,
        [edition, JSON.stringify({ enabled: ['en', 'fa', 'de'], fallback: null })]);
    }
    await world.q(
      `INSERT INTO public.ai_agent_settings (workspace_id, enabled, mode, agent_name, allowed_locales) VALUES ($1, true, 'auto_reply_always', 'Aria', '{en,fa,tr}')
       ON CONFLICT (workspace_id) DO UPDATE SET enabled = true, mode = 'auto_reply_always', allowed_locales = '{en,fa,tr}'`, [world.ws]);
    await world.q(
      `INSERT INTO public.knowledge_base_articles (workspace_id, slug, locale, title, content, status, used_by_ai)
       VALUES ($1, 'shipping', 'en', 'Shipping and delivery times', 'Delivery to Austria takes 4 to 6 days.', 'published', true)`, [world.ws]);
    await world.q(`SELECT public.ai_grant_allowance($1, 100000000, 'c-1', 'plan', now() + interval '1 day', $2)`, [world.ws, `grant:${randomUUID()}`]);
  }, 600_000);
  afterAll(() => world?.close());
  beforeEach(async () => {
    vi.restoreAllMocks();
    world.ai.reset();
    agent();
    chat = await world.chat({ on: false });
    await settings(true);
    await mode('METER_ONLY');
    since = (await world.q(`SELECT clock_timestamp()::text AS now`))[0].now as string;
  });

  for (const billing of ['METER_ONLY', 'ENFORCED'] as const) {
    it(`${billing}: one run, two steps, one settlement`, async () => {
      await mode(billing);
      const before = await wallet();
      const { result } = await ask(GERMAN);
      expect(result).toMatchObject({ ran: true, action: 'replied' });
      expect(world.ai.calls.map((c) => !!understandingAsked(c.request))).toEqual([true, false]);
      const first = await bill();
      expect(first.runs).toMatchObject([{ status: 'SETTLED', mode: billing }]);
      expect(first.settled).toBe(1);
      expect(first.steps.map((s) => s.component_type)).toEqual(['INPUT_TOKENS', 'OUTPUT_TOKENS', 'INPUT_TOKENS', 'OUTPUT_TOKENS']);
      expect(new Set(first.steps.map((s) => s.step_seq)).size).toBe(2);

      const after = await wallet();
      if (billing === 'METER_ONLY') expect(after).toEqual(before);
      else {
        // $1 / $2 per million, times 1,000,000 Rial, times 2: both calls, nothing else.
        const [readIn, readOut, answerIn, answerOut] = first.steps.map((s) => s.n as number);
        const price = ((readIn + answerIn) + 2 * (readOut + answerOut)) * 2;
        expect(after.charged - before.charged).toBeGreaterThan(price - 3);
        expect(after.charged - before.charged).toBeLessThan(price + 3);
        expect(after.held).toBe(0);
      }
    });
  }

  it('the reading asked for again in the same run is the same reading: one call, one use, one settlement', async () => {
    await mode('ENFORCED');
    const { beginAiRunGuarded, settleAiRun } = await import('../../../server/services/ai-billing/runContext.js');
    const { understandVisitorMessage } = await import('../../../server/services/ai-agent/understand.js');
    const { resolveAIConfig } = await import('../../../server/services/ai/index.js');
    const aiConfig = (await resolveAIConfig(world.config, world.ws))!;
    const operationKey = `agent_turn:${chat}:${randomUUID()}`;
    // A turn that was cut off and starts over: the same operation, so the same run.
    const attempt = async () => {
      const runCtx = await beginAiRunGuarded(world.config, {
        workspaceId: world.ws, operationKey, payload: { text: GERMAN }, entryPoint: 'agent_turn',
        estimate: { promptChars: 4_000, maxTokens: 600, provider: aiConfig.provider, model: aiConfig.model },
      });
      const read = await understandVisitorMessage(world.config, {
        workspaceId: world.ws, question: GERMAN, previousVisitorText: null, knowledgeLanguages: ['en'], aiConfig, runCtx, requestId: `${runCtx!.runId}:understand`,
      });
      return { runCtx: runCtx!, read };
    };
    const [first, second] = [await attempt(), await attempt()];
    expect(second.runCtx.runId).toBe(first.runCtx.runId);
    expect(second.read).toEqual(first.read);
    expect(first.read).toMatchObject({ source: 'model', language: 'de' });
    expect(world.ai.calls).toHaveLength(1);
    await settleAiRun(world.config, first.runCtx);
    const once = await wallet();
    await settleAiRun(world.config, first.runCtx);
    expect(await wallet()).toEqual(once);
    const { runs, steps, settled } = await bill();
    expect([runs.length, steps.length, settled]).toEqual([1, 2, 1]);
  });

  it('a whole turn run a second time costs as many runs as with the switch off', async () => {
    await mode('ENFORCED');
    const runsOf = async (multilingual: boolean) => {
      await settings(multilingual);
      await world.forget();
      chat = await world.chat({ on: false });
      const { id } = await ask(GERMAN);
      await ask(GERMAN, id);
      return world.count(`SELECT count(*)::int AS n FROM public.ai_runs WHERE conversation_id = $1`, [chat]);
    };
    expect(await runsOf(true)).toBe(await runsOf(false));
  }, 30_000);

  it('the words the model said are in no row', async () => {
    await ask(GERMAN);
    const rows = await world.q(
      `SELECT to_jsonb(r)::text AS row FROM public.ai_agent_runs r WHERE conversation_id = $1
       UNION ALL SELECT to_jsonb(m)::text FROM public.conversation_messages m WHERE conversation_id = $1
       UNION ALL SELECT to_jsonb(c)::text FROM public.conversations c WHERE id = $1
       UNION ALL SELECT to_jsonb(e)::text FROM public.ai_usage_events e WHERE created_at > $2
       UNION ALL SELECT to_jsonb(b)::text FROM public.ai_runs b WHERE created_at > $2`, [chat, since]) as Row[];
    const all = rows.map((r) => String(r.row)).join('\n');
    expect(all).toContain('"understood_by": "model"');
    expect(all).not.toMatch(/shipping to Austria take|delivery time Austria/i);
  });

  it('a language the rules read, and the switch off, are one step as ever', async () => {
    await ask('How long does shipping to Austria take?');
    await settings(false);
    await world.forget();
    chat = await world.chat({ on: false });
    await ask(GERMAN);
    expect(reads()).toBe(0);
    const { runs, steps } = await bill();
    expect([runs.length, steps.length]).toEqual([2, 4]);
  });

  it('no answer to the reading: at most two attempts, both free, and the turn answers', async () => {
    await mode('ENFORCED');
    // Neither model reads it; the first asked answers. Nothing was found without the words, so it states nothing.
    world.ai.agent({ reply: () => 'Worum geht es bei Ihrer Bestellung genau?' });
    world.ai.answer({ kind: 'error', providerStatus: 503 });
    const { result } = await ask(GERMAN);
    expect(result).toMatchObject({ action: 'replied' });
    expect(reads()).toBe(2);
    const { runs, steps, settled } = await bill();
    expect([runs.length, runs[0].status, settled]).toEqual([1, 'SETTLED', 1]);
    expect(steps.map((s) => s.component_type)).toEqual(['INPUT_TOKENS', 'OUTPUT_TOKENS']);
  });

  it('the next model reads it: charged at the price of the one that did', async () => {
    await mode('ENFORCED');
    world.ai.agent({ reply: () => ANSWER });
    world.ai.answer({ kind: 'error', providerStatus: 503 }, MODEL);
    world.ai.answer({ kind: 'raw', answer: '{"language":"de","english":"How long?","search":{}}' }, NEXT_MODEL);
    await ask(GERMAN);
    const { steps } = await bill();
    expect(steps.slice(0, 2).map((s) => s.actual_model)).toEqual([NEXT_MODEL, NEXT_MODEL]);
  });

  it('without credit nobody is asked', async () => {
    await mode('ENFORCED');
    await world.q(`UPDATE public.workspace_ai_balance_lots SET remaining_amount = 0 WHERE workspace_id = $1`, [world.ws]);
    await world.q(`UPDATE public.workspace_ai_wallets SET available_amount = 0 WHERE workspace_id = $1`, [world.ws]);
    await ask(GERMAN);
    expect(world.ai.calls).toHaveLength(0);
    expect((await bill()).steps).toEqual([]);
  });
});
