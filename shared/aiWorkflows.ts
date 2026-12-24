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

/**
 * The editor's names of a message and a question. The runtime runs its own
 * names, which a workflow gets when it is saved or switched on: one stored
 * with the editor's was saved before its text was ever sent, and starts to
 * send it only when somebody saves it or switches it on again.
 */
export const RUNTIME_ACTION_NAMES: Readonly<Record<string, string>> = {
  send_ai_message: 'send_message',
  ask_visitor_question: 'ask_question',
};

export const WORKFLOW_PRIORITIES = ['low', 'normal', 'high', 'urgent'] as const;
