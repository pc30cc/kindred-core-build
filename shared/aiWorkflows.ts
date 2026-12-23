/**
 * What a workflow of the AI agent can really do today. The editor offers only
 * these (the rest are shown as coming soon), and
 * src/test/ai-agent/workflowBuilderRuntime.test.ts holds the list to what the
 * runtime runs (server/services/ai-agent/runtime/workflowRuntime.ts).
 */

/** The events the engine raises for workflows. */
export const LIVE_WORKFLOW_TRIGGERS: readonly string[] = [
  'visitor_first_message',
  'topic_detected',
  'ai_no_answer',
  'human_requested',
];

/** The editor's steps that have an executor. */
export const LIVE_WORKFLOW_ACTIONS: readonly string[] = [
  'send_ai_message',
  'ask_visitor_question',
  'handoff',
  'mark_priority',
  'add_tag',
];

export const WORKFLOW_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
