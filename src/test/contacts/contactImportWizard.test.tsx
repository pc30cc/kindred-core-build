/**
 * The last step of a contacts import says what became of every row: added,
 * already a contact, or empty. A failed import says so in the panel's
 * language, not with the server's code.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', async (importOriginal) => ({ ...(await importOriginal<object>()), toast }));

const { ContactImportWizard } = await import('@/features/contacts/ContactImportWizard');
const { contactSaveError } = await import('@/features/contacts/utils');
const { default: en } = await import('@/i18n/locales/en');
const { I18nProvider } = await import('@/i18n');

const text = (template: string, count: number) => template.replace('{{count}}', String(count));

/** Uploads a three-column file and goes through to the import; answers what was sent. */
async function importFile(csv: string, status: number, answer: unknown) {
  const sent: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.body) sent.push(JSON.parse(String(init.body)));
    return new Response(JSON.stringify(answer), { status, headers: { 'Content-Type': 'application/json' } });
  }));
  render(
    <QueryClientProvider client={new QueryClient()}>
      <I18nProvider initialLocale="en" initialTranslations={en}><ContactImportWizard open onOpenChange={() => undefined} workspaceId="ws" /></I18nProvider>
    </QueryClientProvider>,
  );
  const file = new File([csv], 'contacts.csv', { type: 'text/csv' });
  Object.defineProperty(file, 'text', { value: async () => csv });
  fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
  fireEvent.click(await screen.findByRole('button', { name: /preview|next/i }));
  fireEvent.click(await screen.findByRole('button', { name: /^import/i }));
  return sent;
}

afterEach(() => { cleanup(); vi.unstubAllGlobals(); toast.mockClear(); });

describe('the contacts import', () => {
  const csv = 'name,email,phone\nSara,sara@shop.com,\nAli,ali@shop.com,\n,,\n';

  it('tells added, already known and empty rows apart', async () => {
    const sent = await importFile(csv, 200, { ok: true, inserted: 1, skipped_duplicates: 1 });
    expect(await screen.findByText(en.contacts.importDoneTitle)).toBeTruthy();
    expect(screen.getByText(text(en.contacts.importDoneCount, 1))).toBeTruthy();
    expect(screen.getByText(text(en.contacts.importDoneDuplicates, 1))).toBeTruthy();
    expect((sent.at(-1) as { contacts: unknown[] }).contacts).toHaveLength(2);
  });

  it('shows a failure in words', async () => {
    await importFile(csv, 409, { error: 'contact_exists', field: 'email' });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: en.contacts.importFailed, description: en.contacts.alreadyExists, variant: 'destructive',
    })));
  });

  it('keeps any other error’s own words', () => {
    const t = (key: string) => `t:${key}`;
    expect(contactSaveError(new Error('contact_exists'), t as never)).toBe('t:contacts.alreadyExists');
    expect(contactSaveError(new Error('Plan limit reached'), t as never)).toBe('Plan limit reached');
    expect(contactSaveError('?', t as never)).toBeUndefined();
  });
});
