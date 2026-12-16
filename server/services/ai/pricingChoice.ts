/**
 * The two facts about a workspace's own model (PR 3, plan key
 * `ai_model_choice`) that its "≈ N conversations" needs, kept apart so the
 * prices never read the live call route (a short cooldown of the chosen
 * model must not move the billing page's numbers; owner decision 2):
 *
 *   savedChoiceRef(cfg, ws)     the model the workspace saved, or null
 *   planAllowsChoice(cfg, ws)   whether its current plan has `ai_model_choice`
 *
 * Until PR 3 (migration 308) is merged nobody can save a choice: both answer
 * "no". With PR 3 they read its stored choice and its plan check
 * (server/services/ai/workspaceModelChoice.ts).
 */
import type { ServerConfig } from '../../config.js';
import type { RouteRef } from '../../../shared/ai/modelRouting.js';

export async function savedChoiceRef(_config: ServerConfig, _workspaceId: string): Promise<RouteRef | null> {
  return null;
}

export async function planAllowsChoice(_config: ServerConfig, _workspaceId: string): Promise<boolean> {
  return false;
}
