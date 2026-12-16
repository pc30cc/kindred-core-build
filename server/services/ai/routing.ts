/**
 * AI ROUTING — which models may answer a workspace's call, in order.
 *
 * Public API (kept small on purpose; the model catalog work extends it):
 *
 *   resolveAIRoute(cfg, workspaceId, needs?) → { entries, source } | null
 *     entries: AIConfig[] in try order (head first), each a complete config
 *              for one runtime call (provider, key, model, endpoint);
 *     source:  where the route came from ('workspace_byok' | 'legacy_default').
 *
 *   resolveAIConfig(cfg, workspaceId) → entries[0] with the route attached on
 *     a Core-only, non-enumerable `route` field (unchanged signature).
 *
 *   routeEntriesOf(aiConfig) → aiConfig.route?.entries ?? [aiConfig]: what the
 *     failover loop iterates. A bare {provider, model} (engine test mocks,
 *     hand-built worker configs) stays a single-attempt route.
 *
 * Today's sources (no migration needed):
 *   1. Workspace BYOK — an active `provider_configs` row of type 'ai' with an
 *      api_key: that config ALONE. Never a platform fallback behind it,
 *      because a fallback would change who pays the provider.
 *   2. Legacy platform default — `app_runtime_config.default_ai_provider`
 *      (flat or nested shape) plus its optional `fallback_models`: model ids
 *      of the SAME provider, tried with the same key and endpoint.
 *   3. Nothing → null (the "No AI provider configured" path and the
 *      `no_ai_provider` handoff).
 *
 * Database only — no provider contact, no provider hostnames (the AI Runtime
 * owns the endpoint catalog). Nothing is cached: a change applies to the
 * next call.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import type { AIConfig } from '../../../shared/ai/types.js';

export type AIRouteSource = 'workspace_byok' | 'legacy_default';

export interface AIRoute {
  entries: AIConfig[];
  source: AIRouteSource;
}

/** What the call needs from a model (used by the catalog resolver; the legacy route ignores it). */
export interface AIRouteNeeds {
  json?: boolean;
  tools?: boolean;
}

/** An AIConfig that may carry its route (Core only; never serialized to the runtime). */
export type RoutedAIConfig = AIConfig & { route?: AIRoute };

/** Upper bound on legacy same-provider fallbacks (the failover loop caps attempts anyway). */
export const MAX_LEGACY_FALLBACK_MODELS = 5;

/** Stored provider config JSON (provider_configs.config / app_runtime_config.value). */
interface StoredProviderConfig {
  provider?: string;
  provider_name?: string;
  config?: unknown;
  api_key?: string;
  model?: string;
  max_tokens?: string | number;
  temperature?: string | number;
  base_url?: string;
  endpoint?: string;
  org_id?: string;
  fallback_models?: unknown;
}

const MODEL_ID_RE = /^[A-Za-z0-9][A-Za-z0-9._:/@+-]{0,127}$/;

/**
 * `fallback_models` as stored by the Super Admin form: an array of model ids,
 * or the free-text field's string (comma, semicolon or newline separated).
 * Invalid ids are dropped; order kept; duplicates and the head model removed.
 */
export function parseFallbackModels(value: unknown, headModel?: string): string[] {
  const raw: unknown[] = Array.isArray(value)
    ? value
    : typeof value === 'string'
      ? value.split(/[,;\n]+/)
      : [];
  const out: string[] = [];
  for (const item of raw) {
    const id = typeof item === 'string' ? item.trim() : '';
    if (!id || !MODEL_ID_RE.test(id) || id === headModel || out.includes(id)) continue;
    out.push(id);
    if (out.length >= MAX_LEGACY_FALLBACK_MODELS) break;
  }
  return out;
}

function intOrUndefined(value: unknown): number | undefined {
  return value ? parseInt(String(value)) : undefined;
}

function floatOrUndefined(value: unknown): number | undefined {
  return value ? parseFloat(String(value)) : undefined;
}

/** Attaches the route to its head config without making it enumerable (spreads and JSON drop it). */
function withRoute(route: AIRoute): RoutedAIConfig {
  const head: RoutedAIConfig = { ...route.entries[0] };
  Object.defineProperty(head, 'route', { value: route, enumerable: false, writable: true, configurable: true });
  return head;
}

/**
 * Resolves the ordered route for one workspace's call. See the file header
 * for the sources. `needs` is accepted for the catalog resolver's filters.
 */
export async function resolveAIRoute(
  serverConfig: ServerConfig,
  workspaceId: string,
  _needs: AIRouteNeeds = {},
): Promise<AIRoute | null> {
  const sb = getServiceClient(serverConfig);

  // 1. Workspace-level provider config
  // .maybeSingle(), not .single(): "this workspace has no override" is the
  // NORMAL case (provider_configs is empty on a fresh install), and .single()
  // answers 0 rows with PostgREST 406 — one rejected transaction per call.
  // The error was also dropped, so a genuine read failure was indistinguishable
  // from "no override" and fell through to the global default unnoticed.
  const { data: wsConfig, error: wsConfigError } = await sb
    .from('provider_configs')
    .select('*')
    .eq('workspace_id', workspaceId)
    .eq('provider_type', 'ai')
    .eq('is_active', true)
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (wsConfigError) {
    // Fall through to the global default (intended behaviour) but say so.
    console.error('[ai] provider_configs lookup failed:', wsConfigError.message);
  }

  if (wsConfig?.config) {
    const c = wsConfig.config as StoredProviderConfig;
    if (!c.api_key) {
      console.error('[ai] workspace provider_configs missing api_key', {
        workspaceId,
        provider: wsConfig.provider_name,
      });
    } else {
      return {
        source: 'workspace_byok',
        entries: [
          {
            provider: wsConfig.provider_name,
            apiKey: c.api_key,
            model: c.model || 'gpt-4o-mini',
            maxTokens: intOrUndefined(c.max_tokens),
            temperature: floatOrUndefined(c.temperature),
            baseUrl: c.base_url || c.endpoint || undefined,
            orgId: c.org_id,
            // Tenant-supplied endpoint: the AI Runtime restricts it (public https
            // only, DNS-pinned). Always set here — never taken from the row.
            endpointScope: 'workspace',
          },
        ],
      };
    }
  }

  // 2. Global default from runtime config
  const { data: globalConfig } = await sb
    .from('app_runtime_config')
    .select('value')
    .eq('key', 'default_ai_provider')
    .single();

  if (globalConfig?.value) {
    const raw = globalConfig.value as StoredProviderConfig;
    // Support two shapes:
    //  A) flat: { provider, api_key, model, ... }
    //  B) nested: { provider_name, config: { api_key, model, ... } }
    const provider = raw.provider || raw.provider_name || 'openai';
    const c = (raw.config && typeof raw.config === 'object' ? raw.config : raw) as StoredProviderConfig;
    if (!c.api_key) {
      console.error('[ai] default_ai_provider missing api_key', {
        provider,
        hasConfigWrapper: !!raw.config,
        keys: Object.keys(raw),
      });
      return null;
    }
    const head: AIConfig = {
      provider,
      apiKey: c.api_key,
      model: c.model || 'gpt-4o-mini',
      maxTokens: intOrUndefined(c.max_tokens),
      temperature: floatOrUndefined(c.temperature),
      baseUrl: c.base_url || c.endpoint || undefined,
      orgId: c.org_id,
      // Operator (platform admin) configuration — may legitimately target a
      // private/self-hosted LLM, so the runtime leaves its transport as is.
      endpointScope: 'platform',
    };
    const fallbacks = parseFallbackModels(c.fallback_models ?? raw.fallback_models, head.model);
    return {
      source: 'legacy_default',
      entries: [head, ...fallbacks.map((model) => ({ ...head, model }))],
    };
  }

  return null;
}

/**
 * Resolve AI provider config from DB for a workspace (the route's head).
 * Resolution: workspace provider_configs → global app_runtime_config → null.
 * The full route rides along on the non-enumerable `route` field.
 */
export async function resolveAIConfig(serverConfig: ServerConfig, workspaceId: string): Promise<RoutedAIConfig | null> {
  const route = await resolveAIRoute(serverConfig, workspaceId);
  if (!route || route.entries.length === 0) return null;
  return withRoute(route);
}

/** The entries one call may try, head first. */
export function routeEntriesOf(aiConfig: AIConfig): AIConfig[] {
  const route = (aiConfig as RoutedAIConfig).route;
  return route && Array.isArray(route.entries) && route.entries.length > 0 ? route.entries : [aiConfig];
}
