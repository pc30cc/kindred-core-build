// @vitest-environment node
/**
 * The failover loop's health marks, persisted (server/services/ai/
 * healthPersistence.ts → catalog.ts persistHealthTransition, migration 307):
 * a state change is written to ai_model_health and published as 'ai'; the
 * same state again is not; a success clears it; the error is redacted; a
 * Super Admin Clear, arriving on the bus, drops the mark from this process's
 * memory.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({ rows: [] as Row[], published: [] as string[][], handlers: new Map<string, (k: string | null) => void>() }));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => ({
      upsert: async (row: Row) => {
        const i = state.rows.findIndex((r) => r.provider === row.provider && r.model_key === row.model_key);
        if (i >= 0) state.rows[i] = { ...state.rows[i], ...row };
        else state.rows.push(row);
        return { error: null };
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

const flush = () => new Promise((r) => setTimeout(r, 0));

beforeEach(() => {
  state.rows = [];
  state.published = [];
  health.resetAiHealth();
  resetHealthWriteThrottle();
  startAiHealthPersistence({ supabaseUrl: 'x', supabaseServiceRoleKey: 'k' } as never);
});
afterAll(() => stopAiHealthPersistence());

describe('health persistence', () => {
  it('writes a model that turns dead, once, redacted, and publishes "ai"', async () => {
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'The model gpt-5-nano does not exist (key sk-abcdefghijklmnopqrstuvwx)');
    await flush();
    expect(state.rows).toHaveLength(1);
    expect(state.rows[0]).toMatchObject({ provider: 'openai', model_key: 'gpt-5-nano', state: 'dead', failure_class: 'model_unavailable' });
    expect(String(state.rows[0].last_error)).not.toContain('sk-abcdefghijklmnopqrstuvwx');
    expect(Date.parse(String(state.rows[0].cooldown_until))).toBeGreaterThan(Date.now() + 5 * 3600_000);
    expect(state.published).toEqual([['ai']]);

    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'again');
    await flush();
    expect(state.published).toHaveLength(1);
  });

  it('a rejected key marks the whole provider; a success clears it', async () => {
    health.recordAiFailure('openai', 'gpt-6-luna', 'auth', '401');
    await flush();
    expect(state.rows[0]).toMatchObject({ model_key: '*', state: 'cooling', failure_class: 'auth' });
    resetHealthWriteThrottle();
    health.recordAiSuccess('openai', 'gpt-6-luna');
    await flush();
    expect(state.rows.find((r) => r.model_key === '*')).toMatchObject({ state: 'ok', cooldown_until: null });
  });

  it('a lone overload is not a state change', async () => {
    health.recordAiFailure('openai', 'gpt-6-luna', 'overloaded', '503');
    await flush();
    expect(state.rows).toEqual([]);
  });

  it('a Clear from the bus drops the mark here', () => {
    health.recordAiFailure('openai', 'gpt-5-nano', 'model_unavailable', 'gone');
    expect(health.aiHealthOf('openai', 'gpt-5-nano').usable).toBe(false);
    const scope = aiHealthClearScope('openai', 'gpt-5-nano');
    expect(scope).toBe('ai_health_clear:openai|gpt-5-nano');
    state.handlers.get('ai_health_clear')!(scope.slice(scope.indexOf(':') + 1));
    expect(health.aiHealthOf('openai', 'gpt-5-nano').usable).toBe(true);
    health.recordAiFailure('anthropic', '*', 'auth', '401');
    state.handlers.get('ai_health_clear')!('anthropic|');
    expect(health.aiHealthOf('anthropic', 'claude-x').usable).toBe(true);
  });
});
