/**
 * AI HEALTH — persistence and fan-out (migration 307, `ai_model_health`).
 *
 * The failover loop's in-process memory (./health.ts) announces each state
 * change; this writes it to `ai_model_health` (catalog.ts
 * persistHealthTransition: changes only; a recovery, a dead mark and a
 * renewal after expiry at once, so the final recovery is never lost; any
 * other mark within 30 s of the entity's last write once, at the gap's end,
 * never over a newer row of another process)
 * and publishes cache scope 'ai', so every other
 * node's catalog snapshot reloads and skips a dead model at once
 * (catalog.ts resolvePlatformChain). The Super Admin's Clear goes the other
 * way: scope `ai_health_clear:<provider>|<model or empty for the provider>`
 * drops the mark from every process's memory.
 *
 * A mark worth an admin's attention (a dead model, a rejected key, an empty
 * quota) also sends the decision-8 alert mail (healthAlerts.ts).
 *
 * Started once per process that runs AI calls: the API (server/index.ts)
 * and the workers (worker/index.ts). Before 307 the writes are no-ops.
 */
import type { ServerConfig } from '../../config.js';
import { onInvalidate } from '../../lib/cacheBus.js';
import { clearAiHealth, onAiHealthTransition } from './health.js';
import { forgetHealthWrites, persistHealthTransition } from './catalog.js';
import { aiAlertKind, sendAiHealthAlert } from './healthAlerts.js';

export const AI_HEALTH_CLEAR_SCOPE = 'ai_health_clear';

/** The cache-bus scope that clears one mark (model) or a provider's marks (model null) everywhere. */
export function aiHealthClearScope(provider: string, model: string | null): string {
  return `${AI_HEALTH_CLEAR_SCOPE}:${provider}|${model ?? ''}`;
}

let stop: (() => void) | null = null;

export function startAiHealthPersistence(config: ServerConfig): void {
  if (stop) return;
  const offTransition = onAiHealthTransition((t) => {
    // A mark earned with a credential the shared health does not describe
    // (the legacy plaintext key in a process that cannot decrypt the
    // platform's keys; never a workspace's own key, which is not recorded at
    // all) stays in this process's memory: not persisted, not alerted.
    if (!t.persist) return;
    const write = persistHealthTransition(config, {
      provider: t.provider,
      model: t.model,
      state: t.state,
      failureClass: t.failureClass,
      cooldownUntil: t.cooldownUntil ? new Date(t.cooldownUntil) : null,
      consecutiveFailures: t.consecutiveFailures,
      lastError: t.lastError,
      at: new Date(t.at),
    });
    // Owner decision 8: a dead model, a rejected key or an empty quota is
    // told to the platform admins, at most once per 6 h per (provider,
    // model) across every process (healthAlerts.ts claims the slot on the
    // row just written). Never awaited by the AI call.
    const kind = aiAlertKind(t);
    if (kind) {
      void write.then(() => sendAiHealthAlert(config, { kind, provider: t.provider, model: t.model, lastError: t.lastError }));
    } else {
      void write;
    }
  });
  const offClear = onInvalidate(AI_HEALTH_CLEAR_SCOPE, (k) => {
    if (!k) return; // 'all' is a cache resync, not a Clear
    const bar = k.indexOf('|');
    if (bar <= 0) return;
    const model = k.slice(bar + 1);
    clearAiHealth(k.slice(0, bar), model ? model : null);
    // And what this process last wrote, so a new mark after the Clear is written.
    forgetHealthWrites(k.slice(0, bar), model ? model : null);
  });
  stop = () => {
    offTransition();
    offClear();
  };
}

export function stopAiHealthPersistence(): void {
  stop?.();
  stop = null;
}
