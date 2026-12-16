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
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  rows: [] as Row[],
  published: [] as string[][],
  handlers: new Map<string, (k: string | null) => void>(),
  failNext: 0,
  writes: 0,
  gate: null as Promise<void> | null,
  log: [] as string[],
}));

vi.mock('../../../server/supabase.js', () => {
  const same = (a: Row, b: Row) => a.provider === b.provider && a.model_key === b.model_key;
  /** A write that lands once state.gate (when set) opens: a write held in flight. */
  const later = (apply: () => { data?: unknown; error: unknown }) => {
    const gate = state.gate;
    const p = (async () => {
      if (gate) await gate;
      return apply();
    })();
    return { select: () => p, then: (r: (x: unknown) => unknown, j?: (e: unknown) => unknown) => p.then(r, j) };
  };
  return {
    getServiceClient: () => ({
      from: () => ({
        upsert: (row: Row, opts: { ignoreDuplicates?: boolean } = {}) => later(() => {
          state.writes += 1;
          state.log.push(`${opts.ignoreDuplicates ? 'insert' : 'upsert'} ${row.model_key} ${row.state}`);
          if (state.failNext > 0) {
            state.failNext -= 1;
            return { error: { message: 'connection reset' } };
          }
          const i = state.rows.findIndex((r) => same(r, row));
          if (i >= 0 && opts.ignoreDuplicates) return { data: [], error: null };
          if (i >= 0) state.rows[i] = { ...state.rows[i], ...row };
          else state.rows.push(row);
          return { data: [row], error: null };
        }),
        // A deferred health write (filtered by updated_at), or the alert's
        // slot claim (healthAlerts.ts), which matches no row here: no mail.
        update: (patch: Row) => {
          const eq: Row = {};
          let lte: [string, string] | null = null;
          let started: ReturnType<typeof later> | null = null;
          const run = () => (started ??= 'state' in patch
            ? later(() => {
              state.writes += 1;
              state.log.push(`update ${patch.model_key} ${patch.state}`);
              const hit = state.rows.filter((r) => Object.entries(eq).every(([k, v]) => r[k] === v)
                && (!lte || String(r[lte[0]]) <= lte[1]));
              for (const r of hit) Object.assign(r, patch);
              return { data: hit.map((r) => ({ model_key: r.model_key })), error: null };
            })
            : later(() => ({ data: [], error: null })));
          const b: Record<string, unknown> = {
            eq: (k: string, v: unknown) => { eq[k] = v; return b; },
            lte: (k: string, v: string) => { lte = [k, v]; return b; },
            or: () => b,
            select: () => run().select(),
            then: (r: (v: unknown) => unknown, j?: (e: unknown) => unknown) => run().then(r, j),
          };
          return b;
        },
      }),
    }),
  };
});
vi.mock('../../../server/lib/cacheBus.js', () => ({
  publishCacheInvalidation: (s: string[]) => { state.published.push(s); },
  onInvalidate: (kind: string, h: (k: string | null) => void) => { state.handlers.set(kind, h); return () => state.handlers.delete(kind); },
  invalidateLocal: () => undefined,
}));

const health = await import('../../../server/services/ai/health');
const { startAiHealthPersistence, stopAiHealthPersistence, aiHealthClearScope } = await import('../../../server/services/ai/healthPersistence');
const { resetHealthWriteThrottle, flushPendingHealthWrites, persistHealthTransition } = await import('../../../server/services/ai/catalog');
const { healthIsShared } = await import('../../../server/services/ai/index');

const flush = () => new Promise((r) => setImmediate(r));
const row = (model: string, provider = 'openai') => state.rows.find((r) => r.provider === provider && r.model_key === model);
const T0 = Date.UTC(2026, 11, 16, 12, 0, 0);
const HOUR = 3600_000;

beforeEach(() => {
  state.rows = [];
  state.published = [];
  state.failNext = 0;
  state.writes = 0;
  state.gate = null;
  state.log = [];
  health.resetAiHealth();
  resetHealthWriteThrottle();
  startAiHealthPersistence({ supabaseUrl: 'x', supabaseServiceRoleKey: 'k' } as never);
});
afterEach(() => { vi.useRealTimers(); });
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

  it('a rejected key marks the whole provider; the recovery 2 s later is written at once, never deferred', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    health.recordAiFailure('openai', 'gpt-6-luna', 'auth', '401', T0);
    await flush();
    expect(row('*')).toMatchObject({ state: 'cooling', failure_class: 'auth' });
    // No throttle reset: the recovery reaches the database now, not after the gap.
    health.recordAiSuccess('openai', 'gpt-6-luna', T0 + 2000);
    await flush();
    expect(row('*')).toMatchObject({ state: 'ok', cooldown_until: null });
    expect(state.writes).toBe(2);
  });

  it('a model flipping cooling ⇄ ok on every request (429/200 every 100 ms for 10 s): bounded writes, the last state ok', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    for (let i = 0; i < 100; i++) {
      const at = T0 + i * 100;
      if (i % 2 === 0) {
        // The model's own mark is over by now in this probe: every 429 is a new mark.
        health.resetAiHealth();
        health.recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429', at);
      } else {
        health.recordAiSuccess('openai', 'gpt-6-luna', at);
      }
      await flush();
    }
    // The first mark and the first recovery; every later mark waits in the
    // gap and is dropped by the recovery that repeats what was written.
    expect(state.writes).toBe(2);
    expect(state.published).toHaveLength(2);
    expect(row('gpt-6-luna')).toMatchObject({ state: 'ok', cooldown_until: null });
    // Nothing pending: the last state stays ok.
    await vi.advanceTimersByTimeAsync(120_000);
    expect(state.writes).toBe(2);
    expect(row('gpt-6-luna')).toMatchObject({ state: 'ok', cooldown_until: null });
  });

  it('shutdown (SIGTERM) while a mark is deferred: the drain writes it; a recovery is never what waits', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    health.recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429', T0);
    await flush();
    health.recordAiSuccess('openai', 'gpt-6-luna', T0 + 1000);
    await flush();
    expect(row('gpt-6-luna')!.state).toBe('ok'); // written at once
    health.recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429 again', T0 + 2000);
    await flush();
    expect(row('gpt-6-luna')!.state).toBe('ok'); // deferred
    await flushPendingHealthWrites(); // the backend's 'ai-health-writes' drain
    expect(row('gpt-6-luna')).toMatchObject({ state: 'cooling', failure_class: 'rate_limited' });
    // Nothing left for the timer.
    const writes = state.writes;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(state.writes).toBe(writes);
  });

  it('quota → ok → auth on the provider: the auth mark (a shorter one) is not taken for a repeat', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    health.recordAiFailure('openai', 'gpt-6-luna', 'provider_quota', 'insufficient_quota', T0);
    await flush();
    expect(row('*')).toMatchObject({ state: 'cooling', failure_class: 'provider_quota' });
    health.recordAiSuccess('openai', 'gpt-6-luna', T0 + 1000);
    await flush();
    expect(row('*')!.state).toBe('ok');
    health.recordAiFailure('openai', 'gpt-6-luna', 'auth', '401', T0 + 2000);
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(row('*')).toMatchObject({ state: 'cooling', failure_class: 'auth' });
  });

  it('two processes: a deferred mark never overwrites the dead row another process wrote since', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    health.recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429', T0);
    await flush();
    // A new, longer mark within the gap: deferred.
    health.resetAiHealth();
    health.recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429', T0 + 1000);
    await flush();
    // Process B finds the model gone and writes it dead at T0+10 s.
    Object.assign(row('gpt-6-luna')!, {
      state: 'dead', failure_class: 'model_unavailable',
      cooldown_until: new Date(T0 + 10_000 + 6 * HOUR).toISOString(), updated_at: new Date(T0 + 10_000).toISOString(),
    });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(row('gpt-6-luna')).toMatchObject({ state: 'dead', failure_class: 'model_unavailable' });
    expect(state.published).toHaveLength(1);
    // And this process wrote it while no one else had: the deferred mark lands.
    state.rows = [];
    resetHealthWriteThrottle();
    health.resetAiHealth();
    health.recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429', T0 + 100_000);
    await flush();
    health.resetAiHealth();
    health.recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429', T0 + 101_000);
    await flush();
    await vi.advanceTimersByTimeAsync(30_000);
    expect(Date.parse(String(row('gpt-6-luna')!.updated_at))).toBe(T0 + 130_000);
  });

  it('a model turning dead inside the gap is written at once', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    health.recordAiFailure('openai', 'gpt-6-luna', 'rate_limited', '429', T0);
    await flush();
    health.recordAiFailure('openai', 'gpt-6-luna', 'model_unavailable', '404 gone', T0 + 1000);
    await flush();
    expect(state.writes).toBe(2);
    expect(row('gpt-6-luna')).toMatchObject({ state: 'dead' });
  });

  const cfg = { supabaseUrl: 'x', supabaseServiceRoleKey: 'k' } as never;
  const hold = () => { let open!: () => void; state.gate = new Promise<void>((r) => { open = r; }); return () => { state.gate = null; open(); }; };

  for (const mark of [
    { state: 'cooling' as const, failureClass: 'provider_quota', ms: 15 * 60_000 },
    { state: 'dead' as const, failureClass: 'model_unavailable', ms: 6 * HOUR },
  ]) {
    it(`a recovery arriving while the ${mark.state} mark is still being written issues its own write: the row ends ok`, async () => {
      await persistHealthTransition(cfg, { provider: 'openai', model: '*', state: 'ok', at: new Date(T0) });
      const release = hold();
      const at = T0 + 40_000;
      const a = persistHealthTransition(cfg, { provider: 'openai', model: '*', state: mark.state, failureClass: mark.failureClass, cooldownUntil: new Date(at + mark.ms), at: new Date(at) });
      const b = persistHealthTransition(cfg, { provider: 'openai', model: '*', state: 'ok', at: new Date(at + 5) });
      release();
      expect(await a).toBe(true);
      expect(await b).toBe(true);
      expect(row('*')).toMatchObject({ state: 'ok', cooldown_until: null });
    });
  }

  it('a deferred write refused (another process wrote since) leaves the record of a newer write alone, and the next deferred write stays conditional', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const m = (state_: 'ok' | 'cooling', at: number) => persistHealthTransition(cfg, {
      provider: 'openai', model: 'gpt-6-luna', state: state_, at: new Date(at),
      ...(state_ === 'cooling' ? { failureClass: 'rate_limited', cooldownUntil: new Date(at + 60_000) } : {}),
    });
    await m('cooling', T0);
    await m('cooling', T0 + 1000); // deferred: trailing #1 at T0+30 s
    // Another process writes at T0+10 s, so #1 will be refused.
    Object.assign(row('gpt-6-luna')!, { state: 'dead', updated_at: new Date(T0 + 10_000).toISOString() });
    const release = hold();
    await vi.advanceTimersByTimeAsync(30_000); // #1's conditional update is now in flight
    const x = m('ok', T0 + 31_000); // X: written at once, held behind #1
    await m('cooling', T0 + 32_000); // Y: within X's gap, deferred as trailing #2
    release();
    await x;
    await flush();
    // #1 was refused; X's record survives, so #2 stays conditional on X.
    state.log = [];
    Object.assign(row('gpt-6-luna')!, { state: 'dead', updated_at: new Date(T0 + 50_000).toISOString() });
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.log[0]).toBe('update gpt-6-luna cooling');
    expect(row('gpt-6-luna')!.state).toBe('dead');

  });

  it('a deferred write that finds no record of ours (the one before it was refused) only inserts, never overwrites', async () => {
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const m = (at: number) => persistHealthTransition(cfg, {
      provider: 'openai', model: 'gpt-6-luna', state: 'cooling', failureClass: 'rate_limited', cooldownUntil: new Date(at + 60_000), at: new Date(at),
    });
    await m(T0);
    await m(T0 + 1000); // trailing #1 at T0+30 s
    Object.assign(row('gpt-6-luna')!, { state: 'dead', updated_at: new Date(T0 + 10_000).toISOString() });
    const release = hold();
    await vi.advanceTimersByTimeAsync(30_000); // #1 in flight
    await m(T0 + 31_000); // within #1's gap: trailing #2
    release();
    await flush();
    await flush();
    // #1 was refused and dropped its own record; #2 has none to compare with.
    Object.assign(row('gpt-6-luna')!, { updated_at: new Date(T0 + 50_000).toISOString() });
    state.log = [];
    await vi.advanceTimersByTimeAsync(30_000);
    expect(state.log).toEqual(['insert gpt-6-luna cooling']);
    expect(row('gpt-6-luna')!.state).toBe('dead');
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
