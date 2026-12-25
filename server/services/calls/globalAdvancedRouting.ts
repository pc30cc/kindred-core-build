/**
 * Global Advanced Routing — platform-level fallback policy.
 *
 * Stored as a single JSON blob under
 *   `app_runtime_config.key = 'global_advanced_routing'`
 *
 * This is the source of truth for owner-fallback behavior, for calls and
 * for chats alike (server/services/chatRouting.ts), and what a workspace's
 * own diagnostics show. A workspace has no policy of its own.
 *
 * Chat routing also reads `general_pool_enabled` (a chat whose department
 * has nobody available goes to the whole team only while it is on) and
 * `last_agent_routing_enabled` (the platform switch over every workspace's
 * "return returning visitors to the same operator", migration 278).
 *
 * Cached in-memory for 30s. Fail-open with safe defaults if the row is
 * missing or unreadable, for the routing: a failed read answers with the
 * last policy read, else the defaults, and is never kept. A save, and what
 * the Super Admin is shown, read the stored policy itself or fail.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import {
  DEFAULT_FALLBACK_POLICY,
  type FallbackPolicy,
  type DepartmentChannel,
} from './departments.js';

const RUNTIME_KEY = 'global_advanced_routing';

/** The global policy: the fallback switches plus chat's last-agent switch. */
export interface GlobalAdvancedRouting extends FallbackPolicy {
  last_agent_routing_enabled: boolean;
}

const DEFAULT_GLOBAL_ADVANCED_ROUTING: GlobalAdvancedRouting = {
  ...DEFAULT_FALLBACK_POLICY,
  last_agent_routing_enabled: true,
};
const CACHE_TTL_MS = 30_000;

let cache: { value: GlobalAdvancedRouting; ts: number } | null = null;

function freshCache(): boolean {
  return !!cache && Date.now() - cache.ts < CACHE_TTL_MS;
}

function normalize(raw: unknown): GlobalAdvancedRouting {
  const v: Partial<Record<keyof GlobalAdvancedRouting, unknown>> = (raw && typeof raw === 'object') ? raw : {};
  return {
    owner_fallback_enabled: v.owner_fallback_enabled !== false,
    owner_fallback_for_chat: v.owner_fallback_for_chat !== false,
    owner_fallback_for_audio: v.owner_fallback_for_audio !== false,
    owner_fallback_for_video: v.owner_fallback_for_video !== false,
    general_pool_enabled: v.general_pool_enabled !== false,
    last_agent_routing_enabled: v.last_agent_routing_enabled !== false,
  };
}

/**
 * Read the global advanced-routing policy, with caching + safe defaults.
 * `strict` reads the stored policy past the cache and throws when it cannot.
 */
export async function loadGlobalAdvancedRouting(
  config: ServerConfig,
  opts: { strict?: boolean } = {},
): Promise<GlobalAdvancedRouting> {
  if (!opts.strict && freshCache()) return cache!.value;
  try {
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('app_runtime_config')
      .select('value')
      .eq('key', RUNTIME_KEY)
      .maybeSingle();
    if (error) throw new Error(error.message);
    const value = normalize(data?.value);
    cache = { value, ts: Date.now() };
    return value;
  } catch (err) {
    if (opts.strict) throw err;
    console.warn('[routing] the global routing policy could not be read:', err instanceof Error ? err.message : err);
    return cache?.value ?? { ...DEFAULT_GLOBAL_ADVANCED_ROUTING };
  }
}

/** Persist a partial patch and return the merged effective policy. */
export async function saveGlobalAdvancedRouting(
  config: ServerConfig,
  patch: Partial<GlobalAdvancedRouting>,
): Promise<GlobalAdvancedRouting> {
  const sb = getServiceClient(config);
  const current = await loadGlobalAdvancedRouting(config, { strict: true });
  const merged = normalize({ ...current, ...patch });
  const { error } = await sb
    .from('app_runtime_config')
    .upsert(
      { key: RUNTIME_KEY, value: merged, updated_at: new Date().toISOString() },
      { onConflict: 'key' },
    );
  if (error) throw new Error(error.message);
  cache = { value: merged, ts: Date.now() };
  return merged;
}

/** Channel-aware owner-fallback gate, sourced from the global config. */
export function ownerFallbackAllowedGlobal(
  policy: FallbackPolicy,
  channel: DepartmentChannel,
): boolean {
  if (!policy.owner_fallback_enabled) return false;
  if (channel === 'chat') return policy.owner_fallback_for_chat;
  if (channel === 'audio') return policy.owner_fallback_for_audio;
  if (channel === 'video') return policy.owner_fallback_for_video;
  return false;
}

/** Test-only — drop the in-memory cache. */
export function __resetGlobalAdvancedRoutingCache(): void {
  cache = null;
}