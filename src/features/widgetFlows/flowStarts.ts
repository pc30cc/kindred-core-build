/** What starts a flow: the quick topics, the home screen's contact cards, the smart actions and the AI's questions that name it, as they are saved. */
import { useMemo } from 'react';
import { useTranslation } from '@/i18n';
import { useSmartRules } from '@/hooks/useSmartRules';
import { useWidgetFlows } from '@/hooks/useWidgetFlows';
import { useWidgetSettings } from '@/hooks/useWidgetSettings';
import { topicAction, type ChatTemplateTopic } from '../../../shared/chatTemplateCatalog';
import { isolateBidi } from '@/lib/bidi';
import type { FlowWords } from './words';

export interface FlowStart { from: 'topic' | 'home_card' | 'smart_rule' | 'question'; name: string }
export type FlowStarts = ReadonlyMap<string, FlowStart[]>;

/** Undefined until all are read: nothing is said of a flow before. */
export function useFlowStarts(workspaceId: string | undefined): FlowStarts | undefined {
  const { locale } = useTranslation();
  const { data: settings } = useWidgetSettings(workspaceId);
  const { data: rules } = useSmartRules(workspaceId);
  const { data: flows } = useWidgetFlows(workspaceId);
  return useMemo(() => {
    if (!settings || !rules || !flows) return undefined;
    const starts = new Map<string, FlowStart[]>();
    const add = (flow: string | null | undefined, from: FlowStart['from'], name: string) => { if (flow) starts.set(flow, [...starts.get(flow) ?? [], { from, name }]); };
    const topics = settings.widget_template_options?.topics;
    for (const topic of (Array.isArray(topics) ? topics : []) as ChatTemplateTopic[]) if (topicAction(topic) === 'flow') add(topic.flowId, 'topic', topic.label);
    for (const card of Array.isArray(settings.home_cards) ? settings.home_cards : []) if (card.type === 'contact') add(card.flow_id, 'home_card', card.title[locale] || Object.values(card.title).find(Boolean) || '');
    for (const rule of rules) if (rule.presentation_config?.action === 'start_flow') add(rule.presentation_config.flow_id, 'smart_rule', rule.name);
    for (const asked of flows.questions ?? []) add(asked.flow_id, 'question', asked.question);
    return starts;
  }, [settings, rules, flows, locale]);
}

export const startWords = (w: FlowWords, { from, name }: FlowStart): string => w(`starts.${from}`, { name: isolateBidi(name) });
