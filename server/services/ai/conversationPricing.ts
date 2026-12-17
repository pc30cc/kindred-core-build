/**
 * AI PRICES FOLLOW THE MODEL — "≈ N conversations" everywhere a customer
 * reads it (docs/design/2026-12-16-ai-models.md §2.10, PR 4).
 *
 *   publicConversationBasis(cfg)              the website's basis (GET /api/plans)
 *   workspaceConversationBasis(cfg, ws)       the billing page's (plan picker, AI card, packs)
 *   effectivePlatformDefault(cfg)             the first chain model that is enabled, priced and
 *                                             not retired or dead (a cooldown does not move it)
 *   measureConversationProfile(cfg)           30 days of agent_turn usage, averaged per conversation
 *   saveMeasuredProfile / setPublicPricesSwitch   Super Admin's audited writes
 *
 * A basis is a cost per conversation in the AI wallet's unit (IRR) and the
 * display name of the model it follows: the model's open rate card × FX
 * (USD→IRR) × the sell multiplier × the token profile
 * (shared/ai/conversationCost.ts conversationCostIrr, the same function the
 * Super Admin's catalog, the confirmation and the model card use). Never a
 * charge: the charge is each turn's usage priced by its rate card
 * (server/services/ai-billing).
 *
 * One rule (design §2.10; owner, 2026-12-17, amending decision 11): every
 * customer figure follows a model at the profile in use
 * (shared/ai/conversationCost.ts profileInUse: the assumed 5,500 / 900 until
 * a measured profile that meets PROFILE_MIN_SAMPLE is saved and the Super
 * Admin's "Use the measured profile for prices" switch is on).
 *   - THE WEBSITE (GET /api/plans): the effective platform default at the
 *     GLOBAL multiplier.
 *   - THE PANEL (the billing page's plan picker, AI card and packs): the
 *     workspace's saved model on a plan that lets it choose (from the saved
 *     choice and the catalog, never the live call route: a cooldown must not
 *     move numbers), else the platform default; at the workspace's own
 *     multiplier. At the platform default and the GLOBAL multiplier it is
 *     the website's number.
 * AI_CONVERSATION_COST_IRR only when an input (a price, FX, the multiplier)
 * is missing.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { onInvalidate, publishCacheInvalidation } from '../../lib/cacheBus.js';
import { readRows } from '../../lib/pagedRows.js';
import { insertAuditLogRows } from '../auditLog.js';
import { fxAndMultiplier, readConversationProfile as readPanelProfile } from './customerPrice.js';
import { readLegacyDefaultProvider } from './providerStore.js';
import {
  entryProblem,
  getCatalogSnapshot,
  healthVerdict,
  isPriced,
  modelKey,
  readOpenPrices,
  type CatalogSnapshot,
  type OpenPrice,
} from './catalog.js';
import { isOfferedIn } from './workspaceModelChoice.js';
import { planAllowsChoice, savedChoiceRef } from './pricingChoice.js';
import { suggestedModel } from '../../../shared/ai/modelCatalog.js';
import type { RouteRef } from '../../../shared/ai/modelRouting.js';
import {
  AI_CONVERSATION_PROFILE_KEY,
  PROFILE_WINDOW_DAYS,
  conversationCostIrr,
  profileInUse,
  profileSampleProblem,
  readStoredProfile,
  storedProfileQualifies,
  type ConversationProfile,
  type StoredConversationProfile,
} from '../../../shared/ai/conversationCost.js';
import { FALLBACK_CONVERSATION_BASIS, type ConversationBasis } from '../../../shared/planLimits.js';

// ─── Inputs ──────────────────────────────────────────────────────────────

export interface SellInputs {
  /** The open USD→IRR row (the AI wallet's scale in both editions). */
  fxUsdToIrr: string | null;
  /** The sell multiplier: the GLOBAL one, or for a workspace the one its billing charges. */
  multiplier: string | null;
}

/**
 * FX and the sell multiplier, as the meter prices with: PR 3's one lookup
 * (customerPrice.ts fxAndMultiplier: without a workspace the GLOBAL policy,
 * the website's and the Super Admin's; with one, its WORKSPACE policy else
 * GLOBAL, resolveSellPolicy, so a workspace's figures match what it is
 * charged). Never throws: a failed read leaves both null (the fallback basis).
 */
export async function readSellInputs(config: ServerConfig, workspaceId?: string | null): Promise<SellInputs> {
  try {
    return await fxAndMultiplier(config, workspaceId);
  } catch {
    return { fxUsdToIrr: null, multiplier: null };
  }
}

/** The stored profile (measured or not), or null when none is stored or it cannot be read. */
export async function readConversationProfile(config: ServerConfig): Promise<StoredConversationProfile | null> {
  try {
    const { data, error } = await getServiceClient(config)
      .from('app_runtime_config').select('value').eq('key', AI_CONVERSATION_PROFILE_KEY).maybeSingle();
    if (error) return null;
    return readStoredProfile((data as { value?: unknown } | null)?.value);
  } catch {
    return null;
  }
}

// ─── The effective model ─────────────────────────────────────────────────

export interface EffectiveModel {
  provider: string;
  model: string;
  /** What a customer may read: the catalog's name, else the suggestion's, else the model id. */
  displayName: string;
  price: OpenPrice;
}

function displayNameOf(snap: CatalogSnapshot | null, provider: string, model: string): string {
  const row = snap?.models.get(modelKey(provider, model));
  return row?.display_name?.trim() || suggestedModel(provider, model)?.displayName || model;
}

/**
 * The platform's effective default (owner decision 2): the first chain entry
 * that is enabled, on a usable provider, priced and neither retired nor dead.
 * A short cooldown does not move it (the public number must not flicker with
 * an outage). Without a saved chain (or before 307), or when nothing in it
 * qualifies, the legacy `default_ai_provider` model when it is priced, as
 * the resolver itself falls back to it. Null when none is priced.
 */
export async function effectivePlatformDefault(config: ServerConfig): Promise<EffectiveModel | null> {
  const snap = await getCatalogSnapshot(config).catch(() => null);
  if (snap?.status === 'ok' && snap.routing) {
    for (const ref of snap.routing.chain) {
      if (entryProblem(snap, ref, {}, true) !== null) continue;
      if (healthVerdict(snap, ref).state === 'dead') continue;
      const price = snap.prices.get(modelKey(ref.provider, ref.model));
      if (!price || !isPriced(price)) continue;
      return { provider: ref.provider, model: ref.model, displayName: displayNameOf(snap, ref.provider, ref.model), price };
    }
  }
  const legacy = await readLegacyDefaultProvider(config).catch(() => null);
  if (!legacy?.model) return null;
  const prices = snap?.status === 'ok' ? snap.prices : await readOpenPrices(config).catch(() => null);
  const price = prices?.get(modelKey(legacy.provider, legacy.model));
  if (!price || !isPriced(price)) return null;
  return { provider: legacy.provider, model: legacy.model, displayName: displayNameOf(snap, legacy.provider, legacy.model), price };
}

/**
 * The website's basis for one model (pure): its conversation cost at the
 * profile in use (profileInUse: the stored measured profile only when the
 * switch is on and its sample meets the minimum, else the assumed one), or
 * the fixed fallback when the model's price, FX or the multiplier is
 * missing.
 */
export function basisFor(
  model: Pick<EffectiveModel, 'displayName' | 'price'> | null,
  sell: SellInputs,
  stored: StoredConversationProfile | null,
): ConversationBasis {
  return modelBasis(model, sell, profileInUse(stored).profile);
}

/**
 * The basis of one model: its conversation cost at the given FX, multiplier
 * and token profile, or the fixed fallback when any of them (or the model's
 * price) is missing (pure).
 */
export function modelBasis(
  model: Pick<EffectiveModel, 'displayName' | 'price'> | null,
  sell: SellInputs,
  profile: ConversationProfile,
): ConversationBasis {
  if (!model) return FALLBACK_CONVERSATION_BASIS;
  const cost = conversationCostIrr({
    price: { input: model.price.input, output: model.price.output },
    fxUsdToIrr: sell.fxUsdToIrr,
    multiplier: sell.multiplier,
    profile,
  });
  if (cost === null || !(cost > 0)) return FALLBACK_CONVERSATION_BASIS;
  return { costIrr: cost, modelDisplayName: model.displayName };
}

// ─── Public basis (memoized per process) ─────────────────────────────────

const PUBLIC_TTL_MS = 60_000;
let publicMemo: { at: number; basis: ConversationBasis } | null = null;
let publicLoading: Promise<ConversationBasis> | null = null;
let generation = 0;

/** Drops the memo (cache scopes 'ai' and 'all'; tests). */
export function resetConversationPricing(): void {
  publicMemo = null;
  publicLoading = null;
  generation += 1;
}
onInvalidate('ai', () => resetConversationPricing());

async function computePublicBasis(config: ServerConfig): Promise<ConversationBasis> {
  const [stored, model, sell] = await Promise.all([
    readConversationProfile(config),
    effectivePlatformDefault(config).catch(() => null),
    readSellInputs(config),
  ]);
  return basisFor(model, sell, stored);
}

/**
 * The website's basis: the effective platform default's cost per
 * conversation, or the fixed fallback. Never throws (a pricing page must
 * load); 60 s per process, dropped by cache scope 'ai' (and 'all').
 */
export async function publicConversationBasis(config: ServerConfig): Promise<ConversationBasis> {
  if (publicMemo && Date.now() - publicMemo.at < PUBLIC_TTL_MS) return publicMemo.basis;
  if (!publicLoading) {
    const gen = generation;
    publicLoading = computePublicBasis(config)
      .catch((err: unknown) => {
        console.warn('[ai-pricing] public basis unavailable, using the fixed one:', err instanceof Error ? err.message : err);
        return FALLBACK_CONVERSATION_BASIS;
      })
      .then((basis) => {
        if (gen === generation) publicMemo = { at: Date.now(), basis };
        return basis;
      })
      .finally(() => { if (gen === generation) publicLoading = null; });
  }
  return publicLoading;
}

/**
 * Whether a saved workspace choice cannot be priced now: not on offer to
 * workspaces (PR 3's isOfferedIn: enabled, "Workspaces may choose", not
 * retired, priced, on a usable provider) or dead. A cooldown does not count
 * against it (owner decision 2: numbers must not flicker with an outage),
 * unlike the call route, which skips a cooling choice for that one call.
 */
function choiceProblem(snap: CatalogSnapshot, ref: RouteRef): boolean {
  if (!isOfferedIn(snap, ref)) return true;
  return healthVerdict(snap, ref).state === 'dead';
}

/** A workspace's saved model, priced; `unknown` when the catalog could not be read (never "not offered"). */
export interface WorkspaceChoiceEstimate {
  basis: ConversationBasis | null;
  unknown: boolean;
}

/**
 * The basis of the model the workspace SAVED (PR 3), from the saved choice
 * and the catalog, never from the live route, at the workspace's own sell
 * multiplier. `basis` is null when it saved none, the model cannot be priced
 * now (choiceProblem), or the basis is the fixed fallback (FX, the
 * multiplier or the price missing). A saved choice the catalog
 * cannot judge now (an unreadable snapshot, a failed read) is `unknown`:
 * the caller then counts at the public basis and names no model. It does
 * not check the plan: the caller decides which plans it applies to. Never
 * throws.
 */
export async function workspaceChoiceEstimate(config: ServerConfig, workspaceId: string | null): Promise<WorkspaceChoiceEstimate> {
  if (!workspaceId) return { basis: null, unknown: false };
  let ref: RouteRef | null;
  try {
    ref = await savedChoiceRef(config, workspaceId);
  } catch {
    return { basis: null, unknown: true };
  }
  if (!ref) return { basis: null, unknown: false };
  try {
    const snap = await getCatalogSnapshot(config);
    if (snap.status !== 'ok') return { basis: null, unknown: true };
    if (choiceProblem(snap, ref)) return { basis: null, unknown: false };
    const price = snap.prices.get(modelKey(ref.provider, ref.model));
    if (!price || !isPriced(price)) return { basis: null, unknown: false };
    const [sell, panel] = await Promise.all([readSellInputs(config, workspaceId), readPanelProfile(config)]);
    const basis = modelBasis({ displayName: displayNameOf(snap, ref.provider, ref.model), price }, sell, panel.profile);
    return { basis: basis === FALLBACK_CONVERSATION_BASIS ? null : basis, unknown: false };
  } catch (err) {
    console.warn('[ai-pricing] workspace choice basis unavailable:', err instanceof Error ? err.message : err);
    return { basis: null, unknown: true };
  }
}

/**
 * The platform default's basis on a workspace's billing page: the effective
 * platform default at the multiplier the workspace's billing charges (its
 * WORKSPACE policy, else GLOBAL) and the profile in use (customerPrice.ts
 * readConversationProfile, the model card's reader too, so the two agree).
 * At the GLOBAL multiplier it is the website's basis. The fixed fallback
 * only when an input is missing. Never throws.
 */
export async function workspacePublicBasis(config: ServerConfig, workspaceId: string | null): Promise<ConversationBasis> {
  try {
    const [model, sell, panel] = await Promise.all([
      effectivePlatformDefault(config).catch(() => null),
      readSellInputs(config, workspaceId),
      readPanelProfile(config),
    ]);
    return modelBasis(model, sell, panel.profile);
  } catch (err) {
    console.warn('[ai-pricing] panel basis unavailable:', err instanceof Error ? err.message : err);
    return FALLBACK_CONVERSATION_BASIS;
  }
}

/** Every basis a workspace's billing page needs, and whether it may name models. */
export interface WorkspaceBases {
  /** The platform default at the workspace's multiplier. */
  pub: ConversationBasis;
  /** Its saved model's, or null. */
  choice: ConversationBasis | null;
  /** Owner decision 5: names only with ai_model_choice on the current plan, and never while the choice is unknown. */
  mayNameModels: boolean;
  /** Whether the current plan has ai_model_choice. */
  allowed: boolean;
}

export async function workspaceBases(config: ServerConfig, workspaceId: string | null): Promise<WorkspaceBases> {
  const [pub, estimate, allowed] = await Promise.all([
    workspacePublicBasis(config, workspaceId),
    workspaceChoiceEstimate(config, workspaceId),
    workspaceId ? planAllowsChoice(config, workspaceId).catch(() => false) : Promise.resolve(false),
  ]);
  return { pub, choice: estimate.basis, allowed, mayNameModels: allowed && !estimate.unknown };
}

/**
 * The basis for one plan in a workspace's plan picker: the workspace's saved
 * model only on a plan that lets it choose (`ai_model_choice` exactly true
 * in the plan's entitlements), else the public basis (that plan would answer
 * with the platform default).
 */
export function planBasis(
  plan: { entitlements?: Record<string, unknown> | null },
  pub: ConversationBasis,
  choice: ConversationBasis | null,
): ConversationBasis {
  return choice && plan.entitlements?.ai_model_choice === true ? choice : pub;
}

/**
 * A workspace's basis now (the billing page's AI card): its saved model's
 * when its current plan allows choosing and the model can be priced, else
 * the public basis (the website's number). Owner decision 5: a workspace
 * whose plan lacks `ai_model_choice` is never told a model name, so the
 * basis then carries none (the count is unchanged); nor is one named while
 * the saved choice cannot be judged (an unreadable catalog). Never throws.
 */
export async function workspaceConversationBasis(config: ServerConfig, workspaceId: string | null): Promise<ConversationBasis> {
  const { pub, choice, allowed, mayNameModels } = await workspaceBases(config, workspaceId);
  const basis = allowed && choice ? choice : pub;
  return mayNameModels ? basis : withoutModelName(basis);
}

/** The same count with no model named (owner decision 5). */
export function withoutModelName(basis: ConversationBasis): ConversationBasis {
  return basis.modelDisplayName === null ? basis : { costIrr: basis.costIrr, modelDisplayName: null };
}

// ─── Measuring the profile ───────────────────────────────────────────────

export interface ProfileMeasurement {
  input_tokens: number;
  output_tokens: number;
  /** Of input_tokens, the cached part (counted as input: the estimate errs on the side of fewer conversations). */
  cached_input_tokens: number;
  /** Conversations averaged over. */
  sample_size: number;
  /** AI turns read. */
  turns: number;
  /** Workspaces the conversations belong to. */
  workspaces: number;
  /** The conversations of the workspace with the most. */
  largest_workspace_conversations: number;
  window_days: number;
  from: string;
  to: string;
  /** More turns than MAX_RUNS in the window: the newest MAX_RUNS were read. */
  truncated: boolean;
}

/** The most turns one measurement reads (newest first). */
export const MAX_RUNS = 50_000;
const RUN_CHUNK = 50;
const CHUNK_CONCURRENCY = 4;

interface RunRow { id: string; conversation_id: string | null; workspace_id: string | null }
interface EventRow { id: string; run_id: string; component_type: string; quantity: unknown }

const TOKEN_COMPONENTS = ['INPUT_TOKENS', 'CACHED_INPUT_TOKENS', 'OUTPUT_TOKENS'];

/**
 * Averages the tokens of one AI conversation over the last `windowDays`:
 * every visitor-engine turn (ai_runs.entry_point 'agent_turn') of a
 * conversation, its usage events summed (input with its cached part, and
 * output), divided by the number of conversations. Read-only.
 */
export async function measureConversationProfile(
  config: ServerConfig,
  opts: { windowDays?: number; now?: Date } = {},
): Promise<ProfileMeasurement> {
  const windowDays = opts.windowDays ?? PROFILE_WINDOW_DAYS;
  const to = opts.now ?? new Date();
  const from = new Date(to.getTime() - windowDays * 86_400_000);
  const sb = getServiceClient(config);
  const runs = await readRows<RunRow>(
    (a, b) => sb.from('ai_runs')
      .select('id, conversation_id, workspace_id')
      .eq('entry_point', 'agent_turn')
      .gte('created_at', from.toISOString())
      .lt('created_at', to.toISOString())
      .order('created_at', { ascending: false })
      .order('id', { ascending: false })
      .range(a, b) as unknown as PromiseLike<{ data: RunRow[] | null; error: { message?: string } | null }>,
    MAX_RUNS + 1,
  );
  if (runs.error) throw new Error(`ai_runs_read_failed: ${runs.error.message ?? 'unknown'}`);
  const truncated = runs.data.length > MAX_RUNS;
  const conversationOf = new Map<string, string>();
  const workspaceOf = new Map<string, string>();
  for (const r of runs.data.slice(0, MAX_RUNS)) {
    if (!r.conversation_id) continue;
    conversationOf.set(r.id, r.conversation_id);
    if (r.workspace_id) workspaceOf.set(r.conversation_id, r.workspace_id);
  }

  const ids = [...conversationOf.keys()];
  const chunks: string[][] = [];
  for (let i = 0; i < ids.length; i += RUN_CHUNK) chunks.push(ids.slice(i, i + RUN_CHUNK));
  let input = 0;
  let cached = 0;
  let output = 0;
  const conversations = new Set<string>();
  const turns = new Set<string>();
  for (let i = 0; i < chunks.length; i += CHUNK_CONCURRENCY) {
    const batch = await Promise.all(chunks.slice(i, i + CHUNK_CONCURRENCY).map((chunk) => readRows<EventRow>(
      (a, b) => sb.from('ai_usage_events')
        .select('id, run_id, component_type, quantity')
        .in('run_id', chunk)
        .in('component_type', TOKEN_COMPONENTS)
        .order('id', { ascending: true })
        .range(a, b) as unknown as PromiseLike<{ data: EventRow[] | null; error: { message?: string } | null }>,
    )));
    for (const res of batch) {
      if (res.error) throw new Error(`ai_usage_events_read_failed: ${res.error.message ?? 'unknown'}`);
      for (const e of res.data) {
        const q = Number(e.quantity);
        if (!Number.isFinite(q) || q <= 0) continue;
        const conversation = conversationOf.get(e.run_id);
        if (!conversation) continue;
        conversations.add(conversation);
        turns.add(e.run_id);
        if (e.component_type === 'OUTPUT_TOKENS') output += q;
        else {
          input += q;
          if (e.component_type === 'CACHED_INPUT_TOKENS') cached += q;
        }
      }
    }
  }
  const n = conversations.size;
  // Conversations per workspace (a conversation belongs to one workspace).
  const perWorkspace = new Map<string, number>();
  for (const c of conversations) {
    const ws = workspaceOf.get(c) ?? `unknown:${c}`;
    perWorkspace.set(ws, (perWorkspace.get(ws) ?? 0) + 1);
  }
  let largest = 0;
  for (const count of perWorkspace.values()) largest = Math.max(largest, count);
  return {
    input_tokens: n ? Math.round(input / n) : 0,
    output_tokens: n ? Math.round(output / n) : 0,
    cached_input_tokens: n ? Math.round(cached / n) : 0,
    sample_size: n,
    turns: turns.size,
    workspaces: perWorkspace.size,
    largest_workspace_conversations: largest,
    window_days: windowDays,
    from: from.toISOString(),
    to: to.toISOString(),
    truncated,
  };
}

// ─── Writes (Super Admin only; audited) ──────────────────────────────────

export type ProfileWriteResult =
  | { ok: true; profile: StoredConversationProfile }
  | { ok: false; status: number; error: string };

/** The switch's answer: `profile` is null when there is no usable row and the switch was turned off (nothing to do). */
export type SwitchWriteResult =
  | { ok: true; profile: StoredConversationProfile | null }
  | { ok: false; status: number; error: string };

async function audit(config: ServerConfig, action: string, actorId: string, newValue: Record<string, unknown>, oldValue: Record<string, unknown> | null): Promise<void> {
  const { error } = await insertAuditLogRows(config, getServiceClient(config), {
    workspace_id: null,
    user_id: actorId,
    action,
    entity_type: 'app_runtime_config',
    entity_id: null,
    old_value: oldValue,
    new_value: newValue,
  });
  if (error) console.warn(`[ai-pricing] ${action} was saved but not audited:`, error.message);
}

/** The stored row for a write: "none" (no row), the row with its version, or a failed read (never mistaken for none). */
type ProfileRead =
  | { state: 'none' }
  | { state: 'row'; value: StoredConversationProfile | null; raw: unknown; updatedAt: string | null }
  | { state: 'error' };

async function readProfileForWrite(config: ServerConfig): Promise<ProfileRead> {
  try {
    const { data, error } = await getServiceClient(config)
      .from('app_runtime_config').select('value, updated_at').eq('key', AI_CONVERSATION_PROFILE_KEY).maybeSingle();
    if (error) return { state: 'error' };
    if (!data) return { state: 'none' };
    const row = data as { value?: unknown; updated_at?: string | null };
    return { state: 'row', value: readStoredProfile(row.value), raw: row.value, updatedAt: row.updated_at ?? null };
  } catch {
    return { state: 'error' };
  }
}

const CAS_ATTEMPTS = 3;

/**
 * A compare-and-set write of the profile row: `next` is computed from the
 * row as read, and the write applies only if nobody wrote the row since
 * (the update is conditioned on the updated_at that was read; a missing row
 * is inserted, and a concurrent insert loses on the key). A changed row is
 * read again and `next` recomputed, so the measurement and the switch never
 * overwrite each other. A failed read is refused (500 storage_error), never
 * read as "no row".
 */
async function casWriteProfile(
  config: ServerConfig,
  next: (current: StoredConversationProfile | null) => SwitchWriteResult | { write: StoredConversationProfile; before: StoredConversationProfile | null },
): Promise<SwitchWriteResult & { before?: StoredConversationProfile | null; written?: boolean }> {
  const sb = getServiceClient(config);
  for (let attempt = 0; attempt < CAS_ATTEMPTS; attempt += 1) {
    const read = await readProfileForWrite(config);
    if (read.state === 'error') return { ok: false, status: 500, error: 'storage_error' };
    const current = read.state === 'row' ? read.value : null;
    const decided = next(current);
    if (!('write' in decided)) return decided;
    const updatedAt = new Date().toISOString();
    if (read.state === 'none') {
      const { error } = await sb.from('app_runtime_config')
        .insert({ key: AI_CONVERSATION_PROFILE_KEY, value: decided.write, updated_at: updatedAt });
      if (!error) return { ok: true, profile: decided.write, before: decided.before, written: true };
      if ((error as { code?: string }).code === '23505') continue; // inserted meanwhile: read again
      console.warn('[ai-pricing] profile not saved:', error.message);
      return { ok: false, status: 500, error: 'storage_error' };
    }
    let update = sb.from('app_runtime_config')
      .update({ value: decided.write, updated_at: updatedAt })
      .eq('key', AI_CONVERSATION_PROFILE_KEY);
    update = read.updatedAt === null ? update.is('updated_at', null) : update.eq('updated_at', read.updatedAt);
    const { data, error } = await update.select('key');
    if (error) {
      console.warn('[ai-pricing] profile not saved:', error.message);
      return { ok: false, status: 500, error: 'storage_error' };
    }
    if (Array.isArray(data) && data.length > 0) return { ok: true, profile: decided.write, before: decided.before, written: true };
    // Written by someone else since the read: read again.
  }
  return { ok: false, status: 409, error: 'conflict' };
}

const auditView = (p: StoredConversationProfile | null) => (p ? { ...p } : null);

/**
 * Saves a measurement as the profile (the Super Admin confirmed it): only
 * the measured fields change; the switch keeps the state it has in the row
 * at the moment of the write (compare-and-set), so a concurrent switch
 * change is never undone and a failed read never turns it off. With it on,
 * the new profile moves every customer number at once. A sample below
 * PROFILE_MIN_SAMPLE is refused (422 no_sample, sample_too_small,
 * too_few_workspaces or workspace_dominates) and nothing is written.
 */
export async function saveMeasuredProfile(
  config: ServerConfig,
  m: ProfileMeasurement,
  actor: { userId: string },
): Promise<ProfileWriteResult> {
  const problem = profileSampleProblem(m);
  if (problem) return { ok: false, status: 422, error: problem };
  const result = await casWriteProfile(config, (before) => ({
    before,
    write: {
      input_tokens: m.input_tokens,
      output_tokens: m.output_tokens,
      window_days: m.window_days,
      measured_at: m.to,
      measured_by: actor.userId,
      sample_size: m.sample_size,
      workspaces: m.workspaces,
      largest_workspace_conversations: m.largest_workspace_conversations,
      use_for_public_prices: before?.use_for_public_prices === true,
    },
  }));
  if ('error' in result) return result;
  await audit(config, 'admin.ai_profile.measured', actor.userId,
    { ...result.profile, cached_input_tokens: m.cached_input_tokens, turns: m.turns, truncated: m.truncated }, auditView(result.before ?? null));
  // Every node's bases (the website's and the panel's numbers) follow at once.
  resetConversationPricing();
  publishCacheInvalidation(['ai']);
  return { ok: true, profile: result.profile };
}

/**
 * The "Use the measured profile for prices" switch: only the switch
 * changes, compare-and-set against the row as read (the token fields stay
 * whatever a concurrent save wrote). Turning it on needs a saved measured
 * profile (422 profile_required) whose sample meets PROFILE_MIN_SAMPLE (422
 * with the sample's problem, e.g. sample_too_small); turning it off is
 * always allowed: with no row (or one that cannot be read as a profile) it
 * is a no-op answered with `profile: null`, since the assumed profile is
 * already in use. A failed read is 500 storage_error.
 */
export async function setPublicPricesSwitch(
  config: ServerConfig,
  on: unknown,
  actor: { userId: string },
): Promise<SwitchWriteResult> {
  if (typeof on !== 'boolean') return { ok: false, status: 400, error: 'invalid_switch' };
  const result = await casWriteProfile(config, (before) => {
    if (!before) return on ? { ok: false, status: 422, error: 'profile_required' } : { ok: true, profile: null };
    if (!before.measured_at || before.sample_size <= 0) {
      if (on) return { ok: false, status: 422, error: 'profile_required' };
      if (before.use_for_public_prices !== true) return { ok: true, profile: before };
      return { before, write: { ...before, use_for_public_prices: false } };
    }
    if (on && !storedProfileQualifies(before)) {
      return { ok: false, status: 422, error: profileSampleProblem(before) ?? 'profile_required' };
    }
    if (before.use_for_public_prices === on) return { ok: true, profile: before };
    return { before, write: { ...before, use_for_public_prices: on } };
  });
  if ('error' in result) return result;
  if (!result.written) return { ok: true, profile: result.profile };
  await audit(config, 'admin.ai_profile.public_prices', actor.userId, { use_for_public_prices: on }, { use_for_public_prices: result.before?.use_for_public_prices === true });
  // Every node's bases (the website's and the panel's numbers) follow at once.
  resetConversationPricing();
  publishCacheInvalidation(['ai']);
  return { ok: true, profile: result.profile };
}
