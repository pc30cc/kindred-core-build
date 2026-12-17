/**
 * The playground's model override (AI section → Playground): which models a
 * workspace may test a reply with, checked on the server against the
 * catalog (docs/design/2026-12-16-ai-models.md §2.12).
 *
 * Allowed: the workspace's effective head model (what answers its visitors
 * now, whatever the plan), and, when the plan has `ai_model_choice`, every
 * model on offer to workspaces (shared/aiModelChoice.ts). Anything else is
 * refused (400 model_not_available): a member can no longer make the
 * platform call any model id it likes.
 *
 * The answer is a config PINNED to that one model (no failover: an operator
 * testing a model must see that model's own answer or error), on its own
 * provider's key, never the head's key with another vendor's model id.
 */
import type { ServerConfig } from '../../config.js';
import type { AIConfig } from '../../../shared/ai/types.js';
import { resolveAIRoute } from './routing.js';
import { getCatalogSnapshot } from './catalog.js';
import { providerAiConfig } from './providerStore.js';
import { isOfferedIn, workspacePlanAllowsChoice } from './workspaceModelChoice.js';

export interface PlaygroundModelRequest {
  model: string;
  /** Optional: the model's provider (the panel sends it; a bare id matches the first allowed model with that id). */
  provider?: string;
}

/** The pinned config for an allowed override, or null when the model is not allowed for this workspace. */
export async function resolvePlaygroundModel(
  config: ServerConfig,
  workspaceId: string,
  req: PlaygroundModelRequest,
): Promise<AIConfig | null> {
  const want = (provider: string, model: string) =>
    model === req.model && (!req.provider || req.provider === provider);

  // 1. The effective head model (BYOK, the workspace's choice, the platform
  // chain or the legacy default): always testable.
  const route = await resolveAIRoute(config, workspaceId);
  const head = route?.entries[0];
  if (head && want(head.provider, head.model)) return { ...head };

  // 2. A model the workspace may choose (plan key + on offer). Never for a
  // BYOK workspace: its own key pays, and the platform's models are not its.
  if (route?.source === 'workspace_byok') return null;
  if (!(await workspacePlanAllowsChoice(config, workspaceId))) return null;
  const snap = await getCatalogSnapshot(config);
  if (snap.status !== 'ok') return null;
  for (const row of snap.models.values()) {
    if (!want(row.provider, row.model_key)) continue;
    const ref = { provider: row.provider, model: row.model_key };
    if (!isOfferedIn(snap, ref)) continue;
    return providerAiConfig(snap.providers.get(ref.provider)!, ref.model);
  }
  return null;
}
