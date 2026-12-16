// @vitest-environment node
/**
 * The failover loop's health marks, persisted (server/services/ai/
 * healthPersistence.ts → catalog.ts persistHealthTransition, migration 307):
 *
 *   - a new mark is written to ai_model_health and published as 'ai'; the
 *     same mark again is not;
 *   - a mark RENEWED after it ran out (dead → expiry → dead) is written, so
 *     its cooldown_until moves (review item 1a);
 *   - a recovery right after a mark is written at once (item 2: health.ts
 *     announces a recovery only once);
 *   - a failed write is not remembered: the next transition retries it (1b);
 *   - a Super Admin Clear arriving on the bus drops the mark from memory AND
 *     what was written, so a new death after it is written (1c);
 *   - a mark earned with a credential the shared health does not describe
 *     (persist: false) is neither written nor alerted (item 7);
 *   - healthIsShared: BYOK never, the platform chain always, the legacy row
 *     only where the platform's keys can be decrypted (items 7, 18).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  rows: [] as Row[],
  published: [] as string[][],
  handlers: new Map<string, (k: string | null) => void>(),
  failNext: 0,
  writes: 0,
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => ({
      upsert: async (row: Row) => {
        state.writes += 1;
        if (state.failNext > 0) {
          state.failNext -= 1;
          return { error: { message: 'connection reset' } };
        }
        const i = state.rows.findIndex((r) => r.provider === row.provider && r.model_key === row.model_key);
        if (i >= 0) state.rows[i] = { ...state.rows[i], ...row };
        else state.rows.push(row);
        return { error: null };
      },
      // The alert's slot claim (healthAlerts.ts): no row matches here, so no mail.
      update: () => {
        const b: Record<string, unknown> = {
          eq: () => b, or: () => b, select: async () => ({ data: [], error: null }),
          then: (r: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(r),
        };
        return b;
      },
    }),
  }),
}));
vi.mock('../../../server/lib/cacheBus.js', () => ({
  publishCacheInvalidation: (s: string[]) => { state.published.push(s); },
  onInvalidate: (kind: string, h: (k: string | null) => void) => { state.handlers.set(kind, h); return () => state.handlers.delete(kind); },
  invalidateLocal: () => undefined,
}));

const health = await import('../../../server/services/ai/health');
const { startAiHealthPersistence, stopAiHealthPersistence, aiHealthClearScope } = await import('../../../server/services/ai/healthPersistence');
const { resetHealthWriteThrottle } = await import('../../../server/services/ai/catalog');
const { healthIsShared } = await import('../../../server/services/ai/index');

const flush = () => new Promise((r) => setTimeout(r, 0));
const row = (model: string, provider = 'openai') => state.rows.find((r) => r.provider === provider && r.model_key === model);
const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);
const HOUR = 3600_000;

beforeEach(() => {
  state.rows = [];
  state.published = [];
  state.failNext = 0;
  state.writes = 0;
  health.resetAiHealth();
  resetHealthWriteThrottle();
  startAiHealthPersistence({ supabaseUrl: 'x', supabaseServiceRoleKey: 'k' } as never);
});
afterAll(() => stopAiHealthPersistence());

describe('health persistence', () => {
  it('writes a model that turns dead, once, redacted, and publishes "ai"', async () => {
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'The model gpt-5-nano does not exist (key sk-abcdefghijklmnopqrstuvwx)', T0);
    await flush();
    expect(state.rows).toHaveLength(1);
    expect(row('gpt-5-nano')).toMatchObject({ state: 'dead', failure_class: 'model_unavailable' });
    expect(String(row('gpt-5-nano')!.last_error)).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(Date.parse(String(row('gpt-5-nano')!.cooldown_until))).toBe(T0 + 6 * HOUR);
    expect(state.published).toEqual([['ai']]);

    // The same, still-running mark: nothing new to write.
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'again', T0 + 1000);
    await flush();
    expect(state.writes).toBe(1);
  });

  it('a mark renewed after it ran out moves cooldown_until (dead → expiry → dead)', async () => {
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'gone', T0);
    await flush();
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'still gone', T0 + 6 * HOUR + 5000);
    await flush();
    expect(state.writes).toBe(2);
    expect(Date.parse(String(row('gpt-5-nano')!.cooldown_until))).toBe(T0 + 12 * HOUR + 5000);
    expect(row('gpt-5-nano')!.state).toBe('dead');
  });

  it('a rejected key marks the whole provider; the recovery right after it is written at once', async () => {
    health.recordAiFailure('openai', 'gpt-6-luna', 'auth', '401', T0);
    await flush();
    expect(row('*')).toMatchObject({ state: 'cooling', failure_class: 'auth' });
    // No throttle reset: a recovery 2 s later must still reach the database.
    health.recordAiSuccess('openai', 'gpt-6-luna', T0 + 2000);
    await flush();
    expect(row('*')).toMatchObject({ state: 'ok', cooldown_until: null });
  });

  it('a failed write is retried by the next transition', async () => {
    state.failNext = 1;
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'gone', T0);
    await flush();
    expect(state.rows).toEqual([]);
    // The in-process mark is unchanged, so only a renewal announces again.
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'gone', T0 + 6 * HOUR + 1);
    await flush();
    expect(row('gpt-5-nano')).toMatchObject({ state: 'dead' });
  });

  it('a lone overload is not a state change', async () => {
    health.recordAiFailure('openai', 'gpt-6-luna', 'overloaded', '503', T0);
    await flush();
    expect(state.rows).toEqual([]);
  });

  it('a Clear from the bus drops the mark and what was written: a new death after it is written', async () => {
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'gone', T0);
    await flush();
    expect(health.aiHealthOf('openai', 'gpt-5-nano', T0 + 1).usable).toBe(false);
    const scope = aiHealthClearScope('openai', 'gpt-5-nano');
    expect(scope).toBe('ai_health_clear:openai|gpt-5-nano');
    state.handlers.get('ai_health_clear')!(scope.slice(scope.indexOf(':') + 1));
    expect(health.aiHealthOf('openai', 'gpt-5-nano', T0 + 2).usable).toBe(true);
    // The row was set back to ok by the Clear on another node.
    row('gpt-5-nano')!.state = 'ok';
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'gone again', T0 + 60_000);
    await flush();
    expect(state.writes).toBe(2);
    expect(row('gpt-5-nano')).toMatchObject({ state: 'dead', cooldown_until: new Date(T0 + 60_000 + 6 * HOUR).toISOString() });

    health.recordAiFailure('anthropic', '*', 'auth', '401', T0);
    state.handlers.get('ai_health_clear')!('anthropic|');
    expect(health.aiHealthOf('anthropic', 'claude-x', T0 + 1).usable).toBe(true);
  });

  it('a mark that is not shared stays in memory: never written', async () => {
    health.recordAiFailure('openai', 'gpt-6-luna', 'auth', '401 old plaintext key', T0, { persist: false });
    await flush();
    expect(state.writes).toBe(0);
    expect(health.aiHealthOf('openai', 'gpt-6-luna', T0 + 1).usable).toBe(false);
  });
});

describe('which marks are shared', () => {
  const routed = (source: string, endpointScope: 'platform' | 'workspace' = 'platform') => {
    const cfg = { provider: 'openai', apiKey: 'k', model: 'm', endpointScope };
    Object.defineProperty(cfg, 'route', { value: { source, entries: [cfg] }, enumerable: false });
    return cfg;
  };
  const withKey = { pluginSecretsMasterKey: 'a'.repeat(64) } as never;
  const withoutKey = { pluginSecretsMasterKey: undefined } as never;

  it('the platform chain always; a workspace key never; the legacy row only where the platform keys decrypt', () => {
    expect(healthIsShared(withoutKey, routed('platform_chain'))).toBe(true);
    expect(healthIsShared(withKey, routed('workspace_byok', 'workspace'))).toBe(false);
    expect(healthIsShared(withKey, { provider: 'openai', apiKey: 'k', model: 'm', endpointScope: 'workspace' })).toBe(false);
    expect(healthIsShared(withKey, routed('legacy_default'))).toBe(true);
    expect(healthIsShared(withoutKey, routed('legacy_default'))).toBe(false);
    // A worker's hand-built config (no route): its process decides.
    expect(healthIsShared(withoutKey, { provider: 'openai', apiKey: 'k', model: 'm' })).toBe(false);
  });
});
