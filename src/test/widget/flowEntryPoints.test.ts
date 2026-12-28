/**
 * What may start a guided flow (docs/visitor-widget/P3B.md §3): a topic, a home
 * card and a smart rule name it by id, nothing else, and each is the way to the
 * team while the flow cannot be started or the plan has none.
 */
import { describe, expect, it } from 'vitest';
import { topicAction, visitorTopics, withTopicAction, type ChatTemplateTopic } from '../../../shared/chatTemplateCatalog';
import { cleanHomeCardsInput } from '../../../shared/widgetHomeCards';
import { templateOptionsDenied, templateOptionsForPlan } from '../../../shared/visitorWidgetPlanKeys';
import { smartRuleSchema } from '../../lib/widget/smartRules';

const FLOW = '33333333-3333-4333-8333-333333333333';
const WS = '11111111-1111-4111-8111-111111111111';
const ALL = { quickTopics: true, booking: true, queuePlace: true, flows: true };
const topic: ChatTemplateTopic = { label: 'Returns', icon: 'box', kind: 'link', flowId: FLOW, fallback: 'Ask us' };

describe('what starts a flow', () => {
  it('a topic, while the flow is live; else its fallback, to the team', () => {
    expect(topicAction(topic)).toBe('flow');
    expect(withTopicAction({ label: 'Returns', icon: 'box' }, 'flow')).toMatchObject({ kind: 'link', flowId: '' });
    expect(withTopicAction(topic, 'message')).not.toHaveProperty('flowId');
    const shown = (flows?: ReadonlySet<string>) => visitorTopics([topic], { aiAnswers: true, locale: 'en', flows });
    expect(shown(new Set([FLOW]))).toEqual([{ label: 'Returns', icon: 'box', flowId: FLOW }]);
    expect(shown(new Set())[0]).toEqual({ label: 'Ask us', icon: 'box' });
    expect(shown()[0]).not.toHaveProperty('flowId');
  });

  it('a topic of the plan: withheld without it, refused only when it is new', () => {
    const noFlows = { ...ALL, flows: false };
    expect(templateOptionsForPlan('default', { topics: [topic] }, ALL).topics![0]).toHaveProperty('flowId', FLOW);
    expect(templateOptionsForPlan('default', { topics: [topic] }, noFlows).topics![0]).not.toHaveProperty('flowId');
    expect(templateOptionsDenied('default', { topics: [topic] }, {}, noFlows)).toEqual(['visitor_flows']);
    expect(templateOptionsDenied('default', { topics: [topic] }, { topics: [topic] }, noFlows)).toEqual([]);
  });

  it('a contact card, by a flow\'s id only', () => {
    const card = (flow_id: unknown) => cleanHomeCardsInput([{ id: 'c1', type: 'contact', title: { en: 'Return' }, flow_id }], WS);
    expect(card(FLOW)).toMatchObject({ ok: true, value: [{ flow_id: FLOW }] });
    expect(card('')).toEqual({ ok: true, value: [{ id: 'c1', type: 'contact', title: { en: 'Return' } }] });
    for (const bad of ['returns', 'https://x.example', 7, {}]) expect(card(bad)).toMatchObject({ ok: false, problem: 'invalid_flow', field: 'flow_id' });
  });

  it('a smart rule, which must name one', () => {
    const issues = (presentation: object) => {
      const read = smartRuleSchema.safeParse({ presentation_config: { mode: 'launcher_nudge', open_in_new_tab: false, dismissible: true, ...presentation } });
      return read.success ? [] : read.error.issues.filter((i) => i.path[0] === 'presentation_config').map((i) => i.path.join('.'));
    };
    expect(issues({ action: 'start_flow', flow_id: FLOW })).toEqual([]);
    expect(issues({ action: 'start_flow' })).toEqual(['presentation_config.flow_id']);
    expect(issues({ action: 'start_flow', flow_id: 'returns' })).toEqual(['presentation_config.flow_id']);
  });
});
