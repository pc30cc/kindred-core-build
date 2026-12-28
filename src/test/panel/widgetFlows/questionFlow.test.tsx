/**
 * A question of the AI's Q&A starts a guided flow (migration 462c): its field
 * in the Knowledge Base's Q&A editor, in the panel's three languages, and the
 * question among what starts a flow on the flows' page.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { widgetFlowsEn as W, widgetFlowsFa, widgetFlowsTr } from '@/i18n/widgetFlows';
import KnowledgeQnaTab from '@/components/app/knowledge/KnowledgeQnaTab';
import { FlowStartsNote } from '@/features/widgetFlows/FlowStartsNote';
import { useFlowStarts } from '@/features/widgetFlows/flowStarts';
import { flowWord } from '@/features/widgetFlows/words';
import { hasUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { useTranslation } from '@/i18n';
import type { Locale } from '@/i18n/config';
import { aFlow, fakeServer, live, server, show, W1, WS } from './harness';

const W2 = '22222222-2222-4222-8222-222222222222';
const toasts: Array<{ title?: string }> = [];
vi.mock('@/hooks/use-toast', () => ({ toast: (t: { title?: string }) => { toasts.push(t); }, useToast: () => ({ toast: () => {} }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/shop${path}`, useCurrentWorkspace: () => ({ id: WS, slug: 'shop' }), useActiveWorkspace: () => ({ workspace: { id: WS, slug: 'shop' } }) }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));

fakeServer();
interface Question { id: string; question: string; answer: string; locale: string; enabled: boolean; flow_id?: string | null }
let questions: Question[];
let saves: Array<{ method: string; body: Record<string, unknown> }>;
beforeEach(() => {
  toasts.length = 0;
  saves = [];
  questions = [{ id: 'q1', question: 'Do you ship abroad?', answer: 'Yes.', locale: 'en', enabled: true, flow_id: null }];
  const rest = globalThis.fetch;
  const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    const path = String(url);
    const method = init?.method ?? 'GET';
    if (path.includes('/learning-candidates')) return json({ pending: 0 });
    if (path.includes('/api/widget-flows/') && method === 'GET' && !/widget-flows\/[^/]+\//.test(path)) {
      const starts = questions.filter((q) => q.flow_id).map((q) => ({ flow_id: q.flow_id, question: q.question }));
      return json({ ...(await (await rest(path, init)).json()), ...(starts.length ? { questions: starts } : {}) });
    }
    if (!path.includes('/api/ai-agent/qna')) return rest(path, init);
    if (method === 'GET') return json({ items: questions, total: questions.length, counts: { all: questions.length, enabled: questions.length } });
    const body = JSON.parse(String(init!.body)) as Record<string, unknown>;
    saves.push({ method, body });
    if (body.flow_id && !server.plan) return json({ error: 'plan_upgrade_required', denied: ['visitor_flows'] }, 403);
    if (method === 'POST') questions = [{ id: 'q2', locale: 'en', enabled: true, ...(body as { question: string; answer: string }) }, ...questions];
    else questions = questions.map((q) => (path.endsWith(q.id) ? { ...q, ...body } : q));
    return json({ item: questions[0] });
  }));
});

const field = () => document.querySelector<HTMLElement>('[data-qna-flow]');
const open = async (locale: Locale = 'en') => {
  const view = show(<KnowledgeQnaTab />, locale);
  await screen.findByText('Do you ship abroad?');
  // (The flows are read beside the questions.)
  await waitFor(() => expect(server.requests.some((r) => r.url.includes('/api/widget-flows/'))).toBe(true));
  await act(async () => {});
  return view;
};
async function choose(name: string) {
  fireEvent.keyDown(within(field()!).getByRole('combobox'), { key: 'Enter' });
  await waitFor(() => expect(document.querySelector('[role="listbox"]')).not.toBeNull());
  const option = [...document.querySelectorAll<HTMLElement>('[role="option"]')].find((o) => o.textContent === name)!;
  await act(async () => { fireEvent.keyDown(option, { key: 'Enter' }); });
}
const type = (placeholder: string, value: string) => fireEvent.change(screen.getByPlaceholderText(placeholder), { target: { value } });
const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getAllByRole('button', { name }).at(-1)!); }); };

describe('the Q&A editor', () => {
  it('gives a new question a flow, and shows it in the list', async () => {
    server.flows = [live(), aFlow({ id: W2, name: 'Support' })];
    await open();
    await press('Add');
    type('Question', 'How do I return something?');
    type('Answer', 'Within a month.');
    expect(within(field()!).getByRole('combobox').textContent).toBe(W.select.noneQuestion);
    expect(field()!.textContent).not.toContain(W.select.question);
    await choose('Returns');
    expect(field()!.textContent).toContain(W.select.question);
    await press('Add');
    expect(saves).toEqual([{ method: 'POST', body: { workspaceId: WS, question: 'How do I return something?', answer: 'Within a month.', locale: 'en', flow_id: W1 } }]);
    await screen.findByText('How do I return something?');
    expect(screen.getByText('Returns').parentElement!.textContent).toBe(`${W.select.label}: Returns`);
    // The next one begins without it.
    await press('Add');
    expect(within(field()!).getByRole('combobox').textContent).toBe(W.select.noneQuestion);
  });

  it('changes and takes away a question\'s flow, says when it is not live, and sends nothing of it otherwise', async () => {
    server.flows = [live(), aFlow({ id: W2, name: 'Support' })];
    questions[0].flow_id = W1;
    await open();
    fireEvent.click(screen.getByTitle('Edit'));
    expect(within(field()!).getByRole('combobox').textContent).toBe('Returns');
    type('Answer', 'Everywhere.');
    await press('Save');
    expect(saves.at(-1)!.body).toEqual({ question: 'Do you ship abroad?', answer: 'Everywhere.', locale: 'en' });
    await waitFor(() => expect(field()).toBeNull());

    fireEvent.click(screen.getByTitle('Edit'));
    expect(hasUnsavedChanges()).toBe(false);
    await choose('Support (not published)');
    expect(hasUnsavedChanges()).toBe(true);
    expect(field()!.textContent).toContain(W.select.notLiveQuestion);
    await press('Save');
    expect(saves.at(-1)!.body).toMatchObject({ flow_id: W2 });
    await waitFor(() => expect(field()).toBeNull());

    fireEvent.click(screen.getByTitle('Edit'));
    await choose(W.select.noneQuestion);
    await press('Save');
    expect(saves.at(-1)!.body).toMatchObject({ flow_id: null });
  });

  it('is not there without a flow or the plan; a question that has one keeps it, with why it does not start', async () => {
    let view = await open();
    await press('Add');
    expect(field()).toBeNull();
    view.unmount();

    server.plan = false;
    server.flows = [live()];
    questions[0].flow_id = W1;
    view = await open();
    await press('Add');
    expect(field()).toBeNull();
    await press('Cancel');
    fireEvent.click(screen.getByTitle('Edit'));
    expect(field()!.textContent).toContain(W.select.locked);
    view.unmount();

    // Turned off while the page was open: the server's word, not "could not update".
    server.plan = true;
    questions[0].flow_id = null;
    await open();
    server.plan = false;
    fireEvent.click(screen.getByTitle('Edit'));
    await choose('Returns');
    await press('Save');
    expect(toasts.at(-1)!.title).toBe(W.errors.plan_upgrade_required);
  });

  it.each([['fa', widgetFlowsFa], ['tr', widgetFlowsTr]] as const)('speaks the panel\'s language (%s)', async (locale, words) => {
    server.flows = [live()];
    questions[0].flow_id = W1;
    await open(locale);
    fireEvent.click(screen.getByTitle(locale === 'fa' ? 'ویرایش' : 'Düzenle'));
    expect(within(field()!).getByText(words.select.label)).toBeTruthy();
    expect(field()!.textContent).toContain(words.select.question);
  });
});

it('the flows\' page names the question among what starts a flow, with the way to it', async () => {
  function Starts() {
    const { t, locale } = useTranslation();
    const starts = useFlowStarts(WS);
    return starts ? <FlowStartsNote w={(key, params) => flowWord(t, locale, key, params)} starts={starts.get(W1) ?? []} /> : null;
  }
  server.flows = [live()];
  const view = show(<Starts />);
  await screen.findByText(W.starts.none);
  view.unmount();
  questions[0].flow_id = W1;
  show(<Starts />);
  await waitFor(() => expect(document.querySelector('[data-flow-starts] li')?.textContent).toContain('Do you ship abroad?'));
  expect(screen.getByRole('link', { name: W.starts.toQuestions }).getAttribute('href')).toBe('/shop/knowledge-base?tab=qna');
});
