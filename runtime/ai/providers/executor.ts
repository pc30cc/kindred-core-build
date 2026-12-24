/**
 * AI PROVIDER EXECUTION — the ONLY code in this repository that opens a socket
 * to an AI provider (OpenAI, Anthropic, Gemini and OpenAI-compatible vendors).
 *
 * It is deliberately located outside `server/**` so Core cannot import it:
 * Core runs on a restricted network and must never make a provider request.
 * Only the AI Runtime deployable (`ai-runtime/server.ts`) loads this module.
 *
 * Moved verbatim (behaviour-preserving) out of server/services/ai/index.ts
 * during the Provider Network Isolation refactor.
 */

import { redactSecrets } from '../../../shared/security/redactSecrets.js';
import {
  readBoundedEnvInt,
  isRetryableStatus,
  parseRetryAfterMs,
} from '../../../shared/ai/policy.js';
import {
  parseOpenAIChatCompletion,
  parseAnthropicMessage,
  parseGeminiGenerateContent,
  readProviderErrorMessage,
  readProviderErrorCode,
  readProviderErrorParam,
  readProviderModel,
} from '../../../shared/ai/parse.js';
import type {
  AIConfig,
  AIRequest,
  AIResponse,
  AIConnectionTestResult,
  AIModelInfo,
  HttpFetch,
  JsonResponse,
} from '../../../shared/ai/types.js';
import { assertProviderConfig, PROVIDER_BASE_URLS } from './catalog.js';

/**
 * Bounded timeout/retry policy for realtime chat.
 *   per attempt : 12s  (1s … 60s)
 *   attempts    : 2    (1 … 5)
 *   total budget: 28s  (1s … 120s) — hard wall clock across ALL attempts
 */
const AI_HTTP_TIMEOUT_MS = readBoundedEnvInt('AI_HTTP_TIMEOUT_MS', 12000, 1000, 60000);
const AI_RETRY_ATTEMPTS = readBoundedEnvInt('AI_RETRY_ATTEMPTS', 2, 1, 5);
const AI_TOTAL_BUDGET_MS = readBoundedEnvInt('AI_TOTAL_BUDGET_MS', 28000, 1000, 120000);

/** How long one provider request may take, and one call with its retries. */
export interface CallLimits {
  requestMs: number;
  totalMs: number;
}

const REALTIME_LIMITS: CallLimits = { requestMs: AI_HTTP_TIMEOUT_MS, totalMs: AI_TOTAL_BUDGET_MS };
const MAX_CALL_MS = 120_000;

/**
 * The limits of a call. A caller that says how long it waits (`timeoutMs`:
 * Core's background calls, which write long texts) may have it all for one
 * request, and nothing runs on after it stopped waiting. Any other call
 * keeps the realtime policy above.
 */
export function limitsFor(timeoutMs: unknown): CallLimits {
  if (typeof timeoutMs !== 'number' || !Number.isFinite(timeoutMs) || timeoutMs < 1) return REALTIME_LIMITS;
  const ms = Math.min(Math.trunc(timeoutMs), MAX_CALL_MS);
  return { requestMs: ms, totalMs: ms };
}

export type { JsonResponse };

/** Loose view of a thrown fetch / transport error (fields read defensively). */
interface ErrorLike {
  name?: string;
  message?: string;
  code?: string;
  reason?: string;
  cause?: { message?: string; code?: string };
}

type JsonBody = Record<string, unknown>;

/**
 * A provider answered with an HTTP error. Carries the status and the
 * provider's own error code so Core can tell "model retired" from "key
 * rejected" from "overloaded" (shared/ai/failover.ts). The message keeps the
 * historical `<Vendor> error: <provider message>` form.
 */
export class ProviderHttpError extends Error {
  readonly status: number;
  readonly providerCode?: string;
  readonly providerParam?: string;
  constructor(vendor: string, res: JsonResponse) {
    super(`${vendor} error: ${readProviderErrorMessage(res.data) || res.statusText || `HTTP ${res.status}`}`);
    this.name = 'ProviderHttpError';
    this.status = res.status;
    this.providerCode = readProviderErrorCode(res.data);
    this.providerParam = readProviderErrorParam(res.data);
  }
}

/**
 * The provider could not be reached or did not answer in time: 'network'
 * (connection failures), 'timeout' (a per-request abort), 'budget' (the
 * runtime's total wall clock ran out). Messages are unchanged from before.
 */
export class ProviderTransportError extends Error {
  readonly kind: 'network' | 'timeout' | 'budget';
  constructor(kind: 'network' | 'timeout' | 'budget', message: string) {
    super(message);
    this.name = 'ProviderTransportError';
    this.kind = kind;
  }
}

/**
 * Reads the JSON body while the request deadline is still armed. An abort
 * (total-budget/per-attempt timeout) must surface as a failure — never as a
 * silently "successful" empty payload.
 */
async function readJsonUnderDeadline(res: Response, signal: AbortSignal): Promise<unknown> {
  try {
    return await res.json();
  } catch (caught: unknown) {
    const err = caught as ErrorLike | null | undefined;
    if (res.ok || signal.aborted || err?.name === 'AbortError') throw caught;
    return { error: { message: res.statusText } };
  }
}

/**
 * Single shared wall-clock deadline (`budgetMs`) covering connect,
 * TLS, upload, response headers, retry backoff, response BODY download and
 * JSON parsing.
 */
export async function requestJsonWithRetry(
  url: string,
  init: RequestInit,
  maxAttempts = 3,
  timeoutMs = AI_HTTP_TIMEOUT_MS,
  fetchImpl?: HttpFetch,
  budgetMs = AI_TOTAL_BUDGET_MS,
): Promise<JsonResponse> {
  const doFetch: HttpFetch = fetchImpl ?? ((input, requestInit) => fetch(input, requestInit));
  let lastErr: unknown;
  const deadline = Date.now() + budgetMs;
  for (let attempt = 1; attempt <= maxAttempts; attempt++) {
    const remaining = deadline - Date.now();
    if (remaining <= 0) {
      throw new ProviderTransportError('budget', `AI request exceeded the ${budgetMs}ms total budget`);
    }
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), Math.min(timeoutMs, remaining));
    try {
      const res = await doFetch(url, { ...init, signal: ctrl.signal });
      if (res.ok || !isRetryableStatus(res.status) || attempt === maxAttempts) {
        const data: unknown = await readJsonUnderDeadline(res, ctrl.signal);
        return { ok: res.ok, status: res.status, statusText: res.statusText, data };
      }
      const retryAfter = res.status === 429 ? parseRetryAfterMs(res.headers.get('retry-after')) : null;
      const backoff = retryAfter ?? 750 * Math.pow(2, attempt - 1);
      if (deadline - Date.now() - backoff <= 0) {
        const data: unknown = await readJsonUnderDeadline(res, ctrl.signal);
        return { ok: res.ok, status: res.status, statusText: res.statusText, data };
      }
      try { await res.body?.cancel(); } catch { /* ignore */ }
      console.warn('[ai-runtime] retryable provider status, retrying', { attempt, status: res.status, backoff });
      await new Promise((r) => setTimeout(r, backoff));
      continue;
    } catch (caught: unknown) {
      lastErr = caught;
      const err = caught as ErrorLike | null | undefined;
      const detail = String(
        err?.message || err?.cause?.message || err?.code || err?.cause?.code || '',
      );
      // SSRF-safe transport (workspace base URLs): connection-level failures
      // retry like fetch's; policy rejections (blocked_ip, …) never do.
      const transient =
        err?.name === 'AbortError' ||
        err?.name === 'TypeError' ||
        (err?.name === 'SafeTransportError' && (err?.reason === 'network_error' || err?.reason === 'timeout')) ||
        /fetch failed|ECONNRESET|ETIMEDOUT|EAI_AGAIN|ENOTFOUND|UND_ERR|socket hang up/i.test(detail);
      const delay = 750 * Math.pow(2, attempt - 1); // 750ms, 1.5s
      const budgetLeft = deadline - Date.now() - delay;
      if (!transient || attempt === maxAttempts || budgetLeft <= 0) {
        throw new ProviderTransportError(
          err?.name === 'AbortError' ? 'timeout' : 'network',
          `AI network error after ${attempt} attempt(s): ${redactSecrets(detail) || err?.name || 'unknown'}`,
        );
      }
      console.warn(`[ai-runtime] transient fetch failure, retrying in ${delay}ms`, {
        attempt,
        error: redactSecrets(err?.message),
        code: err?.code || err?.cause?.code,
      });
      await new Promise((r) => setTimeout(r, delay));
    } finally {
      clearTimeout(timer);
    }
  }
  throw lastErr;
}

/** Normalized prior conversation turns (oldest first). */
function priorMessages(req: AIRequest): { role: 'user' | 'assistant'; content: string }[] {
  return (req.messages || [])
    .filter((m) => m && typeof m.content === 'string' && m.content.trim().length > 0)
    .map((m) => ({ role: m.role === 'assistant' ? 'assistant' as const : 'user' as const, content: m.content }));
}

// ─── OpenAI (and OpenAI-compatible) ──────────────────────────────

/**
 * GPT-5 / o-series reasoning models reject the classic chat parameters:
 * they take `max_completion_tokens` instead of `max_tokens` and refuse any
 * non-default `temperature`. Sending the legacy body returns a 400, so the
 * request shape is derived from the selected model.
 */
export function usesCompletionTokenParam(model: string): boolean {
  // gpt-5 and every later generation (gpt-6-luna, gpt-6.1-terra, a future
  // gpt-7 …) and the o-series, with or without a vendor prefix
  // ("openai/gpt-6-luna" on OpenRouter). A model this misses is still served:
  // callOpenAI re-shapes once when the provider names the parameter.
  return /(^|\/)(gpt-([5-9]|[1-9]\d)|o\d)/i.test(String(model || '').trim());
}

/** The request fields a model may refuse with 400 `unsupported_parameter`. */
const RESHAPE_PARAMS = ['max_tokens', 'temperature', 'reasoning_effort'] as const;
type ReshapeParam = (typeof RESHAPE_PARAMS)[number];

/**
 * Which request field an OpenAI 400 refuses, when it is one we can fix in
 * place (`unsupported_parameter` / `unsupported_value` naming max_tokens,
 * temperature or reasoning_effort). Null for anything else.
 */
export function refusedOpenAIParam(err: ProviderHttpError): ReshapeParam | null {
  if (err.status !== 400) return null;
  const code = String(err.providerCode || '').toLowerCase();
  const message = err.message || '';
  const unsupported =
    code === 'unsupported_parameter' || code === 'unsupported_value' || /unsupported (parameter|value)/i.test(message);
  if (!unsupported) return null;
  const param = String(err.providerParam || '').toLowerCase();
  for (const p of RESHAPE_PARAMS) {
    if (param === p) return p;
  }
  for (const p of RESHAPE_PARAMS) {
    if (new RegExp(`['"\`]?${p}['"\`]?`, 'i').test(message)) return p;
  }
  return null;
}

/**
 * Reasoning models spend `max_completion_tokens` on hidden reasoning tokens
 * FIRST and only then emit visible output. With a tight cap (e.g. 600) the
 * whole budget can be consumed by reasoning, the response comes back with
 * `finish_reason: 'length'` and an EMPTY message — which downstream code
 * misread as "the AI refused to answer" and escalated to a human.
 *
 * So the caller's budget is treated as *visible output* budget and reasoning
 * headroom is added on top, with a sane floor.
 */
export const REASONING_TOKEN_HEADROOM = 2048;
export const REASONING_MIN_COMPLETION_TOKENS = 2500;

export function reasoningCompletionTokens(maxTokens: number): number {
  return Math.max(REASONING_MIN_COMPLETION_TOKENS, (maxTokens || 0) + REASONING_TOKEN_HEADROOM);
}

/**
 * Gemini models that think before they answer (2.5, every later generation
 * and the "-latest" aliases): `maxOutputTokens` holds the thinking too, so
 * they get the same headroom.
 */
export function usesThinkingBudget(model: string): boolean {
  return /(^|\/)gemini-(2\.5|[3-9]|[1-9]\d|(flash|pro)\b.*-latest)/i.test(String(model || '').trim());
}

/**
 * Chat body for an OpenAI-compatible model. 'classic' sends max_tokens and
 * temperature; 'completion' sends max_completion_tokens (with reasoning
 * headroom) and no temperature, as gpt-5+/o-series require.
 */
export function shapeOpenAIBody(
  model: string,
  req: AIRequest,
  config: AIConfig,
  shape: 'classic' | 'completion',
  options: { reasoningEffort?: boolean } = {},
): JsonBody {
  const maxTokens = req.maxTokens || config.maxTokens || 4096;
  const body: JsonBody = {
    model,
    messages: [
      ...(req.systemPrompt ? [{ role: 'system', content: req.systemPrompt }] : []),
      ...priorMessages(req),
      { role: 'user', content: req.prompt },
    ],
  };
  if (shape === 'completion') {
    body.max_completion_tokens = reasoningCompletionTokens(maxTokens);
    // Keep latency and reasoning-token spend low for support answers; the
    // caller can still override via req.reasoningEffort.
    if (options.reasoningEffort !== false) {
      body.reasoning_effort = (req as AIRequest & { reasoningEffort?: string }).reasoningEffort || 'low';
    }
  } else {
    body.max_tokens = maxTokens;
    body.temperature = req.temperature ?? config.temperature ?? 0.7;
  }
  if (req.jsonMode) {
    body.response_format = { type: 'json_object' };
  }
  if (req.tools?.length) {
    body.tools = req.tools;
    body.tool_choice = req.toolChoice || 'auto';
  }
  return body;
}

async function callOpenAI(config: AIConfig, req: AIRequest, fetchImpl?: HttpFetch, limits: CallLimits = REALTIME_LIMITS): Promise<AIResponse> {
  const start = Date.now();
  const baseUrl = config.baseUrl || PROVIDER_BASE_URLS.openai;
  const model = req.model || config.model || 'gpt-4o-mini';

  const headers: Record<string, string> = {
    'Authorization': `Bearer ${config.apiKey}`,
    'Content-Type': 'application/json',
  };
  if (config.orgId) headers['OpenAI-Organization'] = config.orgId;

  const send = (body: JsonBody) =>
    requestJsonWithRetry(`${baseUrl}/chat/completions`, {
      method: 'POST',
      headers,
      body: JSON.stringify(body),
    }, AI_RETRY_ATTEMPTS, limits.requestMs, fetchImpl, limits.totalMs);

  let shape: 'classic' | 'completion' = usesCompletionTokenParam(model) ? 'completion' : 'classic';
  let res = await send(shapeOpenAIBody(model, req, config, shape));

  if (!res.ok) {
    // A model newer than our shaping rule (e.g. gpt-6-luna before the rule
    // knew it) refuses max_tokens / temperature, or a completion-shaped model
    // refuses reasoning_effort. The provider names the field: re-shape ONCE,
    // inside this same runtime call, instead of failing the turn.
    const refused = refusedOpenAIParam(new ProviderHttpError('OpenAI', res));
    if (refused) {
      const reshaped =
        refused === 'reasoning_effort'
          ? shapeOpenAIBody(model, req, config, 'completion', { reasoningEffort: false })
          : shape === 'classic'
            ? shapeOpenAIBody(model, req, config, 'completion', { reasoningEffort: false })
            : null;
      if (reshaped) {
        console.warn('[ai-runtime] provider refused a request field, re-shaping once', { model, refused });
        shape = 'completion';
        res = await send(reshaped);
      }
    }
  }

  if (!res.ok) {
    throw new ProviderHttpError('OpenAI', res);
  }

  const latencyMs = Date.now() - start;
  const parsed = parseOpenAIChatCompletion(res.data);
  const providerModel = readProviderModel(res.data);

  return {
    text: parsed.text,
    model,
    // The configured vendor (groq, openrouter, …), not always 'openai': the
    // rate card and the health memory are keyed by it.
    provider: config.provider || 'openai',
    ...(providerModel ? { providerModel } : {}),
    ...(parsed.toolCalls ? { toolCalls: parsed.toolCalls } : {}),
    ...(parsed.finishReason ? { finishReason: parsed.finishReason } : {}),
    ...parsed.usage,
    latencyMs,
  };
}

// ─── Anthropic ───────────────────────────────────────────────────

async function callAnthropic(config: AIConfig, req: AIRequest, fetchImpl?: HttpFetch, limits: CallLimits = REALTIME_LIMITS): Promise<AIResponse> {
  const start = Date.now();
  const model = req.model || config.model || 'claude-sonnet-4-20250514';

  const body: JsonBody = {
    model,
    max_tokens: req.maxTokens || config.maxTokens || 4096,
    messages: [...priorMessages(req), { role: 'user', content: req.prompt }],
  };
  if (req.systemPrompt) body.system = req.systemPrompt;
  if (req.tools?.length) {
    // Accepts either the native Anthropic tool shape or the OpenAI function
    // shape; the runtime only forwards declarations — it never executes a tool.
    body.tools = req.tools.map((tool: unknown) => {
      const t = tool as { function?: { name?: unknown; description?: unknown; parameters?: unknown } } | null | undefined;
      return t?.function
        ? { name: t.function.name, description: t.function.description, input_schema: t.function.parameters }
        : tool;
    });
  }

  const res = await requestJsonWithRetry(`${config.baseUrl || 'https://api.anthropic.com'}/v1/messages`, {
    method: 'POST',
    headers: {
      'x-api-key': config.apiKey,
      'anthropic-version': '2023-06-01',
      'Content-Type': 'application/json',
    },
    body: JSON.stringify(body),
  }, AI_RETRY_ATTEMPTS, limits.requestMs, fetchImpl, limits.totalMs);

  if (!res.ok) {
    throw new ProviderHttpError('Anthropic', res);
  }

  const latencyMs = Date.now() - start;
  const parsed = parseAnthropicMessage(res.data);
  const providerModel = readProviderModel(res.data);

  return {
    text: parsed.text,
    model,
    provider: config.provider || 'anthropic',
    ...(providerModel ? { providerModel } : {}),
    ...(parsed.toolCalls ? { toolCalls: parsed.toolCalls } : {}),
    ...(parsed.finishReason ? { finishReason: parsed.finishReason } : {}),
    ...parsed.usage,
    latencyMs,
  };
}

// ─── Google Gemini ───────────────────────────────────────────────

async function callGemini(config: AIConfig, req: AIRequest, fetchImpl?: HttpFetch, limits: CallLimits = REALTIME_LIMITS): Promise<AIResponse> {
  const start = Date.now();
  const model = req.model || config.model || 'gemini-2.5-flash';
  const maxTokens = req.maxTokens || config.maxTokens || 4096;

  const body: JsonBody = {
    contents: [
      ...priorMessages(req).map((m) => ({
        role: m.role === 'assistant' ? 'model' : 'user',
        parts: [{ text: m.content }],
      })),
      { role: 'user', parts: [{ text: req.prompt }] },
    ],
    generationConfig: {
      maxOutputTokens: usesThinkingBudget(model) ? reasoningCompletionTokens(maxTokens) : maxTokens,
      temperature: req.temperature ?? config.temperature ?? 0.7,
      ...(req.jsonMode ? { responseMimeType: 'application/json' } : {}),
    },
  };
  if (req.systemPrompt) {
    body.systemInstruction = { parts: [{ text: req.systemPrompt }] };
  }

  const base = config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
  const res = await requestJsonWithRetry(
    `${base}/models/${model}:generateContent?key=${config.apiKey}`,
    {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    },
    AI_RETRY_ATTEMPTS,
    limits.requestMs,
    fetchImpl,
    limits.totalMs,
  );

  if (!res.ok) {
    throw new ProviderHttpError('Gemini', res);
  }

  const latencyMs = Date.now() - start;
  const parsed = parseGeminiGenerateContent(res.data);
  const providerModel = readProviderModel(res.data);

  return {
    text: parsed.text,
    model,
    provider: config.provider || 'gemini',
    ...(providerModel ? { providerModel } : {}),
    ...(parsed.toolCalls ? { toolCalls: parsed.toolCalls } : {}),
    ...(parsed.finishReason ? { finishReason: parsed.finishReason } : {}),
    ...parsed.usage,
    latencyMs,
  };
}

// ─── Provider router ─────────────────────────────────────────────

const providerHandlers: Record<
  string,
  (config: AIConfig, req: AIRequest, fetchImpl?: HttpFetch, limits?: CallLimits) => Promise<AIResponse>
> = {
  openai: callOpenAI,
  azure_openai: callOpenAI, // Same API, different baseUrl
  anthropic: callAnthropic,
  gemini: callGemini,
  // OpenAI-compatible providers
  groq: callOpenAI,
  together: callOpenAI,
  mistral: callOpenAI,
  deepseek: callOpenAI,
  perplexity: callOpenAI,
  ollama: callOpenAI,
  openrouter: callOpenAI,
  cohere: callOpenAI,
};

export function isSupportedProvider(provider: string): boolean {
  return Boolean(providerHandlers[provider]);
}

/**
 * Executes one completion against the given provider config. Usage logging and
 * credit accounting stay in Core — this function does networking only.
 */
export async function executeProviderCompletion(
  aiConfig: AIConfig,
  request: AIRequest,
  fetchImpl?: HttpFetch,
  limits?: CallLimits,
): Promise<AIResponse> {
  const handler = providerHandlers[aiConfig.provider];
  if (!handler) {
    throw new Error(`Unsupported AI provider: ${aiConfig.provider}`);
  }
  assertProviderConfig(aiConfig);
  return handler(aiConfig, request, fetchImpl, limits);
}

/** Test a provider connection with a minimal completion. */
export async function testAIConnection(
  config: AIConfig,
  options: { fetchImpl?: HttpFetch } = {},
): Promise<AIConnectionTestResult> {
  const handler = providerHandlers[config.provider];
  if (!handler) {
    return { success: false, latencyMs: 0, model: config.model, error: `Unknown provider: ${config.provider}` };
  }

  if (!config.baseUrl && PROVIDER_BASE_URLS[config.provider]) {
    config.baseUrl = PROVIDER_BASE_URLS[config.provider];
  }

  try {
    assertProviderConfig(config);
    const result = await handler(
      config,
      {
        workspaceId: 'test',
        prompt: 'Say "ok" and nothing else.',
        maxTokens: 5,
        temperature: 0,
      },
      options.fetchImpl,
    );
    return { success: true, latencyMs: result.latencyMs, model: result.model };
  } catch (caught: unknown) {
    const err = caught as ErrorLike | null | undefined;
    return { success: false, latencyMs: 0, model: config.model, error: redactSecrets(err?.message) || 'unknown_error' };
  }
}

// ─── Model listing ───────────────────────────────────────────────

function asObj(value: unknown): Record<string, unknown> | undefined {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function asPositiveInt(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : undefined;
}

/** OpenRouter publishes USD per token as strings; the catalog speaks USD per 1M tokens. */
function perMillion(value: unknown): number | undefined {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN;
  if (!Number.isFinite(n) || n < 0) return undefined;
  return Math.round(n * 1_000_000 * 1e6) / 1e6;
}

export function guessModelKind(id: string, methods?: unknown): AIModelInfo['kind'] {
  const lowerId = id.toLowerCase();
  if (Array.isArray(methods)) {
    if (methods.includes('generateContent')) return 'chat';
    if (methods.includes('embedContent')) return 'embedding';
    return 'other';
  }
  if (/embed/.test(lowerId)) return 'embedding';
  if (/(whisper|tts|dall-e|image|audio|moderation|transcribe|realtime|search|sora)/.test(lowerId)) return 'other';
  return 'chat';
}

/**
 * The model rows of a list answer: `{<key>: [...]}` or a bare array (Together
 * answers one). Any other body is an error, never an empty list read as
 * "this key has no models".
 */
function modelRows(vendor: string, body: unknown, key: 'data' | 'models'): unknown[] {
  if (Array.isArray(body)) return body;
  const rows = asObj(body)?.[key];
  if (Array.isArray(rows)) return rows;
  throw new Error(`${vendor} error: unexpected model list (neither an array nor {${key}: [...]})`);
}

function sortModels(models: AIModelInfo[]): AIModelInfo[] {
  const seen = new Set<string>();
  return models
    .filter((m) => m.id && !seen.has(m.id) && seen.add(m.id))
    .sort((a, b) => a.id.localeCompare(b.id));
}

/**
 * Lists the models a provider offers to the given key. Networking only; the
 * catalog, prices and routing stay in Core. OpenAI-compatible vendors answer
 * `GET /models`, Anthropic `GET /v1/models`, Gemini `GET /models`.
 */
export async function listProviderModels(config: AIConfig, fetchImpl?: HttpFetch): Promise<AIModelInfo[]> {
  const handler = providerHandlers[config.provider];
  if (!handler) throw new Error(`Unsupported AI provider: ${config.provider}`);
  assertProviderConfig(config);

  if (handler === callAnthropic) {
    const res = await requestJsonWithRetry(`${config.baseUrl || 'https://api.anthropic.com'}/v1/models?limit=1000`, {
      method: 'GET',
      headers: { 'x-api-key': config.apiKey, 'anthropic-version': '2023-06-01' },
    }, AI_RETRY_ATTEMPTS, AI_HTTP_TIMEOUT_MS, fetchImpl);
    if (!res.ok) throw new ProviderHttpError('Anthropic', res);
    const rows = modelRows('Anthropic', res.data, 'data');
    return sortModels(
      rows.map((row) => {
        const r = asObj(row) || {};
        const id = typeof r.id === 'string' ? r.id : '';
        return {
          id,
          ...(typeof r.display_name === 'string' ? { displayName: r.display_name } : {}),
          kind: guessModelKind(id),
        };
      }),
    );
  }

  if (handler === callGemini) {
    const base = config.baseUrl || 'https://generativelanguage.googleapis.com/v1beta';
    const res = await requestJsonWithRetry(`${base}/models?pageSize=1000&key=${config.apiKey}`, {
      method: 'GET',
    }, AI_RETRY_ATTEMPTS, AI_HTTP_TIMEOUT_MS, fetchImpl);
    if (!res.ok) throw new ProviderHttpError('Gemini', res);
    const rows = modelRows('Gemini', res.data, 'models');
    return sortModels(
      rows.map((row) => {
        const r = asObj(row) || {};
        const id = typeof r.name === 'string' ? r.name.replace(/^models\//, '') : '';
        const contextWindow = asPositiveInt(r.inputTokenLimit);
        const maxOutput = asPositiveInt(r.outputTokenLimit);
        return {
          id,
          ...(typeof r.displayName === 'string' ? { displayName: r.displayName } : {}),
          ...(contextWindow ? { contextWindow } : {}),
          ...(maxOutput ? { maxOutput } : {}),
          kind: guessModelKind(id, r.supportedGenerationMethods),
        };
      }),
    );
  }

  // OpenAI and every OpenAI-compatible vendor.
  const headers: Record<string, string> = { Authorization: `Bearer ${config.apiKey}` };
  if (config.orgId) headers['OpenAI-Organization'] = config.orgId;
  const res = await requestJsonWithRetry(`${config.baseUrl || PROVIDER_BASE_URLS.openai}/models`, {
    method: 'GET',
    headers,
  }, AI_RETRY_ATTEMPTS, AI_HTTP_TIMEOUT_MS, fetchImpl);
  if (!res.ok) throw new ProviderHttpError('OpenAI', res);
  const rows = modelRows('OpenAI', res.data, 'data');
  return sortModels(
    rows.map((row) => {
      const r = asObj(row) || {};
      const id = typeof r.id === 'string' ? r.id : '';
      const pricing = asObj(r.pricing);
      const inputPerMTokUsd = perMillion(pricing?.prompt);
      const outputPerMTokUsd = perMillion(pricing?.completion);
      const contextWindow = asPositiveInt(r.context_length) ?? asPositiveInt(r.context_window);
      const maxOutput = asPositiveInt(asObj(r.top_provider)?.max_completion_tokens);
      return {
        id,
        ...(typeof r.name === 'string' && r.name !== id ? { displayName: r.name } : {}),
        ...(contextWindow ? { contextWindow } : {}),
        ...(maxOutput ? { maxOutput } : {}),
        kind: guessModelKind(id),
        ...(inputPerMTokUsd !== undefined || outputPerMTokUsd !== undefined
          ? { pricing: { ...(inputPerMTokUsd !== undefined ? { inputPerMTokUsd } : {}), ...(outputPerMTokUsd !== undefined ? { outputPerMTokUsd } : {}) } }
          : {}),
      };
    }),
  );
}

/** Runtime handler keys, for the shared/ai/providerIds.ts parity test. */
export function supportedProviderIds(): string[] {
  return Object.keys(providerHandlers);
}
