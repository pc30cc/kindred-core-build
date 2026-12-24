/**
 * Resolve the active server-side realtime publisher for a given workspace.
 *
 * Resolution order (mirrors the client-side resolver):
 *   1. Workspace realtime override — `provider_configs` row with
 *      `provider_type = 'realtime'`, `is_active = true`, `provider_name`
 *      in { 'centrifugo', 'supabase' }. Honored only if the named vendor
 *      has a server-side publisher implementation.
 *   2. The platform's transport in use now (activeTransport.ts): the Super
 *      Admin's lock, the failover engine's choice, else the configured vendor.
 *      The connect endpoints answer clients from the same function.
 *   3. NoopPublisher fallback — never throws. Polling drives the UI.
 *
 * In-process memoization: a single publisher instance per workspace is
 * cached for 30 seconds, matching the realtime config cache TTL. This
 * avoids re-reading provider_configs on every message send.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { supabaseServicesClient } from '../../db/index.js';
import { getCentrifugoDriver } from './index.js';
import { CentrifugoPublisher } from './publishers/centrifugo.js';
import { SupabaseRealtimePublisher } from './publishers/supabase.js';
import { NoopPublisher } from './publishers/noop.js';
import type { ServerRealtimePublisher } from './publishers/types.js';
import { rtDebug, rtWarn } from './debug.js';
import { resolveCentrifugoApiEndpoints } from './apiEndpoints.js';
import { resolveActiveVendor } from './activeTransport.js';

const SUPPORTED_OVERRIDE_VENDORS = new Set(['centrifugo', 'supabase']);
const CACHE_TTL_MS = 30_000;

interface CacheEntry {
  publisher: ServerRealtimePublisher;
  loadedAt: number;
}

const cache = new Map<string, CacheEntry>();

export function invalidatePublisherCache(workspaceId?: string): void {
  if (workspaceId) cache.delete(workspaceId);
  else cache.clear();
}

async function fetchWorkspaceOverride(
  config: ServerConfig,
  workspaceId: string,
): Promise<'centrifugo' | 'supabase' | null> {
  try {
    const sb = getServiceClient(config);
    const { data, error } = await sb
      .from('provider_configs')
      .select('provider_name, is_active')
      .eq('workspace_id', workspaceId)
      .eq('provider_type', 'realtime')
      .eq('is_active', true)
      .maybeSingle();
    if (error) return null;
    const name = (data as { provider_name?: string } | null)?.provider_name;
    if (!name || !SUPPORTED_OVERRIDE_VENDORS.has(name)) return null;
    return name as 'centrifugo' | 'supabase';
  } catch {
    return null;
  }
}

const centrifugoPublisher = (config: ServerConfig) =>
  new CentrifugoPublisher(async () =>
    (await resolveCentrifugoApiEndpoints(config, { earlierSockets: true })).map((e) => e.driver));

/** `publisher`, with a copy to the transport the clients were on before; nobody waits for the copy. */
function withEarlierSockets(publisher: ServerRealtimePublisher, earlier: ServerRealtimePublisher): ServerRealtimePublisher {
  return {
    vendor: publisher.vendor,
    publish(channel, envelope) {
      void earlier.publish(channel, envelope).catch(() => undefined);
      return publisher.publish(channel, envelope);
    },
  };
}

async function buildPublisher(
  config: ServerConfig,
  vendor: 'centrifugo' | 'supabase' | string,
): Promise<ServerRealtimePublisher> {
  if (vendor === 'centrifugo') {
    const driver = await getCentrifugoDriver(config);
    if (!driver) return new NoopPublisher();
    return centrifugoPublisher(config);
  }
  if (vendor === 'supabase') {
    // Supabase Realtime is an optional transport of a Supabase project, not
    // part of the database. Without one (DATABASE_URL and no SUPABASE_URL)
    // there is nothing to publish to: polling carries the UI.
    const sb = supabaseServicesClient();
    if (!sb) return new NoopPublisher();
    return new SupabaseRealtimePublisher(sb);
  }
  return new NoopPublisher();
}

export async function resolvePublisher(
  config: ServerConfig,
  workspaceId: string,
): Promise<ServerRealtimePublisher> {
  const cached = cache.get(workspaceId);
  if (cached && Date.now() - cached.loadedAt < CACHE_TTL_MS) {
    return cached.publisher;
  }

  let publisher: ServerRealtimePublisher;
  let source: 'workspace_override' | 'global_default' | 'fallback';

  // 1. Workspace override.
  const override = await fetchWorkspaceOverride(config, workspaceId);
  if (override) {
    rtDebug('resolve', 'workspace override found', { workspaceId, override });
    publisher = await buildPublisher(config, override);
    source = 'workspace_override';
  } else {
    // 2. The transport in use now, the same answer the clients get.
    const vendor = await resolveActiveVendor(config);
    publisher = await buildPublisher(config, vendor);
    source = publisher.vendor === 'noop' ? 'fallback' : 'global_default';
    // Another transport by a lock, a failover or a saved change: clients that
    // joined Centrifugo before it keep their socket until it closes, so what
    // is published still reaches them.
    if (vendor !== 'centrifugo' && (await resolveCentrifugoApiEndpoints(config, { earlierSockets: true })).length) {
      publisher = withEarlierSockets(publisher, centrifugoPublisher(config));
    }
  }

  if (publisher.vendor === 'noop' && source !== 'fallback') {
    rtWarn('resolve', 'falling back to noop', { workspaceId });
  }
  rtDebug('resolve', 'final publisher', { workspaceId, vendor: publisher.vendor, source });

  cache.set(workspaceId, { publisher, loadedAt: Date.now() });
  return publisher;
}
