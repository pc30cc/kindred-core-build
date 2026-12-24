/**
 * THE AI MODEL CATALOG — Core side (migration 307).
 *
 * One per-process SNAPSHOT of everything the routing needs: the decrypted
 * providers (providerStore.ts), the catalog (`ai_models`), which models have
 * an open price (`ai_rate_cards`), the routing (`app_runtime_config.
 * ai_model_routing`) and the persisted health (`ai_model_health`). It lives
 * 15 s and is dropped at once by cache scopes 'ai' and 'all' (every node,
 * through the cache bus), so a Super Admin change applies from the next
 * message. A read that fails leaves the snapshot in use.
 *
 * From it:
 *   - resolvePlatformChain(): the platform chain's usable entries, in order
 *     (docs/design/2026-12-16-ai-models.md §2.5 step 3, its entry filter);
 *     server/services/ai/routing.ts puts it between BYOK / the workspace's
 *     choice and the legacy row;
 *   - the Super Admin's writes (models, prices, routing), each validated
 *     ("no price, no route": 422 price_required), audited and published;
 *   - health persistence: a state change of a model or a provider is
 *     written to ai_model_health (at most once per entity per 30 s) and
 *     published as 'ai'.
 *
 * Before 307 every read answers `missing` (the resolver keeps the legacy
 * row) and every write throws AiMigrationRequiredError (409).
 *
 * Runbook: docs/operations/AI_MODELS.md.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { onInvalidate, publishCacheInvalidation } from '../../lib/cacheBus.js';
import { readRows } from '../../lib/pagedRows.js';
import { redactSecrets } from '../../lib/redactSecrets.js';
import { insertAuditLogRows } from '../auditLog.js';
import { getBillingMode } from '../ai-billing/mode.js';
import { resetRateCache, resolveFx } from '../ai-billing/rates.js';
import { getPlatformEdition, getPlatformRegionMode } from '../platformRegion.js';
import { aiWalletRate } from '../billing/account/aiPacks.js';
import { currencyForEditionRegion } from '../../../shared/edition.js';
import {
  AiMigrationRequiredError,
  isAiCatalogSchemaMissing,
  loadProviderSecrets,
  providerAiConfig,
  providerUsable,
  readLegacyRow,
  type ProviderSecretRow,
} from './providerStore.js';
import {
  catalogProvider,
  effectiveLifecycle,
  isCatalogProvider,
  isValidModelId,
  modelKindOf,
  suggestedModel,
  SUGGESTED_MODELS,
  type ModelCapabilities,
  type ModelLifecycle,
} from '../../../shared/ai/modelCatalog.js';
import {
  AI_MODEL_ROUTING_KEY,
  parseRoutingInput,
  readStoredRouting,
  type AiModelRouting,
  type FailoverBudget,
  type RouteRef,
} from '../../../shared/ai/modelRouting.js';
import type { AIConfig } from '../../../shared/ai/types.js';

// ─── Types ───────────────────────────────────────────────────────────────

export interface CatalogModelRow {
  provider: string;
  model_key: string;
  display_name: string | null;
  is_active: boolean;
  lifecycle: ModelLifecycle;
  selectable: boolean;
  workspace_selectable: boolean;
  capabilities: ModelCapabilities;
  source: string;
  provider_seen_at: string | null;
}

export interface OpenPrice {
  rateCardId: string;
  version: number;
  currency: string;
  effectiveFrom: string | null;
  /** USD per 1M tokens, as stored (decimal strings). */
  input: string | null;
  output: string | null;
  cachedInput: string | null;
  embedding: string | null;
}

export type HealthState = 'ok' | 'cooling' | 'dead';

export interface HealthRow {
  provider: string;
  model_key: string;
  state: HealthState;
  failure_class: string | null;
  cooldown_until: string | null;
  consecutive_failures: number;
  last_error: string | null;
  last_failure_at: string | null;
  last_success_at: string | null;
  updated_at: string | null;
}

export interface CatalogSnapshot {
  status: 'ok' | 'missing' | 'error';
  providers: Map<string, ProviderSecretRow>;
  models: Map<string, CatalogModelRow>;
  prices: Map<string, OpenPrice>;
  routing: AiModelRouting | null;
  health: Map<string, HealthRow>;
}

export const modelKey = (provider: string, model: string): string => `${provider}\u0000${model}`;

const MODEL_COLUMNS = 'id, provider, model_key, display_name, is_active, lifecycle, selectable, workspace_selectable, capabilities, source, provider_seen_at';
const HEALTH_COLUMNS = 'provider, model_key, state, failure_class, cooldown_until, consecutive_failures, last_error, last_failure_at, last_success_at, updated_at';

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

/** A chat model is priced with an open card holding INPUT and OUTPUT; an embedding model with EMBEDDING_TOKENS. */
export function isPriced(price: OpenPrice | undefined | null, kind: 'chat' | 'embedding' = 'chat'): boolean {
  if (!price) return false;
  return kind === 'embedding' ? price.embedding !== null : price.input !== null && price.output !== null;
}

// ─── Reads ───────────────────────────────────────────────────────────────

/** Every model of the catalog, by provider and id; page by page (an aggregator lists hundreds, and one read stops at 1000 rows). */
export async function readCatalogModels(config: ServerConfig): Promise<CatalogModelRow[]> {
  const { data, error } = await readRows<Record<string, unknown>>((from, to) =>
    getServiceClient(config).from('ai_models').select(MODEL_COLUMNS).order('provider').order('model_key').range(from, to));
  if (error) {
    if (isAiCatalogSchemaMissing(error)) throw new AiMigrationRequiredError();
    throw new Error(`ai_models_read_failed: ${error.message}`);
  }
  return data.map((r) => ({
    provider: String(r.provider),
    model_key: String(r.model_key),
    display_name: (r.display_name as string | null) ?? null,
    is_active: r.is_active !== false,
    lifecycle: (['active', 'deprecated', 'retired'].includes(String(r.lifecycle)) ? r.lifecycle : 'active') as ModelLifecycle,
    selectable: r.selectable === true,
    workspace_selectable: r.workspace_selectable === true,
    capabilities: asObject(r.capabilities) as ModelCapabilities,
    source: String(r.source ?? 'rate_card'),
    provider_seen_at: (r.provider_seen_at as string | null) ?? null,
  }));
}

export async function readOpenPrices(config: ServerConfig): Promise<Map<string, OpenPrice>> {
  const { data, error } = await getServiceClient(config)
    .from('ai_rate_cards')
    .select('id, provider, model_key, currency, version, effective_from, ai_rate_card_components(component_type, unit_amount, per_units)')
    .is('effective_to', null);
  if (error) throw new Error(`ai_rate_cards_read_failed: ${error.message}`);
  const out = new Map<string, OpenPrice>();
  for (const card of (data ?? []) as Array<Record<string, unknown>>) {
    const comps = (card.ai_rate_card_components ?? []) as Array<{ component_type: string; unit_amount: unknown; per_units: unknown }>;
    // Every value shown and compared is USD per 1M tokens.
    const per1M = (type: string): string | null => {
      const c = comps.find((x) => x.component_type === type);
      if (!c) return null;
      const amount = Number(c.unit_amount);
      const per = Number(c.per_units || 1_000_000);
      if (!Number.isFinite(amount) || !Number.isFinite(per) || per <= 0) return null;
      return per === 1_000_000 ? String(c.unit_amount) : String((amount * 1_000_000) / per);
    };
    if (String(card.currency || 'USD').toUpperCase() !== 'USD') continue;
    out.set(modelKey(String(card.provider), String(card.model_key)), {
      rateCardId: String(card.id),
      version: Number(card.version) || 1,
      currency: 'USD',
      effectiveFrom: (card.effective_from as string | null) ?? null,
      input: per1M('INPUT_TOKENS'),
      output: per1M('OUTPUT_TOKENS'),
      cachedInput: per1M('CACHED_INPUT_TOKENS'),
      embedding: per1M('EMBEDDING_TOKENS'),
    });
  }
  return out;
}

export async function readRouting(config: ServerConfig): Promise<AiModelRouting | null> {
  const { data, error } = await getServiceClient(config)
    .from('app_runtime_config').select('value').eq('key', AI_MODEL_ROUTING_KEY).maybeSingle();
  if (error) throw new Error(`ai_routing_read_failed: ${error.message}`);
  return readStoredRouting((data as { value?: unknown } | null)?.value ?? null);
}

export async function readHealthRows(config: ServerConfig): Promise<HealthRow[]> {
  const { data, error } = await getServiceClient(config).from('ai_model_health').select(HEALTH_COLUMNS);
  if (error) {
    if (isAiCatalogSchemaMissing(error)) throw new AiMigrationRequiredError();
    throw new Error(`ai_model_health_read_failed: ${error.message}`);
  }
  return (data ?? []) as HealthRow[];
}

// ─── Snapshot ────────────────────────────────────────────────────────────

const SNAPSHOT_TTL_MS = 15_000;
/** After a failed read: long enough to spare a database in trouble, short enough to be no outage of ours. */
const SNAPSHOT_RETRY_MS = 2_000;
let snapshot: CatalogSnapshot | null = null;
let freshUntil = 0;
let loading: Promise<CatalogSnapshot> | null = null;
let generation = 0;

/** Drop this process's snapshot (cache scopes 'ai' and 'all'; tests). */
export function resetCatalogSnapshot(): void {
  snapshot = null;
  loading = null;
  generation += 1;
}

// The rate memo (ai-billing/rates.ts) and the billing mode listen to 'ai'
// themselves.
onInvalidate('ai', () => resetCatalogSnapshot());

function emptySnapshot(status: CatalogSnapshot['status']): CatalogSnapshot {
  return { status, providers: new Map(), models: new Map(), prices: new Map(), routing: null, health: new Map() };
}

async function loadSnapshot(config: ServerConfig): Promise<CatalogSnapshot> {
  const providers = await loadProviderSecrets(config);
  if (providers.status === 'missing') return emptySnapshot('missing');
  if (providers.status === 'error') return emptySnapshot('error');
  try {
    const [models, prices, routing, health] = await Promise.all([
      readCatalogModels(config),
      readOpenPrices(config),
      readRouting(config),
      readHealthRows(config),
    ]);
    return {
      status: 'ok',
      providers: new Map(providers.rows.map((p) => [p.provider, p])),
      models: new Map(models.map((m) => [modelKey(m.provider, m.model_key), m])),
      prices,
      routing,
      health: new Map(health.map((h) => [modelKey(h.provider, h.model_key), h])),
    };
  } catch (err) {
    if (err instanceof AiMigrationRequiredError) return emptySnapshot('missing');
    console.warn('[ai] catalog snapshot failed:', err instanceof Error ? err.message : err);
    return emptySnapshot('error');
  }
}

/**
 * The process's catalog snapshot (15 s; dropped by cache scopes 'ai' / 'all').
 * A read that failed never replaces what was read before: that stays in use
 * and is read again after 2 s. Without one, the answer is 'error' for as long.
 */
export async function getCatalogSnapshot(config: ServerConfig): Promise<CatalogSnapshot> {
  if (snapshot && Date.now() < freshUntil) return snapshot;
  if (!loading) {
    const gen = generation;
    loading = loadSnapshot(config).then((s) => {
      // An invalidation during the load wins: do not keep a stale copy.
      if (gen !== generation) return s;
      if (s.status !== 'error' || !snapshot) snapshot = s;
      freshUntil = Date.now() + (s.status === 'error' ? SNAPSHOT_RETRY_MS : SNAPSHOT_TTL_MS);
      return snapshot;
    }).finally(() => { if (gen === generation) loading = null; });
  }
  return loading;
}

// ─── Platform chain (§2.5 step 3) ─────────────────────────────────────────

export interface RouteNeeds {
  json?: boolean;
  tools?: boolean;
}

export interface ChainEntry {
  ref: RouteRef;
  config: AIConfig;
  /** Skipped for health only (kept as the last resort below). */
  coolingUntil: number | null;
}

export type ChainSkipReason =
  | 'provider_unusable' | 'model_unknown' | 'model_disabled' | 'model_retired'
  | 'capability' | 'unpriced' | 'dead' | 'cooling';

function today(): string {
  return new Date().toISOString().slice(0, 10);
}

/** The model's lifecycle today (a suggestion's shutdown day counts). */
export function lifecycleOf(row: CatalogModelRow): ModelLifecycle {
  const s = suggestedModel(row.provider, row.model_key);
  return effectiveLifecycle(row.lifecycle, s?.retiresAt, today());
}

function capabilityOk(row: CatalogModelRow, needs: RouteNeeds): boolean {
  const meta = catalogProvider(row.provider);
  const caps = row.capabilities ?? {};
  if (needs.json && (caps.json === false || (caps.json === undefined && meta?.json === false))) return false;
  if (needs.tools && (caps.tools === false || (caps.tools === undefined && meta?.tools === false))) return false;
  return true;
}

/** Health of a model: its own row, or its provider's ('*'). Dead beats cooling. */
export function healthVerdict(snap: CatalogSnapshot, ref: RouteRef, now = Date.now()): { state: 'ok' | 'cooling' | 'dead'; until: number | null } {
  let verdict: { state: 'ok' | 'cooling' | 'dead'; until: number | null } = { state: 'ok', until: null };
  for (const row of [snap.health.get(modelKey(ref.provider, ref.model)), snap.health.get(modelKey(ref.provider, '*'))]) {
    if (!row || row.state === 'ok') continue;
    const until = row.cooldown_until ? Date.parse(row.cooldown_until) : NaN;
    if (!Number.isFinite(until) || until <= now) continue;
    if (row.state === 'dead') return { state: 'dead', until };
    if (verdict.state === 'ok' || (verdict.until !== null && until > verdict.until)) verdict = { state: 'cooling', until };
  }
  return verdict;
}

/** Why a chain entry is not usable now, or null when it is (health aside: see `health`). */
export function entryProblem(
  snap: CatalogSnapshot,
  ref: RouteRef,
  needs: RouteNeeds,
  enforced: boolean,
): ChainSkipReason | null {
  if (!providerUsable(snap.providers.get(ref.provider))) return 'provider_unusable';
  const row = snap.models.get(modelKey(ref.provider, ref.model));
  if (!row) return 'model_unknown';
  if (!row.selectable || !row.is_active) return 'model_disabled';
  if (lifecycleOf(row) === 'retired') return 'model_retired';
  if (!capabilityOk(row, needs)) return 'capability';
  if (enforced && !isPriced(snap.prices.get(modelKey(ref.provider, ref.model)))) return 'unpriced';
  return null;
}

export interface EntryCapabilities {
  json: boolean;
  tools: boolean;
}

export interface PlatformChain {
  entries: AIConfig[];
  failover: FailoverBudget;
  skipped: Array<{ ref: RouteRef; reason: ChainSkipReason }>;
  /** Keyed `provider/model`: what each entry can do (the loop skips a misfit for a JSON or tools call). */
  capabilities: Record<string, EntryCapabilities>;
}

/** What one catalog model can do (its own capabilities, else its provider's). */
export function capabilitiesOfModel(snap: CatalogSnapshot, ref: RouteRef): EntryCapabilities {
  return capabilitiesOf(snap.models.get(modelKey(ref.provider, ref.model)), ref.provider);
}

function capabilitiesOf(row: CatalogModelRow | undefined, provider: string): EntryCapabilities {
  const meta = catalogProvider(provider);
  const caps = row?.capabilities ?? {};
  return {
    json: caps.json ?? meta?.json ?? true,
    tools: caps.tools ?? meta?.tools ?? true,
  };
}

/**
 * The platform chain's usable entries, in order, or null when 307 is
 * missing, no routing is saved or nothing in it is usable (the caller then
 * uses the legacy row). If health alone ruled out every entry, the entry
 * whose cooldown ends first is kept: health never leaves zero attempts.
 * `exclude` drops one model (a workspace's choice already at the head).
 */
export async function resolvePlatformChain(
  config: ServerConfig,
  needs: RouteNeeds = {},
  opts: { exclude?: RouteRef | null } = {},
): Promise<PlatformChain | null> {
  const snap = await getCatalogSnapshot(config);
  if (snap.status !== 'ok' || !snap.routing || snap.routing.chain.length === 0) return null;
  let enforced = true;
  try {
    enforced = (await getBillingMode(config)) === 'ENFORCED';
  } catch {
    enforced = true;
  }
  const entries: AIConfig[] = [];
  const skipped: PlatformChain['skipped'] = [];
  let bestCooling: { ref: RouteRef; until: number } | null = null;
  for (const ref of snap.routing.chain) {
    if (opts.exclude && opts.exclude.provider === ref.provider && opts.exclude.model === ref.model) continue;
    const problem = entryProblem(snap, ref, needs, enforced);
    if (problem) {
      skipped.push({ ref, reason: problem });
      continue;
    }
    const health = healthVerdict(snap, ref);
    if (health.state !== 'ok') {
      skipped.push({ ref, reason: health.state });
      if (health.until !== null && (!bestCooling || health.until < bestCooling.until)) bestCooling = { ref, until: health.until };
      continue;
    }
    entries.push(providerAiConfig(snap.providers.get(ref.provider)!, ref.model));
  }
  if (!entries.length && bestCooling) {
    entries.push(providerAiConfig(snap.providers.get(bestCooling.ref.provider)!, bestCooling.ref.model));
  }
  if (!entries.length) return null;
  const capabilities: Record<string, EntryCapabilities> = {};
  for (const e of entries) capabilities[`${e.provider}/${e.model}`] = capabilitiesOf(snap.models.get(modelKey(e.provider, e.model)), e.provider);
  return { entries, failover: snap.routing.failover, skipped, capabilities };
}

/**
 * The embedding provider (§2.14): the routing's `embedding` entry on a usable
 * provider, or null (retrieval then falls back to keywords, as before, and
 * the caller may still use the legacy key). Never failed over: stored
 * vectors and `embedding_model` must match.
 */
export async function resolvePlatformEmbedding(config: ServerConfig): Promise<{
  provider: string; apiKey: string; model: string; baseUrl?: string; orgId?: string; endpointScope: 'platform';
} | null> {
  const snap = await getCatalogSnapshot(config);
  const ref = snap.status === 'ok' ? snap.routing?.embedding : null;
  if (!ref) return null;
  const row = snap.providers.get(ref.provider);
  if (!providerUsable(row) || !catalogProvider(ref.provider)?.embeddings) return null;
  const cfg = providerAiConfig(row!, ref.model);
  return {
    provider: cfg.provider,
    apiKey: cfg.apiKey,
    model: cfg.model,
    ...(cfg.baseUrl ? { baseUrl: cfg.baseUrl } : {}),
    ...(cfg.orgId ? { orgId: cfg.orgId } : {}),
    endpointScope: 'platform',
  };
}

// ─── Writes ──────────────────────────────────────────────────────────────

export type CatalogWriteResult<T = Record<string, never>> =
  | ({ ok: true } & T)
  | { ok: false; status: number; error: string; field?: string; detail?: Record<string, unknown> };

async function audit(config: ServerConfig, action: string, actorId: string, newValue: Record<string, unknown>, oldValue: Record<string, unknown> | null = null): Promise<void> {
  const { error } = await insertAuditLogRows(config, getServiceClient(config), {
    workspace_id: null,
    user_id: actorId,
    action,
    entity_type: action.startsWith('admin.ai_routing') ? 'app_runtime_config' : 'ai_models',
    entity_id: null,
    old_value: oldValue,
    new_value: newValue,
  });
  if (error) console.warn(`[ai] ${action} was saved but not audited:`, error.message);
}

async function readModel(config: ServerConfig, provider: string, model: string): Promise<CatalogModelRow | null> {
  const { data, error } = await getServiceClient(config)
    .from('ai_models').select(MODEL_COLUMNS).eq('provider', provider).eq('model_key', model).maybeSingle();
  if (error) {
    if (isAiCatalogSchemaMissing(error)) throw new AiMigrationRequiredError();
    throw new Error(error.message);
  }
  if (!data) return null;
  const r = data as Record<string, unknown>;
  return {
    provider: String(r.provider), model_key: String(r.model_key), display_name: (r.display_name as string | null) ?? null,
    is_active: r.is_active !== false, lifecycle: (r.lifecycle as ModelLifecycle) ?? 'active', selectable: r.selectable === true,
    workspace_selectable: r.workspace_selectable === true, capabilities: asObject(r.capabilities) as ModelCapabilities,
    source: String(r.source ?? 'rate_card'), provider_seen_at: (r.provider_seen_at as string | null) ?? null,
  };
}

export async function openPriceOf(config: ServerConfig, provider: string, model: string): Promise<OpenPrice | null> {
  return (await readOpenPrices(config)).get(modelKey(provider, model)) ?? null;
}

/**
 * Whether a customer price can be worked out at all: the open USD→IRR rate,
 * the global sell multiplier and, outside Iran, the wallet rate of the
 * region's currency. Without them the screens read "price incomplete", and
 * no model may be turned on or routed (422 price_incomplete): it would be
 * charged at a price nobody saw. Throws EditionUnavailableError (503) when
 * the edition cannot be read.
 */
export async function customerPriceComplete(config: ServerConfig): Promise<boolean> {
  const edition = await getPlatformEdition(config);
  let regionMode: unknown = null;
  try {
    regionMode = await getPlatformRegionMode(config);
  } catch {
    regionMode = null;
  }
  const [fx, policy] = await Promise.all([
    resolveFx(config, 'USD', 'IRR'),
    getServiceClient(config).from('ai_sell_policies').select('multiplier').eq('scope', 'GLOBAL').is('effective_to', null).maybeSingle(),
  ]);
  const multiplier = Number((policy.data as { multiplier?: unknown } | null)?.multiplier);
  if (!fx?.rate || !(Number(fx.rate) > 0) || !(multiplier > 0)) return false;
  const currency = currencyForEditionRegion(edition, regionMode);
  return currency === 'IRR' || (await aiWalletRate(config, currency)) !== null;
}

export interface ModelInput {
  displayName?: unknown;
  selectable?: unknown;
  workspaceSelectable?: unknown;
  lifecycle?: unknown;
  capabilities?: unknown;
  /** Create the row when it does not exist ("Add model by id"). */
  create?: unknown;
}

function readCapabilities(value: unknown): ModelCapabilities | null {
  const r = asObject(value);
  if (value !== undefined && (value === null || typeof value !== 'object' || Array.isArray(value))) return null;
  const out: ModelCapabilities = {};
  for (const k of ['json', 'tools', 'reasoning'] as const) {
    if (r[k] === undefined) continue;
    if (typeof r[k] !== 'boolean') return null;
    out[k] = r[k] as boolean;
  }
  for (const k of ['context_window', 'max_output'] as const) {
    if (r[k] === undefined || r[k] === null) continue;
    const n = Number(r[k]);
    if (!Number.isInteger(n) || n <= 0 || n > 100_000_000) return null;
    out[k] = n;
  }
  return out;
}

/**
 * Saves a model's catalog row. Enabling it (or offering it to workspaces)
 * needs an open price ("no price, no route": 422 price_required) and a
 * lifecycle other than retired; a model in the routing chain cannot be
 * disabled or retired (409 in_routing: take it out of the chain first).
 */
export async function saveModel(
  config: ServerConfig,
  provider: string,
  model: string,
  input: ModelInput,
  actor: { userId: string },
): Promise<CatalogWriteResult<{ changed: string[]; publishAll: boolean }>> {
  if (!isCatalogProvider(provider)) return { ok: false, status: 400, error: 'unknown_provider', field: 'provider' };
  if (!isValidModelId(model)) return { ok: false, status: 400, error: 'invalid_model', field: 'model' };
  const before = await readModel(config, provider, model);
  if (!before && input.create !== true) return { ok: false, status: 404, error: 'model_not_found' };

  const patch: Record<string, unknown> = {};
  const changed: string[] = [];
  if (input.displayName !== undefined) {
    if (input.displayName !== null && (typeof input.displayName !== 'string' || input.displayName.trim().length > 120)) {
      return { ok: false, status: 400, error: 'invalid_field', field: 'displayName' };
    }
    const v = typeof input.displayName === 'string' && input.displayName.trim() ? input.displayName.trim() : null;
    if ((before?.display_name ?? null) !== v) changed.push('display_name');
    patch.display_name = v;
  }
  for (const [field, column] of [['selectable', 'selectable'], ['workspaceSelectable', 'workspace_selectable']] as const) {
    if (input[field] === undefined) continue;
    if (typeof input[field] !== 'boolean') return { ok: false, status: 400, error: 'invalid_field', field };
    if (!!before?.[column] !== input[field]) changed.push(column);
    patch[column] = input[field];
  }
  if (input.lifecycle !== undefined) {
    if (!['active', 'deprecated', 'retired'].includes(String(input.lifecycle))) return { ok: false, status: 400, error: 'invalid_field', field: 'lifecycle' };
    if ((before?.lifecycle ?? 'active') !== input.lifecycle) changed.push('lifecycle');
    patch.lifecycle = input.lifecycle;
  }
  if (input.capabilities !== undefined) {
    const caps = readCapabilities(input.capabilities);
    if (!caps) return { ok: false, status: 400, error: 'invalid_field', field: 'capabilities' };
    changed.push('capabilities');
    patch.capabilities = caps;
  }

  const next = {
    selectable: patch.selectable !== undefined ? !!patch.selectable : !!before?.selectable,
    workspace_selectable: patch.workspace_selectable !== undefined ? !!patch.workspace_selectable : !!before?.workspace_selectable,
    lifecycle: (patch.lifecycle ?? before?.lifecycle ?? 'active') as ModelLifecycle,
  };
  if (next.workspace_selectable && !next.selectable) return { ok: false, status: 422, error: 'model_not_enabled', field: 'workspaceSelectable' };
  const turningOn = (next.selectable && !before?.selectable) || (next.workspace_selectable && !before?.workspace_selectable);
  if (turningOn) {
    if (!(await customerPriceComplete(config))) return { ok: false, status: 422, error: 'price_incomplete' };
    const suggestion = suggestedModel(provider, model);
    if (next.lifecycle === 'retired' || effectiveLifecycle(next.lifecycle, suggestion?.retiresAt, today()) === 'retired') {
      return { ok: false, status: 422, error: 'model_retired' };
    }
    const kind = modelKindOf(provider, model);
    if (!isPriced(await openPriceOf(config, provider, model), kind)) return { ok: false, status: 422, error: 'price_required' };
  }
  const leavingRoute = (before?.selectable && !next.selectable) || (next.lifecycle === 'retired' && before?.lifecycle !== 'retired');
  if (leavingRoute) {
    const routing = await readRouting(config);
    if (routing?.chain.some((r) => r.provider === provider && r.model === model)) {
      return { ok: false, status: 409, error: 'in_routing' };
    }
  }

  const sb = getServiceClient(config);
  const now = new Date().toISOString();
  const { error } = before
    ? (Object.keys(patch).length ? await sb.from('ai_models').update({ ...patch, updated_at: now }).eq('provider', provider).eq('model_key', model) : { error: null })
    : await sb.from('ai_models').insert({ provider, model_key: model, source: 'manual', ...patch, updated_at: now });
  if (error) {
    if (isAiCatalogSchemaMissing(error)) throw new AiMigrationRequiredError();
    return { ok: false, status: 500, error: 'storage_error' };
  }
  if (!before) changed.push('created');
  await audit(config, 'admin.ai_model.changed', actor.userId, { provider, model, changed_fields: [...changed].sort() });
  // Enabling/disabling a model can change whether the AI is ready, which the
  // widget snapshot caches: flush everything. A rename or capability edit
  // only touches the AI snapshot.
  const publishAll = changed.includes('selectable') || changed.includes('lifecycle') || changed.includes('workspace_selectable');
  publishCacheInvalidation(publishAll ? ['all'] : ['ai']);
  return { ok: true, changed, publishAll };
}

const PRICE_RE = /^\d{1,6}(\.\d{1,12})?$/;

export interface PriceInput {
  input?: unknown;
  output?: unknown;
  cachedInput?: unknown;
  embedding?: unknown;
  notes?: unknown;
}

/**
 * Publishes a new rate-card version for a model (USD per 1M tokens) through
 * the existing ai_publish_rate_card: the old version is closed, the new one
 * opened, its ai_billing_audit_log row written. Then cache scope 'ai', so
 * every node drops its rate memo at once. The pricing tables stay
 * append-only: a price is never edited in place.
 */
export async function publishModelPrice(
  config: ServerConfig,
  provider: string,
  model: string,
  input: PriceInput,
  actor: { userId: string },
): Promise<CatalogWriteResult<{ rateCardId: string }>> {
  if (!isCatalogProvider(provider)) return { ok: false, status: 400, error: 'unknown_provider', field: 'provider' };
  if (!isValidModelId(model)) return { ok: false, status: 400, error: 'invalid_model', field: 'model' };
  const components: Array<{ component_type: string; unit: string; unit_amount: string; per_units: string }> = [];
  const take = (field: keyof PriceInput, type: string, required: boolean): string | null => {
    const raw = input[field];
    if (raw === undefined || raw === null || raw === '') {
      if (required) return 'missing';
      return null;
    }
    const s = String(raw).trim();
    if (!PRICE_RE.test(s)) return 'invalid';
    components.push({ component_type: type, unit: 'TOKEN', unit_amount: s, per_units: '1000000' });
    return null;
  };
  const isEmbedding = input.embedding !== undefined && input.embedding !== null && input.embedding !== '';
  const checks: Array<[keyof PriceInput, string, boolean]> = isEmbedding
    ? [['embedding', 'EMBEDDING_TOKENS', true]]
    : [['input', 'INPUT_TOKENS', true], ['output', 'OUTPUT_TOKENS', true], ['cachedInput', 'CACHED_INPUT_TOKENS', false]];
  for (const [field, type, required] of checks) {
    const problem = take(field, type, required);
    if (problem) return { ok: false, status: 400, error: problem === 'missing' ? 'missing_field' : 'invalid_field', field };
  }
  if (input.notes !== undefined && input.notes !== null && (typeof input.notes !== 'string' || input.notes.length > 500)) {
    return { ok: false, status: 400, error: 'invalid_field', field: 'notes' };
  }
  const before = await openPriceOf(config, provider, model);
  const { data, error } = await getServiceClient(config).rpc('ai_publish_rate_card', {
    p_provider: provider,
    p_model_key: model,
    p_currency: 'USD',
    p_components: components,
    p_actor: actor.userId,
    p_notes: typeof input.notes === 'string' && input.notes.trim() ? input.notes.trim() : 'super_admin_ai_models',
  });
  if (error) return { ok: false, status: 500, error: 'storage_error' };
  await audit(config, 'admin.ai_model.price_published', actor.userId,
    { provider, model, rate_card_id: data, components: components.map((c) => ({ type: c.component_type, usd_per_1m: c.unit_amount })) },
    before ? { rate_card_id: before.rateCardId, version: before.version, input: before.input, output: before.output, embedding: before.embedding } : null);
  resetRateCache();
  publishCacheInvalidation(['ai']);
  return { ok: true, rateCardId: String(data) };
}

/**
 * "Import suggestions": the catalog's known models (shared/ai/
 * modelCatalog.ts) added to ai_models, NOT enabled and WITHOUT a price (the
 * Super Admin confirms each price). An existing row is left as it is, except
 * that a suggestion the vendor has retired marks it retired (when it is not
 * in the chain).
 */
export async function importSuggestions(
  config: ServerConfig,
  provider: string | null,
  actor: { userId: string },
): Promise<CatalogWriteResult<{ added: string[] }>> {
  if (provider !== null && !isCatalogProvider(provider)) return { ok: false, status: 400, error: 'unknown_provider', field: 'provider' };
  const existing = new Set((await readCatalogModels(config)).map((m) => modelKey(m.provider, m.model_key)));
  const rows = SUGGESTED_MODELS
    .filter((m) => (provider ? m.provider === provider : true) && !existing.has(modelKey(m.provider, m.id)))
    .map((m) => ({
      provider: m.provider, model_key: m.id, display_name: m.displayName, lifecycle: m.lifecycle,
      capabilities: m.capabilities, source: 'catalog', selectable: false, workspace_selectable: false,
    }));
  if (rows.length) {
    const { error } = await getServiceClient(config).from('ai_models').insert(rows);
    if (error) {
      if (isAiCatalogSchemaMissing(error)) throw new AiMigrationRequiredError();
      return { ok: false, status: 500, error: 'storage_error' };
    }
  }
  const added = rows.map((r) => `${r.provider}/${r.model_key}`);
  await audit(config, 'admin.ai_model.suggestions_imported', actor.userId, { provider, added });
  publishCacheInvalidation(['ai']);
  return { ok: true, added };
}

/**
 * Records a provider's model list from "Sync models": new ids are added (not
 * enabled, no price), every listed one gets provider_seen_at. Ids the
 * provider no longer lists keep their row: the screen and the nightly check
 * flag them ("not listed by the provider").
 */
export async function recordSyncedModels(
  config: ServerConfig,
  provider: string,
  models: Array<{ id: string; displayName?: string; contextWindow?: number; maxOutput?: number; kind?: string }>,
  /** The sync's one moment: provider_seen_at and the provider's models_synced_at must be equal (catalogSync.ts). */
  now: string = new Date().toISOString(),
): Promise<{ added: number; seen: number }> {
  const existing = new Set((await readCatalogModels(config)).filter((m) => m.provider === provider).map((m) => m.model_key));
  // A list may name a model twice; its first entry is the one kept.
  const listed = new Map<string, (typeof models)[number]>();
  for (const m of models) if (isValidModelId(m.id) && !listed.has(m.id)) listed.set(m.id, m);
  const valid = [...listed.values()].slice(0, 2000);
  const fresh = valid.filter((m) => !existing.has(m.id)).map((m) => {
    const caps: ModelCapabilities = {};
    if (Number.isInteger(m.contextWindow) && (m.contextWindow as number) > 0) caps.context_window = m.contextWindow;
    if (Number.isInteger(m.maxOutput) && (m.maxOutput as number) > 0) caps.max_output = m.maxOutput;
    return {
      provider, model_key: m.id, display_name: m.displayName && m.displayName.length <= 120 ? m.displayName : null,
      source: 'sync', provider_seen_at: now, capabilities: caps,
    };
  });
  const sb = getServiceClient(config);
  if (fresh.length) {
    const { error } = await sb.from('ai_models').insert(fresh);
    if (error) throw new Error(`ai_models_sync_failed: ${error.message}`);
  }
  const seen = valid.filter((m) => existing.has(m.id)).map((m) => m.id);
  for (let i = 0; i < seen.length; i += 200) {
    const { error } = await sb.from('ai_models').update({ provider_seen_at: now }).eq('provider', provider).in('model_key', seen.slice(i, i + 200));
    if (error) throw new Error(`ai_models_sync_failed: ${error.message}`);
  }
  publishCacheInvalidation(['ai']);
  return { added: fresh.length, seen: seen.length };
}

/** Why a chain entry cannot be saved, for the 422 answer. */
async function routingProblems(config: ServerConfig, value: { chain: RouteRef[]; embedding: RouteRef | null }): Promise<CatalogWriteResult | null> {
  const providers = await loadProviderSecrets(config);
  if (providers.status === 'missing') throw new AiMigrationRequiredError();
  if (providers.status === 'error') return { ok: false, status: 500, error: 'storage_error' };
  const byProvider = new Map(providers.rows.map((p) => [p.provider, p]));
  const models = new Map((await readCatalogModels(config)).map((m) => [modelKey(m.provider, m.model_key), m]));
  const prices = await readOpenPrices(config);
  for (let i = 0; i < value.chain.length; i++) {
    const ref = value.chain[i];
    const field = `chain.${i}`;
    if (!providerUsable(byProvider.get(ref.provider))) return { ok: false, status: 422, error: 'provider_not_enabled', field };
    const row = models.get(modelKey(ref.provider, ref.model));
    if (!row || !row.selectable) return { ok: false, status: 422, error: 'model_not_enabled', field };
    if (lifecycleOf(row) === 'retired') return { ok: false, status: 422, error: 'model_retired', field };
    if (!isPriced(prices.get(modelKey(ref.provider, ref.model)))) return { ok: false, status: 422, error: 'price_required', field };
  }
  if (value.embedding) {
    if (!providerUsable(byProvider.get(value.embedding.provider))) return { ok: false, status: 422, error: 'provider_not_enabled', field: 'embedding' };
    if (!isPriced(prices.get(modelKey(value.embedding.provider, value.embedding.model)), 'embedding')) {
      return { ok: false, status: 422, error: 'price_required', field: 'embedding' };
    }
  }
  return null;
}

export type LegacyMirror = 'updated' | 'unchanged' | 'no_legacy_row' | 'no_legacy_provider_in_chain' | 'failed';

const MIRROR_ATTEMPTS = 3;

/**
 * Owner decision 7 (2026-12-16): the workers that build AI calls without
 * this snapshot (Intelligence 17, Regression 22 and RESPOK's twins) cannot
 * decrypt the new keys yet and read the legacy plaintext
 * `default_ai_provider`. So the routing save mirrors the chain into it: the
 * first chain entry on the legacy row's own provider (the head, whenever the
 * head is on that provider) becomes its model, so those apps use the same
 * model as the rest. Only `model` is written; the provider and its
 * plaintext key are left as they are (no new plaintext key is ever written),
 * and the row's shape (nested or flat) is kept.
 *
 * The write replaces only the row it was made from (compare-and-set on
 * updated_at): one changed meanwhile is read again, and an unread one is
 * never written. The routing is saved by then, so a failure is reported
 * ('failed'), not thrown.
 */
async function mirrorLegacyHead(config: ServerConfig, chain: RouteRef[]): Promise<{ mirror: LegacyMirror; model?: string; previousModel?: string | null }> {
  let previousModel: string | null | undefined;
  try {
    for (let attempt = 0; attempt < MIRROR_ATTEMPTS; attempt += 1) {
      const row = await readLegacyRow(config);
      if (!row) return { mirror: 'no_legacy_row' };
      const { legacy, raw, updatedAt } = row;
      previousModel = legacy.model;
      const target = chain.find((r) => r.provider === legacy.provider);
      if (!target) return { mirror: 'no_legacy_provider_in_chain' };
      if (legacy.model === target.model) return { mirror: 'unchanged', model: target.model, previousModel };
      const value = legacy.nested
        ? { ...raw, config: { ...asObject(raw.config), model: target.model } }
        : { ...raw, model: target.model };
      const update = getServiceClient(config).from('app_runtime_config')
        .update({ value, updated_at: new Date().toISOString() })
        .eq('key', 'default_ai_provider');
      const { data, error } = await (updatedAt === null ? update.is('updated_at', null) : update.eq('updated_at', updatedAt)).select('key');
      if (error) throw new Error(error.message);
      if (Array.isArray(data) && data.length > 0) return { mirror: 'updated', model: target.model, previousModel };
    }
    throw new Error('the row kept changing');
  } catch (err) {
    console.warn('[ai] routing saved, but the legacy default model was not mirrored:', err instanceof Error ? err.message : err);
    return { mirror: 'failed', model: previousModel ?? undefined, previousModel };
  }
}

/**
 * Saves the routing (PUT /api/admin/ai/routing): validated in shape
 * (shared/ai/modelRouting.ts) and against the catalog (every entry enabled,
 * on an enabled provider, not retired, priced), written in one upsert,
 * mirrored into the legacy row (decision 7), audited, and published as
 * 'all' (whether the AI is ready is a widget input). Applies from the next
 * message.
 */
export async function saveRouting(
  config: ServerConfig,
  input: unknown,
  actor: { userId: string },
): Promise<CatalogWriteResult<{ routing: AiModelRouting; legacyMirror: LegacyMirror }>> {
  const parsed = parseRoutingInput(input);
  if ('problem' in parsed) {
    const p = parsed.problem;
    return { ok: false, status: 400, error: p.code, ...('field' in p && p.field ? { field: p.field } : {}) };
  }
  if (!(await customerPriceComplete(config))) return { ok: false, status: 422, error: 'price_incomplete' };
  const problem = await routingProblems(config, parsed.value);
  if (problem) return problem as CatalogWriteResult<{ routing: AiModelRouting; legacyMirror: LegacyMirror }>;
  const before = await readRouting(config);
  const routing: AiModelRouting = {
    version: (before?.version ?? 0) + 1,
    ...parsed.value,
    updated_by: actor.userId,
    updated_at: new Date().toISOString(),
  };
  const { error } = await getServiceClient(config).from('app_runtime_config')
    .upsert({ key: AI_MODEL_ROUTING_KEY, value: routing, updated_at: routing.updated_at }, { onConflict: 'key' });
  if (error) return { ok: false, status: 500, error: 'storage_error' };
  const mirror = await mirrorLegacyHead(config, routing.chain);
  await audit(config, 'admin.ai_routing.changed', actor.userId,
    { version: routing.version, chain: routing.chain, embedding: routing.embedding, failover: routing.failover, legacy_mirror: mirror.mirror, legacy_model: mirror.model ?? null },
    before ? { version: before.version, chain: before.chain, embedding: before.embedding, failover: before.failover, legacy_model: mirror.previousModel ?? null } : null);
  publishCacheInvalidation(['all']);
  return { ok: true, routing, legacyMirror: mirror.mirror };
}

// ─── Health persistence (§2.7) ───────────────────────────────────────────

/**
 * What this process last WROTE (successfully) per entity: its state, the end
 * of its mark and when. Every write publishes 'ai' and makes every node
 * reload its catalog snapshot, so a model that flips cooling ⇄ ok on
 * alternate requests must not become a write and a cluster-wide reload per
 * request. The rule:
 *   - a repeat (the same state and the same end as last written) is not
 *     written;
 *   - a RECOVERY ('ok') and a DEAD mark are always written at once, never
 *     deferred: the other nodes must skip a dead model now, and a recovery
 *     left pending could be lost to a restart (every merge restarts the
 *     backend and the workers), leaving a healthy model marked for hours;
 *   - a mark renewed after it ran out (dead → expired → dead) is written at
 *     once: its cooldown_until moves;
 *   - any other mark (cooling, quota, auth) within HEALTH_WRITE_GAP_MS of
 *     this process's last write of the entity waits: the LATEST one is
 *     written once, at the gap's end (a trailing write). Losing it fails
 *     open (the model is tried), which is harmless. A trailing write never
 *     replaces a row another process wrote after ours (it is conditional on
 *     updated_at), and the backend flushes pending ones on shutdown;
 *   - a failed write is not remembered, so the next transition retries it.
 */
const HEALTH_WRITE_GAP_MS = 30_000;
const lastHealthWrite = new Map<string, { state: HealthState; until: number; at: number; iso: string }>();
const trailingHealthWrites = new Map<string, {
  timer: ReturnType<typeof setTimeout>;
  t: HealthTransition;
  due: number;
  config: ServerConfig;
}>();

function cancelTrailingWrite(key: string): void {
  const pending = trailingHealthWrites.get(key);
  if (pending) clearTimeout(pending.timer);
  trailingHealthWrites.delete(key);
}

export function resetHealthWriteThrottle(): void {
  for (const key of [...trailingHealthWrites.keys()]) cancelTrailingWrite(key);
  lastHealthWrite.clear();
}

/** Forgets what was written for a provider (model null) or one model: a Clear, here or from the bus. */
export function forgetHealthWrites(provider: string, model: string | null): void {
  const mine = (k: string) => k.startsWith(`${provider}\u0000`) && (model === null || k === modelKey(provider, model));
  for (const k of [...lastHealthWrite.keys()]) if (mine(k)) lastHealthWrite.delete(k);
  for (const k of [...trailingHealthWrites.keys()]) if (mine(k)) cancelTrailingWrite(k);
}

/** Writes every pending trailing write now (the backend's shutdown drain). */
export async function flushPendingHealthWrites(): Promise<void> {
  const pending = [...trailingHealthWrites.entries()];
  for (const [key] of pending) cancelTrailingWrite(key);
  await Promise.all(pending.map(([, p]) => writeHealthRow(p.config, p.t, (p.t.at ?? new Date()).getTime(), true)));
}

export interface HealthTransition {
  provider: string;
  /** '*' for the whole provider (a rejected key, an exhausted quota). */
  model: string;
  state: HealthState;
  failureClass?: string | null;
  cooldownUntil?: Date | null;
  consecutiveFailures?: number;
  lastError?: string | null;
  at?: Date;
}

/**
 * Writes a model's (or provider's) health on a change (see lastHealthWrite)
 * and publishes 'ai' so the other nodes skip a dead model at once.
 * Fire-and-forget: a failure is logged, never thrown (the in-process memory
 * still holds). A no-op before 307.
 */
export async function persistHealthTransition(config: ServerConfig, t: HealthTransition): Promise<boolean> {
  const key = modelKey(t.provider, t.model);
  const now = (t.at ?? new Date()).getTime();
  const until = t.state === 'ok' ? 0 : (t.cooldownUntil?.getTime() ?? 0);
  const last = lastHealthWrite.get(key);
  if (last && last.state === t.state && until === last.until) {
    // Back to exactly what the row already says: a pending trailing write is moot.
    cancelTrailingWrite(key);
    return false;
  }
  const renewal = !!last && last.state !== 'ok' && t.state !== 'ok' && last.until <= now && until > last.until;
  const atOnce = !last || t.state === 'ok' || t.state === 'dead' || renewal || now - last.at >= HEALTH_WRITE_GAP_MS;
  if (!atOnce) {
    // Within the gap: keep only the latest mark, written at the gap's end.
    const due = last.at + HEALTH_WRITE_GAP_MS;
    const pending = trailingHealthWrites.get(key);
    if (pending) {
      pending.t = t;
    } else {
      const timer = setTimeout(() => {
        const latest = trailingHealthWrites.get(key);
        trailingHealthWrites.delete(key);
        if (!latest) return;
        void writeHealthRow(latest.config, latest.t, Math.max(latest.due, (latest.t.at ?? new Date()).getTime()), true);
      }, Math.max(0, due - now));
      if (typeof (timer as { unref?: () => void }).unref === 'function') (timer as { unref: () => void }).unref();
      trailingHealthWrites.set(key, { timer, t, due, config });
    }
    return false;
  }
  cancelTrailingWrite(key);
  return writeHealthRow(config, t, now, false);
}

/**
 * One row write. What it writes is recorded in lastHealthWrite BEFORE the
 * write is awaited, so a transition arriving meanwhile (a recovery right
 * after a mark) compares against what is being written, not the older
 * state, and is not dropped as a repeat. Should the write fail, the record
 * goes back to what it was; should a deferred write be refused, it is
 * dropped: in both cases only while it is still this write's own entry
 * (compared by identity), so a newer write's record is never touched.
 *
 * A deferred (trailing) write is conditional: it replaces the row only while
 * its updated_at is not later than this process's last write of the entity
 * (read when the write starts), so a mark another process wrote since (a
 * model it found dead) is never overwritten by an older, deferred state.
 * With no row, or with no record of a write of ours to compare against, it
 * only inserts, never over an existing row.
 */
async function writeHealthRow(config: ServerConfig, t: HealthTransition, now: number, deferred: boolean): Promise<boolean> {
  const key = modelKey(t.provider, t.model);
  const until = t.state === 'ok' ? 0 : (t.cooldownUntil?.getTime() ?? 0);
  const iso = new Date(now).toISOString();
  const row: Record<string, unknown> = {
    provider: t.provider,
    model_key: t.model,
    state: t.state,
    failure_class: t.failureClass ?? null,
    cooldown_until: t.cooldownUntil ? t.cooldownUntil.toISOString() : null,
    consecutive_failures: Math.max(0, t.consecutiveFailures ?? 0),
    updated_at: iso,
  };
  if (t.state === 'ok') {
    row.last_success_at = iso;
  } else {
    row.last_failure_at = iso;
    row.last_error = t.lastError ? redactSecrets(t.lastError).slice(0, 1000) : null;
  }
  const prev = lastHealthWrite.get(key);
  const entry = { state: t.state, until, at: now, iso };
  lastHealthWrite.set(key, entry);
  const stillMine = () => lastHealthWrite.get(key) === entry;
  const undo = () => {
    if (!stillMine()) return;
    if (prev) lastHealthWrite.set(key, prev);
    else lastHealthWrite.delete(key);
  };
  try {
    const table = () => getServiceClient(config).from('ai_model_health');
    const insertOnly = async () => {
      const inserted = await table().upsert(row, { onConflict: 'provider,model_key', ignoreDuplicates: true }).select('model_key');
      return { error: inserted.error, written: !inserted.error && !!(inserted.data as unknown[] | null)?.length };
    };
    let error: { message: string; code?: string } | null = null;
    let written = true;
    if (deferred && prev) {
      const updated = await table().update(row)
        .eq('provider', t.provider).eq('model_key', t.model)
        .lte('updated_at', prev.iso)
        .select('model_key');
      error = updated.error;
      // Either another process wrote since (keep its row), or there is no row.
      if (!error && !(updated.data as unknown[] | null)?.length) ({ error, written } = await insertOnly());
    } else if (deferred) {
      ({ error, written } = await insertOnly());
    } else {
      ({ error } = await table().upsert(row, { onConflict: 'provider,model_key' }));
    }
    if (error) {
      if (!isAiCatalogSchemaMissing(error)) console.warn('[ai] health write failed:', error.message);
      undo();
      return false;
    }
    if (!written) {
      // Another process's newer row stands; what we last wrote is no longer
      // what the row says, so the next transition is written afresh.
      if (stillMine()) lastHealthWrite.delete(key);
      return false;
    }
    publishCacheInvalidation(['ai']);
    return true;
  } catch (err) {
    console.warn('[ai] health write failed:', err instanceof Error ? err.message : err);
    undo();
    return false;
  }
}

/** The Super Admin's "Clear": the model (or provider, model '*') reads ok again at once, on every node. */
export async function clearHealth(
  config: ServerConfig,
  input: { provider?: unknown; model?: unknown },
  actor: { userId: string },
): Promise<CatalogWriteResult<{ cleared: number }>> {
  if (!isCatalogProvider(input.provider)) return { ok: false, status: 400, error: 'unknown_provider', field: 'provider' };
  const model = input.model === undefined || input.model === null ? null : String(input.model);
  if (model !== null && model !== '*' && !isValidModelId(model)) return { ok: false, status: 400, error: 'invalid_model', field: 'model' };
  let q = getServiceClient(config).from('ai_model_health')
    .update({ state: 'ok', cooldown_until: null, consecutive_failures: 0, updated_at: new Date().toISOString() })
    .eq('provider', input.provider);
  if (model !== null) q = q.eq('model_key', model);
  const { data, error } = await q.select('model_key');
  if (error) {
    if (isAiCatalogSchemaMissing(error)) throw new AiMigrationRequiredError();
    return { ok: false, status: 500, error: 'storage_error' };
  }
  forgetHealthWrites(input.provider, model);
  await audit(config, 'admin.ai_health.cleared', actor.userId, { provider: input.provider, model });
  // Every node: its snapshot reloads ('ai') and its in-process memory forgets
  // the mark (healthPersistence.ts; '*' alone clears the provider-wide mark).
  publishCacheInvalidation(['ai', `ai_health_clear:${input.provider}|${model ?? ''}`]);
  return { ok: true, cleared: Array.isArray(data) ? data.length : 0 };
}
