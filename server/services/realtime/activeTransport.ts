/**
 * Which transport is in use now: the one answer for the server's publisher
 * (resolvePublisher.ts) and for the clients (/connect, /operator-connect,
 * operator presence), so both are always on the same one.
 *
 * The Super Admin's lock wins, then the failover engine's choice, then the
 * configured vendor. `centrifugo` as the choice means "the configured
 * vendor": it is the engine's default, also where the platform is set to
 * polling or to Supabase.
 */
import type { ServerConfig } from '../../config.js';
import { loadControlPlane, type RealtimeProviderId } from './controlPlane.js';
import { loadFailoverState } from './failoverState.js';
import { loadRealtimeConfig, pollingTransport, resolveRealtimeProvider, supabaseTransport } from './index.js';
import { supabaseRealtimeAvailable } from './supabaseAvailability.js';
import type { RealtimeProviderConfig, ResolvedRealtimeProvider } from './types.js';

export type ActiveVendor = RealtimeProviderConfig['vendor'];

/** The lock's or the failover engine's provider; null when neither can be read. */
async function chosenProvider(config: ServerConfig): Promise<RealtimeProviderId | null> {
  try {
    const [policy, state] = await Promise.all([
      loadControlPlane(config, false),
      loadFailoverState(config, false),
    ]);
    return policy.realtime_provider_lock ?? state.effective_provider;
  } catch {
    return null;
  }
}

function vendorFor(config: ServerConfig, cfg: RealtimeProviderConfig, chosen: RealtimeProviderId | null): ActiveVendor {
  if (!cfg.enabled || cfg.vendor === 'disabled') return 'disabled';
  if (chosen === 'polling_builtin') return 'polling_builtin';
  if (chosen === 'supabase_realtime') return supabaseRealtimeAvailable(config) ? 'supabase' : 'polling_builtin';
  return cfg.vendor;
}

export async function resolveActiveVendor(config: ServerConfig): Promise<ActiveVendor> {
  const [cfg, chosen] = await Promise.all([loadRealtimeConfig(config), chosenProvider(config)]);
  return vendorFor(config, cfg, chosen);
}

/** resolveRealtimeProvider(), for the transport that is in use now. */
export async function resolveActiveTransport(config: ServerConfig): Promise<ResolvedRealtimeProvider> {
  const [cfg, chosen] = await Promise.all([loadRealtimeConfig(config), chosenProvider(config)]);
  const vendor = vendorFor(config, cfg, chosen);
  if (vendor === cfg.vendor || vendor === 'disabled') return resolveRealtimeProvider(config);
  return vendor === 'supabase'
    ? supabaseTransport(cfg, 'fallback')
    : pollingTransport(cfg, `Realtime is on ${chosen}`);
}
