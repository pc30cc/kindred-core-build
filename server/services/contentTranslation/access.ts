/** Who may translate the workspace's own texts, and what of it their plan has (docs/visitor-widget/P2D.md §8). */
import type { ServerConfig } from '../../config.js';
import { checkEntitlementFromDB, checkModuleAccess } from '../../middleware/featureGating.js';
import { isUnreadableEntitlementReason } from '../billing/entitlementParse.js';
import { checkKnowledgeBasePermissionDetailed } from '../knowledge-base/access.js';
import type { WorkspaceAuth } from '../../lib/workspaceAuth.js';
import { CONTENT_TRANSLATION_KEY, contentTranslationPlanAllows, type ContentKindInfo } from '../../../shared/contentTranslation.js';

export type PlanAnswer = 'on' | 'off' | 'unreadable';

type Verdict = { allowed?: unknown; plan?: string; reason?: string };
const answer = (v: Verdict, on: boolean): PlanAnswer =>
  on ? 'on' : v.plan === 'error' || isUnreadableEntitlementReason(v.reason) ? 'unreadable' : 'off';

/**
 * The plan now, not a cached copy: `plan` for writing and publishing, `ai` for
 * AI Translate (the AI Assistant module as well). `unreadable` is refused too,
 * as an outage and not as a plan's answer.
 */
export async function contentTranslationPlan(config: ServerConfig, workspaceId: string): Promise<{ plan: PlanAnswer; ai: PlanAnswer }> {
  const opts = { selfHostBillingUnlimited: config.selfHostBillingUnlimited === true };
  const [key, module] = await Promise.all([
    checkEntitlementFromDB(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, CONTENT_TRANSLATION_KEY, opts),
    checkModuleAccess(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, 'ai_assistant', opts),
  ]);
  const plan = answer(key, contentTranslationPlanAllows(key.allowed));
  return { plan, ai: plan === 'on' ? answer(module, module.allowed === true) : plan };
}

export interface ContentRights {
  /** Owner, admins, a platform admin: every kind but the help center's. */
  manage: boolean;
  /** The help center's texts. */
  knowledgeBase: { edit: boolean; publish: boolean };
}

/** Throws when a permission cannot be read: never told as a refusal. */
export async function contentRights(config: ServerConfig, workspaceId: string, auth: WorkspaceAuth): Promise<ContentRights> {
  const manage = auth.isAdmin || auth.role === 'owner' || auth.role === 'admin';
  if (auth.isAdmin) return { manage, knowledgeBase: { edit: true, publish: true } };
  const [edit, publish] = await Promise.all((['can_manage_knowledge_base', 'can_publish_knowledge_base'] as const)
    .map((permission) => checkKnowledgeBasePermissionDetailed(config, workspaceId, auth.userId, permission)));
  if (edit === 'unavailable' || publish === 'unavailable') throw new Error('help center permissions unreadable');
  return { manage, knowledgeBase: { edit: edit === 'granted', publish: publish === 'granted' } };
}

export function mayEditKind(rights: ContentRights, kind: Pick<ContentKindInfo, 'permission'>): boolean {
  return kind.permission === 'manage' ? rights.manage : rights.knowledgeBase.edit;
}
export function mayPublishKind(rights: ContentRights, kind: Pick<ContentKindInfo, 'permission'>): boolean {
  return kind.permission === 'manage' ? rights.manage : rights.knowledgeBase.edit && rights.knowledgeBase.publish;
}
