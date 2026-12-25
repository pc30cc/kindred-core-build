// @vitest-environment node
/**
 * What a translation costs, counted on a real PostgreSQL through the real
 * routes, billing and failover (docs/visitor-widget/P2B.md §7): one run, one
 * use and one settlement per translation in both billing modes, whoever asks
 * and however often; nothing for what needs no model, for a refusal, for a
 * failed attempt or without credit or price; the model that answered is the
 * one that is charged.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { randomUUID } from 'node:crypto';
import { MODEL, NEXT_MODEL, createTranslationPgWorld, type Row, type TranslationPgWorld } from './translationPgWorld';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

suite('the bill of a translation (real PostgreSQL)', () => {
  let world: TranslationPgWorld;
  let chat: string;

  const mode = async (value: 'ENFORCED' | 'METER_ONLY') => {
    await world.q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('ai_billing_mode', $1) ON CONFLICT (key) DO UPDATE SET value = excluded.value`, [JSON.stringify({ mode: value })]);
    await world.forget();
  };
  const credit = (amount: number) => world.q(
    `SELECT public.ai_grant_allowance($1, $2, $3, 'plan', now() + interval '1 day', $4)`, [world.ws, amount, `c-${randomUUID().slice(0, 8)}`, `grant:${randomUUID()}`]);
  const wallet = async () => (await world.q(
    `SELECT coalesce(sum(available_amount), 0)::float AS free, coalesce(sum(reserved_amount), 0)::float AS held, coalesce(sum(lifetime_charged), 0)::float AS charged
     FROM public.workspace_ai_wallets WHERE workspace_id = $1`, [world.ws]))[0] as { free: number; held: number; charged: number };
  /** Everything billing wrote since `counts` was reset. */
  let since = new Date(0).toISOString();
  const bill = async () => (await world.q(
    `SELECT (SELECT count(*)::int FROM public.ai_runs WHERE created_at > $1) AS runs,
            (SELECT count(*)::int FROM public.ai_usage_events WHERE created_at > $1 AND component_type = 'INPUT_TOKENS') AS input,
            (SELECT count(*)::int FROM public.ai_usage_events WHERE created_at > $1 AND component_type = 'OUTPUT_TOKENS') AS output,
            (SELECT count(*)::int FROM public.ai_run_settlements WHERE created_at > $1) AS settled`, [since]))[0];
  const NOTHING = { runs: 0, input: 0, output: 0, settled: 0 };
  const ONE = { runs: 1, input: 1, output: 1, settled: 1 };

  const translate = async (ids: string[], retry = false) => (await world.post('/api/ai-agent/translation/messages', {
    workspace_id: world.ws, conversation_id: chat, message_ids: ids, retry,
  }).expect(200)).body as { results: Array<{ translation: Row }>; stopped: string | null };
  const preview = (text: string, draft: string, retry = false) => world.post('/api/ai-agent/translation/preview', {
    workspace_id: world.ws, conversation_id: chat, draft_id: draft, text, retry,
  });

  beforeAll(async () => {
    world = await createTranslationPgWorld(DSN!, 'translation_billing');
    await world.q(`INSERT INTO public.ai_exchange_rates (from_currency, to_currency, rate) VALUES ('USD', 'IRR', 1000000)`);
    await world.q(`INSERT INTO public.ai_sell_policies (scope, multiplier) VALUES ('GLOBAL', 2)`);
    // Prices a hundred apart, so that a charge says which model it is of.
    await world.price(MODEL, '1', '2');
    await world.price(NEXT_MODEL, '100', '200');
  }, 600_000);
  afterAll(() => world?.close());
  beforeEach(async () => {
    world.ai.reset();
    chat = await world.chat();
    await mode('METER_ONLY');
    since = (await world.q(`SELECT clock_timestamp()::text AS now`))[0].now as string;
  });

  for (const billing of ['METER_ONLY', 'ENFORCED'] as const) {
    it(`${billing}: one run, one use, one settlement, however often and by whom it is asked for`, async () => {
      await mode(billing);
      await credit(1_000_000);
      const before = await wallet();
      const message = await world.says(chat, 'Hallo, wo bleibt eigentlich mein Paket?');
      const both = await Promise.all([translate([message]), translate([message])]);
      expect(both.flatMap((b) => b.results.map((r) => r.translation.status)).sort()).toContain('ready');
      for (const retry of [false, true]) expect((await translate([message], retry)).results[0].translation).toMatchObject({ status: 'ready', attempt: 1 });
      expect(await bill()).toEqual(ONE);
      expect(world.ai.calls).toHaveLength(1);

      const draft = randomUUID();
      const first = (await preview('Siparişiniz yolda, yarın sizde.', draft).expect(200)).body.translation;
      expect((await preview('Siparişiniz yolda, yarın sizde.', draft, true).expect(200)).body.translation.id).toBe(first.id);
      expect(await bill()).toEqual({ runs: 2, input: 2, output: 2, settled: 2 });
      expect(await world.count(`SELECT count(*)::int AS n FROM public.ai_runs WHERE created_at > $1 AND status = 'SETTLED' AND entry_point = 'message_translation' AND conversation_id = $2 AND mode = $3`, [since, chat, billing])).toBe(2);

      const after = await wallet();
      if (billing === 'METER_ONLY') expect(after).toEqual(before);
      else {
        expect(after.charged).toBeGreaterThan(before.charged);
        expect(after.held).toBe(0);
      }
    });
  }

  it('what needs no model, and what is refused, writes nothing at all', async () => {
    await mode('ENFORCED');
    await credit(1_000_000);
    const link = await world.says(chat, 'https://shop.example/a');
    await world.q(`UPDATE public.profiles SET chat_reading_language = 'fa' WHERE id = $1`, [world.owner]);
    const own = await world.says(chat, 'سلام، این سفارش کی می‌رسد؟ لطفاً پیگیری کنید.');
    const skipped = (await translate([link, own])).results.map((r) => r.translation);
    await world.q(`UPDATE public.profiles SET chat_reading_language = 'tr' WHERE id = $1`, [world.owner]);
    expect(skipped).toMatchObject([{ status: 'skipped', skip_reason: 'nothing_to_translate' }, { status: 'skipped', skip_reason: 'same_language' }]);
    await world.q(`UPDATE public.conversation_translation_settings SET enabled = false WHERE conversation_id = $1`, [chat]);
    expect((await preview('Merhaba, hoş geldiniz', randomUUID())).body.code).toBe('translation_off');
    expect(await bill()).toEqual(NOTHING);
    expect(world.ai.calls).toHaveLength(0);
  });

  it('a plan without the key, or without the AI Assistant, is refused before anything billable', async () => {
    const message = await world.says(chat, 'Guten Tag, ist jemand da?');
    process.env.SELF_HOST_BILLING_MODE = 'plans';
    world.config.selfHostBillingUnlimited = false;
    try {
      const [plan] = await world.q(
        `INSERT INTO public.billing_plans (name, slug, prices, limits, is_active) VALUES ('P', 'translation-test', '{}', '{}', true) RETURNING id`);
      await world.q(`INSERT INTO public.workspace_subscriptions (workspace_id, plan_id, status, current_period_start, current_period_end)
        VALUES ($1, $2, 'active', now() - interval '1 day', now() + interval '29 days')
        ON CONFLICT (workspace_id) DO UPDATE SET plan_id = excluded.plan_id, status = 'active'`, [world.ws, plan.id]);
      const ask = async (entitlements: Row) => {
        await world.q(`UPDATE public.billing_plans SET entitlements = $2 WHERE id = $1`, [plan.id, JSON.stringify(entitlements)]);
        await world.forget();
        return world.post('/api/ai-agent/translation/messages', { workspace_id: world.ws, conversation_id: chat, message_ids: [message] });
      };
      const without = await ask({ ai_assistant: true });
      expect([without.status, without.body.code]).toEqual([403, 'feature_not_available']);
      // The AI routes' own guard answers first for a plan without the module.
      expect((await ask({ ai_assistant: false, ai_message_translation: true })).status).toBe(403);
      expect(await bill()).toEqual(NOTHING);
      expect((await ask({ ai_assistant: true, ai_message_translation: true })).body).toMatchObject({ results: [{ translation: { status: 'ready' } }] });
    } finally {
      process.env.SELF_HOST_BILLING_MODE = 'unlimited';
      world.config.selfHostBillingUnlimited = true;
      await world.forget();
    }
  });

  it('credit is used up: nobody is asked, nothing is charged, the batch stops, and a person can try again after a top-up', async () => {
    await mode('ENFORCED');
    const all = await wallet();
    await world.q(`UPDATE public.workspace_ai_balance_lots SET remaining_amount = 0 WHERE workspace_id = $1`, [world.ws]);
    await world.q(`UPDATE public.workspace_ai_wallets SET available_amount = 0 WHERE workspace_id = $1`, [world.ws]);
    const ids = [await world.says(chat, 'Hallo, wo bleibt mein Paket?'), await world.says(chat, 'Ich warte schon seit einer Woche.')];
    const body = await translate(ids);
    expect(body.stopped).toBe('ai_allowance_exhausted');
    expect(body.results[0].translation).toMatchObject({ status: 'failed', error: 'ai_allowance_exhausted' });
    expect((await preview('Merhaba, hoş geldiniz', randomUUID()).expect(200)).body.translation).toMatchObject({ status: 'failed', error: 'ai_allowance_exhausted' });
    expect(await bill()).toMatchObject({ input: 0, output: 0, settled: 0 });
    expect(world.ai.calls).toHaveLength(0);
    expect((await wallet()).charged).toBe(all.charged);

    await credit(1_000_000);
    expect((await translate([ids[0]], true)).results[0].translation).toMatchObject({ status: 'ready', attempt: 2 });
    expect(await bill()).toMatchObject({ input: 1, output: 1, settled: 1 });
  });

  it('no price: the model is never asked, in ENFORCED; the next priced one of the route answers', async () => {
    await mode('ENFORCED');
    await credit(1_000_000);
    await world.q(`UPDATE public.ai_rate_cards SET effective_to = now() + interval '1 millisecond' WHERE model_key = $1 AND effective_to IS NULL`, [MODEL]);
    await world.forget();
    const message = await world.says(chat, 'Hallo, wo bleibt mein Paket?');
    expect((await translate([message])).results[0].translation).toMatchObject({ status: 'ready' });
    expect(world.ai.calls.map((c) => c.model)).toEqual([NEXT_MODEL]);

    await world.q(`UPDATE public.ai_rate_cards SET effective_to = now() + interval '1 millisecond' WHERE model_key = $1 AND effective_to IS NULL`, [NEXT_MODEL]);
    await world.forget();
    const other = await world.says(chat, 'Ich warte schon seit einer Woche.');
    const body = await translate([other]);
    expect(body).toMatchObject({ stopped: 'billing_rate_not_configured', results: [{ translation: { status: 'failed', error: 'billing_rate_not_configured' } }] });
    expect(world.ai.calls).toHaveLength(1);
    expect(await bill()).toMatchObject({ input: 1, output: 1, settled: 1 });
    await new Promise((resolve) => setTimeout(resolve, 5));
    await world.price(MODEL, '1', '2');
    await world.price(NEXT_MODEL, '100', '200');
    await world.forget();
  });

  it('the next model answers: one use, at the price of the model that answered; the failed one is free', async () => {
    await mode('ENFORCED');
    await credit(100_000_000);
    const before = await wallet();
    world.ai.answer({ kind: 'error', providerStatus: 503 }, MODEL);
    const message = await world.says(chat, 'Hallo, wo bleibt mein Paket?');
    expect((await translate([message])).results[0].translation).toMatchObject({ status: 'ready' });
    expect(world.ai.calls.map((c) => c.model)).toEqual([MODEL, NEXT_MODEL]);
    expect(await bill()).toEqual(ONE);
    const events = await world.q(`SELECT actual_model, component_type, quantity::float AS n FROM public.ai_usage_events WHERE created_at > $1 ORDER BY component_type`, [since]);
    expect(new Set(events.map((e) => e.actual_model))).toEqual(new Set([NEXT_MODEL]));
    const [input, output] = events.map((e) => e.n as number);
    // $100 / $200 per million, times 1,000,000 Rial, times 2.
    const charged = (await wallet()).charged - before.charged;
    expect(charged).toBeGreaterThanOrEqual((input * 100 + output * 200) * 2 - 1);
    expect(charged).toBeLessThanOrEqual((input * 100 + output * 200) * 2 + 1);
    expect((await wallet()).held).toBe(0);
  });

  it('an answer that is no use is a use all the same; every provider down is none', async () => {
    await mode('ENFORCED');
    await credit(100_000_000);
    world.ai.answer({ kind: 'cut' });
    const message = await world.says(chat, 'Hallo, wo bleibt mein Paket?');
    expect((await translate([message])).results[0].translation).toMatchObject({ status: 'failed', error: 'invalid_answer' });
    expect(await bill()).toEqual(ONE);
    await world.forget();
    world.ai.answer({ kind: 'error' });
    const other = await world.says(chat, 'Ich warte schon seit einer Woche.');
    expect((await translate([other])).results[0].translation).toMatchObject({ status: 'failed', error: 'ai_unavailable' });
    expect(await bill()).toEqual({ ...ONE, runs: 2 });
    expect((await wallet()).held).toBe(0);
  });
});
