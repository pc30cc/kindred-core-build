/** Widget → Guided flows: the list and the editor (WidgetFlowsSection, FlowEditor). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { widgetFlowsEn as W, widgetFlowsFa } from '@/i18n/widgetFlows';
import { WidgetFlowsSection } from '@/features/widgetFlows/WidgetFlowsSection';
import { hasUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { validateFlow, type FlowDocument } from '../../../../shared/widgetFlows';
import { FORM, HELP, SALES, W1, WS, aDocument, aFlow, live, sent, server, show, fakeServer } from './harness';

const toasts = vi.hoisted(() => [] as { title?: string; description?: string }[]);
vi.mock('@/hooks/use-toast', () => ({ toast: (one: { title?: string }) => { toasts.push(one); }, useToast: () => ({ toasts: [] }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/shop${path}`, useCurrentWorkspace: () => ({ id: WS, slug: 'shop' }), useActiveWorkspace: () => ({ workspace: { id: WS, slug: 'shop' } }) }));

fakeServer();
beforeEach(() => { toasts.length = 0; });

const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const all = (selector: string) => Array.from(document.querySelectorAll<HTMLElement>(selector));
const click = (el: Element | null) => act(async () => { fireEvent.click(el!); });
const type = (el: Element | null, value: string) => fireEvent.change(el!, { target: { value } });
const open = async (locale: 'en' | 'fa' = 'en') => {
  show(<WidgetFlowsSection workspaceId={WS} languages={['en']} language={'en'} />, locale);
  await waitFor(() => expect(q('[data-widget-flows]')).not.toBeNull());
};
const row = () => within(q(`[data-flow="${W1}"]`)!);
const edit = async () => { await click(row().getByRole('button', { name: /^(Edit|View) “/ })); await waitFor(() => expect(q('[data-flow-editor]')).not.toBeNull()); };
const card = (step: string) => q(`[data-flow-step-card="${step}"]`)!;
const toggle = (step: string) => click(card(step).querySelector('[data-step-toggle]'));
const save = () => click(q('[data-flow-save]'));
const publish = () => click(q('[data-flow-publish]'));
const stored = () => server.flows[0].draft;
const place = (step: string, at: string) => card(step).querySelector<HTMLElement>(`[data-flow-at="${at}"]`)!;
/** Opens a Radix select and gives its options. */
async function options(trigger: Element) {
  fireEvent.keyDown(trigger, { key: 'Enter' });
  await waitFor(() => expect(q('[role="listbox"]')).not.toBeNull());
  return all('[role="option"]');
}
async function choose(trigger: Element, name: RegExp | string) {
  const found = (await options(trigger)).find((o) => (typeof name === 'string' ? o.textContent === name : name.test(o.textContent!)))!;
  await act(async () => { fireEvent.keyDown(found, { key: 'Enter' }); });
  await waitFor(() => expect(q('[role="listbox"]')).toBeNull());
}
async function menu(trigger: Element | null, item: string) {
  fireEvent.keyDown(trigger!, { key: 'Enter' });
  await waitFor(() => expect(q(item)).not.toBeNull());
  await click(q(item));
  await waitFor(() => expect(q('[role="menu"]')).toBeNull());
}
const addStep = (kind: string) => menu(q('[data-add-step]'), `[data-add-step-type="${kind}"]`);

describe('the list', () => {
  it('says what visitors get of each flow; pauses, resumes and duplicates it', async () => {
    server.flows = [live({ name: 'Returns', draft: { ...aDocument(), start: 'byeaaa' } })];
    await open();
    expect(row().getByText(W.status.live)).toBeTruthy();
    expect(row().getByText('Steps: 3')).toBeTruthy();
    expect(row().getByText(W.list.changed)).toBeTruthy();

    await click(row().getByRole('button', { name: /^Pause “/ }));
    await waitFor(() => expect(row().getByText(W.status.paused)).toBeTruthy());
    await click(row().getByRole('button', { name: /^Resume “/ }));
    await waitFor(() => expect(row().getByText(W.status.live)).toBeTruthy());

    await click(row().getByRole('button', { name: /^Duplicate “/ }));
    await waitFor(() => expect(all('[data-flow]')).toHaveLength(2));
    expect(sent('POST', '/duplicate')[0].body).toEqual({ name: 'Returns (copy)' });
  });

  it('one that leans on what is gone stays paused, and says what is in the way', async () => {
    const doc = aDocument();
    doc.steps[1] = { id: 'teamaa', type: 'handoff', text: '', department_id: SALES };
    server.departments = [];
    server.flows = [live({ draft: doc, revisions: [doc], paused: true })];
    await open();
    await click(row().getByRole('button', { name: /^Resume “/ }));
    await waitFor(() => expect(toasts.at(-1)?.description).toBe(W.problems.department_missing));
    expect(server.flows[0].paused).toBe(true);
  });

  it('deletes only after asking, and says what starts the flow', async () => {
    server.flows = [live()];
    server.settings = { ...server.settings, widget_template_options: { topics: [{ label: 'Return an item', icon: 'return', kind: 'link', flowId: W1 }] }, home_cards: [{ id: 'c1', type: 'contact', title: { en: 'Need help?' }, flow_id: W1 }] };
    await open();
    await waitFor(() => expect(sent('GET', '/smart-rules')).not.toEqual([]));
    await click(row().getByRole('button', { name: /^Delete “/ }));
    const ask = screen.getByRole('alertdialog').textContent!;
    expect(ask).toContain('Return an item');
    expect(ask).toContain('Need help?');
    expect(sent('DELETE', W1)).toEqual([]);
    await click(screen.getByRole('button', { name: W.remove.confirm }));
    await waitFor(() => expect(q(`[data-flow="${W1}"]`)).toBeNull());
    expect(server.flows).toEqual([]);
  });

  it.each(['returns', 'support'])('the “%s” example opens as a draft that can be published as it is', async (example) => {
    await open();
    expect(screen.getByText(W.list.empty)).toBeTruthy();
    await menu(q('[data-new-flow]'), `[data-new-flow-kind="${example}"]`);
    await waitFor(() => expect(q('[data-flow-editor]')).not.toBeNull());
    expect(server.flows[0].name).toBe(W.examples[example as 'returns'].name);
    await waitFor(() => expect(q('[data-flow-checks]')!.textContent).toContain(W.checks.ready));
    await publish();
    await waitFor(() => expect(server.flows[0].live_revision).toBe(1));
    expect(toasts.map((one) => one.title)).toContain(W.done.published);
  });

  it('without the plan: read, paused and deleted, and nothing added, changed or put live', async () => {
    server.plan = false;
    server.flows = [live()];
    await open();
    await waitFor(() => expect(q('[data-plan-read-only="visitor_flows"] a')!.getAttribute('href')).toBe('/shop/billing'));
    expect(q('.lucide-lock')).not.toBeNull();
    expect(q('[data-new-flow]')).toBeNull();
    expect(row().queryByRole('button', { name: /^Duplicate/ })).toBeNull();
    await edit();
    expect(q('[data-flow-save]')).toBeNull();
    expect(q('[data-flow-publish]')).toBeNull();
    expect(q('[data-add-step]')).toBeNull();
    await toggle('hello1');
    expect(all('[data-flow-editor] input, [data-flow-editor] textarea').every((el) => (el as HTMLInputElement).disabled || (el as HTMLInputElement).matches(':disabled'))).toBe(true);
    await click(q('[data-flow-close]'));
    await click(row().getByRole('button', { name: /^Pause “/ }));
    await waitFor(() => expect(server.flows[0].paused).toBe(true));
    expect(row().queryByRole('button', { name: /^Resume/ })).toBeNull();
    await click(row().getByRole('button', { name: /^Delete “/ }));
    await click(screen.getByRole('button', { name: W.remove.confirm }));
    await waitFor(() => expect(server.flows).toEqual([]));
  });

  it('with no plan on sale that has it: a plain note above what is stored, no lock and no way to the plans', async () => {
    Object.assign(server, { plan: false, onSale: false, flows: [live()] });
    await open();
    await waitFor(() => expect(sent('GET', '/api/plans')).toHaveLength(1));
    await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    expect(q('[data-plan-not-sold]')!.textContent).toContain('is not included in your plan');
    expect(screen.queryByRole('link')).toBeNull();
    expect(q('.lucide-lock')).toBeNull();
    expect(row().getByRole('button', { name: /^View “/ })).toBeTruthy();
    expect(row().getByRole('button', { name: /^Pause “/ })).toBeTruthy();
  });

  it('before the database has its tables it says so; a failed read can be tried again; twenty is the most', async () => {
    server.available = false;
    const first = show(<WidgetFlowsSection workspaceId={WS} languages={['en']} language="en" />);
    await waitFor(() => expect(q('[data-flows-updating]')!.textContent).toBe(W.updating));
    first.unmount();
    server.available = true;
    server.flows = Array.from({ length: 20 }, (_, i) => aFlow({ id: `${i}`.padStart(8, '0') + W1.slice(8), name: `Flow ${i}` }));
    server.refuse = { match: /GET .*widget-flows/, status: 400, body: { error: 'nope' } };
    show(<WidgetFlowsSection workspaceId={WS} languages={['en']} language="en" />);
    await waitFor(() => expect(screen.getByText(W.loadFailed)).toBeTruthy());
    await click(within(screen.getByRole('alert')).getByRole('button'));
    await waitFor(() => expect(all('[data-flow]')).toHaveLength(20));
    expect(q('[data-new-flow]')).toBeNull();
    expect(screen.getByText('You have 20 flows, the most there can be. Delete one to add another.')).toBeTruthy();
  });

  it('counts in Persian digits', async () => {
    server.flows = [live()];
    await open('fa');
    expect(q(`[data-flow="${W1}"]`)!.textContent).toMatch(/مرحله: (۳|3)/);
    await click(row().getByRole('button', { name: /^ویرایش/ }));
    await waitFor(() => expect(q('[data-flow-editor]')).not.toBeNull());
    expect(screen.getByRole('button', { name: widgetFlowsFa.editor.moveDown.replace('{{n}}', '۱') })).toBeTruthy();
  });
});

describe('the editor', () => {
  it('builds a flow by keyboard alone: steps, choices, and where each leads', async () => {
    server.flows = [aFlow({ draft: { v: 1, start: '', steps: [] } })];
    await open();
    await edit();
    await addStep('choices');
    const first = all('[data-flow-step-card]')[0].dataset.flowStepCard!;
    await waitFor(() => expect(document.activeElement).toBe(card(first).querySelector('[data-step-text]')));
    type(document.activeElement, 'How can we help?');
    const labels = () => card(first).querySelectorAll('[data-choice-label]');
    type(labels()[0], 'A return');
    type(labels()[1], 'Opening hours');

    const goes = (n: number) => within(card(first)).getByRole('combobox', { name: `What choice ${n} does` });
    await choose(goes(2), W.target.url);
    type(within(card(first)).getByLabelText('Page address of choice 2'), 'https://shop.example/hours');

    // A step made from where it is reached: right after this one, and the focus goes with it.
    await choose(goes(1), W.target.newStep);
    expect(all('[data-flow-step-card]')).toHaveLength(2);
    const second = all('[data-flow-step-card]')[1].dataset.flowStepCard!;
    await waitFor(() => expect(document.activeElement).toBe(card(second).querySelector('[data-step-text]')));
    await choose(card(second).querySelector('[data-flow-at="type"] [role="combobox"]')!, W.types.message);
    type(card(second).querySelector('[data-step-text]'), 'Send it back within 30 days.');
    await choose(place(second, 'next:to').querySelector('[role="combobox"]')!, W.target.team);
    expect(all('[data-flow-step-card]').map((el) => el.dataset.stepType)).toEqual(['choices', 'message', 'handoff']);

    await save();
    await waitFor(() => expect(toasts.map((one) => one.title)).toEqual([W.done.saved]));
    const { steps, start } = stored();
    expect(start).toBe(first);
    expect(steps[0]).toMatchObject({ text: 'How can we help?', choices: [
      { label: 'A return', action: { type: 'goto', step: second } }, { label: 'Opening hours', action: { type: 'open_url', url: 'https://shop.example/hours' } },
    ] });
    expect(steps[1]).toMatchObject({ next: steps[2].id });
    expect(q<HTMLButtonElement>('[data-flow-save]')!.disabled).toBe(true);
    expect(server.flows[0].live_revision).toBeNull();
  });

  it('a step added at the end is where an unfinished last one leads', async () => {
    server.flows = [aFlow({ draft: { v: 1, start: 'msgaaa', steps: [{ id: 'msgaaa', type: 'message', text: 'Hi', next: '' }] } })];
    await open();
    await edit();
    await addStep('finish');
    await save();
    await waitFor(() => expect(sent('PUT', W1)).toHaveLength(1));
    expect(stored().steps[0]).toMatchObject({ next: stored().steps[1].id });
  });

  it('publish names everything in the way, and each opens the step and the field it is about', async () => {
    const doc = aDocument();
    (doc.steps[0] as { choices: { label: string; action: unknown }[] }).choices = [
      { id: 'sizeaa', label: '', action: { type: 'goto', step: 'teamaa' } }, { id: 'nothin', label: 'Read', action: { type: 'open_article', slug: '' } },
    ] as never;
    server.flows = [aFlow({ draft: doc })];
    await open();
    await edit();
    expect(all('[aria-invalid="true"]')).toEqual([]);
    expect(q('[data-flow-checks]')!.textContent).toContain('To fix before publishing: 2');
    await publish();
    expect(sent('POST', '/publish')).toEqual([]);
    await waitFor(() => expect(document.activeElement).toBe(card('hello1').querySelector('[data-choice-label]')));
    expect(document.activeElement!.getAttribute('aria-invalid')).toBe('true');
    await click(q('[data-flow-issue="article_missing"]'));
    await waitFor(() => expect(place('hello1', 'choices.nothin:article').contains(document.activeElement)).toBe(true));
    // The end is not reached any more: a warning, which stops nothing.
    expect(q('[data-flow-issue="unreachable"]')!.textContent).toContain('Step 3');
  });

  it('saves and publishes in one press, then has nothing new to publish', async () => {
    server.flows = [live()];
    await open();
    await edit();
    expect(q<HTMLButtonElement>('[data-flow-publish]')!.disabled).toBe(true);
    await toggle('byeaaa');
    type(card('byeaaa').querySelector('[data-step-text]'), 'See you.');
    await publish();
    await waitFor(() => expect(server.flows[0].live_revision).toBe(2));
    expect(server.flows[0].revisions[1].steps[2].text).toBe('See you.');
    expect(q<HTMLButtonElement>('[data-flow-publish]')!.disabled).toBe(true);
  });

  it('what only the server knows is said in its place', async () => {
    const doc = aDocument();
    const key = `workspace/${WS}/widget/flow/${W1}-blue.png`;
    doc.steps.splice(1, 0, { id: 'cardsa', type: 'cards', text: '', cards: [{ id: 'cardaa', title: 'Blue', image_key: key, image_alt: 'A blue one', actions: [{ id: 'pickaa', label: 'This one', action: { type: 'handoff' } }] }] });
    server.flows = [aFlow({ draft: doc })];
    await open();
    await edit();
    await toggle('byeaaa');
    type(card('byeaaa').querySelector('[data-step-text]'), 'See you.');
    server.refuse = { match: /PUT /, status: 400, body: { error: 'flow_invalid', problem: 'image_deleted', step: 'cardsa', at: 'cards.cardaa.image' } };
    await save();
    await waitFor(() => expect(place('cardsa', 'cards.cardaa.image').textContent).toContain(W.problems.image_deleted));
  });

  it('a removed step takes the ways to it along, after asking', async () => {
    server.flows = [aFlow()];
    await open();
    await edit();
    await click(screen.getByRole('button', { name: 'Remove step 2' }));
    expect(card('teamaa')).not.toBeNull();
    await click(screen.getByRole('button', { name: W.editor.ask.confirm }));
    expect(card('teamaa')).toBeNull();
    await save();
    await waitFor(() => expect(sent('PUT', W1)).toHaveLength(1));
    expect(stored().steps[0]).toMatchObject({ choices: [{ action: { type: 'goto', step: '' } }, { action: { type: 'goto', step: 'byeaaa' } }] });
  });

  it('another kind keeps the text and asks before the rest is lost', async () => {
    server.flows = [aFlow()];
    await open();
    await edit();
    await toggle('hello1');
    await choose(place('hello1', 'type').querySelector('[role="combobox"]')!, W.types.message);
    expect(card('hello1').dataset.stepType).toBe('choices');
    await click(screen.getByRole('button', { name: W.editor.ask.confirm }));
    expect(card('hello1').dataset.stepType).toBe('message');
    expect(card('hello1').querySelector<HTMLTextAreaElement>('[data-step-text]')!.value).toBe('What is wrong?');
  });

  it('moves a step with its buttons and keeps the focus', async () => {
    server.flows = [aFlow()];
    await open();
    await edit();
    const down = screen.getByRole('button', { name: 'Move step 2 down' });
    down.focus();
    await click(down);
    expect(all('[data-flow-step-card]').map((el) => el.dataset.flowStepCard)).toEqual(['hello1', 'byeaaa', 'teamaa']);
    await waitFor(() => expect((document.activeElement as HTMLButtonElement).disabled).toBe(false));
    expect(card('teamaa').contains(document.activeElement)).toBe(true);
    expect(all('[role="status"]').map((el) => el.textContent)).toContain('The step is now number 3.');
  });

  it('forms, departments and the AI: what visitors have now, and the plan’s missing ones not offered', async () => {
    server.ai = false;
    server.chatForms = [{ id: FORM, placement: 'chat', name: 'Return request', enabled: false, revision: 1, document: { title: '', intro: '', fields: [] } }];
    server.flows = [aFlow({ draft: { v: 1, start: 'formaa', steps: [
      { id: 'formaa', type: 'form', text: '', form_id: '', next: 'deptaa' }, { id: 'deptaa', type: 'department', text: 'Who?', departments: [], next: 'teamaa' }, { id: 'teamaa', type: 'handoff', text: '', department_id: '' },
    ] } })];
    await open();
    await edit();
    await waitFor(() => expect(sent('GET', '/widget-forms/')).not.toEqual([]));
    fireEvent.keyDown(q('[data-add-step]')!, { key: 'Enter' });
    await waitFor(() => expect(q('[data-add-step-type="form"]')).not.toBeNull());
    expect(q('[data-add-step-type="ai"]')).toBeNull();
    fireEvent.keyDown(q('[role="menu"]')!, { key: 'Escape' });
    await waitFor(() => expect(q('[role="menu"]')).toBeNull());

    await toggle('formaa');
    await choose(place('formaa', 'form').querySelector('[role="combobox"]')!, 'Return request (off)');
    expect(place('formaa', 'form').textContent).toContain(W.problems.form_off);
    await toggle('deptaa');
    await click(within(card('deptaa')).getByRole('checkbox', { name: 'Sales' }));
    await toggle('teamaa');
    await choose(place('teamaa', 'department').querySelector('[role="combobox"]')!, 'Support');
    await save();
    await waitFor(() => expect(sent('PUT', W1)).toHaveLength(1));
    expect(stored().steps).toMatchObject([{ form_id: FORM }, { departments: [SALES] }, { department_id: HELP }]);
  });

  it('a ticket step: offered while tickets are on, with its own department', async () => {
    server.tickets = 'on';
    server.flows = [aFlow({ draft: { v: 1, start: 'msgaaa', steps: [{ id: 'msgaaa', type: 'message', text: 'Hi', next: '' }] } })];
    await open();
    await edit();
    await addStep('ticket');
    const added = all('[data-flow-step-card]')[1].dataset.flowStepCard!;
    expect(card(added).dataset.stepType).toBe('ticket');
    expect(place(added, 'department').textContent).toContain(W.step.ticketHint);
    await choose(place(added, 'department').querySelector('[role="combobox"]')!, 'Support');
    await publish();
    await waitFor(() => expect(server.flows[0].live_revision).toBe(1));
    expect(stored().steps).toMatchObject([{ next: added }, { id: added, type: 'ticket', text: '', department_id: HELP }]);
  });

  it.each(['off', 'out'] as const)('a ticket step while tickets are %s: not offered, and one that is there says what becomes of it', async (tickets) => {
    server.tickets = tickets;
    server.flows = [aFlow({ draft: { v: 1, start: 'ticket', steps: [{ id: 'ticket', type: 'ticket', text: 'Tell us', department_id: '' }] } })];
    await open();
    await edit();
    fireEvent.keyDown(q('[data-add-step]')!, { key: 'Enter' });
    await waitFor(() => expect(q('[data-add-step-type="handoff"]')).not.toBeNull());
    expect(q('[data-add-step-type="ticket"]')).toBeNull();
    fireEvent.keyDown(q('[role="menu"]')!, { key: 'Escape' });
    await waitFor(() => expect(q('[role="menu"]')).toBeNull());
    // Marked in its place before anything is pressed.
    await waitFor(() => expect(within(card('ticket')).getByRole('img', { name: W.checks[tickets === 'off' ? 'warnings' : 'problems'].replace('{{count}}', '1') })).toBeTruthy());
    const says = tickets === 'off' ? 'tickets_off' : 'tickets_not_in_plan';
    await click(within(q('[data-flow-checks]')!).getByRole('button', { name: W.checks.show }));
    expect(q(`[data-flow-issue="${says}"]`)!.textContent).toContain(W.problems[says]);
    expect(q('[data-preview-note]')!.textContent).toBe(W.preview.human);
    await publish();
    // Off, visitors go to the team from there; a plan without tickets keeps the flow from being published.
    if (tickets === 'off') await waitFor(() => expect(server.flows[0].live_revision).toBe(1));
    else expect(sent('POST', '/publish')).toEqual([]);
  });

  it('a card’s picture is uploaded, needs its description, and is only ever named by its key', async () => {
    server.flows = [aFlow({ draft: { v: 1, start: 'cardsa', steps: [{ id: 'cardsa', type: 'cards', text: '', cards: [{ id: 'cardaa', title: 'Blue', actions: [{ id: 'pickaa', label: 'This one', action: { type: 'handoff' } }] }] }] } })];
    await open();
    await edit();
    await toggle('cardsa');
    const input = card('cardsa').querySelector<HTMLInputElement>('input[type="file"]')!;
    const put = (file: File) => act(async () => { fireEvent.change(input, { target: { files: [file] } }); });
    await put(new File(['x'], 'x.svg', { type: 'image/svg+xml' }));
    await waitFor(() => expect(toasts.at(-1)?.description).toBe(W.errors.unsupported_image_type));
    expect(sent('POST', '/images')).toEqual([]);
    await put(new File(['png'], 'blue.png', { type: 'image/png' }));
    await waitFor(() => expect(card('cardsa').querySelector('img')?.getAttribute('src')).toBe('https://files.example/new.png'));
    expect(sent('POST', '/images')[0].body).toEqual({ contentType: 'image/png', data: btoa('png'), fileName: 'blue.png' });
    await publish();
    await waitFor(() => expect(document.activeElement).toBe(within(card('cardsa')).getByLabelText(W.card.alt)));
    type(document.activeElement, 'A blue shirt');
    await publish();
    await waitFor(() => expect(server.flows[0].live_revision).toBe(1));
    expect(JSON.stringify(stored())).not.toContain('https://');
    expect(stored().steps[0]).toMatchObject({ cards: [{ image_alt: 'A blue shirt', image_key: expect.stringContaining(`workspace/${WS}/widget/flow/`) }] });
  });

  it('two editors: the other version, or mine over it, never without asking', async () => {
    server.flows = [aFlow()];
    await open();
    await edit();
    await toggle('byeaaa');
    const text = () => card('byeaaa').querySelector<HTMLTextAreaElement>('[data-step-text]')!;
    type(text(), 'Mine.');
    const theirs = aDocument();
    theirs.steps[2].text = 'Theirs.';
    Object.assign(server.flows[0], { draft: theirs, draft_version: 9 });
    await save();
    await waitFor(() => expect(q('[data-flow-conflict]')).not.toBeNull());
    expect(stored().steps[2].text).toBe('Theirs.');
    expect(q<HTMLButtonElement>('[data-flow-save]')!.disabled).toBe(true);
    await click(screen.getByRole('button', { name: W.conflict.theirs }));
    await toggle('byeaaa');
    expect(text().value).toBe('Theirs.');

    type(text(), 'Mine again.');
    server.flows[0].draft_version = 12;
    await save();
    await waitFor(() => expect(q('[data-flow-conflict]')).not.toBeNull());
    await click(screen.getByRole('button', { name: W.conflict.mine }));
    await waitFor(() => expect(stored().steps[2].text).toBe('Mine again.'));
    expect(sent('PUT', W1).at(-1)!.body!.expected_version).toBe(12);
  });

  it('a flow deleted meanwhile is said to be gone, and saving makes it anew', async () => {
    server.flows = [aFlow()];
    await open();
    await edit();
    type(q('[data-flow-name]'), 'Returns 2');
    server.flows = [];
    await save();
    await waitFor(() => expect(q('[data-flow-gone]')).not.toBeNull());
    await save();
    await waitFor(() => expect(server.flows).toHaveLength(1));
    expect(server.flows[0]).toMatchObject({ name: 'Returns 2', draft: aDocument() });
    expect(q('[data-flow-gone]')).toBeNull();
  });

  it('an earlier version comes back into the draft, and visitors keep the live one', async () => {
    const before: FlowDocument = { v: 1, start: 'byeaaa', steps: [{ id: 'byeaaa', type: 'finish', text: 'First version.' }] };
    server.flows = [live({ revisions: [before, aDocument()], live_revision: 2 })];
    await open();
    await edit();
    await click(q('[data-flow-versions-open]'));
    await waitFor(() => expect(all('[data-flow-revision]').map((el) => el.dataset.flowRevision)).toEqual(['2', '1']));
    expect(within(q('[data-flow-revision="2"]')!).getByText(W.versions.live)).toBeTruthy();
    await click(screen.getByRole('button', { name: 'Restore version 1 into the draft' }));
    await waitFor(() => expect(all('[data-flow-step-card]')).toHaveLength(1));
    expect(q('[data-flow-versions]')).toBeNull();
    expect(server.flows[0]).toMatchObject({ draft: before, live_revision: 2 });
    expect(q<HTMLButtonElement>('[data-flow-publish]')!.disabled).toBe(false);
  });

  it('leaving with changes asks first', async () => {
    server.flows = [aFlow()];
    await open();
    await edit();
    type(q('[data-flow-name]'), 'Other');
    expect(hasUnsavedChanges()).toBe(true);
    await click(q('[data-flow-close]'));
    expect(q('[data-testid="unsaved-changes"]')).not.toBeNull();
    expect(q('[data-flow-editor]')).not.toBeNull();
    await click(within(q('[data-testid="unsaved-changes"]')!).getAllByRole('button').find((b) => /leave/i.test(b.textContent!))!);
    await waitFor(() => expect(q('[data-flow-editor]')).toBeNull());
    expect(server.flows[0].name).toBe('Returns');
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('while something it leans on is not known, nothing is called missing', async () => {
    const doc = aDocument();
    doc.steps[1] = { id: 'teamaa', type: 'handoff', text: '', department_id: HELP };
    server.flows = [aFlow({ draft: doc })];
    server.refuse = { match: /\/templates/, status: 500, body: {} };
    await open();
    await edit();
    expect(q('[data-flow-checks]')!.textContent).toContain(W.checks.ready);
    expect(validateFlow(doc, { formsPlanned: true, forms: [], articles: new Set(), departments: new Set(), ai: 'on', tickets: 'on' }).problems).toHaveLength(1);
  });
});
