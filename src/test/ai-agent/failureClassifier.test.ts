/**
 * AI failover — the shared failure classifier (shared/ai/failover.ts).
 *
 * Core prefers the runtime's typed fields (errorClass, providerStatus,
 * providerCode); an older runtime sends only a message, so the legacy
 * message heuristics must still place the 2026-12-16 incident messages.
 */
import { describe, it, expect } from 'vitest';
import {
  classifyFailure,
  classifyProviderFailure,
  classifyMessage,
  verdictFor,
  AI_FAILURE_CLASSES,
} from '../../../shared/ai/failover';
import { readProviderErrorCode, readProviderErrorMessage } from '../../../shared/ai/parse';

describe('classifyProviderFailure — provider HTTP failures (runtime side)', () => {
  it.each([
    [{ status: 404, code: 'model_not_found', message: 'The model `gpt-5-nano` does not exist' }, 'model_unavailable'],
    [{ status: 410, message: 'gone' }, 'model_unavailable'],
    [{ status: 404, code: 'not_found_error', message: 'model: claude-x' }, 'model_unavailable'],
    [{ status: 400, message: 'The model `gpt-4-turbo` has been deprecated' }, 'model_unavailable'],
    [{ status: 403, message: 'Project `proj_1` does not have access to model `gpt-6-sol`' }, 'model_unavailable'],
    [
      {
        status: 400,
        code: 'unsupported_parameter',
        message: "Unsupported parameter: 'max_tokens' is not supported with this model. Use 'max_completion_tokens' instead.",
      },
      'model_incompatible',
    ],
    [{ status: 400, code: 'unsupported_value', message: 'temperature' }, 'model_incompatible'],
    [{ status: 401, code: 'invalid_api_key', message: 'Incorrect API key provided' }, 'auth'],
    [{ status: 403, code: 'PERMISSION_DENIED', message: 'Permission denied' }, 'auth'],
    [{ status: 402, message: 'Payment required' }, 'provider_quota'],
    [{ status: 429, code: 'insufficient_quota', message: 'You exceeded your current quota' }, 'provider_quota'],
    [{ status: 429, message: 'Rate limit reached for requests' }, 'rate_limited'],
    [{ status: 429, code: 'RESOURCE_EXHAUSTED', message: 'Resource has been exhausted' }, 'rate_limited'],
    [{ status: 529, code: 'overloaded_error', message: 'Overloaded' }, 'overloaded'],
    [{ status: 503, code: 'UNAVAILABLE', message: 'The model is overloaded' }, 'overloaded'],
    [{ status: 500, message: 'Internal error' }, 'overloaded'],
    [{ status: 408, message: 'timeout' }, 'timeout'],
    [{ status: 400, code: 'context_length_exceeded', message: 'maximum context length' }, 'bad_request'],
    [{ status: 422, message: 'invalid json' }, 'bad_request'],
    [{ status: 400, code: 'content_filter', message: 'blocked' }, 'content_filter'],
    // OpenRouter answers a message its moderation flags with a 403: that one
    // message, not the key.
    [
      {
        status: 403,
        code: '403',
        message: 'OpenAI error: Your chosen model requires moderation and your input was flagged for "harassment". No credits were charged.',
      },
      'content_filter',
    ],
    [{ status: 403, code: '403', message: 'OpenAI error: Key limit exceeded' }, 'auth'],
    // Anthropic answers an empty prepaid balance with a plain 400.
    [
      {
        status: 400,
        code: 'invalid_request_error',
        message: 'Anthropic error: Your credit balance is too low to access the Anthropic API. Please go to Plans & Billing to upgrade or purchase credits.',
      },
      'provider_quota',
    ],
    // Gemini answers a bad key with 400 INVALID_ARGUMENT.
    [{ status: 400, code: 'INVALID_ARGUMENT', message: 'Gemini error: API key not valid. Please pass a valid API key.' }, 'auth'],
    [{ status: 400, code: 'API_KEY_INVALID', message: 'Gemini error: invalid' }, 'auth'],
  ])('%j → %s', (input, expected) => {
    expect(classifyProviderFailure(input)).toBe(expected);
  });
});

describe("Gemini's error bodies, read as the runtime reads them", () => {
  const ERROR_INFO = { '@type': 'type.googleapis.com/google.rpc.ErrorInfo', reason: 'API_KEY_INVALID', domain: 'googleapis.com', metadata: { service: 'generativelanguage.googleapis.com' } };
  const quota = (...quotaIds: string[]) => ({
    '@type': 'type.googleapis.com/google.rpc.QuotaFailure',
    violations: quotaIds.map((quotaId) => ({ quotaMetric: 'generativelanguage.googleapis.com/generate_content_free_tier_requests', quotaId, quotaValue: '10' })),
  });
  const RETRY = { '@type': 'type.googleapis.com/google.rpc.RetryInfo', retryDelay: '28s' };
  const LIMIT = 'You exceeded your current quota, please check your plan and billing details. For more information on this error, head over to: https://ai.google.dev/gemini-api/docs/rate-limits.';
  const classOf = (status: number, error: Record<string, unknown>) => {
    const body = { error: { code: status, ...error } };
    return classifyProviderFailure({ status, code: readProviderErrorCode(body), message: `Gemini error: ${readProviderErrorMessage(body)}` });
  };

  it.each([
    'API key not valid. Please pass a valid API key.',
    'API key expired. Please renew the API key.',
    'API Key not found. Please pass a valid API key.',
  ])('a rejected key is auth, with its reason or without it: %s', (message) => {
    expect(classOf(400, { message, status: 'INVALID_ARGUMENT', details: [ERROR_INFO] })).toBe('auth');
    expect(classOf(400, { message, status: 'INVALID_ARGUMENT' })).toBe('auth');
    expect(classifyFailure({ code: 'provider_error', message: `Gemini error: ${message}` }).cls).toBe('auth');
  });

  it('the reason alone is enough, in any words', () => {
    expect(classOf(400, { message: 'Bad key.', status: 'INVALID_ARGUMENT', details: [{ '@type': 'x' }, ERROR_INFO] })).toBe('auth');
  });

  it('any other invalid argument stays a bad request', () => {
    expect(classOf(400, { message: 'Invalid value at contents[0]', status: 'INVALID_ARGUMENT', details: [{ fieldViolations: [] }] })).toBe('bad_request');
    expect(classOf(400, { message: 'Invalid value', status: 'INVALID_ARGUMENT', details: 'none' })).toBe('bad_request');
  });

  it('a limit per minute is a rate limit, though it speaks of the quota', () => {
    expect(classOf(429, { message: LIMIT, status: 'RESOURCE_EXHAUSTED', details: [quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier'), RETRY] })).toBe('rate_limited');
    expect(classOf(429, { message: LIMIT, status: 'RESOURCE_EXHAUSTED' })).toBe('rate_limited');
  });

  it('a used-up day, prepaid credit or spending cap is an empty quota', () => {
    expect(classOf(429, {
      message: LIMIT, status: 'RESOURCE_EXHAUSTED',
      details: [quota('GenerateRequestsPerMinutePerProjectPerModel-FreeTier', 'GenerateRequestsPerDayPerProjectPerModel-FreeTier'), RETRY],
    })).toBe('provider_quota');
    for (const message of [
      "Quota exceeded for quota metric 'Generate Content API requests' and limit 'requests per day'",
      'Your prepayment credits are depleted. Please go to AI Studio to manage your project and billing.',
      'Your project has exceeded its monthly spending cap.',
    ]) {
      expect(classOf(429, { message, status: 'RESOURCE_EXHAUSTED' }), message).toBe('provider_quota');
    }
  });
});

describe('classifyFailure — Core verdicts', () => {
  it('prefers the runtime errorClass when present', () => {
    expect(classifyFailure({ code: 'provider_error', errorClass: 'auth', message: 'model not found' })).toEqual({
      cls: 'auth',
      failover: true,
      scope: 'provider',
    });
  });

  it('falls back to providerStatus / providerCode', () => {
    expect(classifyFailure({ code: 'provider_error', providerStatus: 404, message: 'x' }).cls).toBe('model_unavailable');
    expect(classifyFailure({ code: 'provider_error', providerCode: 'insufficient_quota', message: 'x' }).cls).toBe(
      'provider_quota',
    );
  });

  it('places the old runtime messages (no status, no class) by heuristics', () => {
    const cases: Array<[string, string]> = [
      ['OpenAI error: The model `gpt-5-nano` does not exist or you do not have access to it.', 'model_unavailable'],
      ["OpenAI error: Unsupported parameter: 'max_tokens' is not supported with this model.", 'model_incompatible'],
      ['OpenAI error: Incorrect API key provided: sk-...', 'auth'],
      ['OpenAI error: You exceeded your current quota, please check your plan and billing details.', 'provider_quota'],
      ['AI request exceeded the 28000ms total budget', 'timeout'],
      ['AI network error after 2 attempt(s): ECONNRESET', 'network'],
      ['Anthropic error: Overloaded', 'overloaded'],
      ['OpenAI error: Rate limit reached for gpt-6-luna', 'rate_limited'],
      ['OpenAI error: something nobody has seen before', 'unknown'],
    ];
    for (const [message, cls] of cases) {
      expect(classifyFailure({ code: 'provider_error', message }).cls, message).toBe(cls);
    }
  });

  it('an unplaceable provider_error still fails over (any answer beats none)', () => {
    expect(classifyFailure({ code: 'provider_error', message: '???' })).toEqual({
      cls: 'unknown',
      failover: true,
      scope: 'model',
    });
  });

  it('never fails over on infrastructure codes — another model cannot help', () => {
    for (const code of [
      'runtime_not_configured',
      'runtime_unreachable',
      'runtime_unauthorized',
      'contract_mismatch',
      'invalid_request',
      'internal_error',
    ]) {
      expect(classifyFailure({ code, message: 'x' }), code).toEqual({ cls: 'infrastructure', failover: false, scope: 'none' });
    }
  });

  it('a Core-side per-attempt timeout is a model timeout, not a runtime outage', () => {
    expect(classifyFailure({ code: 'runtime_unreachable', errorClass: 'timeout', message: 'timed out' }).cls).toBe('timeout');
  });

  it('billing errors never fail over', () => {
    expect(classifyFailure({ billing: true, code: 'provider_error' })).toEqual({ cls: 'billing', failover: false, scope: 'none' });
  });

  it('unsupported_provider skips the whole provider', () => {
    expect(classifyFailure({ code: 'unsupported_provider', message: 'x' })).toEqual({
      cls: 'unsupported_provider',
      failover: true,
      scope: 'provider',
    });
  });

  it('bad requests and content filters do not fail over', () => {
    expect(verdictFor('bad_request').failover).toBe(false);
    expect(verdictFor('content_filter').failover).toBe(false);
    expect(classifyMessage('This request was blocked due to safety')).toBe('content_filter');
  });

  it('unpriced entries fail over without marking the provider', () => {
    expect(verdictFor('unpriced')).toEqual({ cls: 'unpriced', failover: true, scope: 'none' });
  });

  it('every class has a verdict', () => {
    for (const cls of AI_FAILURE_CLASSES) expect(typeof verdictFor(cls).failover).toBe('boolean');
  });
});
