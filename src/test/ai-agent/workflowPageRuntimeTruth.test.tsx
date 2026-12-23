/**
 * The workflow editor offers what the runtime runs: an event or an action not
 * built yet is listed as coming soon and cannot be chosen, and what the owner
 * types for a step is what the runtime reads (runtime/workflowSteps.ts).
 */
import { beforeAll, beforeEach, expect, it, vi } from 'vitest';
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';

vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/i18n', async () => {
  const en = (await import('@/i18n/locales/en')).default;
  const t = (key: string, params: Record<string, unknown> = {}) => {
    const text = key.split('.').reduce<unknown>((o, p) => (o as Record<string, unknown> | undefined)?.[p], en);
    return typeof text === 'string' ? text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(params[name])) : key;
  };
  return { useTranslation: () => ({ t, dir: 'ltr', locale: 'en' }) };
});
const api = vi.hoisted(() => ({ listWorkflows: vi.fn(), createWorkflow: vi.fn(), updateWorkflow: vi.fn() }));
vi.mock('@/lib/ai-agent-api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/ai-agent-api')>();
  return { ...actual, aiAgentApi: { ...actual.aiAgentApi, ...api } };
});

// Radix Select needs these DOM APIs, which jsdom does not implement.
beforeAll(() => {
  Object.assign(window.HTMLElement.prototype, {
    hasPointerCapture: () => false, releasePointerCapture: () => {}, scrollIntoView: () => {},
  });
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});

const WorkflowPage = (await import('@/pages/app/ai-agent/WorkflowPage')).default;

const workflow = (extra: Record<string, unknown>) => ({
  id: 'w-1', workspace_id: 'ws-1', name: 'Saved one', description: null, enabled: true, status: 'active', version: 1,
  trigger_json: { event: 'visitor_first_message' }, steps_json: [], ...extra,
});

beforeEach(() => {
  Object.values(api).forEach((f) => f.mockReset().mockResolvedValue({ item: {} }));
  api.listWorkflows.mockResolvedValue({ items: [] });
});

async function newDialog() {
  render(<WorkflowPage />);
  fireEvent.click((await screen.findAllByRole('button', { name: /new workflow/i }))[0]);
  return screen.findByRole('dialog');
}
async function open(dialog: HTMLElement, select: number) {
  fireEvent.click(within(dialog).getAllByRole('combobox')[select]);
  return screen.findByRole('listbox');
}
const option = (list: HTMLElement, name: RegExp) => within(list).getByText(name).closest('[role="option"]');

it('an event or an action that does not run yet cannot be chosen', async () => {
  const dialog = await newDialog();
  const events = await open(dialog, 0);
  expect(option(events, /^topic_detected$/)).not.toHaveAttribute('data-disabled');
  expect(option(events, /no_operator_online.*coming soon/i)).toHaveAttribute('data-disabled');
  fireEvent.click(option(events, /^topic_detected$/) as HTMLElement);
  fireEvent.click(within(dialog).getByRole('button', { name: /add step/i }));
  const actions = await open(dialog, 1);
  expect(option(actions, /^add_tag$/)).not.toHaveAttribute('data-disabled');
  expect(option(actions, /create_ticket.*coming soon/i)).toHaveAttribute('data-disabled');
});

it("a step's question and tag are saved where the runtime reads them", async () => {
  api.listWorkflows.mockResolvedValue({ items: [workflow({
    steps_json: [{ type: 'action', action: { type: 'ask_question' } }, { type: 'action', action: { type: 'add_tag' } }],
  })] });
  render(<WorkflowPage />);
  await screen.findByText('Saved one');
  fireEvent.click(screen.getByTitle('Edit'));
  const dialog = await screen.findByRole('dialog');
  fireEvent.change(within(dialog).getByPlaceholderText('Question text…'), { target: { value: 'Which plan?' } });
  fireEvent.change(within(dialog).getByPlaceholderText('Tag…'), { target: { value: 'sales' } });
  fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
  await waitFor(() => expect(api.updateWorkflow).toHaveBeenCalledTimes(1));
  expect(api.updateWorkflow.mock.calls[0][1].steps_json).toEqual([
    { type: 'action', action: { type: 'ask_visitor_question', message: 'Which plan?' } },
    { type: 'action', action: { type: 'add_tag', tag: 'sales' } },
  ]);
});

it('a saved workflow that does not run says so in the list', async () => {
  api.listWorkflows.mockResolvedValue({ items: [
    workflow({}), workflow({ id: 'w-2', name: 'Waiting one', trigger_json: { event: 'no_operator_online' } }),
  ] });
  render(<WorkflowPage />);
  await screen.findByText('Waiting one');
  expect(screen.getAllByText(/not.*runtime|runtime.*not/i)).toHaveLength(1);
});

it('a message saved before it was ever sent says so, and stored steps of any shape are shown', async () => {
  api.listWorkflows.mockResolvedValue({ items: [
    workflow({ steps_json: [{ type: 'action', action: { type: 'send_ai_message', message: 'old text' } }] }),
    workflow({ id: 'w-2', name: 'Odd one', steps_json: { steps: [] } }),
    workflow({ id: 'w-3', name: 'Older one', steps_json: [{ type: 'handoff' }, { type: 'action', action: 'handoff' }] }),
  ] });
  render(<WorkflowPage />);
  await screen.findByText('Odd one');
  expect(screen.getAllByText(/sent after you save it again/)).toHaveLength(1);
  for (const n of [1, 2]) {
    fireEvent.click(screen.getAllByTitle('Edit')[n]);
    const dialog = await screen.findByRole('dialog');
    fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
    await waitFor(() => expect(api.updateWorkflow).toHaveBeenCalledTimes(n));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
  }
  expect(api.updateWorkflow.mock.calls[1][1].steps_json).toEqual([{ type: 'handoff' }, { type: 'action', action: 'handoff' }]);
});

it('saving keeps the event, the conditions and the nested text a workflow came with', async () => {
  const conditions = [{ type: 'language_equals', value: 'tr' }];
  api.listWorkflows.mockResolvedValue({ items: [workflow({
    trigger_json: { event: 'human_requested', conditions },
    steps_json: [{ type: 'action', action: { type: 'send_message', payload: { message: 'stored text' } } }],
  })] });
  render(<WorkflowPage />);
  await screen.findByText('Saved one');
  fireEvent.click(screen.getByTitle('Edit'));
  const dialog = await screen.findByRole('dialog');
  expect(within(dialog).getByPlaceholderText('Message template…')).toHaveValue('stored text');
  fireEvent.click(within(dialog).getByRole('button', { name: /save changes/i }));
  await waitFor(() => expect(api.updateWorkflow).toHaveBeenCalledTimes(1));
  expect(api.updateWorkflow.mock.calls[0][1]).toMatchObject({
    trigger_json: { type: 'human_requested', conditions },
    steps_json: [{ type: 'action', action: { type: 'send_ai_message', message: 'stored text' } }],
  });
});
