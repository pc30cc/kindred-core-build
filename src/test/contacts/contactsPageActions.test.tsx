/**
 * The Contacts page's own rules:
 *   - a contact is created from whichever of name, e-mail and phone was given;
 *     an empty field travels as no value, and an empty form is not sent;
 *   - the empty page offers adding and importing by the plan, as the header does;
 *   - Persian and Arabic digits find a phone stored with Latin ones;
 *   - "select all, delete" goes out in groups the server takes, and only with
 *     contacts that are still in the list.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest';
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({
  list: [] as Array<Record<string, unknown>>,
  create: vi.fn(async (_input: Record<string, unknown>) => ({ id: 'new' })),
  bulkDelete: vi.fn(async (ids: string[]) => ({ deleted: ids.length })),
  navigate: vi.fn(),
  locked: [] as string[],
}));

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }),
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => h.navigate, useParams: () => ({ slug: 'acme' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ feature: (k: string) => !h.locked.includes(k) }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/useContactChannels', () => ({ useContactChannels: () => ({ data: {} }) }));
vi.mock('@/hooks/useVisitorNetwork', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useVisitorNetwork')>()),
  useVisitorNetworkBatchByContact: () => ({ data: {}, isPending: false }),
}));
vi.mock('@/realtime', () => ({ resolveClientRealtimeProvider: () => new Promise(() => undefined) }));
vi.mock('@/features/contacts/ContactImportWizard', () => ({
  ContactImportWizard: ({ open }: { open: boolean }) => (open ? <div>import wizard</div> : null),
}));
vi.mock('@/lib/contacts-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contacts-api')>()),
  contactsApi: { list: async () => h.list, create: h.create, bulkDelete: h.bulkDelete },
}));

import ContactsPage from '@/pages/app/ContactsPage';

const contact = (id: string, fields: Record<string, unknown> = {}) => ({
  id, workspace_id: 'ws-1', name: id, email: null, phone: null, tags: [], metadata: {}, created_at: '2026-01-01T00:00:00Z', ...fields,
});

let client: QueryClient;
function open() {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(<QueryClientProvider client={client}><ContactsPage /></QueryClientProvider>);
}

beforeEach(() => {
  h.list = [];
  h.locked = [];
  h.create.mockClear();
  h.bulkDelete.mockClear();
  h.navigate.mockReset();
});

describe('creating a contact', () => {
  async function form() {
    open();
    fireEvent.click(await screen.findByText('contacts.newContact'));
    const dialog = within(screen.getByRole('dialog'));
    return { inputs: Array.from(screen.getByRole('dialog').querySelectorAll('input')), create: dialog.getByText('contacts.create') as HTMLButtonElement };
  }

  it('sends an empty e-mail as no value, so a name and a phone are enough', async () => {
    const { inputs: [name, , phone], create } = await form();
    fireEvent.change(name, { target: { value: 'Ada ' } });
    fireEvent.change(phone, { target: { value: '09120000000' } });
    fireEvent.click(create);
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
    expect(h.create.mock.calls[0][0]).toMatchObject({ name: 'Ada', email: null, phone: '09120000000' });
  });

  it('a phone that cannot be one is said under its field and not sent', async () => {
    const { inputs: [, , phone], create } = await form();
    fireEvent.change(phone, { target: { value: '12' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(create);
    expect(screen.getByRole('alert')).toHaveTextContent('contacts.phoneInvalid');
    expect(h.create).not.toHaveBeenCalled();
    fireEvent.change(phone, { target: { value: '09120000000' } });
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(create);
    await waitFor(() => expect(h.create).toHaveBeenCalledTimes(1));
  });

  it('an empty form is not sent', async () => {
    const { create } = await form();
    expect(create.disabled).toBe(true);
  });
});

describe('the empty page', () => {
  it('without the plan features the buttons lead to billing, not to a form', async () => {
    h.locked = ['contact_create', 'contact_import'];
    open();
    fireEvent.click(await screen.findByText('contacts.addContact'));
    fireEvent.click(screen.getByText('contacts.importCsv'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.queryByText('import wizard')).toBeNull();
    expect(h.navigate.mock.calls).toEqual([['/acme/billing'], ['/acme/billing']]);
  });

  it('with them the buttons open the form and the wizard', async () => {
    open();
    fireEvent.click(await screen.findByText('contacts.importCsv'));
    expect(screen.getByText('import wizard')).toBeTruthy();
    expect(h.navigate).not.toHaveBeenCalled();
  });
});

describe('search', () => {
  it('finds a phone typed with Persian or Arabic digits, and a name written with them', async () => {
    h.list = [contact('Ada', { phone: '09121234567' }), contact('Bob', { phone: '09350000000' }), contact('شعبه ۲')];
    open();
    await screen.findByText('Ada');
    const box = screen.getByPlaceholderText('contacts.searchPlaceholder');
    for (const q of ['۰۹۱۲', '٠٩١٢', '0912']) {
      fireEvent.change(box, { target: { value: q } });
      expect(screen.queryByText('Ada')).toBeTruthy();
      expect(screen.queryByText('Bob')).toBeNull();
    }
    for (const q of ['شعبه ۲', 'شعبه 2']) {
      fireEvent.change(box, { target: { value: q } });
      expect(screen.queryByText('شعبه ۲')).toBeTruthy();
    }
  });
});

describe('select all, then delete', () => {
  async function selectAllAndDelete() {
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    fireEvent.click(screen.getByText('contacts.delete'));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByText('contacts.delete'));
  }

  it('leaves out a contact that is no longer in the list', async () => {
    h.list = ['a', 'b', 'c'].map((id) => contact(id));
    open();
    await screen.findByText('a');
    fireEvent.click(screen.getAllByRole('checkbox')[0]);
    h.list = h.list.filter((c) => c.id !== 'b');
    await client.invalidateQueries({ queryKey: ['contacts'] });
    await waitFor(() => expect(screen.queryByText('b')).toBeNull());
    fireEvent.click(screen.getByText('contacts.delete'));
    fireEvent.click(within(await screen.findByRole('alertdialog')).getByText('contacts.delete'));
    await waitFor(() => expect(h.bulkDelete).toHaveBeenCalledTimes(1));
    expect(h.bulkDelete.mock.calls[0][0]).toEqual(['a', 'c']);
  });

  it('reads the list again after a refused delete', async () => {
    h.list = ['a', 'b'].map((id) => contact(id));
    h.bulkDelete.mockImplementationOnce(async () => {
      h.list = h.list.filter((c) => c.id !== 'b');
      throw new Error('unknown_contact_id');
    });
    open();
    await screen.findByText('a');
    await selectAllAndDelete();
    await waitFor(() => expect(screen.queryByText('b')).toBeNull());
  });
});
