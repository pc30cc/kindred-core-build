/**
 * AI FAILURE CLASSIFIER — pure, shared by the AI Runtime and Core.
 *
 * The runtime uses `classifyProviderFailure` to tag a provider's HTTP failure
 * (`errorClass` on the error payload). Core uses `classifyFailure` to decide,
 * per attempt, whether the next model of the route may answer instead
 * (docs/operations/AI_MODELS.md, "Failure classes").
 *
 * Core prefers what the runtime says (`errorClass`, then `providerStatus` /
 * `providerCode`). A runtime still on the old code (during a deploy) sends
 * only a message string, so a message heuristic is the last resort.
 *
 * No I/O, no imports: safe for every process.
 */

export const AI_FAILURE_CLASSES = [
  'model_unavailable',
  'model_incompatible',
  'auth',
  'provider_quota',
  'rate_limited',
  'overloaded',
  'timeout',
  'network',
  'unsupported_provider',
  'bad_request',
  'content_filter',
  'infrastructure',
  'billing',
  'unpriced',
  'unknown',
] as const;

export type AiFailureClass = (typeof AI_FAILURE_CLASSES)[number];

export function isAiFailureClass(value: unknown): value is AiFailureClass {
  return typeof value === 'string' && (AI_FAILURE_CLASSES as readonly string[]).includes(value);
}

/**
 * What a failure means for the route:
 *  - failover: may the next entry be tried?
 *  - scope: 'provider' skips every remaining entry of the same provider,
 *    'model' only this entry, 'none' leaves no mark at all.
 */
export interface AiFailureVerdict {
  cls: AiFailureClass;
  failover: boolean;
  scope: 'model' | 'provider' | 'none';
}

const VERDICTS: Record<AiFailureClass, Omit<AiFailureVerdict, 'cls'>> = {
  model_unavailable: { failover: true, scope: 'model' },
  model_incompatible: { failover: true, scope: 'model' },
  auth: { failover: true, scope: 'provider' },
  provider_quota: { failover: true, scope: 'provider' },
  rate_limited: { failover: true, scope: 'model' },
  overloaded: { failover: true, scope: 'model' },
  timeout: { failover: true, scope: 'model' },
  network: { failover: true, scope: 'model' },
  // A vendor newer than the deployed runtime: no entry of that vendor can run.
  unsupported_provider: { failover: true, scope: 'provider' },
  bad_request: { failover: false, scope: 'none' },
  content_filter: { failover: false, scope: 'none' },
  // Another model cannot help when the runtime itself is down or refused us.
  infrastructure: { failover: false, scope: 'none' },
  // Billing denials (allowance exhausted, no price) always propagate.
  billing: { failover: false, scope: 'none' },
  // Skipped before any provider call (no open rate card under ENFORCED).
  unpriced: { failover: true, scope: 'none' },
  // An old runtime's provider_error the heuristics could not place: for a
  // visitor any answer beats none, so the next model is tried.
  unknown: { failover: true, scope: 'model' },
};

export function verdictFor(cls: AiFailureClass): AiFailureVerdict {
  return { cls, ...VERDICTS[cls] };
}

const MODEL_GONE_CODES = new Set([
  'model_not_found',
  'model_not_available',
  'model_decommissioned',
  'model_deprecated',
  'not_found_error',
  'not_found',
]);
const INCOMPATIBLE_CODES = new Set(['unsupported_parameter', 'unsupported_value']);
const AUTH_CODES = new Set([
  'invalid_api_key',
  'api_key_invalid',
  'authentication_error',
  'permission_error',
  'permission_denied',
  'unauthenticated',
  'invalid_authentication',
  'account_deactivated',
]);
const QUOTA_CODES = new Set(['insufficient_quota', 'billing_hard_limit_reached', 'billing_not_active', 'payment_required']);
const OVERLOAD_CODES = new Set(['overloaded_error', 'unavailable', 'internal', 'api_error', 'server_error', 'service_unavailable']);
const FILTER_CODES = new Set(['content_filter', 'content_policy_violation', 'safety']);

const MODEL_GONE_RE =
  /\bmodel\b[^.]*?\b(not found|does not exist|doesn't exist|decommissioned|deprecated|has been retired|is retired|no longer (available|supported)|not supported|do(es)? not have access|no access)\b/i;
const MODEL_GONE_RE_2 =
  /\b(the model|model)\s+[`'"]?[\w.:/-]+[`'"]?\s+(is not available|does not exist|not found|has been deprecated|was decommissioned)|\bdoes not have access to (the )?model\b/i;
const INCOMPATIBLE_RE = /\bunsupported (parameter|value)\b/i;
const AUTH_RE = /\b(incorrect api key|invalid api key|invalid x-api-key|invalid_api_key|api key not valid|api key expired|api key not found|authentication|unauthorized)\b/i;
const QUOTA_RE =
  /\b(insufficient_quota|insufficient credits?|exceeded your current quota|credit balance is too low|billing hard limit|payment required)\b/i;
// Gemini's RESOURCE_EXHAUSTED is every limit, and its message speaks of the
// "current quota" for one per minute too: only these are used up.
const GEMINI_SPENT_RE = /\bper[ _]?day\b|\bcredits are depleted\b|\bspending cap\b/i;
// The id of a Gemini limit per day (shared/ai/parse.ts): "GenerateRequestsPerDayPerProject…".
const DAILY_QUOTA_ID_RE = /per_?day/;
const RATE_RE = /\b(rate limit|rate_limit|too many requests)\b/i;
const OVERLOAD_RE = /\b(overloaded|bad gateway|service unavailable|internal server error|gateway timeout|temporarily unavailable)\b/i;
const TIMEOUT_RE = /\b(exceeded the \d+ms total budget|timed out|timeout)\b/i;
const NETWORK_RE = /\b(ai network error|fetch failed|econnreset|econnrefused|enotfound|eai_again|socket hang up)\b/i;
const CONTEXT_RE = /\b(context length|context_length_exceeded|maximum context|too many tokens)\b/i;
// "Your input was flagged": OpenRouter's 403 for one message its moderation refuses.
const FILTER_RE = /\b(content filter|content_filter|content policy|safety (block|system)|blocked due to safety|input was flagged)\b/i;

function lower(value: unknown): string {
  return typeof value === 'string' ? value.trim().toLowerCase() : '';
}

/**
 * Classifies one provider HTTP failure. Used by the AI Runtime, which sees
 * the provider's status and error code; Core falls back to it when a runtime
 * sent the status but no class.
 */
export function classifyProviderFailure(input: {
  status?: number | null;
  code?: string | null;
  message?: string | null;
}): AiFailureClass {
  const status = Number(input.status) || 0;
  const code = lower(input.code);
  const message = String(input.message || '');

  if (FILTER_CODES.has(code) || FILTER_RE.test(message)) return 'content_filter';
  if (INCOMPATIBLE_CODES.has(code) || (status === 400 && INCOMPATIBLE_RE.test(message))) return 'model_incompatible';
  if (code === 'resource_exhausted') return GEMINI_SPENT_RE.test(message) ? 'provider_quota' : 'rate_limited';
  if (DAILY_QUOTA_ID_RE.test(code) || QUOTA_CODES.has(code) || status === 402 || (status === 429 && QUOTA_RE.test(message))) return 'provider_quota';
  if (MODEL_GONE_CODES.has(code) || status === 404 || status === 410) return 'model_unavailable';
  if ((status === 400 || status === 403) && (MODEL_GONE_RE.test(message) || MODEL_GONE_RE_2.test(message))) {
    return 'model_unavailable';
  }
  if (AUTH_CODES.has(code) || status === 401 || status === 403) return 'auth';
  if (status === 429 || code === 'rate_limit_exceeded' || code === 'rate_limit_error') {
    return 'rate_limited';
  }
  if (status === 408) return 'timeout';
  if (OVERLOAD_CODES.has(code) || status === 529 || (status >= 500 && status <= 599)) return 'overloaded';
  // Vendors that answer a key or billing problem with a plain 400:
  // Anthropic's "Your credit balance is too low…" (invalid_request_error) and
  // Gemini's INVALID_ARGUMENT "API key not valid / expired / not found".
  if ((status === 400 || status === 403) && QUOTA_RE.test(message)) return 'provider_quota';
  if ((status === 400 || status === 403) && (AUTH_RE.test(message) || /API_KEY_INVALID/.test(message))) {
    return 'auth';
  }
  if (code === 'context_length_exceeded' || CONTEXT_RE.test(message)) return 'bad_request';
  if (status >= 400 && status < 500) return 'bad_request';
  return classifyMessage(message);
}

/** Last-resort heuristics over a bare message (old runtime, no status). */
export function classifyMessage(message: string | null | undefined): AiFailureClass {
  const m = String(message || '');
  if (!m) return 'unknown';
  if (FILTER_RE.test(m)) return 'content_filter';
  if (INCOMPATIBLE_RE.test(m)) return 'model_incompatible';
  if (QUOTA_RE.test(m)) return 'provider_quota';
  if (MODEL_GONE_RE.test(m) || MODEL_GONE_RE_2.test(m)) return 'model_unavailable';
  if (AUTH_RE.test(m)) return 'auth';
  if (RATE_RE.test(m)) return 'rate_limited';
  if (TIMEOUT_RE.test(m)) return 'timeout';
  if (NETWORK_RE.test(m)) return 'network';
  if (CONTEXT_RE.test(m)) return 'bad_request';
  if (OVERLOAD_RE.test(m)) return 'overloaded';
  return 'unknown';
}

/** Runtime error codes after which another model cannot help. */
const INFRASTRUCTURE_CODES = new Set([
  'runtime_not_configured',
  'runtime_unreachable',
  'runtime_unauthorized',
  'contract_mismatch',
  'invalid_request',
  'internal_error',
  'no_provider_configured',
]);

/** Everything Core knows about one failed attempt. */
export interface AiFailureInput {
  /** Runtime error code (`AiRuntimeErrorCode`), when the error came from the runtime boundary. */
  code?: string | null;
  message?: string | null;
  errorClass?: string | null;
  providerStatus?: number | null;
  providerCode?: string | null;
  /** True for a Core billing denial (AiBillingError). */
  billing?: boolean;
}

/** Core's verdict for one failed attempt. */
export function classifyFailure(input: AiFailureInput): AiFailureVerdict {
  if (input.billing) return verdictFor('billing');
  const code = lower(input.code);
  if (!code) return verdictFor('infrastructure');
  if (code === 'unsupported_provider') return verdictFor('unsupported_provider');
  if (INFRASTRUCTURE_CODES.has(code)) {
    // A Core-side per-attempt timeout is tagged by the runtime client: it is
    // the model's slowness, not the runtime's absence.
    if (code === 'runtime_unreachable' && lower(input.errorClass) === 'timeout') return verdictFor('timeout');
    return verdictFor('infrastructure');
  }
  if (code !== 'provider_error') return verdictFor('infrastructure');
  if (isAiFailureClass(input.errorClass)) return verdictFor(input.errorClass);
  if (input.providerStatus) {
    return verdictFor(
      classifyProviderFailure({ status: input.providerStatus, code: input.providerCode, message: input.message }),
    );
  }
  if (input.providerCode) {
    const cls = classifyProviderFailure({ code: input.providerCode, message: input.message });
    if (cls !== 'unknown') return verdictFor(cls);
  }
  return verdictFor(classifyMessage(input.message));
}
