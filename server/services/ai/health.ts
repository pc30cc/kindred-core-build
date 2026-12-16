/**
 * AI MODEL HEALTH MEMORY — in process (PR 1 of the AI models work).
 *
 * Remembers, per (provider, model) and per provider ('*'), what the failover
 * loop learnt, so the next visitor does not wait on a model that just failed:
 *
 *   model_unavailable / model_incompatible → model dead for 6 h
 *   auth                                   → provider cooling 10 min
 *   provider_quota                         → provider cooling 15 min
 *   rate_limited                           → model cooling 60 s
 *   overloaded / unknown                   → 3 failures in 2 min → cooling 60 s
 *   timeout / network                      → 2 failures in 2 min → cooling 60 s
 *
 * After a cooldown the entry is half-open: one request probes (others still
 * skip it while the probe is in flight); a success clears the entry, a
 * failure cools it again at once. Health never empties a route: when every
 * entry is cooling or dead, the one whose cooldown ends first is still tried.
 *
 * Nothing is persisted here (PR 2 adds `ai_model_health` and the cache-bus
 * fan-out); each backend process learns on its own. Pure in-memory state, no
 * I/O, so tests reset it with resetAiHealth().
 */
import type { AiFailureClass } from '../../../shared/ai/failover.js';

export const PROVIDER_WIDE = '*';

const MIN = 60_000;
export const HEALTH_RULES = {
  deadMs: 6 * 60 * MIN,
  authCoolMs: 10 * MIN,
  quotaCoolMs: 15 * MIN,
  rateLimitCoolMs: MIN,
  circuitCoolMs: MIN,
  circuitWindowMs: 2 * MIN,
  overloadThreshold: 3,
  transportThreshold: 2,
  /** How long a half-open probe holds the entry before others may try again. */
  probeHoldMs: 45_000,
} as const;

export type HealthState = 'ok' | 'cooling' | 'dead';

interface HealthEntry {
  state: HealthState;
  failureClass: AiFailureClass | null;
  cooldownUntil: number;
  /** Failure timestamps inside the circuit window (overloaded/timeout/network). */
  failures: number[];
  /** Set once the entry has been cooled; a failure after expiry re-cools at once. */
  tripped: boolean;
  probeUntil: number;
  lastError: string | null;
  lastFailureAt: number | null;
  lastSuccessAt: number | null;
}

const entries = new Map<string, HealthEntry>();

function key(provider: string, model: string): string {
  return `${provider}\u0000${model}`;
}

function blank(): HealthEntry {
  return {
    state: 'ok',
    failureClass: null,
    cooldownUntil: 0,
    failures: [],
    tripped: false,
    probeUntil: 0,
    lastError: null,
    lastFailureAt: null,
    lastSuccessAt: null,
  };
}

function entryFor(provider: string, model: string): HealthEntry {
  const k = key(provider, model);
  let e = entries.get(k);
  if (!e) {
    e = blank();
    entries.set(k, e);
  }
  return e;
}

function cool(e: HealthEntry, cls: AiFailureClass, ms: number, now: number, state: HealthState = 'cooling'): void {
  e.state = state;
  e.failureClass = cls;
  e.cooldownUntil = now + ms;
  e.tripped = true;
  e.failures = [];
  e.probeUntil = 0;
}

function countInWindow(e: HealthEntry, now: number): number {
  e.failures = e.failures.filter((t) => now - t <= HEALTH_RULES.circuitWindowMs);
  e.failures.push(now);
  return e.failures.length;
}

/** Records one failed attempt and its class. */
export function recordAiFailure(
  provider: string,
  model: string,
  cls: AiFailureClass,
  message?: string | null,
  now = Date.now(),
): void {
  const modelEntry = entryFor(provider, model);
  modelEntry.lastFailureAt = now;
  modelEntry.lastError = message ? String(message).slice(0, 300) : null;

  switch (cls) {
    case 'model_unavailable':
    case 'model_incompatible':
      cool(modelEntry, cls, HEALTH_RULES.deadMs, now, 'dead');
      return;
    case 'auth':
    case 'provider_quota': {
      const p = entryFor(provider, PROVIDER_WIDE);
      p.lastFailureAt = now;
      p.lastError = modelEntry.lastError;
      cool(p, cls, cls === 'auth' ? HEALTH_RULES.authCoolMs : HEALTH_RULES.quotaCoolMs, now);
      return;
    }
    case 'rate_limited':
      cool(modelEntry, cls, HEALTH_RULES.rateLimitCoolMs, now);
      return;
    case 'overloaded':
    case 'unknown':
    case 'timeout':
    case 'network': {
      const threshold =
        cls === 'timeout' || cls === 'network' ? HEALTH_RULES.transportThreshold : HEALTH_RULES.overloadThreshold;
      // Half-open probe failed: straight back to cooling.
      if (modelEntry.tripped || countInWindow(modelEntry, now) >= threshold) {
        cool(modelEntry, cls, HEALTH_RULES.circuitCoolMs, now);
      }
      return;
    }
    default:
      // bad_request, content_filter, infrastructure, billing, unpriced,
      // unsupported_provider: nothing about the model's health.
      return;
  }
}

/** A success clears the model's entry and its provider's. */
export function recordAiSuccess(provider: string, model: string, now = Date.now()): void {
  for (const k of [key(provider, model), key(provider, PROVIDER_WIDE)]) {
    const e = entries.get(k);
    if (!e) continue;
    const fresh = blank();
    fresh.lastSuccessAt = now;
    fresh.lastFailureAt = e.lastFailureAt;
    fresh.lastError = e.lastError;
    entries.set(k, fresh);
  }
  if (!entries.has(key(provider, model))) {
    const fresh = blank();
    fresh.lastSuccessAt = now;
    entries.set(key(provider, model), fresh);
  }
}

export interface HealthVerdict {
  usable: boolean;
  state: HealthState | 'half_open';
  /** When the blocking mark (model or provider) ends; 0 when usable. */
  until: number;
  failureClass: AiFailureClass | null;
}

function judge(e: HealthEntry | undefined, now: number): HealthVerdict {
  if (!e || e.state === 'ok') return { usable: true, state: 'ok', until: 0, failureClass: null };
  if (now < e.cooldownUntil) return { usable: false, state: e.state, until: e.cooldownUntil, failureClass: e.failureClass };
  // Cooldown over: half-open. One probe at a time.
  if (now < e.probeUntil) return { usable: false, state: 'cooling', until: e.probeUntil, failureClass: e.failureClass };
  return { usable: true, state: 'half_open', until: 0, failureClass: e.failureClass };
}

/** The health of one route entry: its model and its provider. */
export function aiHealthOf(provider: string, model: string, now = Date.now()): HealthVerdict {
  const m = judge(entries.get(key(provider, model)), now);
  const p = judge(entries.get(key(provider, PROVIDER_WIDE)), now);
  if (!p.usable && (m.usable || p.until > m.until)) return p;
  if (!m.usable) return m;
  return m.state === 'half_open' ? m : p.state === 'half_open' ? p : m;
}

/** Marks the half-open probe as taken so concurrent requests skip the entry. */
export function claimAiProbe(provider: string, model: string, now = Date.now()): void {
  for (const k of [key(provider, model), key(provider, PROVIDER_WIDE)]) {
    const e = entries.get(k);
    if (e && e.state !== 'ok' && now >= e.cooldownUntil) e.probeUntil = now + HEALTH_RULES.probeHoldMs;
  }
}

/**
 * Orders a route for one call: usable entries first, in route order. When
 * health alone would leave nothing, the entry whose mark ends first is kept,
 * so a request is always attempted (health never answers for the provider).
 */
export function orderByHealth<T extends { provider: string; model: string }>(
  route: T[],
  now = Date.now(),
): { usable: T[]; skipped: Array<{ entry: T; verdict: HealthVerdict }> } {
  const usable: T[] = [];
  const skipped: Array<{ entry: T; verdict: HealthVerdict }> = [];
  for (const entry of route) {
    const verdict = aiHealthOf(entry.provider, entry.model, now);
    if (verdict.usable) usable.push(entry);
    else skipped.push({ entry, verdict });
  }
  if (usable.length === 0 && skipped.length > 0) {
    const soonest = [...skipped].sort((a, b) => a.verdict.until - b.verdict.until)[0];
    usable.push(soonest.entry);
    skipped.splice(skipped.indexOf(soonest), 1);
  }
  return { usable, skipped };
}

/** Read-only view for logs and (later) the Super Admin health tab. */
export function aiHealthSnapshot(now = Date.now()): Array<{
  provider: string;
  model: string;
  state: HealthState | 'half_open';
  failureClass: AiFailureClass | null;
  cooldownUntil: number | null;
  lastError: string | null;
}> {
  const out = [];
  for (const [k, e] of entries) {
    const [provider, model] = k.split('\u0000');
    const v = judge(e, now);
    out.push({
      provider,
      model,
      state: v.state,
      failureClass: e.failureClass,
      cooldownUntil: e.cooldownUntil || null,
      lastError: e.lastError,
    });
  }
  return out;
}

/** Test/ops helper: forget everything. */
export function resetAiHealth(): void {
  entries.clear();
}
