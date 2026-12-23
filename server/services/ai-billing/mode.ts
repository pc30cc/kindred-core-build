/**
 * Rollout mode of the AI billing domain.
 *
 *  METER_ONLY  — usage is measured and priced, but never blocks execution and
 *                never touches the wallet. Missing pricing config marks the run
 *                UNRESOLVED instead of failing.
 *  ENFORCED    — pricing must resolve BEFORE any billable provider execution,
 *                budget is reserved up front, and a zero balance denies the run.
 *
 * No stored mode is METER_ONLY. A mode that cannot be READ is not: the last one
 * known counts, else ENFORCED, and the next call reads again. A failed read
 * never makes AI free.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { onInvalidate } from '../../lib/cacheBus.js';
import { AiBillingError } from './errors.js';

export type BillingMode = 'METER_ONLY' | 'ENFORCED';

const RUNTIME_KEY = 'ai_billing_mode';
const TTL_MS = 30_000;

let cached: { value: BillingMode; at: number } | null = null;

export function resetBillingModeCache(): void {
  cached = null;
}

// Cache scope 'ai' (an AI pricing or routing change): read the mode again.
onInvalidate('ai', () => resetBillingModeCache());

export async function getBillingMode(config: ServerConfig): Promise<BillingMode> {
  const now = Date.now();
  if (cached && now - cached.at < TTL_MS) return cached.value;
  let value: BillingMode = 'METER_ONLY';
  try {
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('app_runtime_config')
      .select('value')
      .eq('key', RUNTIME_KEY)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const stored = (data as { value?: unknown } | null)?.value;
    const raw = (stored as { mode?: unknown } | null)?.mode ?? stored;
    if (raw === 'ENFORCED' || raw === 'METER_ONLY') value = raw;
  } catch (err) {
    const kept = cached?.value ?? 'ENFORCED';
    console.warn(`[ai-billing] billing mode not read, using ${kept}:`, (err as Error | null)?.message);
    return kept;
  }
  cached = { value, at: now };
  return value;
}

export async function setBillingMode(config: ServerConfig, mode: BillingMode): Promise<void> {
  const sb = getServiceClient(config);
  const { error } = await sb.from('app_runtime_config').upsert(
    { key: RUNTIME_KEY, value: { mode } },
    { onConflict: 'key' },
  );
  if (error) throw new AiBillingError('billing_internal_error', String(error.message), 500);
  cached = { value: mode, at: Date.now() };
}
