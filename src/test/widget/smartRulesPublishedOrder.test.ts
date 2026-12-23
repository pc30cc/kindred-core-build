// @vitest-environment node
/**
 * Which smart rules a visitor gets, when a workspace has more than one page
 * load carries, is decided by what is published: a priority saved as a draft
 * moves nothing until it is published.
 */
import { describe, it, expect } from 'vitest';
import { loadPublicSmartRules, SMART_PUBLIC_RULE_LIMIT } from '../../../server/services/widget/smartEngagement';
import { createFakeDb } from './widgetConfigFakeDb';

const WS = 'ws-many-rules';
const ruleId = (n: number) => `rule-${String(n).padStart(2, '0')}`;

/** An active rule whose draft priority may differ from the published one. */
function rule(n: number, published: number, draft = published) {
  return {
    id: ruleId(n), workspace_id: WS, status: 'active', schema_version: 1, published_version: 1,
    priority: draft, published_priority: published, published_schema_version: 1,
    published_trigger_config: { type: 'page_load' },
    published_audience_config: {},
    published_content_config: { default_locale: 'en', locales: { en: { title: 'Hi', body: 'Hi', cta_label: '' } } },
    published_presentation_config: { mode: 'launcher_nudge', action: 'none' },
    published_schedule_config: {}, published_frequency_config: null, published_behavior_config: null,
  };
}
const served = async (rows: Array<Record<string, unknown>>) =>
  (await loadPublicSmartRules(createFakeDb({ widget_smart_rules: rows }).client, WS, true)).rules.map((r) => r.id);

describe('the public rules of a workspace with more than a page load carries', () => {
  const total = SMART_PUBLIC_RULE_LIMIT + 2;
  // Published 100 (rule-01) down to 79: rule-21 and rule-22 are past the limit.
  const rows = Array.from({ length: total }, (_, i) => rule(i + 1, 100 - i));
  const firstOnes = Array.from({ length: SMART_PUBLIC_RULE_LIMIT }, (_, i) => ruleId(i + 1));

  it('keeps the highest published priorities, whatever the drafts say', async () => {
    expect(await served(rows)).toEqual(firstOnes);
    const drafts = [rule(1, 100, 0), ...rows.slice(1, -1), rule(total, 100 - total + 1, 1000)];
    expect(await served(drafts)).toEqual(firstOnes);
  });

  it('orders equal priorities by id, as the page does', async () => {
    const equal = Array.from({ length: total }, (_, i) => rule(total - i, 100));
    expect(await served(equal)).toEqual(firstOnes);
  });
});
