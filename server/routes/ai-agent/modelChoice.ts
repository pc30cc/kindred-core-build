/**
 * AI Agent router — the workspace's own AI model (plan key
 * `ai_model_choice`, migration 308; docs/operations/AI_MODELS.md,
 * "Workspace model choice").
 *
 *   GET /model-choice?workspaceId=   any member: what the AI section's
 *                                    Behavior page shows (locked without the
 *                                    plan key: no model names)
 *   PUT /model-choice                {workspaceId, choice: {provider, model} | null}
 *                                    the owner or an admin, with the plan key;
 *                                    null = "Platform default"
 *
 * Both behind requireModule('ai_assistant'). The PUT answers:
 *   403 owner_or_admin_required  a member who does not manage the workspace's AI
 *   403 plan_upgrade_required    the plan does not have `ai_model_choice`
 *   400 model_not_available      not on offer (enabled, offered to workspaces,
 *                                priced, on an enabled provider, not retired)
 *   409 migration_required       before 308 (or 307)
 *
 * A saved choice is kept when the plan loses the key or the model stops being
 * on offer; the route resolver ignores it then (routing.ts). Nothing here is
 * ever sent to visitors.
 */
import express, { type Request, type Response, type Router } from 'express';
import { z } from 'zod';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { requireModule } from '../../middleware/featureGating.js';
import { serverConfigOf } from '../../lib/workspaceAuth.js';
import { redactSecrets } from '../../lib/redactSecrets.js';
import { EditionUnavailableError } from '../../services/platformRegion.js';
import { accountCurrency, currentPlanView } from '../../services/billing/account/index.js';
import { AiMigrationRequiredError } from '../../services/ai/providerStore.js';
import { getCatalogSnapshot, modelKey } from '../../services/ai/catalog.js';
import { inCurrency, priceContextFor, readConversationProfile } from '../../services/ai/customerPrice.js';
import {
  isOfferedIn,
  offeredModelsIn,
  readStoredChoice,
  saveWorkspaceChoice,
  workspacePlanAllowsChoice,
} from '../../services/ai/workspaceModelChoice.js';
import { conversationCostIrr, conversationsFor } from '../../../shared/ai/conversationCost.js';
import { aiModelChoiceAccess, type AiModelChoiceAccess, type AiModelRef } from '../../../shared/aiModelChoice.js';
import { isValidModelId, suggestedModel } from '../../../shared/ai/modelCatalog.js';
import { authorizeMember, isOwnerOrAdmin, requireWorkspace } from './shared.js';

export const modelChoiceRouter: Router = express.Router();

export interface ModelChoiceOption {
  provider: string;
  model: string;
  displayName: string;
  /** Approximate cost of one conversation in `currency` (IRR in Iran, shown as Toman); null when incomplete. */
  costPerConversation: number | null;
  /** ≈ conversations the plan's monthly AI credit pays for with this model; null when unknown. */
  conversationsWithCredit: number | null;
}

export interface ModelChoiceView {
  access: AiModelChoiceAccess;
  /** The account's currency (`IRR` in Iran: the panel shows Toman); empty when locked. */
  currency: string;
  /** Empty when locked. */
  options: ModelChoiceOption[];
  /**
   * The saved choice (null when locked or none). `inUse` false: kept but not
   * offered now; null: not known (the catalog could not be read just now).
   */
  choice: { provider: string; model: string; displayName: string; inUse: boolean | null } | null;
  /** The catalog was read: false while it cannot be (options are then empty and nothing can be saved). */
  catalogOk: boolean;
  /** The plan's monthly AI credit in the wallet's unit (IRR); null when unknown or locked. */
  monthlyCreditIrr: number | null;
  /** The assumed token profile is in use (no qualifying measured profile switched on): the figures are rougher. */
  estimateAssumed: boolean;
  /** 308 is applied (false: the card reads, saving answers 409). */
  available: boolean;
}

/** The plan's monthly AI credit for this workspace (billing_plan_ai_allowance); null when unreadable. */
async function monthlyCreditIrr(config: ServerConfig, workspaceId: string): Promise<number | null> {
  try {
    const plan = await currentPlanView(config, workspaceId);
    if (!plan.plan_id) return null;
    const { data, error } = await getServiceClient(config)
      .rpc('billing_plan_ai_allowance', { p_plan_id: plan.plan_id, p_workspace_id: workspaceId });
    const n = Number(data);
    return !error && data !== null && data !== undefined && Number.isFinite(n) ? Math.max(n, 0) : null;
  } catch {
    return null;
  }
}

function displayNameOf(snap: Awaited<ReturnType<typeof getCatalogSnapshot>>, provider: string, model: string): string {
  const row = snap.models.get(modelKey(provider, model));
  return row?.display_name || suggestedModel(provider, model)?.displayName || model;
}

/** What one member sees on the card. Never names a model when the plan does not allow choosing. */
export async function buildModelChoiceView(
  config: ServerConfig,
  workspaceId: string,
  member: { role: string | null; isPlatformAdmin: boolean },
): Promise<ModelChoiceView> {
  const planAllows = await workspacePlanAllowsChoice(config, workspaceId);
  const access = aiModelChoiceAccess({ planValue: planAllows, role: member.role, isPlatformAdmin: member.isPlatformAdmin });
  const stored = await readStoredChoice(config, workspaceId).catch((err: unknown) => {
    console.warn('[ai] model choice read failed:', redactSecrets(err instanceof Error ? err.message : String(err)));
    return { status: 'ok' as const, row: null };
  });
  const available = stored.status === 'ok';
  // Locked: no model, no price, so no currency either.
  if (access === 'locked') {
    return { access, currency: '', options: [], choice: null, catalogOk: true, monthlyCreditIrr: null, estimateAssumed: false, available };
  }

  // The account's currency, else the region's (never a guess: IRR on an
  // international site would read as Toman/Rial).
  const currency = (await accountCurrency(config, workspaceId)).toUpperCase();

  const [snap, pc, profile, credit] = await Promise.all([
    getCatalogSnapshot(config),
    // The workspace's own sell multiplier, as its billing charges.
    priceContextFor(config, currency, undefined, workspaceId),
    readConversationProfile(config),
    monthlyCreditIrr(config, workspaceId),
  ]);
  const priced = offeredModelsIn(snap).map((m) => {
    const irr = conversationCostIrr({
      price: { input: m.price.input, output: m.price.output },
      fxUsdToIrr: pc.fxUsdToIrr,
      multiplier: pc.multiplier,
      profile: profile.profile,
    });
    return {
      provider: m.provider,
      model: m.model,
      displayName: m.displayName,
      costPerConversation: inCurrency(irr, pc),
      conversationsWithCredit: credit === null ? null : conversationsFor(credit, irr),
      irr,
    };
  });
  const options: ModelChoiceOption[] = priced
    // Cheapest conversation first; an incomplete price last, then by name.
    .sort((a, b) => {
      const ca = a.irr ?? Infinity;
      const cb = b.irr ?? Infinity;
      if (ca !== cb) return ca - cb;
      return a.displayName.localeCompare(b.displayName);
    })
    .map(({ irr: _irr, ...rest }) => rest);

  const catalogOk = snap.status === 'ok';
  const row = stored.status === 'ok' ? stored.row : null;
  const choice = row
    ? {
      provider: row.provider,
      model: row.model,
      displayName: displayNameOf(snap, row.provider, row.model),
      // A catalog read that failed says nothing about the model: unknown,
      // never "no longer offered" (the card would offer to clear it).
      inUse: catalogOk ? isOfferedIn(snap, { provider: row.provider, model: row.model }) : null,
    }
    : null;
  return { access, currency, options, choice, catalogOk, monthlyCreditIrr: credit, estimateAssumed: !profile.measured, available };
}

function failure(res: Response, err: unknown) {
  if (res.headersSent) return undefined;
  if (err instanceof AiMigrationRequiredError) return res.status(409).json({ error: 'migration_required' });
  if (err instanceof EditionUnavailableError) return res.status(err.status).json({ error: err.code });
  console.error('[ai-model-choice]', redactSecrets(err instanceof Error ? err.message : String(err)));
  return res.status(500).json({ error: 'internal_error' });
}

// ─── GET /model-choice ───
modelChoiceRouter.get('/model-choice', requireModule('ai_assistant'), async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const workspaceId = requireWorkspace(req);
  if (!workspaceId) return res.status(400).json({ error: 'Missing workspaceId' });
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  try {
    return res.json(await buildModelChoiceView(config, workspaceId, { role: auth.role, isPlatformAdmin: auth.isAdmin }));
  } catch (err) {
    return failure(res, err);
  }
});

// ─── PUT /model-choice ───
const putSchema = z.object({
  workspaceId: z.string().uuid(),
  choice: z.object({
    provider: z.string().regex(/^[a-z][a-z0-9_]{1,39}$/),
    // The catalog's own rule (up to 160 characters): any model it lists can be chosen.
    model: z.string().refine(isValidModelId, 'invalid model id'),
  }).strict().nullable(),
}).strict();

modelChoiceRouter.put('/model-choice', requireModule('ai_assistant'), async (req: Request, res: Response) => {
  const config = serverConfigOf(req);
  const parsed = putSchema.safeParse(req.body);
  if (!parsed.success) {
    return res.status(400).json({ error: 'invalid_params', details: parsed.error.flatten().fieldErrors });
  }
  const { workspaceId } = parsed.data;
  const choice = (parsed.data.choice ?? null) as AiModelRef | null;
  const auth = await authorizeMember(req, res, config, workspaceId);
  if (!auth) return;
  if (!isOwnerOrAdmin(auth.role, auth.isAdmin)) {
    return res.status(403).json({ error: 'owner_or_admin_required' });
  }
  try {
    if (!(await workspacePlanAllowsChoice(config, workspaceId))) {
      return res.status(403).json({ error: 'plan_upgrade_required', feature: 'ai_model_choice', upgrade_required: true });
    }
    const snap = await getCatalogSnapshot(config);
    if (choice) {
      if (snap.status === 'missing') throw new AiMigrationRequiredError();
      // Unknown is not "not offered": try again once the catalog reads.
      if (snap.status !== 'ok') return res.status(503).json({ error: 'catalog_unavailable', retryable: true });
      if (!isOfferedIn(snap, choice)) return res.status(400).json({ error: 'model_not_available' });
    } else if (snap.status !== 'ok') {
      // Clearing a stored choice is decided against the catalog too (the card
      // offers it only for a model no longer offered): never on a blip.
      const stored = await readStoredChoice(config, workspaceId);
      if (stored.status === 'ok' && stored.row) return res.status(503).json({ error: 'catalog_unavailable', retryable: true });
    }
    await saveWorkspaceChoice(config, workspaceId, choice, auth.userId);
    return res.json(await buildModelChoiceView(config, workspaceId, { role: auth.role, isPlatformAdmin: auth.isAdmin }));
  } catch (err) {
    return failure(res, err);
  }
});
