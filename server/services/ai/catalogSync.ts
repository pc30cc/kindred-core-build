/**
 * AI MODEL SYNC and the NIGHTLY CATALOG CHECK.
 *
 * "Sync models" (Super Admin → Providers → AI) and a nightly pass list each
 * enabled provider's models through the AI Runtime (POST /internal/ai/models,
 * runtimeClient's runtimeListModels; an older runtime answers 404
 * invalid_request, shown as "AI runtime not updated yet"). New ids are added
 * to the catalog (not enabled, no price); every listed id gets
 * provider_seen_at. A chain model the provider no longer lists is reported
 * (`missingFromChain`) and shown "not listed by the provider" with a banner
 * on Super Admin, before the vendor's next retirement breaks it.
 *
 * The nightly pass runs on one replica (ticker lease `ai_catalog_check`),
 * hourly ticks, at most once per ~20 h per provider (models_synced_at).
 * Runbook: docs/operations/AI_MODELS.md.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { redactSecrets } from '../../lib/redactSecrets.js';
import { AiRuntimeError, runtimeListModels } from './runtimeClient.js';
import { acquireTickerLease, releaseTickerLease } from '../observability/tickerLease.js';
import {
  loadProviderSecrets,
  markProviderSynced,
  providerAiConfig,
  providerUsable,
  type ProviderSecretRow,
} from './providerStore.js';
import { readRouting, recordSyncedModels } from './catalog.js';
import type { AIConfig } from '../../../shared/ai/types.js';

export interface ListedModel {
  id: string;
  displayName?: string;
  contextWindow?: number;
  maxOutput?: number;
  kind?: string;
}

export type SyncResult =
  | { ok: true; listed: number; added: number; missingFromChain: Array<{ provider: string; model: string }> }
  | { ok: false; status: number; error: string; message?: string };

/** Lists one provider's models through the runtime and records them in the catalog. */
export async function syncProviderModels(config: ServerConfig, row: ProviderSecretRow): Promise<SyncResult> {
  let models: ListedModel[];
  try {
    // The listing needs only the key and endpoint.
    const { model: _model, ...providerConfig } = providerAiConfig(row, '');
    models = await runtimeListModels(config, providerConfig);
  } catch (err) {
    // 424, as the runtime itself answers: a proxy in front may put its own page in place of a 502's body.
    if (err instanceof AiRuntimeError) {
      // An older runtime has no /models route (runtimeClient marks it outdated).
      if (err.runtimeOutdated) return { ok: false, status: 424, error: 'runtime_not_updated' };
      return { ok: false, status: 424, error: err.code, message: redactSecrets(err.message).slice(0, 500) };
    }
    return { ok: false, status: 424, error: 'internal_error', message: redactSecrets(err instanceof Error ? err.message : String(err)).slice(0, 500) };
  }
  // One moment for both writes: a listed model's provider_seen_at equals the
  // provider's models_synced_at, so only an id the provider left out reads
  // "not listed by the provider" (the overview compares the two).
  const at = new Date().toISOString();
  const recorded = await recordSyncedModels(config, row.provider, models, at);
  await markProviderSynced(config, row.provider, at);
  const listed = new Set(models.map((m) => m.id));
  const routing = await readRouting(config);
  const missingFromChain = (routing?.chain ?? []).filter((r) => r.provider === row.provider && !listed.has(r.model));
  return { ok: true, listed: models.length, added: recorded.added, missingFromChain };
}

const LEASE_NAME = 'ai_catalog_check';
const TICK_MS = 60 * 60 * 1000;
const FIRST_RUN_MS = 10 * 60 * 1000;
/** A provider is listed again once its last sync is this old ("nightly"). */
const RESYNC_AFTER_MS = 20 * 60 * 60 * 1000;

let timer: ReturnType<typeof setInterval> | null = null;

export interface CatalogCheckPass {
  checked: string[];
  missingFromChain: Array<{ provider: string; model: string }>;
  failed: string[];
}

/** One pass (exported for its tests; the timer calls it). Never throws. */
export async function runCatalogCheckOnce(config: ServerConfig, now = Date.now()): Promise<CatalogCheckPass> {
  const pass: CatalogCheckPass = { checked: [], missingFromChain: [], failed: [] };
  const loaded = await loadProviderSecrets(config).catch(() => null);
  if (!loaded || loaded.status !== 'ok') return pass; // before 307, or unreadable
  const { data: synced } = await getServiceClient(config).from('ai_platform_providers').select('provider, models_synced_at')
    .then((r) => r, () => ({ data: null }));
  const lastSync = new Map(((synced ?? []) as Array<{ provider: string; models_synced_at: string | null }>).map((r) => [r.provider, r.models_synced_at]));
  const due = loaded.rows.filter((row) => {
    if (!providerUsable(row)) return false;
    const at = lastSync.get(row.provider);
    return !at || now - Date.parse(at) >= RESYNC_AFTER_MS;
  });
  if (!due.length) return pass;

  let leased = false;
  try {
    leased = await acquireTickerLease(config, LEASE_NAME);
  } catch {
    return pass;
  }
  if (!leased) return pass;
  try {
    for (const row of due) {
      const result = await syncProviderModels(config, row).catch(() => null);
      if (!result || 'error' in result) {
        pass.failed.push(row.provider);
        continue;
      }
      pass.checked.push(row.provider);
      pass.missingFromChain.push(...result.missingFromChain);
    }
  } finally {
    await releaseTickerLease(config, LEASE_NAME).catch(() => {});
  }
  if (pass.missingFromChain.length) {
    console.warn('[ai] catalog check: chain models the provider no longer lists:',
      pass.missingFromChain.map((r) => `${r.provider}/${r.model}`).join(', '));
  }
  console.info(`[ai] catalog check checked=${pass.checked.join(',') || '-'} failed=${pass.failed.join(',') || '-'}`);
  return pass;
}

export function startAiCatalogCheckTicker(config: ServerConfig): void {
  if (timer) return;
  const first = setTimeout(() => void runCatalogCheckOnce(config), FIRST_RUN_MS);
  timer = setInterval(() => void runCatalogCheckOnce(config), TICK_MS);
  for (const t of [first, timer]) {
    if (typeof (t as { unref?: () => void }).unref === 'function') (t as { unref: () => void }).unref();
  }
}

export function stopAiCatalogCheckTicker(): void {
  if (timer) clearInterval(timer);
  timer = null;
}
