/**
 * Super Admin → Database → Restore (src/pages/admin/DatabasePage.tsx): the
 * current data is replaced, so choosing a file only opens a dialog that says
 * so, and the restore starts once RESTORE is typed there. A table that stopped
 * the restore is named, and the page says that nothing changed.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const toast = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn(), warning: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast }));
vi.mock('@/components/admin/database/DatabaseBackupsSection', () => ({ DatabaseBackupsSection: () => null }));

import DatabasePage from '@/pages/admin/DatabasePage';

const L = en.admin.database;
const posted: { url: string; body: unknown }[] = [];
let answer: { status: number; body: unknown };

beforeEach(() => {
  localStorage.setItem('app-locale', 'en');
  localStorage.setItem('app-locale-choice', 'en');
  posted.length = 0;
  Object.values(toast).forEach((f) => f.mockReset());
  answer = { status: 200, body: { ok: true, result: {}, schema: null, schemaKept: false } };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    if (init?.method === 'POST') posted.push({ url, body: JSON.parse(String(init.body)) });
    return { ok: answer.status < 400, status: answer.status, json: async () => answer.body };
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const payload = { version: 1, tables: { contacts: [] } };

/** Chooses a file in the first (data) or second (full) restore row; the dialog's field and button. */
async function choose(row: number) {
  const { container } = render(<I18nProvider><DatabasePage /></I18nProvider>);
  await waitFor(() => expect(container.querySelectorAll('input[type="file"]')).toHaveLength(2));
  const file = new File([JSON.stringify(payload)], 'backup_monday.json', { type: 'application/json' });
  file.text = async () => JSON.stringify(payload);
  fireEvent.change(container.querySelectorAll('input[type="file"]')[row], { target: { files: [file] } });
  return {
    word: await screen.findByLabelText(L.restoreConfirmBody),
    go: screen.getByRole('button', { name: L.restoreConfirm }) as HTMLButtonElement,
  };
}

describe('restoring a JSON backup', () => {
  it.each([['data', 0], ['full', 1]])('%s: starts only once the word is typed', async (_kind, row) => {
    const dialog = await choose(row);
    expect(screen.getByText(L.restoreConfirmDesc.replace('{{file}}', 'backup_monday.json'))).toBeTruthy();
    expect(dialog.go.disabled).toBe(true);
    fireEvent.change(dialog.word, { target: { value: 'DELETE' } });
    expect(dialog.go.disabled).toBe(true);
    expect(posted).toEqual([]);

    fireEvent.change(dialog.word, { target: { value: 'RESTORE' } });
    fireEvent.click(dialog.go);
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(L.restoreDone));
    expect(posted).toEqual([{ url: expect.stringMatching(/\/api\/admin\/database\/restore$/), body: { payload, confirm: 'RESTORE' } }]);
    expect(screen.queryByRole('dialog')).toBeNull();
  });

  it('closing the dialog restores nothing', async () => {
    await choose(0);
    fireEvent.click(screen.getByRole('button', { name: L.cancel }));
    await waitFor(() => expect(screen.queryByRole('dialog')).toBeNull());
    expect(posted).toEqual([]);
  });

  it('names the table that stopped it, and says that nothing changed', async () => {
    answer = { status: 500, body: { error: 'contacts: null value in column "workspace_id"' } };
    const dialog = await choose(0);
    fireEvent.change(dialog.word, { target: { value: 'RESTORE' } });
    fireEvent.click(dialog.go);
    await waitFor(() => expect(toast.error).toHaveBeenCalledWith(
      L.restoreTableFailed.replace('{{table}}', 'contacts').replace('{{reason}}', 'null value in column "workspace_id"')));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it.each([
    [L.purgeAll, 'full', 'warning', L.purgeAllDone],
    [L.purgeData, 'data', 'success', L.purgeDone],
  ] as const)('after "%s" the result says what is left to do', async (name, scope, kind, text) => {
    render(<I18nProvider><DatabasePage /></I18nProvider>);
    fireEvent.click(await screen.findByRole('button', { name }));
    fireEvent.change(await screen.findByLabelText(L.purgeConfirmBody), { target: { value: 'DELETE' } });
    fireEvent.click(screen.getByRole('button', { name: L.confirm }));
    await waitFor(() => expect(posted).toHaveLength(1));
    expect(posted[0].body).toMatchObject({ scope });
    await waitFor(() => expect(toast[kind].mock.calls[0]?.[0]).toBe(text));
  });

  it('every language says what to type', () => {
    for (const { restoreConfirmBody, purgeConfirmBody } of [en, fa, tr].map((x) => x.admin.database)) {
      expect(restoreConfirmBody).toContain('RESTORE');
      expect(purgeConfirmBody).toContain('DELETE');
    }
  });
});
