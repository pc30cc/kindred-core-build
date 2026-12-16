/**
 * AI ROUTING — which models may answer a workspace's call, in order.
 *
 * Public API (kept small on purpose; the model catalog work extends it):
 *
 *   resolveAIRoute(cfg, workspaceId, needs?) → { entries, source } | null
 *     entries: AIConfig[] in try order (head first), each a complete config
 *              for one runtime call (provider, key, model, endpoint);
 *     source:  where the route came from ('workspace_byok' | 'workspace_choice' |
 *              'platform_chain' | 'legacy_default').
 *
 *   resolveAIConfig(cfg, workspaceId) → entries[0] with the route attached on
 *     a Core-only, non-enumerable `route` field (unchanged signature).
 *
 *   routeEntriesOf(aiConfig) → aiConfig.route?.entries ?? [aiConfig]: what the
 *     failover loop iterates. A bare {provider, model} (engine test mocks,
 *     hand-built worker configs) stays a single-attempt route.
 *
 * Sources, in order (docs/design/2026-12-16-ai-models.md §2.5):
 *   1. Workspace BYOK — an active `provider_configs` row of type 'ai' with an
 *      api_key: that config ALONE. Never a platform fallback behind it,
 *      because a fallback would change who pays the provider.
 *   2. Workspace choice — migration 308 (`workspace_ai_model_choice`) and
 *      the plan key `ai_model_choice` (shared/aiModelChoice.ts): the chosen
 *      model at the head, then the platform chain without it, when the plan
 *      allows it and the model is on offer; otherwise ignored (kept).
 *   3. Platform chain — `app_runtime_config.ai_model_routing` over the
 *      catalog (migration 307), filtered by server/services/ai/catalog.ts
 *      (provider enabled and its key decrypts, model enabled and not
 *      retired, persisted health, capabilities, priced under ENFORCED),
 *      with the Super Admin's failover budget.
 *   4. Legacy platform default — `app_runtime_config.default_ai_provider`
 *      (flat or nested shape) plus its optional `fallback_models`: model ids
 *      of the SAME provider, tried with the same key and endpoint. Used
 *      before 307 is applied, while no routing is saved, or when nothing in
 *      the chain is usable.
 *   5. Nothing → null (the "No AI provider configured" path and the
 *      `no_ai_provider` handoff).
 *
 * Database only — no provider contact, no provider hostnames (the AI Runtime
 * owns the endpoint catalog). The catalog part is a per-process snapshot
 * (15 s, dropped at once by cache scopes 'ai' and 'all', on every node), so a
 * Super Admin change applies from the next message; BYOK and the legacy row
 * are read per call, as before.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import type { AIConfig } from '../../../shared/ai/types.js';
import type { FailoverBudget } from '../../../shared/ai/modelRouting.js';
import {
  capabilitiesOfModel,
  entryProblem,
  healthVerdict,
  resolvePlatformChain,
  type EntryCapabilities,
} from './catalog.js';
import { providerAiConfig } from './providerStore.js';
import { getBillingMode } from '../ai-billing/mode.js';
import { usableWorkspaceChoice } from './workspaceModelChoice.js';

export type AIRouteSource = 'workspace_byok' | 'workspace_choice' | 'platform_chain' | 'legacy_default';

export interface AIRoute {
  entries: AIConfig[];
  source: AIRouteSource;
  /** The Super Admin's failover budget (platform chain and workspace choice). */
  failover?: FailoverBudget;
  /** What each entry can do, keyed `provider/model` (platform chain and workspace choice). */
  capabilities?: Record<string, EntryCapabilities>;
  /**
   * Entries that came from another source than the route's own, keyed
   * `provider/model`: the legacy default appended behind a workspace choice
   * while no platform chain is usable (none saved, or none of its entries
   * usable). Their health follows that source's rule (index.ts
   * healthIsShared), not the route's.
   */
  entrySources?: Record<string, AIRouteSource>;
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
  needs: AIRouteNeeds = {},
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

  // 2. The workspace's own choice (PR 3).
  const chosen = await resolveWorkspaceChoice(serverConfig, workspaceId, needs);
  if (chosen) return chosen;

  // 3. The platform chain (migration 307). Null before 307, without a saved
  // routing, or when nothing in it is usable now: the legacy row answers.
  const chain = await resolvePlatformChain(serverConfig, needs).catch((err: unknown) => {
    console.warn('[ai] platform chain unavailable, using the legacy default:', err instanceof Error ? err.message : err);
    return null;
  });
  if (chain && chain.entries.length > 0) {
    return { source: 'platform_chain', entries: chain.entries, failover: chain.failover, capabilities: chain.capabilities };
  }

  // 4. Global default from runtime config
  return resolveLegacyRoute(serverConfig);
}

/**
 * The legacy platform default (`app_runtime_config.default_ai_provider`,
 * flat or nested shape) plus its same-provider `fallback_models`, or null.
 */
export async function resolveLegacyRoute(serverConfig: ServerConfig): Promise<AIRoute | null> {
  const sb = getServiceClient(serverConfig);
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
 * The workspace's own model (plan key `ai_model_choice`, migration 308;
 * server/services/ai/workspaceModelChoice.ts): when the workspace saved a
 * choice, its plan allows it and the model is on offer (enabled, offered to
 * workspaces, priced, on an enabled provider, not retired), the route is
 * that model followed by the platform chain without it, source
 * 'workspace_choice'. Otherwise null and the platform chain answers; a saved
 * choice is never deleted for that.
 *
 * The choice is skipped (null) when it cannot serve the call (a JSON or
 * tools call it cannot answer) or its health is dead or cooling: the
 * platform chain then answers as for every other workspace.
 *
 * Behind a choice, the legacy route (default_ai_provider and its fallbacks)
 * is appended only when the platform chain itself, without the exclusion,
 * has no usable entry (tagged in `entrySources`).
 */
export async function resolveWorkspaceChoice(
  serverConfig: ServerConfig,
  workspaceId: string,
  needs: AIRouteNeeds,
): Promise<AIRoute | null> {
  if (!workspaceId) return null;
  let usable: Awaited<ReturnType<typeof usableWorkspaceChoice>>;
  try {
    usable = await usableWorkspaceChoice(serverConfig, workspaceId);
  } catch (err) {
    console.warn('[ai] workspace model choice skipped:', err instanceof Error ? err.message : err);
    return null;
  }
  if (!usable) return null;
  const { ref, snap } = usable;
  let enforced = true;
  try {
    enforced = (await getBillingMode(serverConfig)) === 'ENFORCED';
  } catch {
    enforced = true;
  }
  if (entryProblem(snap, ref, needs, enforced)) return null;
  if (healthVerdict(snap, ref).state !== 'ok') return null;
  const head = providerAiConfig(snap.providers.get(ref.provider)!, ref.model);
  const chain = await resolvePlatformChain(serverConfig, needs, { exclude: ref }).catch(() => null);
  const capabilities: Record<string, EntryCapabilities> = {
    ...(chain?.capabilities ?? {}),
    [`${head.provider}/${head.model}`]: capabilitiesOfModel(snap, ref),
  };
  const failover = chain?.failover ?? snap.routing?.failover;
  let tail = chain?.entries ?? [];
  const entrySources: Record<string, AIRouteSource> = {};
  // Only when the platform chain itself (the choice included) is not usable,
  // the same test resolveAIRoute applies to every other workspace: then the
  // legacy default and its fallbacks answer behind the choice, as they answer
  // everyone. A chain whose only usable entry is the chosen model gives the
  // choice alone, as everyone else gets that model alone.
  const platformUsable = tail.length > 0
    || !!(await resolvePlatformChain(serverConfig, needs).catch(() => null))?.entries.length;
  if (!platformUsable) {
    const legacy = await resolveLegacyRoute(serverConfig).catch(() => null);
    tail = (legacy?.entries ?? []).filter((e) => !(e.provider === head.provider && e.model === head.model));
    for (const e of tail) entrySources[`${e.provider}/${e.model}`] = 'legacy_default';
  }
  return {
    source: 'workspace_choice',
    entries: [head, ...tail],
    ...(failover ? { failover } : {}),
    capabilities,
    ...(Object.keys(entrySources).length ? { entrySources } : {}),
  };
}

/**
 * Resolve AI provider config from DB for a workspace (the route's head).
 * Resolution: workspace provider_configs → workspace choice → platform
 * chain → global default_ai_provider → null.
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

/**
 * The entries a call with these needs may try: a JSON-mode call skips models
 * that cannot answer in JSON (Anthropic, whose runtime handler ignores
 * jsonMode), a tools call those without tools. Only the platform chain knows
 * capabilities; any other route is returned as is. Never empties a route:
 * when nothing fits, the route is kept whole (the model then answers as it
 * can, as before).
 */
export function entriesForNeeds(aiConfig: AIConfig, entries: AIConfig[], needs: AIRouteNeeds): AIConfig[] {
  const caps = (aiConfig as RoutedAIConfig).route?.capabilities;
  if (!caps || (!needs.json && !needs.tools)) return entries;
  const fit = entries.filter((e) => {
    const c = caps[`${e.provider}/${e.model}`];
    if (!c) return true;
    return !(needs.json && c.json === false) && !(needs.tools && c.tools === false);
  });
  return fit.length ? fit : entries;
}

/** Where the route came from, or null for a bare config (a hand-built one, a test double). */
export function routeSourceOf(aiConfig: AIConfig, entry?: AIConfig): AIRouteSource | null {
  const route = (aiConfig as RoutedAIConfig).route;
  if (entry) {
    const own = route?.entrySources?.[`${entry.provider}/${entry.model}`];
    if (own) return own;
  }
  return route?.source ?? null;
}

/** The route's failover budget, when the Super Admin saved one. */
export function routeFailoverOf(aiConfig: AIConfig): FailoverBudget | null {
  return (aiConfig as RoutedAIConfig).route?.failover ?? null;
}
