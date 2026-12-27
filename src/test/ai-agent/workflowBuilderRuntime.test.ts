/**
 * The workflow editor, the validator and the runtime speak of the same steps:
 * what the editor stores and the validator accepts is what the runtime runs.
 */
import { describe, expect, it } from 'vitest';
import { LIVE_WORKFLOW_ACTIONS, LIVE_WORKFLOW_TRIGGERS } from '../../../shared/aiWorkflows';
import { classifyWorkflowStep, evaluateWorkflows } from '../../../server/services/ai-agent/runtime/workflowRuntime.js';
import { normalizeWorkflowSteps, pickStepMessage, stepsToStore } from '../../../server/services/ai-agent/runtime/workflowSteps.js';
import { ALLOWED_ACTION_TYPES, ALLOWED_TRIGGERS, previewWorkflow, validateWorkflow } from '../../../server/services/ai-agent/workflows/validate.js';

/** A step as the editor stores it. */
const step = (type: string, fields: Record<string, unknown> = {}) => ({ type: 'action', action: { type, ...fields } });
const condition = (type: string, value?: unknown) => ({ type: 'condition', condition: { type, ...(value === undefined ? {} : { value }) } });
const draft = (steps: Array<Record<string, unknown>>) => ({ name: 'w', trigger_json: { type: 'visitor_first_message' }, steps_json: steps });

function evaluate(steps: unknown[], over: Record<string, unknown> = {}) {
  const ctx = {
    inputLanguage: 'fa', responseLanguage: 'fa', topTopic: null, detectedTopics: [], conversationState: { _metadata: {} },
    runtimeConfig: { workflows: [{ id: 'w', name: 'w', enabled: true, status: 'active', trigger_json: { type: 'visitor_first_message' }, steps_json: steps }] },
    ...over,
  };
  const r = evaluateWorkflows(ctx as unknown as Parameters<typeof evaluateWorkflows>[0], 'visitor_first_message');
  return { ran: r.matches.flatMap((m) => m.normalizedSteps.map((s) => s.actionType)), skipped: r.skippedActions.map((a) => a.skippedReason) };
}

describe('the editor’s steps at runtime', () => {
  it.each([
    ['send_ai_message', { message: 'سلام' }, 'send_message'],
    ['ask_visitor_question', { message: 'کدام پلن؟' }, 'ask_question'],
  ])('%s runs with its text once it is saved', (type, fields, actionType) => {
    const [n] = normalizeWorkflowSteps(stepsToStore([step(type, fields)]));
    expect(n.actionType).toBe(actionType);
    expect(classifyWorkflowStep(n).capability).toBe('executed');
    expect(pickStepMessage(n.payload, 'fa')).toBe(fields.message);
  });

  it('a message stored before messages were sent is not sent until it is saved again', () => {
    const [stored, handoff] = normalizeWorkflowSteps([step('send_ai_message', { message: 'old text' }), step('handoff')]);
    expect(classifyWorkflowStep(stored)).toEqual({ capability: 'planned', reason: 'saved_before_it_ran' });
    expect(classifyWorkflowStep(handoff).capability).toBe('executed');
  });

  it('storing changes the name, and gives a text the id its translations keep; nothing else', () => {
    const steps = [step('ask_visitor_question', { message: 'x', continue_ai: true }), condition('language_equals', 'tr'), step('handoff')];
    const stored = stepsToStore(steps);
    expect(stored).toEqual([{ ...step('ask_question', { message: 'x', continue_ai: true }), id: expect.stringMatching(/^[A-Za-z0-9_-]{1,40}$/) }, steps[1], steps[2]]);
    expect(stepsToStore(stored)).toEqual(stored);
  });

  it('a tag and a priority keep their value; a nested payload still wins', () => {
    const [tag, priority, nested] = normalizeWorkflowSteps([
      step('add_tag', { tag: 'vip' }), step('mark_priority', { priority: 'low' }), step('add_tag', { tag: 'a', payload: { tag: 'b' } }),
    ]);
    expect(tag.payload.tag).toBe('vip');
    expect(priority.payload.priority).toBe('low');
    expect(nested.payload.tag).toBe('b');
  });

  it('the editor offers exactly the actions the runtime runs', () => {
    const runs = ALLOWED_ACTION_TYPES.filter((type) => (
      classifyWorkflowStep(normalizeWorkflowSteps(stepsToStore([step(type, { message: 'x', tag: 'x' })]))[0]).capability === 'executed'));
    expect(runs.filter((type) => type !== 'send_message' && type !== 'ask_question').sort()).toEqual([...LIVE_WORKFLOW_ACTIONS].sort());
    expect(ALLOWED_TRIGGERS).toEqual(expect.arrayContaining([...LIVE_WORKFLOW_TRIGGERS]));
  });

  it('a known step that is not built yet is planned, not refused', () => {
    expect(classifyWorkflowStep(normalizeWorkflowSteps([step('assign_main_inbox')])[0]).capability).toBe('planned');
  });
});

describe('what may be switched on', () => {
  it('takes both names of a message and a question, with a text', () => {
    for (const type of ['send_ai_message', 'send_message', 'ask_visitor_question', 'ask_question']) {
      expect(validateWorkflow(draft([step(type, { message: 'x' })]))).toEqual({ valid: true, errors: [] });
      expect(validateWorkflow(draft([step(type)])).valid).toBe(false);
    }
  });

  it('a tag step needs its tag', () => {
    expect(validateWorkflow(draft([step('add_tag')])).valid).toBe(false);
    expect(validateWorkflow(draft([step('add_tag', { tag: 'vip' })])).valid).toBe(true);
  });
});

describe('a condition step', () => {
  it('lets the steps after it run only when it is met', () => {
    const steps = [condition('language_equals', 'tr'), step('handoff')];
    expect(evaluate(steps)).toEqual({ ran: [], skipped: ['condition_not_met'] });
    expect(evaluate(steps, { inputLanguage: 'tr' })).toEqual({ ran: ['handoff'], skipped: [] });
  });

  it('keeps what stands before it', () => {
    expect(evaluate([step('add_tag', { tag: 'a' }), condition('language_equals', 'tr'), step('handoff')]))
      .toEqual({ ran: ['add_tag'], skipped: ['condition_not_met'] });
  });

  it('ends the workflow when the runtime cannot tell', () => {
    expect(evaluate([condition('business_hours_status', 'open'), step('handoff')]).ran).toEqual([]);
    expect(evaluate([{ type: 'if' }, step('handoff')]).ran).toEqual([]);
  });

  it('an e-mail asked for without a value is one that exists', () => {
    const steps = [condition('visitor_email_exists'), step('handoff')];
    expect(evaluate(steps).ran).toEqual([]);
    expect(evaluate(steps, { prechat: { email: 'a@example.com' } }).ran).toEqual(['handoff']);
  });

  it('the preview asks for no e-mail when the condition does', () => {
    const plan = (visitorEmail: string | null) => previewWorkflow({
      workflowDraft: draft([condition('visitor_email_exists', false), step('handoff')]), sampleMessage: 'x', sampleContext: { visitorEmail },
    }).plannedActions.length;
    expect([plan(null), plan('a@example.com')]).toEqual([1, 0]);
    expect(evaluate([condition('visitor_email_exists', false), step('handoff')], { prechat: { email: null } }).ran).toEqual(['handoff']);
  });

  it('the preview stops where the runtime stops', () => {
    const preview = previewWorkflow({
      workflowDraft: draft([step('add_tag', { tag: 'a' }), condition('language_equals', 'tr'), step('handoff')]),
      sampleMessage: 'x', sampleContext: { language: 'fa' },
    });
    expect(preview.plannedActions.map((a) => a.type)).toEqual(['add_tag']);
  });
});
