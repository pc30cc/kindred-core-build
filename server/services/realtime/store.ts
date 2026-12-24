/**
 * Realtime Provider Configuration Store.
 * Reads/writes the global realtime provider config from `app_runtime_config`.
 * Key: `default_realtime_provider`
 *
 * Caches in-memory for 30s to avoid hitting DB on every connection request.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { RuntimeSettingsReadError } from './settingsReadError.js';
import { normalizeNodes, resolveDeploymentMode, type RealtimeProviderConfig } from './types.js';

const CACHE_TTL_MS = 30_000;
const RUNTIME_KEY = 'default_realtime_provider';

let cache: { value: RealtimeProviderConfig | null; loadedAt: number } | null = null;

const DEFAULT_CONFIG: RealtimeProviderConfig = {
  vendor: 'polling_builtin',
  enabled: true,
  fallback_policy: 'lenient',
  fallback_vendor: 'polling_builtin',
};

/**
 * The stored settings for a screen that shows them or a save that merges a
 * change into them: read now, and a failed read throws. The lenient loader
 * below answers with something older or with the defaults instead, which a
 * save would then write over the real settings, credentials and nodes included.
 */
export async function readRealtimeConfig(config: ServerConfig): Promise<RealtimeProviderConfig> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('app_runtime_config')
    .select('value, updated_at')
    .eq('key', RUNTIME_KEY)
    .maybeSingle();

  if (error) throw new RuntimeSettingsReadError('realtime', error.message);

  // Stored shape from existing setGlobalDefaultProvider(): { provider_name, config }
  const raw = data?.value as { provider_name?: string; config?: Partial<RealtimeProviderConfig> } | RealtimeProviderConfig | undefined;
  const value = raw ? normalize(raw) : null;
  const savedAt = Date.parse(String((data as { updated_at?: string } | null)?.updated_at ?? ''));
  if (value && Number.isFinite(savedAt)) value.saved_at = savedAt;
  cache = { value, loadedAt: Date.now() };
  return value ?? DEFAULT_CONFIG;
}

/** For the connect and publish paths: never throws; after a failed read the last one read stands. */
export async function loadRealtimeConfig(
  config: ServerConfig,
  forceRefresh = false
): Promise<RealtimeProviderConfig> {
  if (!forceRefresh && cache && Date.now() - cache.loadedAt < CACHE_TTL_MS) {
    return cache.value ?? DEFAULT_CONFIG;
  }
  try {
    return await readRealtimeConfig(config);
  } catch (err) {
    console.warn('[Realtime] failed to load config:', err instanceof RuntimeSettingsReadError ? err.detail : err);
    // A read that fails once must not move every client to polling and back.
    cache = { value: cache?.value ?? null, loadedAt: Date.now() };
    return cache.value ?? DEFAULT_CONFIG;
  }
}

export function invalidateRealtimeCache(): void {
  cache = null;
  // Lazy import to avoid a circular dep between store <-> resolvePublisher.
  void import('./resolvePublisher.js')
    .then((m) => m.invalidatePublisherCache())
    .catch(() => {
      /* noop — cache stays warm one extra cycle, harmless */
    });
}

export async function saveRealtimeConfig(
  config: ServerConfig,
  next: RealtimeProviderConfig
): Promise<void> {
  const sb = getServiceClient(config);
  const { saved_at: _readOnly, ...stored } = next;
  // Persist using the same shape as setGlobalDefaultProvider for forward compatibility.
  const value = {
    provider_name: next.vendor,
    config: stored,
  };
  const { error } = await sb
    .from('app_runtime_config')
    .upsert({ key: RUNTIME_KEY, value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (error) throw new Error(error.message);
  invalidateRealtimeCache();
}

function normalize(
  raw: { provider_name?: string; config?: Partial<RealtimeProviderConfig> } | RealtimeProviderConfig
): RealtimeProviderConfig {
  // Two possible shapes:
  //   (a) modern: { vendor, enabled, fallback_policy, ... }
  //   (b) legacy: { provider_name, config: { ... } }
  let src = raw as Omit<Partial<RealtimeProviderConfig>, 'vendor'> & { vendor?: string };
  if (raw && 'provider_name' in raw) {
    src = { vendor: raw.provider_name, ...(raw.config || {}) };
  }
  const vendor = (src?.vendor === 'centrifugo' || src?.vendor === 'supabase' || src?.vendor === 'disabled' || src?.vendor === 'polling_builtin')
    ? src.vendor
    : 'polling_builtin';
  return {
    vendor,
    enabled: src?.enabled !== false,
    fallback_policy: src?.fallback_policy === 'strict' ? 'strict' : 'lenient',
    fallback_vendor: src?.fallback_vendor === null ? null : 'polling_builtin',
    centrifugo: normalizeCentrifugo(src?.centrifugo),
  };
}

/**
 * Topology normalization + backward compatibility.
 * A config written before deployment modes existed has no `deployment_mode`
 * and no `nodes` — it normalizes to `single_memory` with an empty registry,
 * so every existing installation keeps working with zero manual changes.
 */
function normalizeCentrifugo(raw: RealtimeProviderConfig['centrifugo']): RealtimeProviderConfig['centrifugo'] {
  if (!raw || typeof raw !== 'object') return undefined;
  const nodes = normalizeNodes(raw.nodes);
  return {
    ...raw,
    deployment_mode: resolveDeploymentMode(raw),
    nodes,
    load_balancer_ws_url:
      typeof raw.load_balancer_ws_url === 'string' && raw.load_balancer_ws_url.trim()
        ? raw.load_balancer_ws_url.trim()
        : undefined,
  };
}


/** Returns a copy of the config with all secret fields masked. Safe to send to UI. */
export function maskedConfig(cfg: RealtimeProviderConfig): RealtimeProviderConfig {
  if (!cfg.centrifugo) return cfg;
  return {
    ...cfg,
    centrifugo: {
      ...cfg.centrifugo,
      api_key: cfg.centrifugo.api_key ? mask(cfg.centrifugo.api_key) : undefined,
      token_hmac_secret: cfg.centrifugo.token_hmac_secret ? mask(cfg.centrifugo.token_hmac_secret) : undefined,
    },
  };
}

function mask(s: string): string {
  if (!s) return '';
  if (s.length <= 4) return '••••••••';
  return s.slice(0, 4) + '••••••••';
}
