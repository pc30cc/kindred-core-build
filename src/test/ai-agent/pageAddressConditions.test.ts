/**
 * "Page address contains …" on a message trigger and on a workflow is
 * written as a person reads an address, and the visitor's browser sends it
 * percent-encoded: the two are compared readable, in the runtime and in the
 * editor's preview, by the smart rules' own comparison.
 */
import { describe, expect, it } from 'vitest';
import { evaluateMessageTriggers } from '../../../server/services/ai-agent/runtime/triggerRuntime.js';
import { evaluateWorkflows } from '../../../server/services/ai-agent/runtime/workflowRuntime.js';
import { previewWorkflow } from '../../../server/services/ai-agent/workflows/validate.js';
import { makeConversationState, makeSettings } from './helpers/engineFixtures.js';

const EVENT = 'visitor_first_message' as const;
/** The address as the visitor's browser sends it. */
const sent = (readable: string) => new URL(readable).href;
const PAGE = 'https://shop.example/تماس-با-ما/Office?ref=home';

const contextOf = (currentPageUrl: string | null, runtimeConfig: Record<string, unknown>) => ({
  workspaceId: 'ws-1', conversationId: 'conv-1', visitorText: 'سلام', inputLanguage: 'fa', responseLanguage: 'fa',
  topTopic: null, detectedTopics: [], settings: makeSettings(), conversationState: makeConversationState(),
  answerStrategy: null, now: Date.now(), currentPageUrl, runtimeConfig,
}) as never;

const evaluators: Array<[string, (url: string | null, part: string) => boolean]> = [
  ['a message trigger', (url, part) => evaluateMessageTriggers(contextOf(url, {
    messageTriggers: [{
      id: 't', name: 'T', event_type: EVENT, enabled: true, conditions_json: { page_url_contains: part },
      action_type: 'send_message', action_json: { message: 'سلام' }, translations: {},
    }],
  }), EVENT).matchedTriggerIds.length === 1],
  ['a workflow', (url, part) => evaluateWorkflows(contextOf(url, {
    workflows: [{
      id: 'w', name: 'W', description: null, enabled: true, status: 'active', version: 1,
      trigger_json: { event: EVENT, conditions: [{ type: 'page_url_contains', value: part }] },
      steps_json: [{ type: 'send_message', payload: { body: 'سلام' } }],
    }],
  }), EVENT).matchedWorkflowIds.length === 1],
  ["the workflow editor's preview", (url, part) => previewWorkflow({
    workflowDraft: {
      name: 'W', trigger_json: { type: EVENT },
      steps_json: [{ type: 'condition', condition: { type: 'page_url_contains', value: part } }],
    } as never,
    sampleMessage: 'سلام', sampleContext: { pageUrl: url ?? undefined },
  }).matchedConditions.length === 1],
];

describe.each(evaluators)('%s', (_name, matches) => {
  it.each([
    ['تماس', true],
    ['/تماس-با-ما', true],
    // Pasted from the address bar, encoded, whole or cut inside a letter.
    [encodeURI('/تماس'), true],
    [encodeURI('/تماس').toLowerCase(), true],
    ['%D8%AA%D9', true],
    ['office', true],
    ['محصول', false],
  ])('on a Persian page, %j → %s', (part, expected) => {
    expect(matches(sent(PAGE), part)).toBe(expected);
  });

  it('a page with a broken address, or none, is compared as it is', () => {
    expect(matches('https://shop.example/%D8%AA%D9%85%D8%A7%D8%B3/%E0%A4', 'تماس')).toBe(true);
    expect(matches('https://shop.example/contact', 'contact')).toBe(true);
    expect(matches(null, 'contact')).toBe(false);
  });
});
