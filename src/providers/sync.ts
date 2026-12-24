// ============================================
// DB → REGISTRY SYNC
// Loads provider_configs and app_runtime_config from the database
// and applies them to the ProviderRegistry at runtime.
// ============================================

import { API_BASE } from '@/lib/apiBase';
import { providerRegistry, type ProviderTypeKey, PROVIDER_TYPE_KEYS } from './registry';

// Track fallback usage for observability
const fallbackLog: Array<{
  type: ProviderTypeKey;
  failedProvider: string;
  fallbackProvider: string;
  timestamp: number;
  error?: string;
}> = [];

export function getFallbackLog() {
  return [...fallbackLog];
}

export function logFallback(
  type: ProviderTypeKey,
  failedProvider: string,
  fallbackProvider: string,
  error?: string
) {
  fallbackLog.push({
    type,
    failedProvider,
    fallbackProvider,
    timestamp: Date.now(),
    error,
  });
  // Keep only last 100 entries
  if (fallbackLog.length > 100) fallbackLog.shift();
  console.warn(
    `[ProviderFallback] ${type}: ${failedProvider} failed → ${fallbackProvider}`,
    error ?? ''
  );
}

/**
 * All provider metadata now comes from first-party Express endpoints:
 *  - GET  /api/account/provider-defaults          (authenticated read)
 *  - GET  /api/workspaces/:id/provider-selection  (workspace member read)
 *  - GET/PUT/DELETE /api/admin/management/runtime-config/:key (platform admin)
 * The browser never reads `app_runtime_config`/`provider_configs` directly,
 * and provider credentials never leave the backend: the admin read leaves
 * every credential out and names it in `secretKeysSet` instead, and a save
 * that leaves one blank keeps the stored value (server/routes/
 * adminManagement.ts). The email provider rows are the email store's, which
 * keeps the same promise (Super Admin → Providers → Email uses its own
 * routes, server/routes/adminEmailProviders.ts).
 */
async function apiFetch<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    // With its status, so a query stops at a final answer (lib/queryRetry.ts).
    throw Object.assign(
      new Error((body as { error?: string }).error || `Request failed: ${res.status}`),
      { status: res.status },
    );
  }
  return body as T;
}

/**
 * Load global default provider settings
 * and workspace overrides from provider_configs, then apply to registry.
 */
export async function syncProvidersFromDB(workspaceId?: string): Promise<void> {
  try {
    // 1. Load global defaults (non-secret provider names only)
    const { defaults } = await apiFetch<{ defaults: Record<string, string> }>(
      '/api/account/provider-defaults',
    );

    for (const [rawType, providerName] of Object.entries(defaults ?? {})) {
      const type = rawType as ProviderTypeKey;
      if (!PROVIDER_TYPE_KEYS.includes(type)) continue;
      // Auth is never DB-switchable. First-party gs_session auth
      // (server/routes/auth.ts) is the sole identity system.
      if (type === 'auth') continue;
      const registered = providerRegistry.getProviders(type);
      if (registered.some(p => p.name === providerName)) {
        providerRegistry.setActive(type, providerName);
      }
    }

    // 2. Load workspace-level overrides
    if (workspaceId) {
      const { overrides } = await apiFetch<{
        overrides: Array<{ provider_type: string; provider_name: string; is_active: boolean }>;
      }>(`/api/workspaces/${workspaceId}/provider-selection`);

      for (const row of overrides ?? []) {
        const type = row.provider_type as ProviderTypeKey;
        if (!PROVIDER_TYPE_KEYS.includes(type)) continue;
        providerRegistry.setWorkspaceOverride(workspaceId, type, row.provider_name);
      }
    }

    console.info('[ProviderSync] DB sync complete', {
      globalDefaults: Object.keys(defaults ?? {}).length,
      workspaceOverrides: workspaceId ? 'loaded' : 'skipped',
    });
  } catch (err) {
    console.error('[ProviderSync] Failed to sync from DB:', err);
  }
}

/**
 * Save a global default provider to app_runtime_config.
 * Also syncs the change to the live registry immediately.
 */
export async function setGlobalDefaultProvider(
  type: ProviderTypeKey,
  providerName: string,
  config?: Record<string, unknown>
): Promise<{ error: Error | null }> {
  // Auth is never DB-switchable — see the matching guard in
  // syncProvidersFromDB above.
  if (type === 'auth') {
    return { error: new Error('The auth provider cannot be changed at runtime.') };
  }
  const key = `default_${type}_provider`;

  try {
    // Billing credentials have exactly ONE canonical home:
    // billing_provider_credentials, keyed by provider_name (see
    // database/migrations/137_billing_provider_credentials.sql). This value
    // only SELECTS the platform default — it must identify the provider by
    // name and never carry its own copy of the credentials, so a stale
    // pointer can never silently override what the Providers screen shows.
    if (type === 'billing') {
      await apiFetch(`/api/admin/billing/providers/${encodeURIComponent(providerName)}`, {
        method: 'PUT',
        body: JSON.stringify({ config: config || {} }),
      });
      await apiFetch(`/api/admin/management/runtime-config/${key}`, {
        method: 'PUT',
        body: JSON.stringify({ value: { provider_name: providerName } }),
      });
    } else {
      await apiFetch(`/api/admin/management/runtime-config/${key}`, {
        method: 'PUT',
        body: JSON.stringify({ value: { provider_name: providerName, config: config || {} } }),
      });
    }
  } catch (err) {
    return { error: err instanceof Error ? err : new Error('Failed to save provider default') };
  }

  providerRegistry.setActive(type, providerName);
  return { error: null };
}

/**
 * Remove global default provider — reverts to registry fallback.
 */
export async function removeGlobalDefaultProvider(
  type: ProviderTypeKey
): Promise<{ error: Error | null }> {
  const key = `default_${type}_provider`;
  try {
    await apiFetch(`/api/admin/management/runtime-config/${key}`, { method: 'DELETE' });
  } catch (err) {
    return { error: err instanceof Error ? err : new Error('Failed to remove provider default') };
  }

  // Clear active, registry will fall back to priority-based resolution
  providerRegistry.clearActive(type);
  return { error: null };
}

/**
 * One billing gateway's own saved settings, whether or not it is the platform
 * default: several gateways are active at once and each keeps its own row. Its
 * credentials stay on the server and are only named (`secretKeysSet`, the
 * top-level fields). A failed read throws: a save replaces every setting that
 * is not a credential, so a form must never start from settings it could not
 * read.
 */
export async function getBillingGatewayConfig(
  providerName: string,
): Promise<{ config: Record<string, unknown>; secretKeysSet: string[] }> {
  const credentials = await apiFetch<{ config?: Record<string, unknown>; secretKeysSet?: string[] }>(
    `/api/admin/billing/providers/${encodeURIComponent(providerName)}`,
  );
  return {
    config: credentials.config ?? {},
    secretKeysSet: (credentials.secretKeysSet ?? []).filter((field) => !field.includes('.')),
  };
}

/**
 * Get the current global default for a provider type; null when none is set.
 * A failed read throws: it is not "nothing is configured".
 */
export async function getGlobalDefaultProvider(
  type: ProviderTypeKey
): Promise<{ provider_name: string; config: Record<string, unknown>; secretKeysSet: string[] } | null> {
  const key = `default_${type}_provider`;
  const { value, secretKeysSet } = await apiFetch<{ value: unknown; secretKeysSet?: string[] }>(
    `/api/admin/management/runtime-config/${key}`,
  );
  const pointer = value as { provider_name: string; config?: Record<string, unknown> } | null;
  if (!pointer?.provider_name) return null;
  // The server names each credential it left out by its path in the
  // value; the form's fields are the ones under `config`.
  const savedSecrets = (secretKeysSet ?? [])
    .filter((path) => path.startsWith('config.') && !path.slice(7).includes('.'))
    .map((path) => path.slice(7));

  // Billing's runtime-config value is name-only (see setGlobalDefaultProvider);
  // its credentials live in the canonical billing_provider_credentials store.
  if (type === 'billing') {
    try {
      // Like every other provider screen, the gateway's credentials stay on
      // the server: they are named in secretKeysSet (top-level fields of the
      // config), shown as saved, and a save that leaves one blank keeps it.
      const { config, secretKeysSet: gatewaySecrets } = await getBillingGatewayConfig(pointer.provider_name);
      return { provider_name: pointer.provider_name, config, secretKeysSet: gatewaySecrets };
    } catch (err) {
      // A default left over from the other edition: its settings are not shown
      // here, and another gateway can still be chosen.
      if (err instanceof Error && err.message === 'PROVIDER_NOT_AVAILABLE_IN_EDITION') {
        return { provider_name: pointer.provider_name, config: {}, secretKeysSet: [] };
      }
      throw err;
    }
  }
  return { provider_name: pointer.provider_name, config: pointer.config ?? {}, secretKeysSet: savedSecrets };
}

/**
 * Get all global default providers at once.
 */
export async function getAllGlobalDefaults(): Promise<
  Record<string, { provider_name: string; config: Record<string, unknown> }>
> {
  const result: Record<string, { provider_name: string; config: Record<string, unknown> }> = {};
  try {
    const { defaults } = await apiFetch<{ defaults: Record<string, string> }>(
      '/api/account/provider-defaults',
    );
    for (const [type, provider_name] of Object.entries(defaults ?? {})) {
      result[type] = { provider_name, config: {} };
    }
  } catch {
    /* registry falls back to priority-based resolution */
  }
  return result;
}

/**
 * Test a provider connection by running its health check.
 * Returns detailed status including error info.
 */
export async function testProviderConnection(
  type: ProviderTypeKey,
  providerName: string
): Promise<{
  status: 'healthy' | 'degraded' | 'down' | 'unknown' | 'not_configured' | 'auth_failed' | 'network_error';
  message: string;
  checkedAt: number;
}> {
  // A billing gateway is tested on the server with its SAVED settings
  // (POST /api/admin/billing/providers/:name/test): ZarinPal's merchant and
  // terminal, Paddle's key and its permissions. The browser registry has no
  // health check for them.
  if (type === 'billing') {
    try {
      const result = await apiFetch<{ success: boolean; error?: string }>(
        `/api/admin/billing/providers/${encodeURIComponent(providerName)}/test`,
        { method: 'POST', body: '{}' },
      );
      return {
        status: result.success ? 'healthy' : 'auth_failed',
        message: result.success ? 'Connection successful — the gateway accepted these settings.' : (result.error || 'The gateway refused these settings.'),
        checkedAt: Date.now(),
      };
    } catch (e) {
      return { status: 'network_error', message: e instanceof Error ? e.message : String(e), checkedAt: Date.now() };
    }
  }
  const health = await providerRegistry.checkHealth(type, providerName);
  const checkedAt = Date.now();

  const messages: Record<string, string> = {
    healthy: 'Connection successful — provider is responding normally.',
    degraded: 'Provider is responding but with degraded performance.',
    down: 'Connection failed — provider is not responding.',
    unknown: 'No health check available for this provider.',
  };

  return {
    status: health,
    message: messages[health] ?? 'Status unknown.',
    checkedAt,
  };
}
