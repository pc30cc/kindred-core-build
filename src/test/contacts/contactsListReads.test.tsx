/**
 * What the Contacts page reads, and what it says when a read fails:
 *   - one network batch serves the list, whatever is searched in it; of a
 *     list longer than a batch, the first rows are asked for once the typing
 *     rests, and the rows already known keep their name and place meanwhile;
 *     the rows further down once the person scrolls to them;
 *   - a list that could not be read is not an empty one;
 *   - an e-mail is shown as written (no Persian digits), so it can be copied.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, configure, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const h = vi.hoisted(() => ({
  list: [] as Array<Record<string, unknown>>,
  listFails: false,
  batches: [] as string[][],
  hold: false,
  release: [] as Array<() => void>,
}));

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, locale: 'en', dir: 'ltr' }) }));
vi.mock('react-router-dom', () => ({ useNavigate: () => vi.fn(), useParams: () => ({ slug: 'acme' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ feature: () => true }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/useContactChannels', () => ({ useContactChannels: () => ({ data: {} }) }));
vi.mock('@/realtime', () => ({ resolveClientRealtimeProvider: () => new Promise(() => undefined) }));
vi.mock('@/features/contacts/ContactImportWizard', () => ({ ContactImportWizard: () => null }));
// A batch of five here, so that a longer list is a short table.
vi.mock('@/hooks/useVisitorNetwork', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useVisitorNetwork')>()), NETWORK_BATCH_MAX: 5,
}));
vi.mock('@/lib/contacts-api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/contacts-api')>()),
  contactsApi: { list: async () => { if (h.listFails) throw new Error('down'); return h.list; } },
}));

import ContactsPage from '@/pages/app/ContactsPage';
import { installPersianDigits, uninstallPersianDigits } from '@/lib/persian-digits';

// Whole tables are drawn here: a busy machine may need its time.
vi.setConfig({ testTimeout: 60_000 });
configure({ asyncUtilTimeout: 25_000 });

const contact = (i: number, fields: Record<string, unknown> = {}) => ({
  id: `c${String(i).padStart(4, '0')}`, workspace_id: 'ws-1', name: `Person ${i}`, email: null, phone: null, tags: [], metadata: {},
  // The newest first, in the order they are numbered.
  updated_at: new Date(Date.UTC(2026, 0, 1) - i * 1000).toISOString(), created_at: '2026-01-01T00:00:00Z', ...fields,
});
const open = () => render(
  <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}><ContactsPage /></QueryClientProvider>,
);
const search = (value: string) => fireEvent.change(screen.getByPlaceholderText('contacts.searchPlaceholder'), { target: { value } });
const rested = () => act(async () => { await new Promise((r) => setTimeout(r, 500)); });

beforeEach(() => {
  h.list = [];
  h.listFails = false;
  h.batches = [];
  h.hold = false;
  h.release = [];
  vi.stubGlobal('fetch', async (_url: string, init: RequestInit) => {
    const ids = (JSON.parse(String(init.body)) as { contact_ids: string[] }).contact_ids;
    h.batches.push(ids);
    if (h.hold) await new Promise<void>((done) => h.release.push(done));
    const by_contact = Object.fromEntries(ids.map((id) => [id, { geo: { city: 'Tehran', country_code: null } }]));
    return new Response(JSON.stringify({ by_contact }), { status: 200 });
  });
});
afterEach(() => { vi.unstubAllGlobals(); uninstallPersianDigits(); });

describe('the network batch', () => {
  it('is asked for once for a list that fits in it, whatever is searched', async () => {
    h.list = [1, 2, 3].map((i) => contact(i));
    open();
    await screen.findByText('Person 1');
    for (const q of ['P', 'Pe', 'Person 2']) search(q);
    expect(screen.getByText('Person 2')).toBeTruthy();
    expect(screen.queryByText('Person 1')).toBeNull();
    await rested();
    expect(h.batches).toEqual([['c0001', 'c0002', 'c0003']]);
  });

  it('of a longer list asks once the typing rests, and keeps the rows it knows', async () => {
    h.list = Array.from({ length: 12 }, (_, i) => contact(i + 1));
    open();
    await screen.findByText('Person 1');
    await rested();
    expect(h.batches.map((b) => b.length)).toEqual([5]);
    h.hold = true;
    // Matches 1 (known) and 10 to 12 (not known).
    for (const q of ['Pers', 'Person', 'Person 1']) search(q);
    expect(screen.getByText('Person 1')).toBeTruthy();
    expect(h.batches).toHaveLength(1);
    await rested();
    expect(h.batches.slice(1)).toEqual([['c0001', 'c0010', 'c0011', 'c0012']]);
    // On its way: the known row stands, the others wait for their name.
    expect(screen.getByText('Person 1')).toBeTruthy();
    expect(screen.queryByText('Person 10')).toBeNull();
    await act(async () => { h.release.forEach((go) => go()); });
    await waitFor(() => expect(screen.getByText('Person 10')).toBeTruthy());
  });
});

it('of a longer list asks for the rows the person scrolls to, and calls no place unknown before', async () => {
  h.list = Array.from({ length: 40 }, (_, i) => contact(i + 1));
  const { container } = open();
  await screen.findByText('Person 1');
  await rested();
  const place = (i: number) => screen.getByText(`Person ${i}`).closest('tr')!.querySelector('[data-col="location"]')!.textContent;
  expect(place(1)).toBe('Tehran');
  expect(place(21)).toBe('…');
  // Half the table is above the top edge: the twentieth row and on.
  const box = container.querySelector('tbody')!;
  box.getBoundingClientRect = () => ({ top: -2000, height: 4000 }) as DOMRect;
  fireEvent.scroll(container.querySelector('[data-page-scroller]')!);
  await waitFor(() => expect(place(21)).toBe('Tehran'));
  expect(h.batches).toHaveLength(2);
  expect(h.batches[1]).toHaveLength(5);
});

it('a long e-mail reads from its start in the Persian panel, a name by its own letters', async () => {
  h.list = [contact(1, { name: 'Is that Alexander Montgomery?', email: 'a-long-address-1864@example.com' })];
  open();
  expect((await screen.findByText('a-long-address-1864@example.com')).getAttribute('dir')).toBe('ltr');
  expect((await screen.findByText('Is that Alexander Montgomery?')).getAttribute('dir')).toBe('auto');
});

describe('a failed read', () => {
  it('says the list could not be read and reads it again on "retry"', async () => {
    h.listFails = true;
    const { container } = open();
    await waitFor(() => expect(container.querySelector('[data-page-error="contacts"]')).toBeTruthy());
    expect(screen.queryByText('contacts.emptyTitle')).toBeNull();
    h.listFails = false;
    h.list = [contact(1)];
    fireEvent.click(screen.getByText('common.retry'));
    expect(await screen.findByText('Person 1')).toBeTruthy();
  });
});

it('an e-mail keeps its digits in the Persian panel, a count does not', async () => {
  h.list = [contact(1, { name: 'Ada', email: 'ali12@x.test' })];
  const { container } = open();
  installPersianDigits();
  await screen.findByText('Ada');
  expect(await screen.findByText('ali12@x.test')).toBeTruthy();
  await waitFor(() => expect(container.querySelector('[data-page-header]')?.textContent).toContain('۱'));
});
