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
