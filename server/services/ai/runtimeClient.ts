/**
 * CORE → AI RUNTIME CLIENT.
 *
 * The ONLY outbound AI path in Core. Core (restricted network) never opens a
 * socket to an AI provider; it hands the resolved provider config plus the
 * request to the AI Runtime (`ai-runtime/server.ts`), which lives on an
 * unrestricted network, and receives a normalized result back.
 *
 * Failure handling is explicit: every failure carries a stable code from
 * shared/ai/internalRoutes.ts so routes/UI can distinguish "AI runtime is not
 * deployed/reachable" from "the provider rejected the request".
 */
import type { ServerConfig } from '../../config.js';
import {
  AI_RUNTIME_ROUTES,
  AI_RUNTIME_CONTRACT_VERSION,
  AI_RUNTIME_SECRET_HEADER,
  AI_RUNTIME_CONTRACT_HEADER,
  type AiRuntimeErrorCode,
} from '../../../shared/ai/internalRoutes.js';
import type {
  AIConfig,
  AIRequest,
  AIResponse,
  AIConnectionTestResult,
  AIModelInfo,
} from '../../../shared/ai/types.js';
import { redactSecrets } from '../../lib/redactSecrets.js';
import { readBoundedEnvInt } from '../../../shared/ai/policy.js';
import { wholeJson } from '../../../shared/wholeJson.js';

/** Wall clock for the Core→Runtime hop. Must exceed the runtime's own budget. */
const RUNTIME_TIMEOUT_MS = readBoundedEnvInt('AI_RUNTIME_TIMEOUT_MS', 45000, 1000, 180000);

/** Optional typed detail of a runtime failure (all absent from an older runtime). */
export interface AiRuntimeErrorDetail {
  /** HTTP status Core received from the runtime hop. */
  httpStatus?: number;
  /** The provider's HTTP status (provider_error only). */
  providerStatus?: number;
  /** The provider's own error code (provider_error only). */
  providerCode?: string;
  /** Failure class (shared/ai/failover.ts); 'timeout' also marks a Core-side abort. */
  errorClass?: string;
  /** The runtime predates the route that was called (404). */
  runtimeOutdated?: boolean;
}

export class AiRuntimeError extends Error {
  readonly code: AiRuntimeErrorCode;
  readonly httpStatus?: number;
  readonly providerStatus?: number;
  readonly providerCode?: string;
  readonly errorClass?: string;
  readonly runtimeOutdated?: boolean;
  constructor(code: AiRuntimeErrorCode, message: string, detail: AiRuntimeErrorDetail = {}) {
    super(message);
    this.name = 'AiRuntimeError';
    this.code = code;
    if (detail.httpStatus) this.httpStatus = detail.httpStatus;
    if (detail.providerStatus) this.providerStatus = detail.providerStatus;
    if (detail.providerCode) this.providerCode = detail.providerCode;
    if (detail.errorClass) this.errorClass = detail.errorClass;
    if (detail.runtimeOutdated) this.runtimeOutdated = true;
  }
}

/**
 * The fields of an AIConfig that travel to the runtime. Core may hang its own
 * data on a config (the resolved route with every entry's key); only the one
 * entry being executed ever leaves the process.
 */
export function toWireConfig(aiConfig: AIConfig): AIConfig {
  const wire: AIConfig = { provider: aiConfig.provider, apiKey: aiConfig.apiKey, model: aiConfig.model };
  if (aiConfig.maxTokens !== undefined) wire.maxTokens = aiConfig.maxTokens;
  if (aiConfig.temperature !== undefined) wire.temperature = aiConfig.temperature;
  if (aiConfig.baseUrl !== undefined) wire.baseUrl = aiConfig.baseUrl;
  if (aiConfig.orgId !== undefined) wire.orgId = aiConfig.orgId;
  if (aiConfig.endpointScope !== undefined) wire.endpointScope = aiConfig.endpointScope;
  return wire;
}

export interface RuntimeCallOptions {
  /**
   * Per-call wall clock (the failover loop's per-attempt timeout), capped at
   * AI_RUNTIME_TIMEOUT_MS. Core-side only, unless `longRequest` is set.
   */
  timeoutMs?: number;
  /**
   * One provider request may take that whole wall clock (background calls,
   * which write long texts): it is sent along. Unset, the runtime keeps its
   * realtime limits (12 s a request, 28 s in all), which leave an
   * interactive call time for the next model.
   */
  longRequest?: boolean;
}

function wallClock(options: RuntimeCallOptions): number {
  return options.timeoutMs && options.timeoutMs > 0 ? Math.min(Math.trunc(options.timeoutMs), RUNTIME_TIMEOUT_MS) : RUNTIME_TIMEOUT_MS;
}

type RuntimePayload = {
  ok?: unknown;
  error?: AiRuntimeErrorCode;
  message?: string;
  providerStatus?: unknown;
  providerCode?: unknown;
  errorClass?: unknown;
} | null;

function runtimeTarget(config: ServerConfig): { baseUrl: string; secret: string } {
  const baseUrl = config.aiRuntimeBaseUrl;
  const secret = config.aiRuntimeInternalSecret;
  if (!baseUrl || !secret) {
    throw new AiRuntimeError(
      'runtime_not_configured',
      'AI runtime is not configured. Set AI_RUNTIME_URL and AI_RUNTIME_INTERNAL_SECRET on the Core server.',
    );
  }
  return { baseUrl, secret };
}

/** True when Core has an AI runtime configured at all. */
export function isAiRuntimeConfigured(config: ServerConfig): boolean {
  return Boolean(config.aiRuntimeBaseUrl && config.aiRuntimeInternalSecret);
}

async function callRuntime<T>(
  config: ServerConfig,
  route: string,
  body: unknown,
  options: RuntimeCallOptions = {},
): Promise<T> {
  const { baseUrl, secret } = runtimeTarget(config);
  const timeoutMs = wallClock(options);
  const ctrl = new AbortController();
  // The deadline covers the whole call, the body included: a runtime that
  // sends its headers and then stalls must not hold the request forever
  // (audit ai-7; the timer used to be cleared once the headers arrived).
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  let res: Response;
  let payload: RuntimePayload = null;
  try {
    try {
      res = await fetch(`${baseUrl}${route}`, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          // The same value twice: proxies in front of the runtime often consume
          // or rewrite `Authorization`, which makes a correct secret look wrong.
          Authorization: `Bearer ${secret}`,
          [AI_RUNTIME_SECRET_HEADER]: secret,
          [AI_RUNTIME_CONTRACT_HEADER]: AI_RUNTIME_CONTRACT_VERSION,
        },
        // A prompt quotes customers' text and cuts it to length: half a
        // character in it would have the provider refuse the request.
        body: wholeJson(body),
        signal: ctrl.signal,
      });
    } catch (err: unknown) {
      if (ctrl.signal.aborted) {
        throw new AiRuntimeError('runtime_unreachable', `AI runtime timed out after ${timeoutMs}ms`, {
          errorClass: 'timeout',
        });
      }
      throw new AiRuntimeError(
        'runtime_unreachable',
        `AI runtime unreachable: ${redactSecrets((err as { message?: string } | null | undefined)?.message || String(err))}`,
      );
    }

    try {
      payload = (await res.json()) as RuntimePayload;
    } catch {
      if (ctrl.signal.aborted) {
        throw new AiRuntimeError('runtime_unreachable', 'AI runtime unreachable: response timed out', {
          errorClass: 'timeout',
          httpStatus: res.status,
        });
      }
      payload = null;
    }
  } finally {
    clearTimeout(timer);
  }

  if (!res.ok || payload?.ok !== true) {
    // A 5xx with no JSON body never came from the runtime's own error handler
    // (which always answers JSON): it is a proxy's page — Cloudflare's 502/
    // 520-526, Traefik's 503 while the app deploys. Report it as the runtime
    // being unreachable, with the status, not as an internal error.
    if (!payload && res.status >= 500) {
      throw new AiRuntimeError(
        'runtime_unreachable',
        `AI runtime unreachable: HTTP ${res.status} with no JSON body (a proxy or gateway answered)`,
        { httpStatus: res.status },
      );
    }
    const code: AiRuntimeErrorCode = payload?.error || (res.status === 401 ? 'runtime_unauthorized' : 'internal_error');
    const message = payload?.message || `AI runtime responded ${res.status}`;
    throw new AiRuntimeError(code, redactSecrets(message), {
      httpStatus: res.status,
      providerStatus: typeof payload?.providerStatus === 'number' ? payload.providerStatus : undefined,
      providerCode: typeof payload?.providerCode === 'string' ? redactSecrets(payload.providerCode) : undefined,
      errorClass: typeof payload?.errorClass === 'string' ? payload.errorClass : undefined,
      runtimeOutdated: res.status === 404 && (!payload?.error || payload.error === 'invalid_request'),
    });
  }
  return payload as T;
}

/**
 * The longest answer Core reads, many times what it asks for (4,096 tokens by
 * default): a workspace's own endpoint decides what it sends back.
 */
const MAX_ANSWER_CHARS = 100_000;

/** Execute a completion on the remote runtime. */
export async function runtimeComplete(
  config: ServerConfig,
  aiConfig: AIConfig,
  request: AIRequest,
  options: RuntimeCallOptions = {},
): Promise<AIResponse> {
  const payload = await callRuntime<{ response: AIResponse }>(
    config,
    AI_RUNTIME_ROUTES.complete,
    // An older runtime ignores timeoutMs.
    { config: toWireConfig(aiConfig), request, ...(options.longRequest ? { timeoutMs: wallClock(options) } : {}) },
    options,
  );
  const { response } = payload;
  return typeof response?.text === 'string' && response.text.length > MAX_ANSWER_CHARS
    ? { ...response, text: response.text.slice(0, MAX_ANSWER_CHARS) }
    : response;
}

/** Operator-triggered provider connection test on the remote runtime. */
export async function runtimeTestConnection(
  config: ServerConfig,
  aiConfig: AIConfig,
): Promise<AIConnectionTestResult> {
  const payload = await callRuntime<{ result: AIConnectionTestResult }>(config, AI_RUNTIME_ROUTES.test, {
    config: toWireConfig(aiConfig),
  });
  return payload.result;
}

/**
 * Lists a provider's models through the runtime. An AI Runtime older than
 * the route answers 404: reported as `invalid_request` with
 * `runtimeOutdated` set and the message "AI runtime not updated yet".
 */
export async function runtimeListModels(
  config: ServerConfig,
  providerConfig: Omit<AIConfig, 'model'> & { model?: string },
): Promise<AIModelInfo[]> {
  try {
    const payload = await callRuntime<{ models: AIModelInfo[] }>(config, AI_RUNTIME_ROUTES.models, {
      config: toWireConfig({ ...providerConfig, model: providerConfig.model || '' }),
    });
    return Array.isArray(payload.models) ? payload.models : [];
  } catch (err: unknown) {
    if (err instanceof AiRuntimeError && err.runtimeOutdated) {
      throw new AiRuntimeError('invalid_request', 'AI runtime not updated yet: it cannot list models', {
        httpStatus: err.httpStatus,
        runtimeOutdated: true,
      });
    }
    throw err;
  }
}

/** Embedding generation on the remote runtime. */
export async function runtimeEmbed(
  config: ServerConfig,
  embedConfig: {
    provider: string;
    apiKey: string;
    model: string;
    baseUrl?: string;
    orgId?: string;
    endpointScope?: 'workspace' | 'platform';
  },
  texts: string[],
): Promise<number[][]> {
  const payload = await callRuntime<{ vectors: number[][] }>(config, AI_RUNTIME_ROUTES.embed, {
    config: embedConfig,
    texts,
  });
  return payload.vectors;
}
