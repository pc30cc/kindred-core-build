/**
 * Who may choose a workspace's AI model, and which models may be chosen
 * (owner, 2026-12-16; docs/operations/AI_MODELS.md, "Workspace model choice").
 *
 * A plan feature: the Super Admin turns it on per plan (Super Admin → Plans,
 * key `ai_model_choice`, off by default, so off on every plan until a plan
 * turns it on; no migration names it). The Super Admin also says, per model,
 * "Workspaces may choose" (ai_models.workspace_selectable, migration 307).
 *
 * The rule, one for the web panel (the AI section's Behavior page, the
 * playground) and the server (server/routes/ai-agent/modelChoice.ts,
 * server/services/ai/workspaceModelChoice.ts, the route resolver):
 *   - the plan's effective `ai_model_choice` is exactly `true` (a plan not
 *     read yet, or unreadable, is off);
 *   - with it, every member sees the models on offer and the choice; the
 *     workspace's owner and admins change it (the role every AI settings
 *     write asks for);
 *   - a model is on offer when the Super Admin enabled it for routing and
 *     for workspaces, it is not retired, it has an open price (input and
 *     output: "no price, no route") and its provider is enabled with a key;
 *   - a saved choice is kept when the plan loses the key or the model stops
 *     being on offer, but nothing uses it then (the route is the platform's).
 *
 * Without the key a workspace sees no model names: a locked card.
 *
 * Pure: no I/O.
 */
import { canManageWorkspaceAi } from './aiAdvancedTools.js';

/** The plan key (server/services/billing/capabilityRegistry.ts). */
export const AI_MODEL_CHOICE_KEY = 'ai_model_choice';

/** Whether the plan's effective value turns the choice on: exactly `true`. */
export function aiModelChoicePlanAllows(planValue: unknown): boolean {
  return planValue === true;
}

export type AiModelChoiceAccess = 'locked' | 'view' | 'edit';

/**
 * What a member gets on the card: `locked` (the plan does not allow it: no
 * model names), `view` (allowed, read only) or `edit` (allowed, the owner or
 * an admin, or a platform admin).
 */
export function aiModelChoiceAccess(input: {
  planValue: unknown;
  role: string | null | undefined;
  isPlatformAdmin?: boolean;
}): AiModelChoiceAccess {
  if (!aiModelChoicePlanAllows(input.planValue)) return 'locked';
  return input.isPlatformAdmin || canManageWorkspaceAi(input.role) ? 'edit' : 'view';
}

/** The facts about one catalog model that decide whether workspaces may choose it. */
export interface OfferableModelFacts {
  /** The Super Admin enabled it for routing (ai_models.selectable) and it is active. */
  selectable: boolean;
  /** "Workspaces may choose" (ai_models.workspace_selectable). */
  workspaceSelectable: boolean;
  /** Today's lifecycle (a suggestion's shutdown day counts). */
  lifecycle: 'active' | 'deprecated' | 'retired';
  /** An open rate card with input and output prices. */
  priced: boolean;
  /** Its provider is enabled and its key decrypts. */
  providerUsable: boolean;
}

/** Whether a model is on offer to workspaces. */
export function isModelOfferedToWorkspaces(m: OfferableModelFacts): boolean {
  return m.selectable && m.workspaceSelectable && m.lifecycle !== 'retired' && m.priced && m.providerUsable;
}

/** A (provider, model) pair as the API carries it. */
export interface AiModelRef {
  provider: string;
  model: string;
}

export function sameModel(a: AiModelRef | null | undefined, b: AiModelRef | null | undefined): boolean {
  return !!a && !!b && a.provider === b.provider && a.model === b.model;
}
