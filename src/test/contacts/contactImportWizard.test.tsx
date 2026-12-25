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
const { contactColumn } = await import('@/features/contacts/importFile');
const { default: en } = await import('@/i18n/locales/en');
const { default: fa } = await import('@/i18n/locales/fa');
const { default: tr } = await import('@/i18n/locales/tr');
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

  it('a tag cell is divided at any comma, semicolon or bar', async () => {
    const sent = await importFile('name,tags\nSara,"عمده، VIP; a|b,عمده؛"\n', 200, { ok: true, inserted: 1, skipped_duplicates: 0 });
    expect(await screen.findByText(en.contacts.importDoneTitle)).toBeTruthy();
    expect((sent[0].contacts as Array<{ tags?: string[] }>)[0].tags).toEqual(['عمده', 'VIP', 'a', 'b']);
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
      [409, { error: 'contact_exists', field: 'email' }],
    );
    expect(await screen.findByText(text(en.contacts.importDoneCount, CONTACT_ROW_LIMITS.rows))).toBeTruthy();
    expect(sent.map((request) => request.contacts.length)).toEqual([CONTACT_ROW_LIMITS.rows, 2]);
    expect(screen.getByText(text(en.contacts.importWizard.partial, 2))).toBeTruthy();
    expect(toast).toHaveBeenCalledWith(expect.objectContaining({ description: en.contacts.alreadyExists, variant: 'destructive' }));
  });

  it('reads an address the way the API does', () => {
    for (const email of [
      'a@b.co', 'sara.k+1@shop.com', 'SARA@SHOP.COM', "o'neil@shop.ie", 'a@b', 'a@', '@b.co', 'a b@c.de', 'a..b@c.de', '.a@c.de', 'a@-c.de', 'سارا@shop.com', 'a@c.d', 'a,b@c.de',
    ]) {
      expect([email, refusedContactField({ email }) === null]).toEqual([email, z.string().email().safeParse(email).success]);
    }
    expect(refusedContactField({ name: 'Sara', phone: '۱۲' })).toBe('phone');
    expect(refusedContactField({ name: 'x'.repeat(201) })).toBe('name');
    expect(refusedContactField({ tags: ['x'.repeat(65)] })).toBe('tags');
    expect(refusedContactField({ notes: 'x'.repeat(10_001) })).toBe('notes');
    expect(refusedContactField({ name: 'Sara', email: '  ', phone: '0912 345', tags: ['a'], notes: 'n' })).toBeNull();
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

  it('never shows the server’s own words', () => {
    const t = (key: string) => `t:${key}`;
    expect(contactSaveError(new Error('contact_exists'), t as never)).toBe('t:contacts.alreadyExists');
    expect(contactSaveError(new Error('Plan limit reached'), t as never)).toBe('t:settings.errors.generic');
    expect(contactSaveError('?', t as never)).toBe('t:settings.errors.generic');
  });
});

describe('a file from Excel', () => {
  // Excel on a Persian (or Turkish) Windows writes `;` between the cells, in the letters of that Windows.
  const bytes = (hex: string) => new Uint8Array(hex.split(' ').map((b) => parseInt(b, 16)));
  // \u0646\u0627\u0645;\u062A\u0644\u0641\u0646 / \u0639\u0644\u064A;0912345, in Windows-1256.
  const PERSIAN = bytes('e4 c7 e3 3b ca e1 dd e4 0d 0a da e1 ed 3b 30 39 31 32 33 34 35');
  // Müşteri;Şehir / Işık;İzmir, in Windows-1254.
  const TURKISH = bytes('4d fc fe 74 65 72 69 3b de 65 68 69 72 0d 0a 49 fe fd 6b 3b dd 7a 6d 69 72');
  const pick = (locale: 'fa' | 'tr' | 'en', dict: typeof en, content: BlobPart) => {
    render(
      <QueryClientProvider client={new QueryClient()}>
        <I18nProvider initialLocale={locale} initialTranslations={dict}><ContactImportWizard open onOpenChange={() => undefined} workspaceId="ws" /></I18nProvider>
      </QueryClientProvider>,
    );
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [new File([content], 'c.csv')] } });
  };

  it.each([['fa', PERSIAN, 'windows-1256', '\u0639\u0644\u06CC'], ['tr', TURKISH, 'windows-1254', 'I\u015F\u0131k']] as const)('in the %s panel is read in its letters, and says so before the import', async (locale, content, encoding, name) => {
    const dict = locale === 'fa' ? fa : tr;
    const w = dict.contacts.importWizard;
    pick(locale, dict as typeof en, content);
    expect(await screen.findByText(w.readAs.replace('{{encoding}}', encoding))).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: w.stepPreview }));
    expect(screen.getByRole('cell', { name })).toBeTruthy();
    expect(screen.getByText(w.readAs.replace('{{encoding}}', encoding))).toBeTruthy();
  });

  it('saved as Unicode Text (UTF-16, tabs) is read as it is', async () => {
    const text = '\uFEFFName\tE-mail\r\nZoë\tzoe@x.test';
    pick('en', en, new Uint8Array(new Uint16Array([...text].map((c) => c.charCodeAt(0))).buffer));
    fireEvent.click(await screen.findByRole('button', { name: en.contacts.importWizard.stepPreview }));
    expect(screen.getByRole('cell', { name: 'Zoë' })).toBeTruthy();
    expect(screen.getByRole('cell', { name: 'zoe@x.test' })).toBeTruthy();
  });

  it('without a heading it knows: says what to choose, and why the button is off', async () => {
    pick('en', en, 'A,B\n1,2');
    const next = await screen.findByRole('button', { name: en.contacts.importWizard.stepPreview });
    expect(next).toBeDisabled();
    expect(next).toHaveAccessibleDescription(en.contacts.importWizard.chooseColumns);
  });
});

it('knows its own words for the columns in every language, and the usual others', () => {
  for (const { contacts: c } of [en, fa, tr]) {
    expect([c.colName, c.email, c.phone, c.tags, c.company, c.notes].map(contactColumn)).toEqual(['name', 'email', 'phone', 'tags', 'company', 'notes']);
  }
  const headings = {
    'نام و نام خانوادگی': 'name', 'شماره‌تلفن': 'phone', 'شماره موبايل': 'phone', 'شركت': 'company', 'برچسب‌ها': 'tags', 'توضیحات': 'notes', 'پست الکترونیکی': 'email',
    'E-Mail': 'email', 'Full_Name': 'name', 'AD SOYAD': 'name', 'İsim': 'name', 'E-POSTA': 'email', 'Telefon Numarası': 'phone', 'ŞİRKET': 'company', 'Şehir': null, 'کد ملی': null,
  };
  expect(Object.fromEntries(Object.keys(headings).map((h) => [h, contactColumn(h)]))).toEqual(headings);
});
