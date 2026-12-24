/**
 * A long contacts list draws the rows near the window and keeps the room of
 * the others, so the page stays quick and still is one whole list: every row
 * is reached by scrolling, select all takes all of them, the row with the
 * keyboard's focus stays, and coming back from a contact finds the same
 * search and place. (jsdom lays nothing out: the heights are given here.)
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen } from '@testing-library/react';

const h = vi.hoisted(() => ({
  contacts: [] as Array<Record<string, unknown>>, navigate: vi.fn(), scrolled: 0,
  into: [] as Array<string | undefined>,
}));

vi.mock('@/i18n', () => ({
  useTranslation: () => ({ t: (k: string, p?: Record<string, string>) => (p ? `${k}:${JSON.stringify(p)}` : k), locale: 'en', dir: 'ltr' }),
}));
vi.mock('react-router-dom', () => ({ useNavigate: () => h.navigate, useParams: () => ({ slug: 'acme' }) }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }) }));
vi.mock('@/hooks/useEntitlements', () => ({ usePlanAccess: () => ({ feature: () => true }) }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: 'owner' }) }));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));
vi.mock('@/hooks/useContactChannels', () => ({ useContactChannels: () => ({ data: {} }) }));
vi.mock('@/hooks/useVisitorNetwork', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/hooks/useVisitorNetwork')>()),
  useVisitorNetworkBatchByContact: () => ({ data: {}, isPending: false }),
}));
vi.mock('@/features/contacts/ContactImportWizard', () => ({ ContactImportWizard: () => null }));
vi.mock('@/hooks/useContacts', () => ({
  useContacts: () => ({ data: h.contacts, isLoading: false }),
  useCreateContact: () => ({ mutateAsync: vi.fn() }),
  useBulkDeleteContacts: () => ({ mutateAsync: vi.fn() }),
}));

import ContactsPage from '@/pages/app/ContactsPage';

vi.setConfig({ testTimeout: 60_000 });

const COUNT = 2000;
/** The rows are not of one height: the page only learns it by drawing them. */
const heightOf = (row: HTMLElement) => ('rowSpace' in row.dataset ? parseFloat(row.style.height)
  : 50 + (Number((row.dataset.contact ?? row.dataset.contactLocked ?? '0').slice(1)) % 400) / 5);
const place = (el: Element) => {
  const body = el.closest('tbody');
  if (!body) return { top: 0, height: 0 };
  let top = -h.scrolled;
  for (const row of Array.from(body.children) as HTMLElement[]) {
    if (row === el) return { top, height: heightOf(row) };
    top += heightOf(row);
  }
  return { top: -h.scrolled, height: top + h.scrolled };
};

const drawn = () => Array.from(document.querySelectorAll<HTMLElement>('tbody tr[aria-rowindex]')).map((r) => Number(r.getAttribute('aria-rowindex')) - 1);
const frame = () => act(async () => { for (let i = 0; i < 5; i++) await new Promise((r) => requestAnimationFrame(r)); });
const scrollTo = async (y: number) => { h.scrolled = y; fireEvent.scroll(document.querySelector('[data-page-scroller]')!); await frame(); };
/** The rows whose place is in the window; a space among them is a blank. */
const inWindow = () => Array.from(document.querySelectorAll<HTMLElement>('tbody tr')).filter((r) => {
  const { top, height } = place(r);
  return top + height > 0 && top < window.innerHeight;
});

beforeEach(() => {
  h.navigate.mockReset();
  h.scrolled = 0;
  h.into = [];
  h.contacts = Array.from({ length: COUNT }, (_, i) => ({
    id: `c${i + 1}`, workspace_id: 'ws-1', name: `Person ${i + 1}`, email: null, phone: null, tags: [], metadata: {},
    updated_at: new Date(Date.UTC(2026, 0, 1) - i * 1000).toISOString(), created_at: '2026-01-01T00:00:00Z',
    // The oldest are over the plan's limit.
    locked: i >= COUNT - 10,
  }));
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const { top, height } = place(this);
    return { top, height, bottom: top + height, width: 0, left: 0, right: 0, x: 0, y: top, toJSON: () => ({}) };
  });
  Element.prototype.scrollIntoView = function (this: HTMLElement) { h.into.push(this.dataset.contact); };
});
afterEach(() => vi.restoreAllMocks());

describe('a long contacts list', () => {
  it('draws what is near the window, wherever it is scrolled to, down to the locked rows', async () => {
    render(<ContactsPage />);
    await frame();
    expect(drawn()[0]).toBe(1);
    expect(document.querySelector('table')!.getAttribute('aria-rowcount')).toBe(String(COUNT + 1));
    for (const y of [3_000, 47_000, 90_000, 46_000, 0]) {
      await scrollTo(y);
      expect(drawn().length).toBeLessThan(150);
      expect(inWindow().length).toBeGreaterThan(3);
      expect(inWindow().some((r) => 'rowSpace' in r.dataset)).toBe(false);
    }
    await scrollTo(place(document.querySelector('tbody')!).height - window.innerHeight);
    expect(inWindow().some((r) => 'rowSpace' in r.dataset)).toBe(false);
    expect(drawn().at(-1)).toBe(COUNT);
    expect(document.querySelectorAll('[data-contact-locked]')).toHaveLength(10);
    // A search makes the list shorter than the place it was scrolled to.
    h.scrolled = 20_000;
    fireEvent.change(screen.getByPlaceholderText('contacts.searchPlaceholder'), { target: { value: 'Person 1' } });
    await frame();
    expect(inWindow().length).toBeGreaterThan(3);
    expect(inWindow().some((r) => 'rowSpace' in r.dataset)).toBe(false);
  });

  it('a short list is drawn whole, with nothing said about places', () => {
    h.contacts = h.contacts.slice(0, 40);
    render(<ContactsPage />);
    expect(document.querySelectorAll('tbody tr')).toHaveLength(40);
    expect(drawn()).toEqual([]);
  });

  it('select all takes the rows that are not drawn too, and no locked one', async () => {
    render(<ContactsPage />);
    await frame();
    fireEvent.click(document.querySelector('thead [role="checkbox"]')!);
    expect(document.querySelector('[data-page-bulkbar]')!.textContent).toContain(String(COUNT - 10));
  });

  it('the row with the keyboard\'s focus stays while the page is scrolled', async () => {
    render(<ContactsPage />);
    await frame();
    const box = document.querySelector<HTMLElement>('tr[data-contact="c3"] [role="checkbox"]')!;
    act(() => box.focus());
    await scrollTo(80_000);
    expect(document.activeElement).toBe(box);
    expect(drawn().length).toBeLessThan(150);
    act(() => box.blur());
    await scrollTo(80_100);
    expect(document.querySelector('tr[data-contact="c3"]')).toBeNull();
  });

  it('back from a contact, the search, the order and the row are as they were, once', async () => {
    const first = render(<ContactsPage />);
    fireEvent.change(screen.getByPlaceholderText('contacts.searchPlaceholder'), { target: { value: 'Person 1' } });
    fireEvent.click(screen.getByText('contacts.colName'));
    await scrollTo(40_000);
    const row = inWindow()[2];
    const order = drawn();
    fireEvent.click(row);
    expect(h.navigate).toHaveBeenCalledWith(`/acme/contacts/${row.dataset.contact}`);
    first.unmount();
    h.scrolled = 0;

    const back = render(<ContactsPage />);
    await frame();
    expect((screen.getByPlaceholderText('contacts.searchPlaceholder') as HTMLInputElement).value).toBe('Person 1');
    expect(h.into).toEqual([row.dataset.contact]);
    expect(order).toContain(Number(document.querySelector(`tr[data-contact="${row.dataset.contact}"]`)!.getAttribute('aria-rowindex')) - 1);
    back.unmount();

    render(<ContactsPage />);
    await frame();
    expect((screen.getByPlaceholderText('contacts.searchPlaceholder') as HTMLInputElement).value).toBe('');
  });
});
