/**
 * The last step of a contacts import says what became of every row: added,
 * already a contact, empty, or left out because the server would refuse it
 * (the preview names those). A failed import says so in the panel's
 * language, not with the server's code.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { z } from 'zod';
import { CONTACT_ROW_LIMITS, refusedContactField } from '../../../shared/contactRow';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', async (importOriginal) => ({ ...(await importOriginal<object>()), toast }));

const { ContactImportWizard } = await import('@/features/contacts/ContactImportWizard');
const { contactSaveError } = await import('@/features/contacts/utils');
const { default: en } = await import('@/i18n/locales/en');
const { I18nProvider } = await import('@/i18n');

const text = (template: string, count: number) => template.replace('{{count}}', String(count));

/** Uploads a three-column file and goes through to the import; answers what was sent. */
async function importFile(csv: string, firstStatus: number, firstAnswer: unknown, ...later: Array<[number, unknown]>) {
  const sent: Array<{ contacts: Array<Record<string, unknown>> }> = [];
  const answers: Array<[number, unknown]> = [[firstStatus, firstAnswer], ...later];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.body) sent.push(JSON.parse(String(init.body)));
    const [status, answer] = answers[Math.min(Math.max(sent.length, 1), answers.length) - 1];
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
    expect(sent.at(-1)!.contacts).toHaveLength(2);
  });

  it('leaves a row the server would refuse out, names it, and sends the rest', async () => {
    const long = '9'.repeat(65);
    const sent = await importFile(`name,email,phone\nSara,sara@shop.com,\nAli,ali@,\nMina,,${long}\n`, 200, { ok: true, inserted: 1, skipped_duplicates: 0 });
    expect(await screen.findByText(text(en.contacts.importWizard.doneRefused, 2))).toBeTruthy();
    expect(sent).toHaveLength(1);
    expect(sent[0].contacts.map((c) => c.name)).toEqual(['Sara']);
  });

  it('names the refused rows before the import', async () => {
    const w = en.contacts.importWizard;
    // Every row is refused, so the import button stays off and the preview is what is left.
    await importFile('name,email\nAli,ali@\n', 500, {});
    expect(screen.getByText('Ali · ali@')).toBeTruthy();
    expect(screen.getByText(w.refusedField.replace('{{field}}', en.contacts.email))).toBeTruthy();
    expect(screen.getByText(text(w.refused, 1))).toBeTruthy();
    expect(screen.getByRole('button', { name: /^import/i })).toBeDisabled();
    expect(fetch).not.toHaveBeenCalled();
  });

  it('sends a long file in requests the server takes, and says what a refused one left out', async () => {
    const rows = CONTACT_ROW_LIMITS.rows + 2;
    const sent = await importFile(
      `name\n${Array.from({ length: rows }, (_, i) => `P${i}`).join('\n')}`,
      200, { ok: true, inserted: CONTACT_ROW_LIMITS.rows, skipped_duplicates: 0 },
      [403, { error: 'Plan limit reached' }],
    );
    expect(await screen.findByText(text(en.contacts.importDoneCount, CONTACT_ROW_LIMITS.rows))).toBeTruthy();
    expect(sent.map((request) => request.contacts.length)).toEqual([CONTACT_ROW_LIMITS.rows, 2]);
    expect(screen.getByText(text(en.contacts.importWizard.partial, 2))).toBeTruthy();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: 'Plan limit reached', variant: 'destructive' }));
  });

  it('reads an address the way the API does', () => {
    for (const email of [
      'a@b.co', 'sara.k+1@shop.com', 'SARA@SHOP.COM', "o'neil@shop.ie", 'a@b', 'a@', '@b.co', 'a b@c.de', 'a..b@c.de', '.a@c.de', 'a@-c.de', 'سارا@shop.com', 'a@c.d', 'a,b@c.de',
    ]) {
      expect([email, refusedContactField({ email }) === null]).toEqual([email, z.string().email().safeParse(email).success]);
    }
    expect(refusedContactField({ name: 'x'.repeat(201) })).toBe('name');
    expect(refusedContactField({ tags: ['x'.repeat(65)] })).toBe('tags');
    expect(refusedContactField({ notes: 'x'.repeat(10_001) })).toBe('notes');
    expect(refusedContactField({ name: 'Sara', email: '  ', phone: '0912', tags: ['a'], notes: 'n' })).toBeNull();
  });

  it('shows a failure in words', async () => {
    await importFile(csv, 409, { error: 'contact_exists', field: 'email' });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: en.contacts.importFailed, description: en.contacts.alreadyExists, variant: 'destructive',
    })));
  });

  it('a plan with no room for the contacts is said with where to upgrade it, never the server\'s own text', async () => {
    const says = en.planRefusal.limits.max_contacts;
    await importFile(csv, 403, { error: 'limit_exceeded', feature: 'max_contacts', limit: 100, used: 99, requested: 2, inserted: 0, upgrade_required: true });
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: en.contacts.importFailed, description: says })));
    const one = Object.assign(new Error('Limit reached: max_contacts'), { status: 403, body: { error: 'Limit reached: max_contacts', feature: 'max_contacts', upgrade_required: true } });
    expect(contactSaveError(one, ((k: string) => k) as never)).toBe(says);
  });

  it('keeps any other error’s own words', () => {
    const t = (key: string) => `t:${key}`;
    expect(contactSaveError(new Error('contact_exists'), t as never)).toBe('t:contacts.alreadyExists');
    expect(contactSaveError(new Error('Plan limit reached'), t as never)).toBe('Plan limit reached');
    expect(contactSaveError('?', t as never)).toBeUndefined();
  });
});
