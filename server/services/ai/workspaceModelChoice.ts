/**
 * A WORKSPACE'S OWN AI MODEL (plan key `ai_model_choice`, migration 308).
 *
 * The rule is shared/aiModelChoice.ts; this file is its Core side:
 *   - the stored choice (`workspace_ai_model_choice`), read per workspace
 *     through a 15 s cache dropped at once by cache scopes 'ai' and 'all'
 *     (every node, through the cache bus), so a saved choice applies from
 *     the next message;
 *   - whether the plan allows it (checkEntitlementFromDB, its own 60 s
 *     cache, dropped by 'entitlements' when a plan changes);
 *   - which catalog models are on offer (enabled, "Workspaces may choose",
 *     not retired, priced, on a usable provider), from the catalog snapshot;
 *   - the write (owner/admin, plan key, model on offer: checked by the
 *     route), audited, published as 'ai'.
 *
 * The route resolver (routing.ts resolveWorkspaceChoice) puts a VALID choice
 * at the head of the platform chain. A saved choice is kept when the plan
 * loses the key or the model stops being on offer, but then nothing uses it.
 * Nothing here ever reaches a visitor (the widget snapshot carries only a
 * boolean `providerReady`).
 *
 * Before 308 every read answers "no choice" and the write throws
 * AiMigrationRequiredError (409 migration_required).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { onInvalidate, publishCacheInvalidation } from '../../lib/cacheBus.js';
import { checkEntitlementFromDB } from '../../middleware/featureGating.js';
import { isRelationMissing, isUnreadableEntitlementReason } from '../billing/entitlementParse.js';
import { insertAuditLogRows } from '../auditLog.js';
import { AiMigrationRequiredError, providerUsable } from './providerStore.js';
import { getCatalogSnapshot, isPriced, lifecycleOf, modelKey, type CatalogSnapshot, type OpenPrice } from './catalog.js';
import { suggestedModel } from '../../../shared/ai/modelCatalog.js';
import { AI_MODEL_CHOICE_KEY, aiModelChoicePlanAllows, isModelOfferedToWorkspaces, type AiModelRef } from '../../../shared/aiModelChoice.js';

const TABLE = 'workspace_ai_model_choice';

export interface StoredWorkspaceChoice {
  provider: string;
  model: string;
  chosenBy: string | null;
  chosenAt: string | null;
}

/** True when 308's table is missing (not any other failure). */
export function isWorkspaceChoiceSchemaMissing(error: unknown): boolean {
  return isRelationMissing(error as { code?: string; message?: string; details?: string } | null, TABLE);
}

// ─── The stored choice (15 s per workspace) ──────────────────────────────

const CHOICE_TTL_MS = 15_000;
const CHOICE_CACHE_MAX = 5_000;
const choiceCache = new Map<string, { row: StoredWorkspaceChoice | null; expiresAt: number }>();
let choiceGeneration = 0;

/** Drop the cached choices (one workspace, or all: cache scopes 'ai' and 'all'; tests). */
export function resetWorkspaceChoiceCache(workspaceId?: string): void {
  if (workspaceId) choiceCache.delete(workspaceId);
  else choiceCache.clear();
  choiceGeneration += 1;
}

onInvalidate('ai', () => resetWorkspaceChoiceCache());

/**
 * The workspace's saved choice, uncached. `missing`: 308 is not applied
 * (reads as no choice). Any other failure throws.
 */
export async function readStoredChoice(
  config: ServerConfig,
  workspaceId: string,
): Promise<{ status: 'ok'; row: StoredWorkspaceChoice | null } | { status: 'missing' }> {
  const { data, error } = await getServiceClient(config)
    .from(TABLE)
    .select('provider, model_key, chosen_by, chosen_at')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) {
    if (isWorkspaceChoiceSchemaMissing(error)) return { status: 'missing' };
    throw new Error(`workspace_ai_model_choice_read_failed: ${error.message}`);
  }
  if (!data) return { status: 'ok', row: null };
  const r = data as Record<string, unknown>;
  return {
    status: 'ok',
    row: {
      provider: String(r.provider),
      model: String(r.model_key),
      chosenBy: (r.chosen_by as string | null) ?? null,
      chosenAt: (r.chosen_at as string | null) ?? null,
    },
  };
}

/**
 * The saved choice through the 15 s cache. A read failure answers null (the
 * platform chain then answers: never a failed visitor turn for this) and is
 * not cached.
 */
export async function getStoredChoice(config: ServerConfig, workspaceId: string): Promise<StoredWorkspaceChoice | null> {
  const hit = choiceCache.get(workspaceId);
  if (hit && hit.expiresAt > Date.now()) return hit.row;
  const gen = choiceGeneration;
  let row: StoredWorkspaceChoice | null;
  try {
    const read = await readStoredChoice(config, workspaceId);
    row = read.status === 'ok' ? read.row : null;
  } catch (err) {
    console.warn('[ai] workspace model choice unreadable, using the platform chain:', err instanceof Error ? err.message : err);
    return null;
  }
  // An invalidation during the read wins: do not keep a stale copy.
  if (gen === choiceGeneration) {
    if (choiceCache.size >= CHOICE_CACHE_MAX) choiceCache.clear();
    choiceCache.set(workspaceId, { row, expiresAt: Date.now() + CHOICE_TTL_MS });
  }
  return row;
}

// ─── The plan ─────────────────────────────────────────────────────────────

/**
 * Whether the workspace's plan allows choosing: `ai_model_choice` exactly
 * true. An unreadable plan is off (the platform chain answers).
 */
export async function workspacePlanAllowsChoice(config: ServerConfig, workspaceId: string): Promise<boolean> {
  try {
    const plan = await checkEntitlementFromDB(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      workspaceId,
      AI_MODEL_CHOICE_KEY,
      { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true },
    );
    if (isUnreadableEntitlementReason(plan.reason) || plan.plan === 'error') return false;
    return aiModelChoicePlanAllows(plan.allowed === true);
  } catch {
    return false;
  }
}

// ─── What is on offer ─────────────────────────────────────────────────────

export interface OfferedModel {
  provider: string;
  model: string;
  displayName: string;
  price: OpenPrice;
}

/** Whether one model is on offer to workspaces now (shared/aiModelChoice.ts). */
export function isOfferedIn(snap: CatalogSnapshot, ref: AiModelRef): boolean {
  if (snap.status !== 'ok') return false;
  const row = snap.models.get(modelKey(ref.provider, ref.model));
  if (!row) return false;
  return isModelOfferedToWorkspaces({
    selectable: row.selectable && row.is_active,
    workspaceSelectable: row.workspace_selectable,
    lifecycle: lifecycleOf(row),
    priced: isPriced(snap.prices.get(modelKey(ref.provider, ref.model))),
    providerUsable: providerUsable(snap.providers.get(ref.provider)),
  });
}

/** Every model on offer to workspaces (unsorted: the card sorts by price). */
export function offeredModelsIn(snap: CatalogSnapshot): OfferedModel[] {
  if (snap.status !== 'ok') return [];
  const out: OfferedModel[] = [];
  for (const row of snap.models.values()) {
    const ref = { provider: row.provider, model: row.model_key };
    if (!isOfferedIn(snap, ref)) continue;
    out.push({
      ...ref,
      displayName: row.display_name || suggestedModel(row.provider, row.model_key)?.displayName || row.model_key,
      price: snap.prices.get(modelKey(row.provider, row.model_key))!,
    });
  }
  return out;
}

export async function offeredModels(config: ServerConfig): Promise<OfferedModel[]> {
  return offeredModelsIn(await getCatalogSnapshot(config));
}

/**
 * The workspace's choice that the resolver may use now: saved, the plan
 * allows it, and the model is on offer. Null otherwise (the saved row, if
 * any, stays). The stored choice is read first: a workspace that never
 * chose costs no plan read.
 */
export async function usableWorkspaceChoice(
  config: ServerConfig,
  workspaceId: string,
): Promise<{ ref: AiModelRef; snap: CatalogSnapshot } | null> {
  const stored = await getStoredChoice(config, workspaceId);
  if (!stored) return null;
  if (!(await workspacePlanAllowsChoice(config, workspaceId))) return null;
  const snap = await getCatalogSnapshot(config);
  const ref = { provider: stored.provider, model: stored.model };
  if (!isOfferedIn(snap, ref)) return null;
  return { ref, snap };
}

// ─── The write ────────────────────────────────────────────────────────────

/**
 * Saves (or, with null, clears: "Platform default") the workspace's choice.
 * The caller has checked the member's rights, the plan key and that the
 * model is on offer. Audited; publishes 'ai' so every node's resolver sees
 * it from the next message. Throws AiMigrationRequiredError before 308.
 */
export async function saveWorkspaceChoice(
  config: ServerConfig,
  workspaceId: string,
  choice: AiModelRef | null,
  actorId: string,
): Promise<{ changed: boolean; previous: StoredWorkspaceChoice | null }> {
  const before = await readStoredChoice(config, workspaceId);
  if (before.status === 'missing') throw new AiMigrationRequiredError();
  const previous = before.row;
  const same = choice
    ? !!previous && previous.provider === choice.provider && previous.model === choice.model
    : !previous;
  if (same) return { changed: false, previous };

  const sb = getServiceClient(config);
  const { error } = choice
    ? await sb.from(TABLE).upsert(
      { workspace_id: workspaceId, provider: choice.provider, model_key: choice.model, chosen_by: actorId, chosen_at: new Date().toISOString() },
      { onConflict: 'workspace_id' },
    )
    : await sb.from(TABLE).delete().eq('workspace_id', workspaceId);
  if (error) {
    if (isWorkspaceChoiceSchemaMissing(error)) throw new AiMigrationRequiredError();
    throw new Error(`workspace_ai_model_choice_write_failed: ${error.message}`);
  }

  const { error: auditError } = await insertAuditLogRows(config, sb, {
    workspace_id: workspaceId,
    user_id: actorId,
    action: 'ai.model_choice.update',
    entity_type: TABLE,
    entity_id: workspaceId,
    old_value: previous ? { provider: previous.provider, model: previous.model } : null,
    new_value: choice ? { provider: choice.provider, model: choice.model } : { platform_default: true },
  });
  if (auditError) console.warn('[ai] workspace model choice was saved but not audited:', auditError.message);

  resetWorkspaceChoiceCache(workspaceId);
  publishCacheInvalidation(['ai']);
  return { changed: true, previous };
}
