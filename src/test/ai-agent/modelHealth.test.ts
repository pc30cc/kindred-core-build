/**
 * AI model health memory (server/services/ai/health.ts): the cooldown table
 * of docs/operations/AI_MODELS.md, half-open probing, and "health never
 * leaves zero attempts".
 */
import { describe, it, expect, beforeEach } from 'vitest';
import {
  recordAiFailure,
  recordAiSuccess,
  aiHealthOf,
  orderByHealth,
  claimAiProbe,
  resetAiHealth,
  HEALTH_RULES,
} from '../../../server/services/ai/health';

const T = 1_000_000_000;
const MIN = 60_000;

beforeEach(() => resetAiHealth());

describe('cooldowns by failure class', () => {
  it('a retired / incompatible model is dead for 6 h', () => {
    recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'gone', T);
    expect(aiHealthOf('openai', 'gpt-5-nano', T + 5 * 60 * MIN)).toMatchObject({ usable: false, state: 'dead' });
    expect(aiHealthOf('openai', 'gpt-5-nano', T + 6 * 60 * MIN + 1).usable).toBe(true);
    recordAiFailure('openai', 'm2', 'model_incompatible', null, T);
    expect(aiHealthOf('openai', 'm2', T + 1).state).toBe('dead');
  });

  it('auth cools the whole provider for 10 min, quota for 15 min', () => {
    recordAiFailure('openai', 'a', 'auth', null, T);
    expect(aiHealthOf('openai', 'other-model', T + 9 * MIN).usable).toBe(false);
    expect(aiHealthOf('openai', 'other-model', T + 10 * MIN + 1).usable).toBe(true);
    expect(aiHealthOf('anthropic', 'x', T).usable).toBe(true);

    recordAiFailure('gemini', 'g', 'provider_quota', null, T);
    expect(aiHealthOf('gemini', 'g2', T + 14 * MIN).usable).toBe(false);
    expect(aiHealthOf('gemini', 'g2', T + 15 * MIN + 1).usable).toBe(true);
  });

  it('rate limited cools the model for 60 s', () => {
    recordAiFailure('openai', 'a', 'rate_limited', null, T);
    expect(aiHealthOf('openai', 'a', T + 59_000).usable).toBe(false);
    expect(aiHealthOf('openai', 'a', T + 61_000).usable).toBe(true);
  });

  it('overloaded opens the circuit after 3 failures in 2 min; timeouts after 2', () => {
    recordAiFailure('openai', 'a', 'overloaded', null, T);
    recordAiFailure('openai', 'a', 'overloaded', null, T + 1000);
    expect(aiHealthOf('openai', 'a', T + 2000).usable).toBe(true);
    recordAiFailure('openai', 'a', 'overloaded', null, T + 3000);
    expect(aiHealthOf('openai', 'a', T + 4000).usable).toBe(false);

    recordAiFailure('openai', 'b', 'timeout', null, T);
    recordAiFailure('openai', 'b', 'network', null, T + 1000);
    expect(aiHealthOf('openai', 'b', T + 2000).usable).toBe(false);

    // Spread outside the window: never opens.
    recordAiFailure('openai', 'c', 'timeout', null, T);
    recordAiFailure('openai', 'c', 'timeout', null, T + HEALTH_RULES.circuitWindowMs + 1);
    expect(aiHealthOf('openai', 'c', T + HEALTH_RULES.circuitWindowMs + 2).usable).toBe(true);
  });

  it('bad requests, filters, billing and unpriced leave no mark', () => {
    for (const cls of ['bad_request', 'content_filter', 'billing', 'unpriced', 'infrastructure'] as const) {
      recordAiFailure('openai', 'a', cls, null, T);
    }
    expect(aiHealthOf('openai', 'a', T + 1).usable).toBe(true);
  });
});

describe('half-open and recovery', () => {
  it('after a cooldown one probe goes; a failed probe re-cools at once; a success clears', () => {
    recordAiFailure('openai', 'a', 'rate_limited', null, T);
    const after = T + MIN + 1;
    expect(aiHealthOf('openai', 'a', after)).toMatchObject({ usable: true, state: 'half_open' });
    claimAiProbe('openai', 'a', after);
    expect(aiHealthOf('openai', 'a', after + 10).usable).toBe(false);
    recordAiFailure('openai', 'a', 'overloaded', null, after + 20);
    expect(aiHealthOf('openai', 'a', after + 30).usable).toBe(false);
    recordAiSuccess('openai', 'a', after + 40);
    expect(aiHealthOf('openai', 'a', after + 50)).toMatchObject({ usable: true, state: 'ok' });
  });
});

describe('orderByHealth', () => {
  it('keeps route order and skips marked entries', () => {
    recordAiFailure('openai', 'a', 'model_unavailable', null, T);
    const { usable, skipped } = orderByHealth(
      [
        { provider: 'openai', model: 'a' },
        { provider: 'openai', model: 'b' },
        { provider: 'anthropic', model: 'c' },
      ],
      T + 1,
    );
    expect(usable.map((e) => e.model)).toEqual(['b', 'c']);
    expect(skipped.map((s) => s.entry.model)).toEqual(['a']);
  });

  it('never leaves zero attempts: the soonest-ending mark is kept', () => {
    recordAiFailure('openai', 'a', 'model_unavailable', null, T);
    recordAiFailure('openai', 'b', 'rate_limited', null, T);
    const { usable } = orderByHealth([{ provider: 'openai', model: 'a' }, { provider: 'openai', model: 'b' }], T + 1);
    expect(usable.map((e) => e.model)).toEqual(['b']);
  });
});
