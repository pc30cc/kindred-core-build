/**
 * What a guided flow leans on, as it is now: the forms, the articles, the
 * departments and the AI (shared/widgetFlows.ts FlowReferences). Read for the
 * editor's validation and before a flow goes live; what a visitor meets later
 * is world.ts' to say.
 */
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import { flowArticleSlugs, type FlowDocument, type FlowReferences } from '../../../../shared/widgetFlows.js';
import { WIDGET_TICKETS_KEY } from '../../../../shared/visitorWidgetPlanKeys.js';
import { checkModuleAccess } from '../../../middleware/featureGating.js';
import { isUnreadableEntitlementReason } from '../../billing/entitlementParse.js';
import { resolveWidgetVisibleDepartments } from '../../calls/departments.js';
import { resolveKbLock } from '../../knowledge-base/locks.js';
import { publicArticles } from '../../knowledge-base/publicArticles.js';
import type { WidgetEntitlements } from '../entitlements.js';
import { readTicketSettings } from '../tickets/settings.js';
import { planHasForms } from '../forms/publicForms.js';
import { readWidgetForms } from '../forms/store.js';
import { platformAiVerdict } from '../visitorMessage.js';

/** Which of these slugs are articles a visitor may read in the widget now. Throws when they cannot be read. */
export async function readableArticles(config: ServerConfig, workspaceId: string, slugs: readonly string[]): Promise<ReadonlySet<string>> {
  if (!slugs.length) return new Set();
  const { data, error } = await publicArticles(config, workspaceId, 'slug', await resolveKbLock(config, workspaceId))
    .eq('visible_in_widget', true).in('slug', [...slugs]);
  if (error) throw new Error(`reading a flow's articles: ${error.message}`);
  return new Set(((data ?? []) as unknown as Array<{ slug: string | null }>).flatMap((row) => row.slug ?? []));
}

/** out: not in the plan. off: in it, but it answers no visitor (the platform's or the workspace's switch, or its mode). */
async function aiOf(config: ServerConfig, sb: ServiceClient, workspaceId: string): Promise<FlowReferences['ai']> {
  const plan = await checkModuleAccess(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, 'ai_assistant');
  // A plan that cannot be read is no plan without it.
  if (!plan.allowed && !isUnreadableEntitlementReason(plan.reason)) return 'out';
  if ((await platformAiVerdict(config, workspaceId)).off) return 'off';
  const { data } = await sb.from('ai_agent_settings').select('enabled, mode').eq('workspace_id', workspaceId).maybeSingle();
  const answers = data?.enabled === true && String(data.mode ?? '').startsWith('auto_reply');
  return answers ? 'on' : 'off';
}

/** Throws when something could not be read: a flow is never refused for a failure. */
export async function flowReferences(
  config: ServerConfig, sb: ServiceClient, workspaceId: string, doc: FlowDocument, entitlements: Pick<WidgetEntitlements, 'features'>,
): Promise<FlowReferences> {
  const has = (...types: string[]) => doc.steps.some((step) => types.includes(step.type));
  const [forms, articles, departments, ai, tickets] = await Promise.all([
    has('form') ? readWidgetForms(sb, workspaceId) : [],
    readableArticles(config, workspaceId, flowArticleSlugs(doc)),
    has('department', 'handoff', 'ticket') ? resolveWidgetVisibleDepartments(config, workspaceId, 'chat') : [],
    has('ai') ? aiOf(config, sb, workspaceId) : 'on' as const,
    !has('ticket') ? 'on' as const : entitlements.features[WIDGET_TICKETS_KEY] !== true ? 'out' as const
      : readTicketSettings(sb, workspaceId).then(({ mode }) => (mode === 'off' ? 'off' as const : 'on' as const)),
  ]);
  return {
    formsPlanned: planHasForms(entitlements),
    forms: forms.filter((f) => f.placement === 'chat').map((f) => ({ id: f.id, enabled: f.enabled })),
    articles,
    departments: new Set(departments.map((d) => d.id)),
    ai,
    tickets,
  };
}
