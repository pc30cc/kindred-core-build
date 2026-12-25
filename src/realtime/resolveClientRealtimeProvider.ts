/**
 * Resolve the active client-side realtime provider for a given workspace.
 *
 * Resolution order (matches the agreed plan):
 *   1. Workspace realtime override (provider_configs row, type='realtime',
 *      is_active=true). The override is honored only if the named vendor
 *      has a working client adapter on day one (centrifugo / supabase).
 *   2. Global active provider — discovered by negotiating with the
 *      backend via POST /api/realtime/operator-connect. The server is
 *      already the single source of truth for vendor selection
 *      (`server/services/realtime/index.ts → resolveRealtimeProvider`).
 *   3. Polling fallback — always returned on failure or when realtime is
 *      disabled. Never throws. When the backend could not be asked, or
 *      refused, the fallback says so (`unsettled`) and is not remembered: the
 *      next resolve asks again. Who retries, and when, is keepSubscribed's.
 *
 * The resolver returns an instance, never null. Callers can subscribe
 * unconditionally and trust the polling adapter as a safe no-op.
 *
 * Per-workspace memoization keeps a single provider instance alive for
 * the whole tab session, so repeated mounts of the Inbox don't
 * re-negotiate or re-open sockets. An answer whose connection token has run
 * out, or is about to, is asked for again instead of being handed out.
 */

import type {
  ClientRealtimeProvider,
  RealtimeNegotiation,
  RealtimeVendor,
} from './types';
import { CentrifugoClientProvider } from './providers/centrifugo';
import { SupabaseRealtimeClientProvider } from './providers/supabase';
import { PollingClientProvider } from './providers/polling';
import { rtDebug, rtWarn } from './debug';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';

const API_BASE = (RESOLVED_API_BASE as string | undefined) || '';

const SUPPORTED_VENDORS: RealtimeVendor[] = ['centrifugo', 'supabase'];

/** A token with less than this left is not handed to a new subscriber. */
const TOKEN_MARGIN_MS = 120_000;

interface CachedProvider {
  promise: Promise<ClientRealtimeProvider>;
  /** Until when its connection token is good (epoch ms); none: no token. */
  expiresAt?: number;
}

const cache = new Map<string, CachedProvider>();
const renegotiateListeners = new Map<string, Set<() => void>>();
/**
 * The transport the server named when this tab last asked, per workspace.
 * None while it is being asked, and for a workspace with a transport of its own.
 */
const negotiated = new Map<string, RealtimeVendor>();

/**
 * Drop the cached provider for a workspace so the next resolve call
 * re-negotiates (fresh ws_url + connection token). Used by adapters
 * when the underlying socket dies and a new negotiation is needed.
 */
export function invalidateClientRealtimeCache(workspaceId?: string): void {
  if (workspaceId) cache.delete(workspaceId);
  else cache.clear();
}

/**
 * The transport the server wants changed (vendor switch, polling forced or
 * lifted): drop the cached provider and have every live subscriber of the
 * workspace resolve again (keepSubscribed), not only the next one to mount.
 */
export function renegotiateClientRealtime(workspaceId: string): void {
  invalidateClientRealtimeCache(workspaceId);
  for (const listener of [...(renegotiateListeners.get(workspaceId) ?? [])]) listener();
}

/**
 * The transport the server names now (useEffectivePolicy hears it every 30 s).
 * Not the one this tab has: a transport saved in Super Admin changes no epoch,
 * and what is subscribed moves to it, from polling and to polling alike.
 */
export function noteServerVendor(workspaceId: string, vendor: RealtimeVendor): void {
  const held = negotiated.get(workspaceId);
  if (!held || held === vendor) return;
  negotiated.delete(workspaceId);
  renegotiateClientRealtime(workspaceId);
}

/** Hear renegotiateClientRealtime() for a workspace. Returns the way out. */
export function onClientRealtimeRenegotiate(workspaceId: string, listener: () => void): () => void {
  const listeners = renegotiateListeners.get(workspaceId) ?? new Set<() => void>();
  renegotiateListeners.set(workspaceId, listeners);
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
    if (listeners.size === 0 && renegotiateListeners.get(workspaceId) === listeners) {
      renegotiateListeners.delete(workspaceId);
    }
  };
}

async function fetchWorkspaceOverride(workspaceId: string): Promise<RealtimeVendor | null> {
  try {
    // Workspace realtime override comes from the first-party backend
    // (workspace-member gated, non-secret selection metadata only).
    const res = await fetch(`${API_BASE}/api/workspaces/${workspaceId}/provider-selection`, {
      credentials: 'include',
    });
    if (!res.ok) return null;
    const body = (await res.json()) as {
      overrides?: Array<{ provider_type: string; provider_name: string }>;
    };
    const name = body.overrides?.find(o => o.provider_type === 'realtime')?.provider_name;
    if (!name) return null;
    return SUPPORTED_VENDORS.includes(name as RealtimeVendor) ? (name as RealtimeVendor) : null;
  } catch {
    return null;
  }
}

/** The backend's answer, or why there is none: 'refused' is its 403, all else 'unreachable'. */
async function negotiate(workspaceId: string): Promise<RealtimeNegotiation | 'unreachable' | 'refused'> {
  try {
    const res = await fetch(`${API_BASE}/api/realtime/operator-connect`, {
      credentials: 'include',
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      // This resolver runs once per tab per workspace (memoized in `cache`
      // below) — the very first negotiation, never a refresh or reconnect.
      body: JSON.stringify({ workspace_id: workspaceId, intent: 'initial' }),
    });
    if (res.status === 403) return 'refused';
    if (!res.ok) return 'unreachable';
    return (await res.json()) as RealtimeNegotiation;
  } catch {
    return 'unreachable';
  }
}

function buildAdapter(
  vendor: RealtimeVendor,
  negotiation: RealtimeNegotiation,
): ClientRealtimeProvider {
  try {
    if (vendor === 'centrifugo' && negotiation.ws_url && negotiation.token) {
      return new CentrifugoClientProvider(negotiation);
    }
    if (vendor === 'supabase') {
      return new SupabaseRealtimeClientProvider();
    }
  } catch {
    /* fall through to polling */
  }
  return new PollingClientProvider();
}

export function resolveClientRealtimeProvider(workspaceId: string): Promise<ClientRealtimeProvider> {
  const cached = cache.get(workspaceId);
  if (cached && !(cached.expiresAt && Date.now() >= cached.expiresAt - TOKEN_MARGIN_MS)) return cached.promise;

  const entry = {} as CachedProvider;
  entry.promise = (async (): Promise<ClientRealtimeProvider> => {
    rtDebug('resolve', 'start', { workspaceId });
    negotiated.delete(workspaceId);

    // 1. Workspace override (only if the vendor has a day-one adapter).
    const override = await fetchWorkspaceOverride(workspaceId);
    if (override) rtDebug('resolve', 'workspace override found', { override });

    if (override === 'supabase') {
      rtDebug('resolve', 'final vendor', { vendor: 'supabase', source: 'workspace_override' });
      return new SupabaseRealtimeClientProvider();
    }
    // For centrifugo override we still need the negotiation to get ws_url + token.
    const negotiation = await negotiate(workspaceId);
    if (typeof negotiation === 'string') {
      // No answer to keep: one failed request must not decide for the whole
      // tab session.
      rtWarn('resolve', 'global negotiation failed', { reason: negotiation });
      if (cache.get(workspaceId) === entry) cache.delete(workspaceId);
      return new PollingClientProvider(negotiation);
    }
    rtDebug('resolve', 'global negotiation', {
      vendor: negotiation.vendor,
      hasWsUrl: !!negotiation.ws_url,
      hasToken: !!negotiation.token,
    });
    if (negotiation.token) entry.expiresAt = negotiation.expires_at;
    negotiated.set(workspaceId, negotiation.vendor);

    if (override === 'centrifugo' && negotiation.ws_url && negotiation.token) {
      rtDebug('resolve', 'final vendor', { vendor: 'centrifugo', source: 'workspace_override' });
      return new CentrifugoClientProvider(negotiation);
    }

    // 2. Global active vendor as reported by the server.
    if (SUPPORTED_VENDORS.includes(negotiation.vendor)) {
      rtDebug('resolve', 'final vendor', { vendor: negotiation.vendor, source: 'global_default' });
      return buildAdapter(negotiation.vendor, negotiation);
    }

    // 3. Fallback.
    rtDebug('resolve', 'final vendor', { vendor: 'polling', source: 'fallback' });
    return new PollingClientProvider();
  })();

  // A settled answer is kept, "polling" included: the server said so.
  cache.set(workspaceId, entry);
  return entry.promise;
}

/** Test/debug only — clears the per-workspace memo. Not used in app code. */
export function __resetClientRealtimeCache(): void {
  cache.clear();
  negotiated.clear();
}
