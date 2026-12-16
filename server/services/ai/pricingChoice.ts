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
 * stored choice uncached, so a failure is not mistaken for "none"; the plan
 * through the entitlement cache); whether the saved model is on offer is PR 3's `isOfferedIn`, used
 * by conversationPricing.ts. One rule, one place.
 */
import type { ServerConfig } from '../../config.js';
import type { RouteRef } from '../../../shared/ai/modelRouting.js';
import { readStoredChoice, workspacePlanAllowsChoice } from './workspaceModelChoice.js';

/**
 * The saved model, read through PR 3's uncached readStoredChoice so a real
 * read failure THROWS (the caller then reports the choice as unknown: the
 * platform default's count, no model named), unlike the resolver's cached
 * getStoredChoice, which answers null on any error. Before 308 ('missing')
 * nobody chose: null.
 */
export async function savedChoiceRef(config: ServerConfig, workspaceId: string): Promise<RouteRef | null> {
  const stored = await readStoredChoice(config, workspaceId);
  if (stored.status !== 'ok' || !stored.row) return null;
  return { provider: stored.row.provider, model: stored.row.model };
}

export async function planAllowsChoice(config: ServerConfig, workspaceId: string): Promise<boolean> {
  return workspacePlanAllowsChoice(config, workspaceId);
}
