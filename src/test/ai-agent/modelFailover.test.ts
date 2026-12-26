/* eslint-disable @typescript-eslint/no-explicit-any -- runtime and billing doubles are intentionally loose. */
/**
 * AI failover loop (runOneCompletion, server/services/ai/index.ts).
 *
 * The AI Runtime is stubbed at its HTTP boundary (global fetch), answering
 * per model, so the real runtime client, classifier, health memory and
 * routing adapter run. Billing is a recording double: its own semantics are
 * pinned by src/test/aiBilling/failoverBilling.test.ts.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { makeFakeSupabase } from './helpers/engineFixtures.js';

let fakeSb: ReturnType<typeof makeFakeSupabase>;
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeSb }));

const billing = {
  failed: [] as any[],
  usage: [] as any[],
  unpriced: new Set<string>(),
  budget: vi.fn(async (..._args: any[]) => undefined),
};
vi.mock('../../../server/services/ai-billing/runContext.js', () => ({
  beginAiRunGuarded: async () => null,
  recordStepUsage: async (_c: any, _ctx: any, args: any) => {
    billing.usage.push(args);
  },
  settleAiRun: async () => ({ settlementId: 's', charged: 0, replayed: false }),
  failAiRun: async () => undefined,
  allocateStepSeq: (ctx: any) => {
    ctx.lastStepSeq = Math.max(ctx.stepSeq, ctx.lastStepSeq ?? 0) + 1;
    return ctx.lastStepSeq;
  },
  recordFailedAttempt: async (_c: any, _ctx: any, args: any) => {
    billing.failed.push(args);
  },
  isModelPricedForRun: async (_c: any, ctx: any, provider: string, model: string) =>
    !ctx || ctx.mode !== 'ENFORCED' || !billing.unpriced.has(`${provider}/${model}`),
  ensureBudgetForAttempt: (...args: any[]) => billing.budget(...args),
}));

// Short deadlines so the deadline test runs in milliseconds.
const policy = { kind: 'interactive', maxAttempts: 3, deadlineMs: 40_000 };
vi.mock('../../../server/services/ai/failover.js', async (orig) => {
  const actual: any = await orig();
  return { ...actual, MIN_ATTEMPT_MS: 50, failoverPolicyFor: () => policy };
});

const {
  executeAICompletion,
  executeAICompletionWithConfig,
  resolveAIConfig,
  AiFailoverError,
  resetAiHealth,
  resetAiIdempotency,
  newAiRequestId,
} = await import('../../../server/services/ai/index.js');
const { AiRuntimeError } = await import('../../../server/services/ai/runtimeClient.js');
const { AiBillingError } = await import('../../../server/services/ai-billing/errors.js');
const { aiHealthOf, recordAiFailure } = await import('../../../server/services/ai/health.js');

const CONFIG = {
  supabaseUrl: 'https://example.supabase.co',
  supabaseServiceRoleKey: 'SERVICE_KEY',
  aiRuntimeBaseUrl: 'https://ai-runtime.test',
  aiRuntimeInternalSecret: 'runtime-secret',
} as any;
const WS = 'ws-1';

type Answer = 'ok' | { status: number; body: Record<string, unknown> } | 'unreachable' | 'hang';
let script: Record<string, Answer>;
let hits: Array<{ provider: string; model: string; apiKey: string }>;
/** The whole body of each runtime call. */
let sent: any[];
/** Extra fields of an answer. */
let extra: Record<string, unknown>;

const fail = (providerStatus: number, errorClass: string, message = `error ${providerStatus}`) => ({
  status: 424,
  body: { error: 'provider_error', message, providerStatus, errorClass },
});

function installRuntime() {
  vi.stubGlobal('fetch', vi.fn((_url: any, init: any) => {
    const body = JSON.parse(String(init.body));
    sent.push(body);
    // Like the executor: the request's model wins over the config's.
    const { provider, apiKey } = body.config;
    const model = body.request?.model || body.config.model;
    hits.push({ provider, model, apiKey });
    const answer = script[`${provider}/${model}`] ?? 'ok';
    if (answer === 'unreachable') return Promise.reject(new TypeError('fetch failed'));
    if (answer === 'hang') {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      });
    }
    if (answer === 'ok') {
      return Promise.resolve(
        new Response(
          JSON.stringify({
            ok: true,
            response: { text: `answer from ${model}`, model, provider: 'openai', promptTokens: 10, completionTokens: 5, totalTokens: 15, latencyMs: 3, ...extra },
          }),
          { status: 200 },
        ),
      );
    }
    return Promise.resolve(new Response(JSON.stringify(answer.body), { status: answer.status }));
  }));
}

function legacyDefault(model: string, fallbackModels?: unknown) {
  fakeSb = makeFakeSupabase({
    app_runtime_config: [
      {
        key: 'default_ai_provider',
        value: { provider_name: 'openai', config: { api_key: 'sk-platform', model, fallback_models: fallbackModels } },
      },
    ],
  });
}

/** A routed config the way the catalog resolver will build one (several providers). */
function routed(entries: Array<{ provider: string; model: string; apiKey?: string }>): any {
  const full = entries.map((e) => ({ apiKey: `key-${e.provider}`, ...e }));
  const head: any = { ...full[0] };
  Object.defineProperty(head, 'route', { value: { entries: full, source: 'legacy_default' }, enumerable: false });
  return head;
}


beforeEach(() => {
  fakeSb = makeFakeSupabase();
  script = {};
  hits = [];
  sent = [];
  extra = {};
  billing.failed.length = 0;
  billing.usage.length = 0;
  billing.unpriced.clear();
  billing.budget.mockReset();
  billing.budget.mockResolvedValue(undefined);
  policy.kind = 'interactive';
  policy.maxAttempts = 3;
  policy.deadlineMs = 40_000;
  resetAiHealth();
  resetAiIdempotency();
  installRuntime();
});

afterEach(() => vi.unstubAllGlobals());

describe('legacy route: default model + same-provider fallback_models', () => {
  it('resolveAIConfig keeps its shape and carries the route off the wire', async () => {
    legacyDefault('gpt-6-luna', 'gpt-5.4-nano, gpt-4.1-mini, gpt-6-luna, not a model!');
    const cfg: any = await resolveAIConfig(CONFIG, WS);
    expect(cfg).toMatchObject({ provider: 'openai', model: 'gpt-6-luna', apiKey: 'sk-platform', endpointScope: 'platform' });
    expect(Object.keys(cfg)).not.toContain('route');
    expect(cfg.route.source).toBe('legacy_default');
    expect(cfg.route.entries.map((e: any) => e.model)).toEqual(['gpt-6-luna', 'gpt-5.4-nano', 'gpt-4.1-mini']);
    expect(JSON.stringify(cfg)).not.toContain('gpt-5.4-nano');
  });

  it('a workspace choice that fails is followed by the legacy default (no platform chain saved): the legacy head answers', async () => {
    const full = [
      { provider: 'gemini', model: 'chosen', apiKey: 'key-gemini' },
      { provider: 'openai', model: 'legacy-head', apiKey: 'sk-platform' },
    ];
    const cfg: any = { ...full[0] };
    Object.defineProperty(cfg, 'route', {
      value: { entries: full, source: 'workspace_choice', entrySources: { 'openai/legacy-head': 'legacy_default' } },
      enumerable: false,
    });
    script['gemini/chosen'] = fail(429, 'rate_limited', 'Too many requests');
    const res = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' });
    expect(res.text).toBe('answer from legacy-head');
    expect(hits.map((h) => `${h.provider}/${h.model}`)).toEqual(['gemini/chosen', 'openai/legacy-head']);
    expect(hits[1].apiKey).toBe('sk-platform');
  });

  it('404 on the head → the next model answers; one usage row records both attempts', async () => {
    legacyDefault('gpt-5-nano', ['gpt-5.4-nano']);
    script['openai/gpt-5-nano'] = fail(404, 'model_unavailable', 'OpenAI error: The model `gpt-5-nano` does not exist');
    const out = await executeAICompletion(CONFIG, { workspaceId: WS, prompt: 'hi' });
    expect(out.text).toBe('answer from gpt-5.4-nano');
    expect(hits.map((h) => h.model)).toEqual(['gpt-5-nano', 'gpt-5.4-nano']);
    const rows = (fakeSb as any).__store.ai_usage_logs;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ success: true, provider_name: 'openai', model: 'gpt-5.4-nano' });
    expect(rows[0].metadata.attempts.map((a: any) => [a.model, a.class])).toEqual([
      ['gpt-5-nano', 'model_unavailable'],
      ['gpt-5.4-nano', 'ok'],
    ]);
    // The dead model is skipped by the next call without a provider hit.
    expect(aiHealthOf('openai', 'gpt-5-nano').state).toBe('dead');
    hits = [];
    await executeAICompletion(CONFIG, { workspaceId: WS, prompt: 'again' });
    expect(hits.map((h) => h.model)).toEqual(['gpt-5.4-nano']);
  });

  it('a workspace BYOK row is used alone — never a platform fallback behind it', async () => {
    fakeSb = makeFakeSupabase({
      provider_configs: [
        { workspace_id: WS, provider_type: 'ai', is_active: true, provider_name: 'openai', config: { api_key: 'sk-ws', model: 'gpt-x' }, created_at: '2026-01-01' },
      ],
      app_runtime_config: [
        { key: 'default_ai_provider', value: { provider: 'openai', api_key: 'sk-platform', model: 'gpt-6-luna', fallback_models: ['gpt-5.4-nano'] } },
      ],
    });
    script['openai/gpt-x'] = fail(404, 'model_unavailable');
    const err = await executeAICompletion(CONFIG, { workspaceId: WS, prompt: 'hi' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiFailoverError);
    expect(hits).toEqual([{ provider: 'openai', model: 'gpt-x', apiKey: 'sk-ws' }]);
  });
});

describe('failover rules', () => {
  it('401 → skips every remaining entry of that provider, tries the next provider', async () => {
    const cfg = routed([
      { provider: 'openai', model: 'gpt-6-luna' },
      { provider: 'openai', model: 'gpt-5.4-nano' },
      { provider: 'anthropic', model: 'claude-x' },
    ]);
    script['openai/gpt-6-luna'] = fail(401, 'auth', 'OpenAI error: Incorrect API key');
    const out = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' });
    expect(out.text).toBe('answer from claude-x');
    expect(out.provider).toBe('anthropic');
    expect(hits.map((h) => `${h.provider}/${h.model}`)).toEqual(['openai/gpt-6-luna', 'anthropic/claude-x']);
    // Only the entry being executed travels, with its own key.
    expect(hits[1].apiKey).toBe('key-anthropic');
    expect(aiHealthOf('openai', 'gpt-5.4-nano').state).toBe('cooling');
  });

  it('400 (bad request) → no failover, the original error', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }]);
    script['openai/a'] = fail(400, 'bad_request', 'OpenAI error: context too long');
    const err = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiRuntimeError);
    expect(err).not.toBeInstanceOf(AiFailoverError);
    expect(err.message).toBe('OpenAI error: context too long');
    expect(hits).toHaveLength(1);
  });

  it('runtime_unreachable → no failover (another model cannot help)', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }]);
    script['openai/a'] = 'unreachable';
    const err = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }).catch((e) => e);
    expect(err).toMatchObject({ code: 'runtime_unreachable' });
    expect(err).not.toBeInstanceOf(AiFailoverError);
    expect(hits).toHaveLength(1);
  });

  it('an AiBillingError (allowance exhausted before a fallback) propagates and stops the loop', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }]);
    script['openai/a'] = fail(503, 'overloaded');
    billing.budget.mockRejectedValue(new AiBillingError('ai_allowance_exhausted', 'AI balance exhausted before the next billable step'));
    const ctx: any = { runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_turn' };
    const err = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(AiBillingError);
    expect(err.code).toBe('ai_allowance_exhausted');
    expect(hits.map((h) => h.model)).toEqual(['a']);
    expect((fakeSb as any).__store.ai_usage_logs).toHaveLength(1);
  });

  it('all failing → ONE failed usage row and an AiFailoverError carrying every attempt', async () => {
    const cfg = routed([
      { provider: 'openai', model: 'a' },
      { provider: 'openai', model: 'b' },
      { provider: 'gemini', model: 'c' },
    ]);
    script['openai/a'] = fail(404, 'model_unavailable');
    script['openai/b'] = fail(429, 'rate_limited');
    script['gemini/c'] = fail(503, 'overloaded', 'Gemini error: The model is overloaded');
    const err: any = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiFailoverError);
    expect(err).toBeInstanceOf(AiRuntimeError);
    expect(err.code).toBe('provider_error');
    expect(err.attempts.map((a: any) => a.class)).toEqual(['model_unavailable', 'rate_limited', 'overloaded']);
    expect(err.attemptedModels()).toEqual(['openai/a', 'openai/b', 'gemini/c']);
    const rows = (fakeSb as any).__store.ai_usage_logs;
    expect(rows).toHaveLength(1);
    expect(rows[0]).toMatchObject({ success: false, provider_name: 'gemini', model: 'c' });
    expect(rows[0].error_message).toContain('overloaded');
    expect(rows[0].metadata.attempts).toHaveLength(3);
  });

  it('a single-entry route that fails over-ably still ends in AiFailoverError (the engine hands off)', async () => {
    script['openai/m'] = fail(404, 'model_unavailable', 'OpenAI error: gone');
    const err: any = await executeAICompletionWithConfig(CONFIG, { provider: 'openai', apiKey: 'k', model: 'm' }, { workspaceId: WS, prompt: 'hi' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiFailoverError);
    expect(err.message).toBe('OpenAI error: gone');
  });

  it('caps provider calls at the policy maximum', async () => {
    const cfg = routed(['a', 'b', 'c', 'd', 'e'].map((model) => ({ provider: 'openai', model })));
    for (const m of ['a', 'b', 'c', 'd', 'e']) script[`openai/${m}`] = fail(500, 'overloaded');
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }).catch(() => null);
    expect(hits).toHaveLength(3);
  });

  it('one requestId → one loop, replayed without new runtime calls or rows', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }]);
    script['openai/a'] = fail(404, 'model_unavailable');
    const requestId = newAiRequestId();
    const first = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi', requestId });
    const replay = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi', requestId });
    expect(replay).toBe(first);
    expect(hits).toHaveLength(2);
    expect((fakeSb as any).__store.ai_usage_logs).toHaveLength(1);
  });

  it('respects the deadline: a hung model is aborted Core-side and no attempt starts past it', async () => {
    policy.deadlineMs = 300;
    const cfg = routed([{ provider: 'openai', model: 'slow' }, { provider: 'openai', model: 'b' }]);
    script['openai/slow'] = 'hang';
    const started = Date.now();
    const err: any = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }).catch((e) => e);
    expect(Date.now() - started).toBeLessThan(2_000);
    expect(err).toBeInstanceOf(AiFailoverError);
    expect(err.attempts.map((a: any) => a.class)).toEqual(['timeout']);
    expect(hits.map((h) => h.model)).toEqual(['slow']);
  });

  it('a background call lets the runtime use its whole attempt for one request; an interactive one leaves time for the next model', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }]);
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' });
    expect(sent[0]).not.toHaveProperty('timeoutMs');

    policy.kind = 'background';
    policy.deadlineMs = 90_000;
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' });
    expect(sent[1].timeoutMs).toBe(45_000);

    policy.deadlineMs = 20_000;
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' });
    expect(sent[2].timeoutMs).toBeGreaterThan(19_000);
    expect(sent[2].timeoutMs).toBeLessThanOrEqual(20_000);
  });

  it('an explicit request.model (playground override) is a single attempt on that model', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }]);
    script['openai/x'] = fail(404, 'model_unavailable');
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi', model: 'x' }).catch(() => null);
    expect(hits.map((h) => h.model)).toEqual(['x']);
  });
});

describe('the model each attempt actually runs', () => {
  it('every fallback attempt sends its OWN model in the request too', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }]);
    const seen: Array<{ cfg: string; req: string | undefined }> = [];
    const inner = globalThis.fetch as any;
    vi.stubGlobal('fetch', (url: any, init: any) => {
      const body = JSON.parse(String(init.body));
      seen.push({ cfg: body.config.model, req: body.request.model });
      return inner(url, init);
    });
    script['openai/a'] = fail(404, 'model_unavailable');
    const out = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' });
    expect(out.text).toBe('answer from b');
    expect(seen).toEqual([{ cfg: 'a', req: 'a' }, { cfg: 'b', req: 'b' }]);
  });

  it('an override equal to the head is a single pinned attempt: a retired head never marks the fallback dead', async () => {
    const cfg = routed([{ provider: 'openai', model: 'head' }, { provider: 'openai', model: 'healthy' }]);
    script['openai/head'] = fail(404, 'model_unavailable');
    const err = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi', model: 'head' }).catch((e) => e);
    expect(err).toBeInstanceOf(AiFailoverError);
    expect(hits.map((h) => h.model)).toEqual(['head']);
    expect(aiHealthOf('openai', 'healthy').state).toBe('ok');
  });

  it('ENFORCED: an override equal to an UNPRICED head never reaches the provider', async () => {
    const cfg = routed([{ provider: 'openai', model: 'unpriced-head' }, { provider: 'openai', model: 'priced' }]);
    billing.unpriced.add('openai/unpriced-head');
    const ctx: any = { runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_playground' };
    const err: any = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi', model: 'unpriced-head' }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(AiBillingError);
    expect(err.code).toBe('billing_rate_not_configured');
    expect(hits).toHaveLength(0);
  });
});

describe('health and price together', () => {
  it('a priced head that is dead plus an unpriced fallback: the head is still tried, never a billing error', async () => {
    const cfg = routed([{ provider: 'openai', model: 'head' }, { provider: 'openai', model: 'unpriced' }]);
    billing.unpriced.add('openai/unpriced');
    const ctx: any = { runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_turn', reservationBasis: { provider: 'openai', model: 'head' } };
    script['openai/head'] = fail(404, 'model_unavailable');
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }, ctx).catch(() => null);
    expect(aiHealthOf('openai', 'head').state).toBe('dead');
    hits = [];
    delete script['openai/head'];
    const out = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'again' }, { ...ctx });
    expect(out.text).toBe('answer from head');
    expect(hits.map((h) => h.model)).toEqual(['head']);
  });

  it('ENFORCED: a health-reordered fallback tried FIRST is funded before it runs', async () => {
    const cfg = routed([{ provider: 'openai', model: 'head' }, { provider: 'anthropic', model: 'pricier' }]);
    // Mark the head dead, then run with a reservation sized for the head.
    script['openai/head'] = fail(404, 'model_unavailable');
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'warm' }).catch(() => null);
    hits = [];
    billing.budget.mockClear();
    const ctx: any = { runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_turn', reservationBasis: { provider: 'openai', model: 'head' } };
    const out = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }, ctx);
    expect(out.text).toBe('answer from pricier');
    expect(hits.map((h) => h.model)).toEqual(['pricier']);
    expect(billing.budget).toHaveBeenCalledTimes(1);
    expect(billing.budget.mock.calls[0][2]).toMatchObject({ provider: 'anthropic', model: 'pricier' });
  });

  it('ENFORCED: the head the reservation was sized for is not topped up', async () => {
    const cfg = routed([{ provider: 'openai', model: 'head' }, { provider: 'openai', model: 'b' }]);
    const ctx: any = { runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_turn', reservationBasis: { provider: 'openai', model: 'head' } };
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }, ctx);
    expect(billing.budget).not.toHaveBeenCalled();
  });

  it('ENFORCED with a policy that halts: every step is funded before it runs, the head\'s too', async () => {
    const cfg = routed([{ provider: 'openai', model: 'head' }, { provider: 'openai', model: 'b' }]);
    const ctx: any = {
      runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_turn', overagePolicy: 'HALT_BILLABLE_EXECUTION',
      reservationBasis: { provider: 'openai', model: 'head' },
    };
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }, ctx);
    expect(billing.budget.mock.calls.map((c: any[]) => c[2].model)).toEqual(['head']);
    hits = [];
    billing.budget.mockRejectedValueOnce(Object.assign(new Error('no credit'), { code: 'ai_allowance_exhausted' }));
    await expect(executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'again' }, ctx)).rejects.toMatchObject({ code: 'ai_allowance_exhausted' });
    expect(hits).toEqual([]);
  });
});

describe('a workspace\'s own key and the platform\'s health', () => {
  it('a BYOK call never takes the platform\'s half-open probe: the next platform call still probes the head', async () => {
    // The platform head was rate limited and its cooldown is over: half-open.
    recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429', Date.now() - 61_000);
    expect(aiHealthOf('openai', 'gpt-6-luna').state).toBe('half_open');

    const byok: any = { provider: 'openai', apiKey: 'sk-workspace', model: 'gpt-6-luna', endpointScope: 'workspace' };
    await executeAICompletionWithConfig(CONFIG, byok, { workspaceId: WS, prompt: 'hi', requestId: newAiRequestId() });
    expect(hits.at(-1)).toMatchObject({ apiKey: 'sk-workspace', model: 'gpt-6-luna' });
    // Not claimed, not resolved by the BYOK call: still the platform's to probe.
    expect(aiHealthOf('openai', 'gpt-6-luna')).toMatchObject({ usable: true, state: 'half_open' });

    const platform = routed([{ provider: 'openai', model: 'gpt-6-luna' }, { provider: 'openai', model: 'gpt-5.4-nano' }]);
    await executeAICompletionWithConfig(CONFIG, platform, { workspaceId: WS, prompt: 'hi', requestId: newAiRequestId() });
    expect(hits.at(-1)).toMatchObject({ apiKey: 'key-openai', model: 'gpt-6-luna' });
    // The platform's probe answered: the mark is gone.
    expect(aiHealthOf('openai', 'gpt-6-luna').state).toBe('ok');
  });
});

describe('billing of attempts (recorded through the run context)', () => {
  it('a failed attempt is a FAILED step; the answer is priced with its own provider and model', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }, { provider: 'anthropic', model: 'claude-x' }]);
    script['openai/a'] = fail(404, 'model_unavailable');
    const ctx: any = { runId: 'r1', mode: 'METER_ONLY', stepSeq: 2, entryPoint: 'agent_turn' };
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }, ctx);
    expect(billing.failed).toEqual([
      { stepKind: 'COMPLETION', stepSeq: 3, attemptNo: 1, provider: 'openai', requestedModel: 'a' },
    ]);
    expect(billing.usage).toHaveLength(1);
    expect(billing.usage[0]).toMatchObject({ stepKind: 'COMPLETION', stepSeq: 3, attemptNo: 2, failover: true });
    expect(billing.usage[0].usage.provider).toBe('anthropic');
    expect(billing.usage[0].usage.requestedModel).toBe('claude-x');
  });

  it('the cached part of the prompt is recorded as cached input', async () => {
    extra = { promptTokens: 3000, completionTokens: 100, totalTokens: 3100, cachedInputTokens: 2560 };
    const ctx: any = { runId: 'r1', mode: 'METER_ONLY', stepSeq: 0, entryPoint: 'agent_turn' };
    await executeAICompletionWithConfig(CONFIG, routed([{ provider: 'openai', model: 'a' }]), { workspaceId: WS, prompt: 'hi' }, ctx);
    expect(billing.usage[0].usage.components.map((c: any) => [c.componentType, c.quantity])).toEqual([
      ['INPUT_TOKENS', '440'], ['CACHED_INPUT_TOKENS', '2560'], ['OUTPUT_TOKENS', '100'],
    ]);
  });

  it('ENFORCED: an unpriced model is skipped before any provider call and does not burn the provider', async () => {
    const cfg = routed([{ provider: 'openai', model: 'unpriced' }, { provider: 'openai', model: 'priced' }]);
    billing.unpriced.add('openai/unpriced');
    const ctx: any = { runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_turn' };
    const out = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }, ctx);
    expect(out.text).toBe('answer from priced');
    expect(hits.map((h) => h.model)).toEqual(['priced']);
    expect(billing.failed).toHaveLength(0);
    expect(billing.usage[0]).toMatchObject({ attemptNo: 1, failover: false });
    expect(aiHealthOf('openai', 'unpriced').state).toBe('ok');
    expect((fakeSb as any).__store.ai_usage_logs[0].metadata.attempts.map((a: any) => a.class)).toEqual(['unpriced', 'ok']);
  });

  it('ENFORCED: no priced model at all → billing_rate_not_configured, nothing called', async () => {
    const cfg = routed([{ provider: 'openai', model: 'u1' }, { provider: 'openai', model: 'u2' }]);
    billing.unpriced.add('openai/u1');
    billing.unpriced.add('openai/u2');
    const ctx: any = { runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_turn' };
    const err: any = await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi' }, ctx).catch((e) => e);
    expect(err).toBeInstanceOf(AiBillingError);
    expect(err.code).toBe('billing_rate_not_configured');
    expect(hits).toHaveLength(0);
  });

  it('ENFORCED: the budget is topped up before a fallback attempt, not before the head', async () => {
    const cfg = routed([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }]);
    script['openai/a'] = fail(503, 'overloaded');
    const ctx: any = { runId: 'r1', mode: 'ENFORCED', stepSeq: 0, entryPoint: 'agent_turn' };
    await executeAICompletionWithConfig(CONFIG, cfg, { workspaceId: WS, prompt: 'hi', maxTokens: 600 }, ctx);
    expect(billing.budget).toHaveBeenCalledTimes(1);
    expect(billing.budget.mock.calls[0][2]).toMatchObject({ provider: 'openai', model: 'b', maxTokens: 600 });
  });
});

describe('a caller\'s own budget', () => {
  const COMPLETION = { workspaceId: WS, prompt: 'p' };
  const chain = () => routed([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }, { provider: 'openai', model: 'c' }]);

  it('lowers the attempts and the time of the route, and does not travel to the runtime', async () => {
    script = { 'openai/a': fail(503, 'transient'), 'openai/b': fail(503, 'transient') };
    await expect(executeAICompletionWithConfig(CONFIG, chain(), { ...COMPLETION, budget: { deadlineMs: 8_000, maxAttempts: 2 } })).rejects.toThrow();
    expect(hits.map((h) => h.model)).toEqual(['a', 'b']);
    for (const body of sent) expect(body.request).not.toHaveProperty('budget');
  });

  it('never raises the route\'s', async () => {
    script = Object.fromEntries(['a', 'b', 'c'].map((m) => [`openai/${m}`, fail(503, 'transient')]));
    const four = routed(['a', 'b', 'c', 'd'].map((model) => ({ provider: 'openai', model })));
    await expect(executeAICompletionWithConfig(CONFIG, four, { ...COMPLETION, budget: { deadlineMs: 600_000, maxAttempts: 9 } })).rejects.toThrow();
    expect(hits.map((h) => h.model)).toEqual(['a', 'b', 'c']);
  });

  it('a model cut short by it is not marked slow for everyone else', async () => {
    script = { 'openai/a': 'hang' };
    const twice = async (request: any) => {
      for (let i = 0; i < 2; i++) await expect(executeAICompletionWithConfig(CONFIG, chain(), request)).rejects.toThrow();
    };
    await twice({ ...COMPLETION, budget: { deadlineMs: 120, maxAttempts: 1 } });
    expect(aiHealthOf('openai', 'a').state).toBe('ok');
    // The same silence within the route's own time is a mark.
    policy.deadlineMs = 120;
    policy.maxAttempts = 1;
    await twice(COMPLETION);
    expect(aiHealthOf('openai', 'a').state).not.toBe('ok');
  });
});
