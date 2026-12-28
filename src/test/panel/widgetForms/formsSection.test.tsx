/** Widget → Pre-chat form: the workspace's own forms (WidgetFormsSection, FormEditor). */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { widgetFormsEn as W } from '@/i18n/widgetForms';
import { WidgetFormsSection } from '@/features/widgetForms/WidgetFormsSection';
import { F1, WS, aForm, sent, server, show, fakeServer } from './harness';

const toasts = vi.hoisted(() => [] as { title?: string; description?: string }[]);
vi.mock('@/hooks/use-toast', () => ({ toast: (one: { title?: string }) => { toasts.push(one); }, useToast: () => ({ toasts: [] }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useWorkspacePath: () => (path: string) => `/shop${path}`, useCurrentWorkspace: () => ({ id: WS, slug: 'shop' }), useActiveWorkspace: () => ({ workspace: { id: WS, slug: 'shop' } }) }));

fakeServer();
beforeEach(() => { toasts.length = 0; });

const q = <T extends HTMLElement = HTMLElement>(selector: string) => document.querySelector<T>(selector);
const open = async () => { show(<WidgetFormsSection workspaceId={WS} language="en" />); await waitFor(() => expect(q('[data-widget-forms]')).not.toBeNull()); };
const click = (el: Element | null) => act(async () => { fireEvent.click(el!); });
const editor = () => q('[data-form-editor]');
const save = () => click(q('[data-form-save]'));
const field = (at: number) => editor()!.querySelectorAll<HTMLElement>('[data-form-field]')[at];
const label = (at: number) => field(at).querySelector<HTMLInputElement>('[data-field-label]')!;
const type = (el: Element | null, value: string) => fireEvent.change(el!, { target: { value } });
const order = () => Array.from(editor()!.querySelectorAll('[data-field-label]')).map((el) => (el as HTMLInputElement).value);
async function add(kind: string) {
  fireEvent.keyDown(q('[data-add-field]')!, { key: 'Enter' });
  await waitFor(() => expect(q(`[data-add-field-type="${kind}"]`)).not.toBeNull());
  await click(q(`[data-add-field-type="${kind}"]`));
  await waitFor(() => expect(q('[role="menu"]')).toBeNull());
}
const edit = () => click(screen.getByRole('button', { name: /^Edit “.*Return request/ }));

describe('the list', () => {
  it('shows each form with what it holds, turns it off, and deletes it only after asking', async () => {
    server.forms = [aForm()];
    await open();
    const row = within(q(`[data-form="${F1}"]`)!);
    expect(row.getByText('Return request')).toBeTruthy();
    expect(row.getByText('Fields: 2')).toBeTruthy();

    await click(row.getByRole('switch'));
    await waitFor(() => expect(sent('PUT', F1)[0]?.body).toEqual({ expected_revision: 3, enabled: false }));
    await waitFor(() => expect(row.getByText(W.list.off)).toBeTruthy());

    await click(row.getByRole('button', { name: /^Delete/ }));
    expect(sent('DELETE', F1)).toEqual([]);
    expect(screen.getByText(W.remove.body)).toBeTruthy();
    await click(screen.getByRole('button', { name: W.remove.confirm }));
    await waitFor(() => expect(q(`[data-form="${F1}"]`)).toBeNull());
    expect(server.forms).toEqual([]);
  });

  it('without the plan: what was saved can be read, turned off and deleted, and nothing added or changed', async () => {
    server.plan = false;
    server.forms = [aForm()];
    await open();
    await waitFor(() => expect(q('[data-plan-read-only="advanced_forms"] a')!.getAttribute('href')).toBe('/shop/billing'));
    expect(q('.lucide-lock')).not.toBeNull();
    expect(q('[data-new-form]')).toBeNull();
    expect(q('[data-forms="prechat"]')).toBeNull();
    await click(screen.getByRole('button', { name: /^View “/ }));
    expect(order()).toEqual(['Order number', 'Bought on']);
    expect(label(0).disabled).toBe(true);
    expect(q('[data-form-save]')).toBeNull();
    expect(q('[data-add-field]')).toBeNull();
    await click(q('[data-form-close]'));
    const toggle = screen.getByRole<HTMLButtonElement>('switch');
    await click(toggle);
    await waitFor(() => expect(server.forms[0].enabled).toBe(false));
    // On again only with the plan.
    await waitFor(() => expect(toggle.getAttribute('aria-checked')).toBe('false'));
    expect(toggle.disabled).toBe(true);
    expect(toasts).toEqual([]);
    await click(screen.getByRole('button', { name: /^Delete “/ }));
    await click(screen.getByRole('button', { name: W.remove.confirm }));
    await waitFor(() => expect(server.forms).toEqual([]));
  });

  it('with no plan on sale that has it: a plain note above what was saved, no lock and no way to the plans; with nothing saved, nothing', async () => {
    Object.assign(server, { plan: false, onSale: false, forms: [aForm()] });
    const plansRead = async () => {
      await waitFor(() => expect(sent('GET', '/api/plans')).toHaveLength(1));
      await act(async () => { await new Promise((r) => setTimeout(r, 20)); });
    };
    const view = show(<WidgetFormsSection workspaceId={WS} language="en" />);
    await plansRead();
    expect(q('[data-plan-not-sold]')!.textContent).toContain('is not included in your plan');
    expect(screen.queryByRole('link')).toBeNull();
    expect(q('.lucide-lock')).toBeNull();
    expect(screen.getByRole<HTMLButtonElement>('switch').disabled).toBe(false);
    expect(screen.getByRole('button', { name: /^View “/ })).toBeTruthy();
    view.unmount();
    Object.assign(server, { forms: [], requests: [] });
    show(<WidgetFormsSection workspaceId={WS} language="en" />);
    await plansRead();
    await waitFor(() => expect(document.body.textContent).toBe(''));
    expect(q('[data-widget-forms]')).toBeNull();
  });

  it('before the database has its tables it says so, and a failed read can be tried again', async () => {
    server.migrated = false;
    const view = show(<WidgetFormsSection workspaceId={WS} language="en" />);
    await waitFor(() => expect(q('[data-forms-updating]')!.textContent).toBe(W.updating));
    view.unmount();
    server.migrated = true;
    server.refuse = { match: /GET .*widget-forms/, status: 400, body: { error: 'nope' } };
    show(<WidgetFormsSection workspaceId={WS} language="en" />);
    await waitFor(() => expect(screen.getByText(W.loadFailed)).toBeTruthy());
    await click(within(screen.getByRole('alert')).getByRole('button'));
    await waitFor(() => expect(q('[data-forms="chat"]')).not.toBeNull());
  });
});

describe('a new form', () => {
  it('is built field by field and saved whole', async () => {
    await open();
    await click(q('[data-new-form="chat"]'));
    await add('short_text');
    await waitFor(() => expect(document.activeElement).toBe(label(0)));
    type(label(0), 'Order number');
    await add('radio');
    type(label(1), 'Reason');
    await save();
    // Nothing goes out: a name and the choices are missing, and each says so.
    expect(sent('POST', '/api/widget-forms')).toEqual([]);
    expect(screen.getByText(W.editor.nameRequired)).toBeTruthy();
    type(q('[data-form-name]'), 'Return request');
    await save();
    expect(sent('POST', '/api/widget-forms')).toEqual([]);
    const choices = within(field(1)).getAllByRole('textbox').filter((el) => /^Choice/.test(el.getAttribute('aria-label') ?? ''));
    expect(choices[0].getAttribute('aria-invalid')).toBe('true');
    await waitFor(() => expect(document.activeElement).toBe(choices[0]));
    type(choices[0], 'Broken');
    type(choices[1], 'Too small');
    await save();
    await waitFor(() => expect(editor()).toBeNull());
    expect(sent('POST', '/api/widget-forms')[0].body).toMatchObject({
      placement: 'chat', name: 'Return request', enabled: true,
      document: { fields: [{ type: 'short_text', label: 'Order number' }, { type: 'radio', label: 'Reason', options: [{ label: 'Broken' }, { label: 'Too small' }] }] },
    });
    expect(q('[data-forms="chat"]')!.textContent).toContain('Return request');
  });

  it('refuses a password, a card or a national ID as it is typed, and says why', async () => {
    await open();
    await click(q('[data-new-form="offline"]'));
    await add('short_text');
    for (const asked of ['Your password', 'Card number', 'National ID']) {
      type(label(0), asked);
      await waitFor(() => expect(within(field(0)).getByText(W.problems.sensitive_field)).toBeTruthy());
    }
    await save();
    expect(sent('POST', '/api/widget-forms')).toEqual([]);
  });

  it('a title, an introduction or a help text that names one is said, not refused', async () => {
    await open();
    await click(q('[data-new-form="offline"]'));
    const notes = () => editor()!.querySelectorAll('[data-sensitive-note]').length;
    expect(notes()).toBe(0);
    type(q('[data-form-text="title"]'), 'Your password');
    type(q('[data-form-text="intro"]'), 'Never write your card number here.');
    await add('short_text');
    type(label(0), 'Order number');
    type(within(field(0)).getByLabelText(W.field.help), 'Not your PIN code');
    expect(notes()).toBe(3);
    expect(within(editor()!).getAllByText(W.notes.sensitive)).toHaveLength(3);
    // Only a form in a chat stays where an answer could be changed.
    expect(within(field(0)).queryByText(W.field.editable)).toBeNull();
    await save();
    await waitFor(() => expect(sent('POST', '/api/widget-forms')).toHaveLength(1));
  });

  it('marketing is never required: choosing it takes “required” away', async () => {
    server.forms = [aForm({ document: { title: '', intro: '', fields: [{ id: 'aaaaaaaa', type: 'agreement', label: 'I agree', state: 'required', purpose: 'terms' }] } })];
    await open();
    await edit();
    await click(field(0).querySelector('[data-field-toggle]'));
    fireEvent.keyDown(within(field(0)).getByLabelText(W.field.purpose), { key: 'Enter' });
    await click(await screen.findByRole('option', { name: W.purposes.marketing }));
    expect(within(field(0)).getByLabelText(W.field.state).textContent).toBe(W.states.optional);
    fireEvent.keyDown(within(field(0)).getByLabelText(W.field.state), { key: 'Enter' });
    expect((await screen.findByRole('option', { name: W.states.required })).getAttribute('aria-disabled')).toBe('true');
    await click(screen.getByRole('option', { name: W.states.optional }));
    await save();
    await waitFor(() => expect(sent('PUT', F1)).toHaveLength(1));
    expect(sent('PUT', F1)[0].body).toMatchObject({ document: { fields: [{ purpose: 'marketing', state: 'optional' }] } });
  });

  it('the pre-chat form: the platform’s fields stand first and are not touched; a file, a second department and an editable answer are not offered', async () => {
    await open();
    await click(q('[data-new-form="prechat"]'));
    // The Super Admin forces the email on and the phone off.
    expect(Array.from(q('[data-built-in]')!.querySelectorAll('li')).map((li) => li.textContent)).toEqual(['Name· Optional', 'Email· Required']);
    await add('department');
    expect(q('[data-form-name]')).toBeNull();
    expect(within(field(0)).getByText(W.notes.departments)).toBeTruthy();
    expect(within(field(0)).queryByText(W.field.editable)).toBeNull();
    fireEvent.keyDown(q('[data-add-field]')!, { key: 'Enter' });
    await waitFor(() => expect(q('[data-add-field-type="department"]')).not.toBeNull());
    expect(q('[data-add-field-type="department"]')!.getAttribute('aria-disabled')).toBe('true');
    expect(q('[data-add-field-type="attachment"]')).toBeNull();
  });
});

describe('editing', () => {
  it('puts fields in order with the buttons, says where it went and keeps the focus on it', async () => {
    server.forms = [aForm()];
    await open();
    await edit();
    await click(field(0).querySelector('[data-field-move="down"]'));
    expect(order()).toEqual(['Bought on', 'Order number']);
    expect(within(editor()!).getAllByRole('status').some((el) => el.textContent === 'The field is now number 2.')).toBe(true);
    await waitFor(() => expect(field(1).contains(document.activeElement)).toBe(true));
    await save();
    await waitFor(() => expect(sent('PUT', F1)[0]?.body).toMatchObject({ expected_revision: 3, document: { fields: [{ id: 'bbbbbbbb' }, { id: 'aaaaaaaa' }] } }));
    // The team's name for it did not change, so it is not sent.
    expect(sent('PUT', F1)[0].body).not.toHaveProperty('name');
  });

  it('and by dragging', async () => {
    server.forms = [aForm()];
    await open();
    await edit();
    const dataTransfer = { setData: () => undefined, setDragImage: () => undefined, effectAllowed: '' };
    fireEvent.dragStart(field(1).querySelector('[data-field-handle]')!, { dataTransfer });
    fireEvent.dragOver(field(0), { dataTransfer });
    fireEvent.drop(field(0), { dataTransfer });
    expect(order()).toEqual(['Bought on', 'Order number']);
  });

  it('asks before leaving what was not saved, and closes at once when nothing changed', async () => {
    server.forms = [aForm()];
    await open();
    await edit();
    await click(q('[data-form-close]'));
    expect(editor()).toBeNull();
    await edit();
    type(q('[data-form-name]'), 'Another');
    await click(q('[data-form-close]'));
    expect(editor()).not.toBeNull();
    expect(document.querySelector('[role="alertdialog"]')).not.toBeNull();
    expect(sent('PUT', F1)).toEqual([]);
  });

  it('somebody else changed it: nothing is overwritten until the person chooses', async () => {
    server.forms = [aForm()];
    await open();
    await edit();
    type(q('[data-form-name]'), 'Mine');
    const theirs = aForm({ revision: 4, name: 'Theirs', document: { title: '', intro: '', fields: [{ id: 'cccccccc', type: 'short_text', label: 'Theirs', state: 'optional' }] } });
    server.forms = [theirs];
    await save();
    await waitFor(() => expect(q('[data-form-conflict]')).not.toBeNull());
    expect(server.forms[0]).toBe(theirs);
    expect(q<HTMLButtonElement>('[data-form-save]')!.disabled).toBe(true);
    await click(screen.getByRole('button', { name: W.conflict.mine }));
    await waitFor(() => expect(editor()).toBeNull());
    expect(server.forms[0]).toMatchObject({ name: 'Mine', revision: 5, document: { fields: [{ label: 'Order number' }, { label: 'Bought on' }] } });
  });

  it('or takes the other version and goes on from there', async () => {
    server.forms = [aForm()];
    await open();
    await edit();
    type(q('[data-form-name]'), 'Mine');
    server.forms = [aForm({ revision: 4, name: 'Theirs' })];
    await save();
    await waitFor(() => expect(q('[data-form-conflict]')).not.toBeNull());
    await click(screen.getByRole('button', { name: W.conflict.theirs }));
    expect(q<HTMLInputElement>('[data-form-name]')!.value).toBe('Theirs');
    type(q('[data-form-name]'), 'Ours');
    await save();
    await waitFor(() => expect(server.forms[0]).toMatchObject({ name: 'Ours', revision: 5 }));
  });

  it('deleted meanwhile: said, and saved again as a new one', async () => {
    server.forms = [aForm()];
    await open();
    await edit();
    type(q('[data-form-name]'), 'Kept');
    server.forms = [];
    await save();
    await waitFor(() => expect(screen.getByText(W.gone)).toBeTruthy());
    await save();
    await waitFor(() => expect(server.forms).toEqual([expect.objectContaining({ name: 'Kept' })]));
  });

  it('what only the server found wrong is shown at its field; any other failure keeps the work', async () => {
    server.forms = [aForm()];
    await open();
    await edit();
    type(q('[data-form-name]'), 'Again');
    server.refuse = { match: /PUT/, status: 400, body: { error: 'form_invalid', problem: 'too_long', field: 'bbbbbbbb', at: 'label' } };
    await save();
    await waitFor(() => expect(within(field(1)).getAllByText(W.problems.too_long).length).toBeGreaterThan(0));
    type(label(1), 'Bought');
    server.refuse = { match: /PUT/, status: 409, body: { error: 'forms_migration_required' } };
    await save();
    await waitFor(() => expect(toasts.at(-1)?.description).toBe(W.errors.forms_migration_required));
    expect(q<HTMLInputElement>('[data-form-name]')!.value).toBe('Again');
    await save();
    await waitFor(() => expect(server.forms[0].name).toBe('Again'));
  });
});
