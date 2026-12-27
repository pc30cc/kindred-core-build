/**
 * What GET /api/widget/config says of the workspace's guided flows
 * (docs/visitor-widget/P3B.md §4.1): which can be started, and the words every
 * one needs. The whole key is absent for a workspace without a live flow,
 * without the plan, or with the chat switched off; no step is ever in it.
 */
import { VISITOR_FLOWS_KEY } from '../../../../shared/visitorWidgetPlanKeys.js';
import type { FlowWordKey } from '../../../../shared/widgetFlowWords.js';
import type { WidgetEntitlements } from '../entitlements.js';
import type { PublicSmartRule } from '../smartEngagement.js';
import { visitorFlowWords } from '../visitorWords.js';

/** Whether the plan has the flows: read as "no" when it cannot be read. */
export const planHasFlows = (entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined): boolean =>
  entitlements?.features[VISITOR_FLOWS_KEY] === true;

export interface PublicFlowsConfig {
  /** The flows a topic, a home card or a smart rule may start. */
  ids: string[];
  words: Record<FlowWordKey, string>;
  styleUrl: string | null;
}

/** The flows a visitor can start now, whoever asks. */
export const startableFlows = (
  ids: readonly string[], entitlements: Pick<WidgetEntitlements, 'features'> | null | undefined, chatEnabled: boolean,
): ReadonlySet<string> => new Set(chatEnabled && planHasFlows(entitlements) ? ids : []);

export function publicFlowsConfig(flows: ReadonlySet<string>, language: string, styleUrl: string | null): PublicFlowsConfig | null {
  return flows.size ? { ids: [...flows], words: visitorFlowWords(language).words, styleUrl } : null;
}

/** A rule that starts a flow which cannot be started now opens the chat. */
export function smartRulesWithFlows(rules: PublicSmartRule[], flows: ReadonlySet<string>): PublicSmartRule[] {
  return rules.map((rule) => {
    const { flow_id: flow, ...rest } = rule.presentation_config;
    return rest.action !== 'start_flow' || (flow && flows.has(flow)) ? rule : { ...rule, presentation_config: { ...rest, action: 'open_chat' } };
  });
}
