/* eslint-disable @typescript-eslint/no-explicit-any -- fetch doubles are intentionally loose. */
/**
 * AI Runtime — typed provider errors, request shaping and the Core client's
 * reading of them (2026-12-16 incident follow-up).
 *
 *  - A provider failure carries providerStatus / providerCode / errorClass
 *    on the error payload, and the runtime answers 424 (not 502, which
 *    Cloudflare replaces with its own HTML page).
 *  - gpt-6* models take max_completion_tokens; a model the rule does not know
 *    yet is re-shaped once when OpenAI names the refused field.
 *  - AIResponse.provider is the configured vendor; providerModel is logged.
 *  - Core reads the JSON body for any status (old runtime 502 ⇄ new Core,
 *    new runtime 424 ⇄ old Core) and reports a non-JSON 5xx as
 *    runtime_unreachable with its status.
 */
import { describe, it, expect, vi, afterEach } from 'vitest';
import { handleComplete, handleModels, statusForCode } from '../../../runtime/ai/service';
import { usesCompletionTokenParam, supportedProviderIds } from '../../../runtime/ai/providers/executor';
import {
  runtimeComplete,
  runtimeListModels,
  AiRuntimeError,
  toWireConfig,
} from '../../../server/services/ai/runtimeClient';
import { AI_PROVIDER_IDS } from '../../../shared/ai/providerIds';
import { AI_RUNTIME_PROVIDER_ERROR_STATUS, AI_RUNTIME_ROUTES } from '../../../shared/ai/internalRoutes';

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

const json = (status: number, body: unknown) =>
  new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

const okCompletion = (model = 'gpt-6-luna-2026-11-01') =>
  json(200, {
    model,
    choices: [{ message: { content: 'hello' }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
  });

function stubProvider(handler: (url: string, body: any) => Response | Promise<Response>) {
  const calls: Array<{ url: string; body: any }> = [];
  vi.stubGlobal('fetch', vi.fn(async (input: any, init: any = {}) => {
    const url = typeof input === 'string' ? input : String(input?.url ?? input);
    const body = init.body ? JSON.parse(String(init.body)) : null;
    calls.push({ url, body });
    return handler(url, body);
  }));
  return calls;
}

const openai = { provider: 'openai', apiKey: 'sk-test-key-123456', model: 'gpt-6-luna' };

describe('runtime — typed provider errors', () => {
  it('a retired model reports status 404, the provider code and model_unavailable', async () => {
    stubProvider(() =>
      json(404, { error: { message: 'The model `gpt-5-nano` does not exist', type: 'invalid_request_error', code: 'model_not_found' } }),
    );
    const out: any = await handleComplete({ config: { ...openai, model: 'gpt-5-nano' }, request: { workspaceId: 'w', prompt: 'hi' } });
    expect(out).toMatchObject({
      ok: false,
      code: 'provider_error',
      providerStatus: 404,
      providerCode: 'model_not_found',
      errorClass: 'model_unavailable',
    });
    expect(out.message).toContain('gpt-5-nano');
  });

  it('a rejected key reports 401 / auth and never echoes the key', async () => {
    stubProvider(() => json(401, { error: { message: 'Incorrect API key provided: sk-test-key-123456', code: 'invalid_api_key' } }));
    const out: any = await handleComplete({ config: openai, request: { workspaceId: 'w', prompt: 'hi' } });
    expect(out).toMatchObject({ providerStatus: 401, errorClass: 'auth' });
    expect(out.message).not.toContain('sk-test-key-123456');
  });

  it('Anthropic and Gemini codes are read from their own envelopes', async () => {
    stubProvider(() => json(529, { type: 'error', error: { type: 'overloaded_error', message: 'Overloaded' } }));
    const a: any = await handleComplete({
      config: { provider: 'anthropic', apiKey: 'k', model: 'claude-x' },
      request: { workspaceId: 'w', prompt: 'hi' },
    });
    expect(a).toMatchObject({ providerStatus: 529, providerCode: 'overloaded_error', errorClass: 'overloaded' });

    vi.unstubAllGlobals();
    stubProvider(() => json(404, { error: { code: 404, message: 'models/gemini-0 is not found', status: 'NOT_FOUND' } }));
    const g: any = await handleComplete({
      config: { provider: 'gemini', apiKey: 'k', model: 'gemini-0' },
      request: { workspaceId: 'w', prompt: 'hi' },
    });
    expect(g).toMatchObject({ providerStatus: 404, providerCode: 'NOT_FOUND', errorClass: 'model_unavailable' });
  });

  it('a network failure is typed without a status', async () => {
    stubProvider(() => {
      throw Object.assign(new Error('getaddrinfo ENOTFOUND'), { name: 'Error', code: 'ENOTFOUND' });
    });
    const out: any = await handleComplete({ config: openai, request: { workspaceId: 'w', prompt: 'hi' } });
    expect(out).toMatchObject({ ok: false, code: 'provider_error', errorClass: 'network' });
    expect(out.providerStatus).toBeUndefined();
  });

  it('provider_error is answered with 424 so Cloudflare passes the JSON body through', () => {
    expect(statusForCode('provider_error')).toBe(424);
    expect(AI_RUNTIME_PROVIDER_ERROR_STATUS).toBe(424);
    expect(statusForCode('invalid_request')).toBe(400);
  });
});

describe('runtime — OpenAI request shaping', () => {
  it('covers gpt-5+, gpt-6*, later generations and the o-series, with or without a vendor prefix', () => {
    for (const m of ['gpt-5.4-nano', 'gpt-6-luna', 'gpt-6.1-terra', 'gpt-7', 'gpt-10-x', 'o1', 'o3-mini', 'o4', 'openai/gpt-6-luna']) {
      expect(usesCompletionTokenParam(m), m).toBe(true);
    }
    for (const m of ['gpt-4o-mini', 'gpt-4.1-mini', 'gpt-4o', 'llama3.1', 'claude-x', 'omni-moderation']) {
      expect(usesCompletionTokenParam(m), m).toBe(false);
    }
  });

  it('gpt-6-luna is sent max_completion_tokens and no temperature', async () => {
    const calls = stubProvider(() => okCompletion());
    const out: any = await handleComplete({
      config: openai,
      request: { workspaceId: 'w', prompt: 'hi', maxTokens: 600, temperature: 0.4 },
    });
    expect(out.ok).toBe(true);
    expect(calls).toHaveLength(1);
    expect(calls[0].body.max_completion_tokens).toBeGreaterThanOrEqual(600);
    expect(calls[0].body.max_tokens).toBeUndefined();
    expect(calls[0].body.temperature).toBeUndefined();
  });

  it('re-shapes ONCE when OpenAI refuses max_tokens for a model the rule does not know', async () => {
    const calls = stubProvider((_url, body) =>
      body.max_tokens !== undefined
        ? json(400, {
            error: {
              message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
              type: 'invalid_request_error',
              param: 'max_tokens',
              code: 'unsupported_parameter',
            },
          })
        : okCompletion('future-model-1'),
    );
    const out: any = await handleComplete({
      config: { ...openai, model: 'future-model-1' },
      request: { workspaceId: 'w', prompt: 'hi', maxTokens: 600, temperature: 0.4 },
    });
    expect(out.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1].body.max_tokens).toBeUndefined();
    expect(calls[1].body.temperature).toBeUndefined();
    expect(calls[1].body.max_completion_tokens).toBeGreaterThanOrEqual(600);
  });

  it('re-shapes once when temperature is refused (message only, no param)', async () => {
    const calls = stubProvider((_url, body) =>
      body.temperature !== undefined
        ? json(400, {
            error: { message: "Unsupported value: 'temperature' does not support 0.4 with this model.", code: 'unsupported_value' },
          })
        : okCompletion('future-model-2'),
    );
    const out: any = await handleComplete({
      config: { ...openai, model: 'future-model-2' },
      request: { workspaceId: 'w', prompt: 'hi', temperature: 0.4 },
    });
    expect(out.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1].body.temperature).toBeUndefined();
  });

  it('drops reasoning_effort once when a completion-shaped model refuses it', async () => {
    const calls = stubProvider((_url, body) =>
      body.reasoning_effort !== undefined
        ? json(400, { error: { message: "Unsupported parameter: 'reasoning_effort'", param: 'reasoning_effort', code: 'unsupported_parameter' } })
        : okCompletion(),
    );
    const out: any = await handleComplete({ config: openai, request: { workspaceId: 'w', prompt: 'hi' } });
    expect(out.ok).toBe(true);
    expect(calls).toHaveLength(2);
    expect(calls[1].body.max_completion_tokens).toBeDefined();
  });

  it('never loops: a second refusal fails as model_incompatible', async () => {
    const calls = stubProvider(() =>
      json(400, { error: { message: "Unsupported parameter: 'max_tokens'", param: 'max_tokens', code: 'unsupported_parameter' } }),
    );
    const out: any = await handleComplete({
      config: { ...openai, model: 'future-model-3' },
      request: { workspaceId: 'w', prompt: 'hi' },
    });
    expect(calls).toHaveLength(2);
    expect(out).toMatchObject({ ok: false, errorClass: 'model_incompatible', providerStatus: 400 });
  });

  it('other 400s are not retried', async () => {
    const calls = stubProvider(() => json(400, { error: { message: 'bad', code: 'invalid_value', param: 'messages' } }));
    await handleComplete({ config: openai, request: { workspaceId: 'w', prompt: 'hi' } });
    expect(calls).toHaveLength(1);
  });
});

describe('runtime — attribution and model listing', () => {
  it('reports the configured vendor and the provider-reported model id', async () => {
    stubProvider(() => okCompletion('llama-3.3-70b-versatile'));
    const out: any = await handleComplete({
      config: { provider: 'groq', apiKey: 'k', model: 'llama-3.3-70b-versatile' },
      request: { workspaceId: 'w', prompt: 'hi' },
    });
    expect(out.data.response.provider).toBe('groq');
    expect(out.data.response.model).toBe('llama-3.3-70b-versatile');

    vi.unstubAllGlobals();
    stubProvider(() => okCompletion('gpt-6-luna-2026-11-01'));
    const o: any = await handleComplete({ config: openai, request: { workspaceId: 'w', prompt: 'hi' } });
    expect(o.data.response.model).toBe('gpt-6-luna');
    expect(o.data.response.providerModel).toBe('gpt-6-luna-2026-11-01');
  });

  it('lists OpenAI-compatible models, with OpenRouter prices per 1M tokens', async () => {
    const calls = stubProvider(() =>
      json(200, {
        data: [
          { id: 'openai/gpt-6-luna', name: 'GPT-6 Luna', context_length: 400000, pricing: { prompt: '0.0000001', completion: '0.0000005' } },
          { id: 'text-embedding-3-small' },
        ],
      }),
    );
    const out: any = await handleModels({ config: { provider: 'openrouter', apiKey: 'k' } });
    expect(out.ok).toBe(true);
    expect(calls[0].url).toMatch(/\/models$/);
    const luna = out.data.models.find((m: any) => m.id === 'openai/gpt-6-luna');
    expect(luna).toMatchObject({ displayName: 'GPT-6 Luna', contextWindow: 400000, kind: 'chat' });
    expect(luna.pricing.inputPerMTokUsd).toBeCloseTo(0.1, 6);
    expect(luna.pricing.outputPerMTokUsd).toBeCloseTo(0.5, 6);
    expect(out.data.models.find((m: any) => m.id === 'text-embedding-3-small').kind).toBe('embedding');
  });

  it('lists Anthropic and Gemini models from their own routes', async () => {
    let calls = stubProvider(() => json(200, { data: [{ id: 'claude-x', display_name: 'Claude X', type: 'model' }] }));
    const a: any = await handleModels({ config: { provider: 'anthropic', apiKey: 'k' } });
    expect(calls[0].url).toMatch(/\/v1\/models/);
    expect(a.data.models).toEqual([{ id: 'claude-x', displayName: 'Claude X', kind: 'chat' }]);

    vi.unstubAllGlobals();
    calls = stubProvider(() =>
      json(200, {
        models: [
          { name: 'models/gemini-9-flash', displayName: 'Gemini 9 Flash', inputTokenLimit: 1000000, outputTokenLimit: 8192, supportedGenerationMethods: ['generateContent'] },
          { name: 'models/embedding-9', supportedGenerationMethods: ['embedContent'] },
        ],
      }),
    );
    const g: any = await handleModels({ config: { provider: 'gemini', apiKey: 'k' } });
    expect(g.data.models[1]).toMatchObject({ id: 'gemini-9-flash', contextWindow: 1000000, maxOutput: 8192, kind: 'chat' });
    expect(g.data.models[0]).toMatchObject({ id: 'embedding-9', kind: 'embedding' });
  });

  it('accepts a bare JSON array (Together) and refuses an unknown body instead of an empty list', async () => {
    stubProvider(() => json(200, [{ id: 'meta-llama/Llama-4' }, { id: 'togethercomputer/m2-bert-80M-embed' }]));
    const ok: any = await handleModels({ config: { provider: 'together', apiKey: 'k' } });
    expect(ok.ok).toBe(true);
    expect(ok.data.models.map((m: any) => m.id)).toEqual(['meta-llama/Llama-4', 'togethercomputer/m2-bert-80M-embed']);

    vi.unstubAllGlobals();
    stubProvider(() => json(200, { object: 'something-else' }));
    const bad: any = await handleModels({ config: { provider: 'openai', apiKey: 'k' } });
    expect(bad).toMatchObject({ ok: false, code: 'provider_error' });
    expect(bad.message).toMatch(/unexpected model list/);
  });

  it('a rejected key on listing is a typed provider_error', async () => {
    stubProvider(() => json(401, { error: { message: 'bad key', code: 'invalid_api_key' } }));
    const out: any = await handleModels({ config: { provider: 'openai', apiKey: 'k' } });
    expect(out).toMatchObject({ ok: false, code: 'provider_error', providerStatus: 401, errorClass: 'auth' });
  });

  it('shared provider ids are exactly the runtime handlers', () => {
    expect([...AI_PROVIDER_IDS].sort()).toEqual(supportedProviderIds().sort());
  });
});

describe('Core runtime client — reading the runtime across versions', () => {
  const cfg: any = { aiRuntimeBaseUrl: 'https://ai-runtime.example.com', aiRuntimeInternalSecret: 's' };
  const call = () => runtimeComplete(cfg, openai, { workspaceId: 'w', prompt: 'x' });

  it('new runtime (424 + typed fields) → AiRuntimeError with the fields', async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      json(424, { error: 'provider_error', message: 'OpenAI error: gone', providerStatus: 404, providerCode: 'model_not_found', errorClass: 'model_unavailable' }),
    ));
    const err: any = await call().catch((e) => e);
    expect(err).toBeInstanceOf(AiRuntimeError);
    expect(err).toMatchObject({
      code: 'provider_error',
      message: 'OpenAI error: gone',
      httpStatus: 424,
      providerStatus: 404,
      providerCode: 'model_not_found',
      errorClass: 'model_unavailable',
    });
  });

  it('old runtime (502 + JSON, no typed fields) → still the provider message', async () => {
    vi.stubGlobal('fetch', vi.fn(async () => json(502, { error: 'provider_error', message: 'OpenAI error: gone' })));
    const err: any = await call().catch((e) => e);
    expect(err).toMatchObject({ code: 'provider_error', message: 'OpenAI error: gone', httpStatus: 502 });
    expect(err.errorClass).toBeUndefined();
  });

  it("a proxy's HTML 5xx (Cloudflare's page) is runtime_unreachable with the status", async () => {
    vi.stubGlobal('fetch', vi.fn(async () =>
      new Response('<html><title>502 Bad Gateway</title></html>', { status: 502, headers: { 'content-type': 'text/html' } }),
    ));
    const err: any = await call().catch((e) => e);
    expect(err).toMatchObject({ code: 'runtime_unreachable', httpStatus: 502 });
    expect(err.message).toContain('502');
  });

  it('a per-call timeout aborts Core-side and is tagged as a timeout', async () => {
    vi.stubGlobal('fetch', vi.fn((_url: any, init: any) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => reject(Object.assign(new Error('aborted'), { name: 'AbortError' })));
      }),
    ));
    const err: any = await runtimeComplete(cfg, openai, { workspaceId: 'w', prompt: 'x' }, { timeoutMs: 20 }).catch((e) => e);
    expect(err).toMatchObject({ code: 'runtime_unreachable', errorClass: 'timeout' });
  });

  it('sends only the wire fields of one entry (never the route)', async () => {
    let sent: any = null;
    vi.stubGlobal('fetch', vi.fn(async (_url: any, init: any) => {
      sent = JSON.parse(init.body);
      return json(200, { ok: true, response: { text: 'ok', model: 'gpt-6-luna', provider: 'openai', promptTokens: 1, completionTokens: 1, totalTokens: 2, latencyMs: 1 } });
    }));
    const routed: any = { ...openai };
    Object.defineProperty(routed, 'route', { value: { entries: [openai, { ...openai, apiKey: 'other-key' }] }, enumerable: true });
    await runtimeComplete(cfg, routed, { workspaceId: 'w', prompt: 'x' });
    expect(sent.config).toEqual(toWireConfig(openai));
    expect(JSON.stringify(sent)).not.toContain('other-key');
  });

  it('an old runtime without the models route → "AI runtime not updated yet"', async () => {
    let url = '';
    vi.stubGlobal('fetch', vi.fn(async (u: any) => {
      url = String(u);
      return json(404, { error: 'invalid_request', message: 'Not found' });
    }));
    const err: any = await runtimeListModels(cfg, { provider: 'openai', apiKey: 'k' }).catch((e) => e);
    expect(url).toContain(AI_RUNTIME_ROUTES.models);
    expect(err).toMatchObject({ code: 'invalid_request', runtimeOutdated: true });
    expect(err.message).toMatch(/not updated yet/i);
  });
});
