/**
 * The Inbox keeps one ContactDrawer mounted for every contact it shows:
 *   - an edit belongs to the contact it was started on: closing the drawer or
 *     opening another contact ends it, and a save carries only that contact's
 *     own values;
 *   - a contact it could not show is "not found" only when the server said so;
 *   - a past conversation opens the Inbox on that conversation.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({
  contacts: {} as Record<string, Record<string, unknown>>,
  navigate: vi.fn(),
  error: null as unknown,
  update: vi.fn(async (_patch: Record<string, unknown>) => undefined),
}));

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }),
}));
vi.mock('react-router-dom', () => ({
  useNavigate: () => h.navigate,
  useParams: () => ({ slug: 'acme' }),
}));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ feature: () => true }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/useVisitorNetwork', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useVisitorNetwork')>()),
  useVisitorNetwork: () => ({ data: null }),
}));
vi.mock('@/components/privacy/ContactPrivacyActions', () => ({ ContactPrivacyActions: () => null }));
// Reads its own data (src/test/panel/widgetForms/formAnswers.test.tsx); here, whose answers it is asked for.
vi.mock('@/features/widgetForms/FormAnswersCard', () => ({ FormAnswersCard: (p: { workspaceId: string; contactId: string }) => <div data-testid="answers">{`${p.workspaceId}/${p.contactId}`}</div> }));
// The same for the guided flows (src/test/panel/widgetFlows/flowStartsAndRuns.test.tsx).
vi.mock('@/features/widgetFlows/FlowRuns', () => ({ FlowRunsCard: (p: { workspaceId: string; contactId: string }) => <div data-testid="choices">{`${p.workspaceId}/${p.contactId}`}</div> }));
vi.mock('@/hooks/useContacts', () => ({
  useContact: (id: string | undefined) => ({ data: id ? h.contacts[id] : undefined, isLoading: false, error: h.error, refetch: vi.fn() }),
  useContactConversations: () => ({
    data: [{ id: 'conv-7', subject: 'Order 12', status: 'closed', updated_at: '2026-01-02T00:00:00Z' }],
  }),
  useUpdateContact: () => ({ mutateAsync: h.update, isPending: false }),
  useDeleteContact: () => ({ mutateAsync: vi.fn(), isPending: false }),
}));

import { PlanLockedError } from '@/lib/contacts-api';
import { ContactDrawer } from '@/features/contacts/ContactDrawer';

const contact = (id: string, name: string) => ({
  id, workspace_id: 'ws-1', name, email: `${id}@example.com`, phone: null, notes: `note of ${id}`, tags: [id], metadata: {},
  created_at: '2026-01-01T00:00:00Z', updated_at: '2026-01-01T00:00:00Z',
});
const drawer = (id: string | null) => <ContactDrawer contactId={id} open={!!id} onOpenChange={() => undefined} />;
const inputs = () => Array.from(document.querySelectorAll('input')).map((i) => i.value);

beforeEach(() => {
  h.navigate.mockReset();
  h.update.mockClear();
  h.error = null;
  h.contacts = { a: contact('a', 'Alice'), b: contact('b', 'Bob') };
});

describe('ContactDrawer', () => {
  it('shows what the contact on screen answered in the forms and chose in the guided flows', () => {
    const { rerender } = render(drawer('a'));
    expect(screen.getByTestId('answers').textContent).toBe('ws-1/a');
    expect(screen.getByTestId('choices').textContent).toBe('ws-1/a');
    rerender(drawer('b'));
    expect(screen.getByTestId('answers').textContent).toBe('ws-1/b');
    expect(screen.getByTestId('choices').textContent).toBe('ws-1/b');
  });

  it('ends an unsaved edit when it closes: the next contact opens for reading', () => {
    const { rerender } = render(drawer('a'));
    fireEvent.click(screen.getByText('contacts.edit'));
    expect(inputs()).toContain('Alice');
    rerender(drawer(null));
    rerender(drawer('b'));
    expect(screen.getAllByText('Bob').length).toBeGreaterThan(0);
    expect(inputs()).toEqual([]);
  });

  it('saves the values of the contact on screen, also after another one was being edited', async () => {
    const { rerender } = render(drawer('a'));
    fireEvent.click(screen.getByText('contacts.edit'));
    rerender(drawer('b'));
    fireEvent.click(screen.getByText('contacts.edit'));
    fireEvent.click(screen.getByText('contacts.save'));
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(h.update.mock.calls[0][0]).toMatchObject({ id: 'b', name: 'Bob', email: 'b@example.com', notes: 'note of b', tags: ['b'] });
  });

  it('tags end at a comma or semicolon of either keyboard; a phone that cannot be one is not sent', async () => {
    Object.assign(h.contacts.a, { phone: '12', tags: ['a;b'] });
    render(drawer('a'));
    fireEvent.click(screen.getByText('contacts.edit'));
    const [, , phone, tags] = Array.from(document.querySelectorAll('input'));
    // The number the contact has, and the tags nobody touched, are saved as they are.
    fireEvent.click(screen.getByText('contacts.save'));
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(1));
    expect(h.update.mock.calls[0][0]).toMatchObject({ phone: '12', tags: ['a;b'] });
    fireEvent.click(await screen.findByText('contacts.edit'));
    const again = Array.from(document.querySelectorAll('input'));
    fireEvent.change(phone.isConnected ? phone : again[2], { target: { value: '13' } });
    fireEvent.click(screen.getByText('contacts.save'));
    expect(screen.getByRole('alert')).toHaveTextContent('contacts.phoneInvalid');
    expect(h.update).toHaveBeenCalledTimes(1);
    fireEvent.change(phone.isConnected ? phone : again[2], { target: { value: '09123456789' } });
    fireEvent.change(tags.isConnected ? tags : again[3], { target: { value: '،عمده، VIP; a,عمده؛' } });
    fireEvent.click(screen.getByText('contacts.save'));
    await waitFor(() => expect(h.update).toHaveBeenCalledTimes(2));
    expect(h.update.mock.calls[1][0]).toMatchObject({ tags: ['عمده', 'VIP', 'a'] });
  });

  it('opens the conversation that was clicked', () => {
    render(drawer('a'));
    const tab = screen.getByRole('tab', { name: /contacts\.tabChats/ });
    fireEvent.mouseDown(tab, { button: 0 });
    fireEvent.click(screen.getByText('Order 12'));
    expect(h.navigate).toHaveBeenCalledWith('/acme/inbox?c=conv-7');
  });

  it.each([
    ['contacts.notFound', null],
    ['contacts.loadFailed', new Error('down')],
    ['contacts.locked.error', new PlanLockedError({ error: 'contact_locked', upgrade_required: true, limit: 1 })],
  ])('says %s', (text, error) => {
    h.error = error;
    render(drawer('gone'));
    expect(screen.getByText(text)).toBeTruthy();
    expect(!!screen.queryByText('common.retry')).toBe(text === 'contacts.loadFailed');
  });
});
