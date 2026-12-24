/** The CSV import speaks the panel's language at every step (fa and tr shown here, no English left). */
import { describe, it, expect, vi } from 'vitest';
import { render, screen, fireEvent, waitFor } from '@testing-library/react';

const h = vi.hoisted(() => ({ dict: {} as Record<string, unknown>, dir: 'rtl' }));
vi.mock('@/i18n', () => ({
  useTranslation: () => ({
    dir: h.dir,
    t: (key: string, params?: Record<string, string | number>) => {
      let value = String(key.split('.').reduce<unknown>((o, k) => (o as Record<string, unknown> | undefined)?.[k], h.dict) ?? `MISSING ${key}`);
      for (const [k, v] of Object.entries(params ?? {})) value = value.split(`{{${k}}}`).join(String(v));
      return value;
    },
  }),
}));
vi.mock('@/hooks/useContacts', () => ({
  useBulkCreateContacts: () => ({ mutateAsync: async (rows: unknown[]) => ({ inserted: rows.length, duplicates: 0, failed: 0 }) }),
}));
vi.mock('@/hooks/use-toast', () => ({ toast: vi.fn() }));

import { ContactImportWizard } from '@/features/contacts/ContactImportWizard';
import { toast } from '@/hooks/use-toast';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

// The X of every dialog (components/ui/dialog.tsx) carries its own "Close".
const ENGLISH = Object.values(en.contacts.importWizard).map((s) => s.replace(/\{\{\w+\}\}|[^A-Za-z ]/g, '').trim()).filter((s) => s.length > 3 && s !== 'Close');

describe.each([['fa', fa, 'rtl'], ['tr', tr, 'ltr']])('ContactImportWizard in %s', (_name, dict, dir) => {
  it('has no English at any step', async () => {
    h.dict = dict as unknown as Record<string, unknown>;
    h.dir = dir;
    const w = dict.contacts.importWizard;
    render(<ContactImportWizard open onOpenChange={() => undefined} workspaceId="ws-1" />);
    const noEnglish = () => {
      const text = screen.getByRole('dialog').textContent ?? '';
      expect(text).not.toContain('MISSING');
      expect(text).not.toMatch(/\{\{|\}\}/);
      expect(ENGLISH.filter((s) => text.includes(s))).toEqual([]);
    };
    expect(screen.getByText(w.title)).toBeTruthy();
    expect(screen.getByRole('dialog').getAttribute('dir')).toBe(dir);
    noEnglish();

    const csv = `name,phone,other\n۱,0912,x\n,,x\n۲,${'9'.repeat(65)},x\n`;
    const file = Object.assign(new File([csv], 'list.csv', { type: 'text/csv' }), { text: async () => csv });
    fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [file] } });
    await waitFor(() => expect(screen.getByText('list.csv')).toBeTruthy());
    expect(screen.getByText(w.rows.replace('{{count}}', '3'))).toBeTruthy();
    noEnglish();

    fireEvent.click(screen.getByRole('button', { name: w.stepPreview }));
    expect(screen.getByText(w.valid.replace('{{count}}', '1'))).toBeTruthy();
    expect(screen.getByText(w.skipped.replace('{{count}}', '1'))).toBeTruthy();
    expect(screen.getByText(w.refused.replace('{{count}}', '1'))).toBeTruthy();
    expect(screen.getByText(w.refusedField.replace('{{field}}', dict.contacts.phone))).toBeTruthy();
    noEnglish();

    fireEvent.click(screen.getByRole('button', { name: w.importCount.replace('{{count}}', '1') }));
    await waitFor(() => expect(screen.getByText(dict.contacts.importDoneTitle)).toBeTruthy());
    expect(screen.getByText(dict.contacts.importDoneCount.replace('{{count}}', '1'))).toBeTruthy();
    expect(screen.getByText(w.doneRefused.replace('{{count}}', '1'))).toBeTruthy();
    noEnglish();
  });
});

it('a file with nothing in it leaves the input free, so the same file can be picked again once corrected', async () => {
  h.dict = en as unknown as Record<string, unknown>;
  h.dir = 'ltr';
  render(<ContactImportWizard open onOpenChange={() => undefined} workspaceId="ws-1" />);
  const input = document.querySelector<HTMLInputElement>('input[type="file"]')!;
  let value = 'C:\\fakepath\\list.csv';
  Object.defineProperty(input, 'value', { configurable: true, get: () => value, set: (next: string) => { value = next; } });
  const pick = (csv: string) =>
    fireEvent.change(input, { target: { files: [Object.assign(new File([csv], 'list.csv'), { text: async () => csv })] } });
  pick('');
  await waitFor(() => expect(toast).toHaveBeenCalled());
  expect(input.value).toBe('');
  pick('name\nAda');
  await waitFor(() => expect(screen.getByText('list.csv')).toBeTruthy());
});
