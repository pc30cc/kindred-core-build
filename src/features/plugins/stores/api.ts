/**
 * A workspace's connected stores (WooCommerce, WHMCS, OpenCart): how
 * GET /api/workspaces/:id/commerce/connections answers them, and what the
 * panel can ask of one (server/routes/commerce/connections.ts).
 *
 * The panel and the server are deployed on their own: an optional field may be
 * missing while the other side is older, and then means "nothing to say".
 */
import { PluginApiError, pluginFetch } from '@/lib/plugins-api';
import { storeProblemOf } from '../../../../shared/plugins/state';

export type StoreProvider = 'woocommerce' | 'whmcs' | 'opencart';

/** The last copy of a store's products, where we keep one (WooCommerce). */
export interface StoreSync {
  status: 'queued' | 'running' | 'completed' | 'failed';
  error: string | null;
  at: string | null;
}

export interface StoreConnection {
  id: string;
  provider_type: string;
  /** The store's address. */
  store_id: string;
  store_name?: string | null;
  /** 'previous': the store runs the other brand's build of our plugin. */
  plugin_edition?: string;
  connector_version: string | null;
  /** WHMCS and OpenCart; WooCommerce names its two below. */
  platform_version?: string | null;
  woocommerce_version?: string | null;
  wordpress_version?: string | null;
  permissions: Record<string, boolean> | null;
  /** What our plugin on the store said it can do, at the last check. */
  capabilities?: string[] | null;
  health: string;
  catalog_ready?: boolean;
  last_seen_at?: string | null;
  last_success_at?: string | null;
  last_error_at?: string | null;
  last_error_code?: string | null;
  last_health_check_at?: string | null;
  /** Switched off in this panel. */
  paused?: boolean;
  problem?: string | null;
  /** The version of our plugin published now, and whether the store's is older. */
  latest_version?: string | null;
  outdated?: boolean;
  product_count?: number | null;
  sync?: StoreSync | null;
}

/** What the plan adds to the store module. */
export interface StoreFeatures {
  orders: boolean;
  customer_history: boolean;
}

export interface StoreConnections {
  connections: StoreConnection[];
  /** The plan has the store module now; false: what is there can be seen and disconnected. */
  entitled?: boolean;
  features?: StoreFeatures;
}

/** What "Check connection" found out. */
export interface StoreCheck {
  ok: boolean;
  /** Why not, for the panel's words (shared/plugins/errorCodes.ts); null when the reason did not arrive. */
  code: string | null;
  at: string;
}

const storesPath = (workspaceId: string) => `/api/workspaces/${workspaceId}/commerce/connections`;
const post = (path: string) => pluginFetch<unknown>(path, { method: 'POST' });

/** Statuses that say "the store was asked and did not answer as it should". */
const STORE_FAILED: readonly number[] = [424, 502];

export const storesApi = {
  list: (workspaceId: string) => pluginFetch<StoreConnections>(storesPath(workspaceId)),

  /** A store that does not answer is what the check found, not a check that failed. */
  async check(workspaceId: string, storeId: string): Promise<StoreCheck> {
    try {
      const answer = await pluginFetch<{ ok?: boolean; health?: string; error?: string | null; checkedAt?: string }>(
        `${storesPath(workspaceId)}/${storeId}/test`,
        { method: 'POST' },
      );
      const ok = answer?.ok !== false;
      return { ok, code: ok ? null : answer.error ?? storeProblemOf(answer.health), at: answer?.checkedAt ?? new Date().toISOString() };
    } catch (error) {
      if (!(error instanceof PluginApiError) || !STORE_FAILED.includes(error.status)) throw error;
      return { ok: false, code: error.code, at: new Date().toISOString() };
    }
  },

  /** Copies the products again (WooCommerce). */
  sync: (workspaceId: string, storeId: string) => post(`${storesPath(workspaceId)}/${storeId}/sync`),

  disconnect: (workspaceId: string, storeId: string) => post(`${storesPath(workspaceId)}/${storeId}/disconnect`),

  setPermissions: (workspaceId: string, storeId: string, permissions: Record<string, boolean>) =>
    pluginFetch<unknown>(`${storesPath(workspaceId)}/${storeId}/permissions`, { method: 'PATCH', body: JSON.stringify(permissions) }),
};

/** A shop's request to be connected, as its owner sees it before approving (server/routes/commerce/pairing.ts). */
export interface PairingRequest {
  redirectUri: string;
  requestedOrigin: string;
  providerType: StoreProvider;
  storeUrl: string | null;
  /** Too late or used; `used` tells the two apart. */
  expired: boolean;
  used: boolean;
}

/** What approving would do in one workspace. */
export interface PairingTarget {
  /** Why it cannot be connected there now (shared/plugins/errorCodes.ts). */
  blocked: string | null;
  /** The connected store that gives way. */
  replaces: { name: string | null; url: string } | null;
  /** This store has been connected there before: its permissions stay. */
  reconnects: boolean;
}

const pairingPath = (state: string) => `/api/commerce/pairing/${encodeURIComponent(state)}`;

export const pairingApi = {
  read: (state: string) => pluginFetch<PairingRequest>(pairingPath(state)),
  target: (state: string, workspaceId: string) => pluginFetch<PairingTarget>(`${pairingPath(state)}/workspaces/${workspaceId}`),
  approve: (state: string, workspaceId: string, permissions: Record<string, boolean>) =>
    pluginFetch<{ redirectUrl: string }>(`${pairingPath(state)}/approve`, { method: 'POST', body: JSON.stringify({ workspaceId, permissions }) }),
};
