/**
 * The two facts about a workspace's own model (PR 3, plan key
 * `ai_model_choice`) that its "≈ N conversations" needs, kept apart from the
 * call route so the prices never read the live route (a short cooldown of
 * the chosen model must not move the billing page's numbers; owner
 * decision 2):
 *
 *   savedChoiceRef(cfg, ws)     the model the workspace saved, or null
 *   planAllowsChoice(cfg, ws)   whether its current plan has `ai_model_choice`
 *
 * Both are PR 3's own reads (server/services/ai/workspaceModelChoice.ts: the
 * stored choice through its 15 s cache, the plan through the entitlement
 * cache); whether the saved model is on offer is PR 3's `isOfferedIn`, used
 * by conversationPricing.ts. One rule, one place.
 */
import type { ServerConfig } from '../../config.js';
import type { RouteRef } from '../../../shared/ai/modelRouting.js';
import { getStoredChoice, workspacePlanAllowsChoice } from './workspaceModelChoice.js';

export async function savedChoiceRef(config: ServerConfig, workspaceId: string): Promise<RouteRef | null> {
  const stored = await getStoredChoice(config, workspaceId);
  return stored ? { provider: stored.provider, model: stored.model } : null;
}

export async function planAllowsChoice(config: ServerConfig, workspaceId: string): Promise<boolean> {
  return workspacePlanAllowsChoice(config, workspaceId);
}
