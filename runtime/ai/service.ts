/**
 * AI RUNTIME SERVICE LAYER.
 *
 * Pure request handlers shared by the HTTP service (`ai-runtime/server.ts`)
 * and by tests. Stateless by design: every request carries the resolved
 * provider config, so the runtime holds NO database access, NO service-role
 * key and NO long-lived credentials.
 */
import {
  executeProviderCompletion,
  limitsFor,
  testAIConnection,
  isSupportedProvider,
  listProviderModels,
  ProviderHttpError,
  ProviderTransportError,
} from './providers/executor.js';
import { withDefaultBaseUrl, isOpenAICompatible } from './providers/catalog.js';
import { embedTexts, type EmbedProviderConfig } from './providers/embeddings.js';
import { createSafeTestFetch, createSafeProviderFetch, providerHostPolicy } from './providers/safeTransport.js';
import { redactSecrets } from '../../shared/security/redactSecrets.js';
import { isOperatorAllowedPrivateHost } from '../../shared/ai/endpointPolicy.js';
import { classifyProviderFailure, type AiFailureClass } from '../../shared/ai/failover.js';
import type {
  AIConfig,
  AIRequest,
  AIResponse,
  AIConnectionTestResult,
  AIModelInfo,
  HttpFetch,
} from '../../shared/ai/types.js';
import { AI_RUNTIME_PROVIDER_ERROR_STATUS, type AiRuntimeErrorCode } from '../../shared/ai/internalRoutes.js';

/** Typed detail of a provider failure (optional, additive fields of the error payload). */
export interface ProviderFailureDetail {
  providerStatus?: number;
  providerCode?: string;
  errorClass?: AiFailureClass;
}

export interface RuntimeFailure extends ProviderFailureDetail {
  ok: false;
  code: AiRuntimeErrorCode;
  message: string;
}
export interface RuntimeSuccess<T> { ok: true; data: T }
export type RuntimeResult<T> = RuntimeSuccess<T> | RuntimeFailure;

function fail(code: AiRuntimeErrorCode, message: string, detail: ProviderFailureDetail = {}): RuntimeFailure {
  return {
    ok: false,
    code,
    message: redactSecrets(message) || code,
    ...(detail.providerStatus ? { providerStatus: detail.providerStatus } : {}),
    ...(detail.providerCode ? { providerCode: redactSecrets(detail.providerCode).slice(0, 120) } : {}),
    ...(detail.errorClass ? { errorClass: detail.errorClass } : {}),
  };
}

/**
 * What Core needs to decide on a failover: the provider's HTTP status, its
 * own error code and the failure class. Network and budget failures are
 * classed without a status.
 */
export function providerFailureDetail(err: unknown): ProviderFailureDetail {
  if (err instanceof ProviderHttpError) {
    return {
      providerStatus: err.status,
      ...(err.providerCode ? { providerCode: err.providerCode } : {}),
      errorClass: classifyProviderFailure({ status: err.status, code: err.providerCode, message: err.message }),
    };
  }
  if (err instanceof ProviderTransportError) {
    return { errorClass: err.kind === 'network' ? 'network' : 'timeout' };
  }
  return {};
}

/** Untrusted JSON body posted to the runtime; every field is validated before use. */
type RuntimeRequestBody = { config?: unknown; request?: unknown; texts?: unknown; timeoutMs?: unknown } | null | undefined;

function errorMessage(err: unknown): string | undefined {
  return (err as { message?: string } | null | undefined)?.message;
}

function validConfig(raw: unknown): raw is AIConfig {
  const c = raw as { provider?: unknown; model?: unknown } | null | undefined;
  return Boolean(c && typeof c.provider === 'string' && typeof c.model === 'string');
}

/**
 * Picks the transport for a completion / embedding request.
 *
 *  - No base URL: the endpoint comes from the runtime's own catalog / the
 *    executor's built-in default — a constant, not tenant input. Unchanged.
 *  - `endpointScope: 'platform'`: the platform default provider, configured by
 *    the operator (platform admin). Unchanged, so a self-hosted deployment can
 *    keep pointing its default provider at a private LLM (e.g. Ollama).
 *  - Anything else is a workspace-supplied base URL (missing scope is treated
 *    as workspace — fail closed): SSRF-safe transport with the provider host
 *    policy, public-address check, connect-time DNS pinning and same-origin-
 *    only, per-hop re-validated redirects. Hosts the operator explicitly lists
 *    in AI_PROVIDER_PRIVATE_HOSTS may be private and use plain http.
 *
 * Must be called with the config BEFORE withDefaultBaseUrl() fills defaults.
 */
export function providerFetchFor(config: {
  provider: string;
  baseUrl?: string;
  endpointScope?: string;
}): HttpFetch | undefined {
  if (!config.baseUrl) return undefined;
  if (config.endpointScope === 'platform') return undefined;
  const policy = providerHostPolicy(config.provider);
  return createSafeProviderFetch({
    isHostAllowed: (hostname) => isOperatorAllowedPrivateHost(hostname) || !policy || policy(hostname),
    isPrivateHostAllowed: (hostname) => isOperatorAllowedPrivateHost(hostname),
  });
}

export async function handleComplete(body: unknown): Promise<RuntimeResult<{ response: AIResponse }>> {
  const config = (body as RuntimeRequestBody)?.config;
  const request = (body as RuntimeRequestBody)?.request as AIRequest | undefined;
  if (!validConfig(config)) return fail('invalid_request', 'config.provider and config.model are required');
  if (!request || typeof request.prompt !== 'string' || !request.prompt) {
    return fail('invalid_request', 'request.prompt is required');
  }
  if (!isSupportedProvider(config.provider)) {
    return fail('unsupported_provider', `Unsupported AI provider: ${config.provider}`);
  }
  try {
    const fetchImpl = providerFetchFor(config);
    const response = await executeProviderCompletion(
      withDefaultBaseUrl(config), request, fetchImpl, limitsFor((body as RuntimeRequestBody)?.timeoutMs),
    );
    // Echo the logical execution id so Core can correlate one request with one
    // usage/accounting row even across transport replays.
    return { ok: true, data: { response: { ...response, requestId: request.requestId } } };
  } catch (err: unknown) {
    return fail('provider_error', errorMessage(err) || 'provider call failed', providerFailureDetail(err));
  }
}

/**
 * Lists the provider's models with the key in `config` (Super Admin's model
 * sync and "add model by id" checks). Same transport rules as a completion.
 * `config.model` is not needed here.
 */
export async function handleModels(body: unknown): Promise<RuntimeResult<{ models: AIModelInfo[] }>> {
  const config = (body as RuntimeRequestBody)?.config as AIConfig | undefined;
  if (!config || typeof config.provider !== 'string' || !config.provider) {
    return fail('invalid_request', 'config.provider is required');
  }
  if (!isSupportedProvider(config.provider)) {
    return fail('unsupported_provider', `Unsupported AI provider: ${config.provider}`);
  }
  try {
    const normalized = { ...config, model: typeof config.model === 'string' ? config.model : '' };
    const models = await listProviderModels(withDefaultBaseUrl(normalized), providerFetchFor(normalized));
    return { ok: true, data: { models } };
  } catch (err: unknown) {
    return fail('provider_error', errorMessage(err) || 'model listing failed', providerFailureDetail(err));
  }
}

export async function handleTest(body: unknown): Promise<RuntimeResult<{ result: AIConnectionTestResult }>> {
  const config = (body as RuntimeRequestBody)?.config;
  if (!validConfig(config)) return fail('invalid_request', 'config.provider and config.model are required');
  if (!isSupportedProvider(config.provider)) {
    return fail('unsupported_provider', `Unsupported AI provider: ${config.provider}`);
  }
  // Validation, DNS pinning and redirect handling all inside one boundary —
  // the operator-supplied baseUrl can never be used to reach a private host.
  // Operator allow-listed private hosts (AI_PROVIDER_PRIVATE_HOSTS) can be
  // tested too, matching what completions will accept.
  const policy = providerHostPolicy(config.provider);
  const safeFetch = createSafeTestFetch({
    isHostAllowed: policy
      ? (hostname) => isOperatorAllowedPrivateHost(hostname) || policy(hostname)
      : undefined,
    isPrivateHostAllowed: (hostname) => isOperatorAllowedPrivateHost(hostname),
  });
  const result = await testAIConnection({ ...config }, { fetchImpl: safeFetch });
  return { ok: true, data: { result } };
}

export async function handleEmbed(body: unknown): Promise<RuntimeResult<{ vectors: number[][] }>> {
  const config = (body as RuntimeRequestBody)?.config as EmbedProviderConfig | undefined;
  const texts = (body as RuntimeRequestBody)?.texts;
  if (!config || typeof config.provider !== 'string' || typeof config.model !== 'string') {
    return fail('invalid_request', 'config.provider and config.model are required');
  }
  if (!Array.isArray(texts) || texts.some((t) => typeof t !== 'string')) {
    return fail('invalid_request', 'texts must be an array of strings');
  }
  if (!isOpenAICompatible(config.provider)) {
    return fail('unsupported_provider', `Provider "${config.provider}" has no OpenAI-compatible embeddings API`);
  }
  try {
    const vectors = await embedTexts(config, texts, providerFetchFor(config));
    return { ok: true, data: { vectors } };
  } catch (err: unknown) {
    return fail('provider_error', errorMessage(err) || 'embedding call failed', providerFailureDetail(err));
  }
}

/**
 * HTTP status for each failure code. A provider failure is 424, not 502:
 * Cloudflare (in front of the runtime) swaps an origin 5xx body for its own
 * HTML page, so the provider's message never reached Core (2026-12-16).
 */
export function statusForCode(code: AiRuntimeErrorCode): number {
  switch (code) {
    case 'invalid_request':
    case 'unsupported_provider':
      return 400;
    case 'runtime_unauthorized':
      return 401;
    case 'contract_mismatch':
      return 409;
    case 'provider_error':
      return AI_RUNTIME_PROVIDER_ERROR_STATUS;
    default:
      return 500;
  }
}
