/**
 * What the server refuses is said in the panel's language, with the field by
 * its name on the form. The server's own sentence is English and is never
 * shown (src/lib/settingsErrors.ts).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { TranslationKey } from '@/i18n';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { cannedResponsesApi } from '@/lib/canned-responses-api';
import { contactsApi } from '@/lib/contacts-api';
import { updateAccount } from '@/lib/account-api';
import { createJob, mintDownloadToken } from '@/lib/privacy-api';
import { contactSaveError } from '@/features/contacts/utils';
import { settingsErrorMessage } from '@/lib/settingsErrors';

const say = (messages: unknown) => (key: TranslationKey, params?: Record<string, string | number>) => {
  const text = key.split('.').reduce<unknown>((at, part) => (at as Record<string, unknown>)?.[part], messages);
  if (typeof text !== 'string') throw new Error(`no text for ${key}`);
  return text.replace(/\{\{(\w+)\}\}/g, (_, name) => String(params?.[name]));
};

afterEach(() => vi.unstubAllGlobals());
const refused = async (status: number, body: unknown, call: () => Promise<unknown>) => {
  vi.stubGlobal('fetch', async () => new Response(JSON.stringify(body), { status }));
  return call().then(() => { throw new Error('was not refused'); }, (e: unknown) => e);
};

const canned = () => cannedResponsesApi.create({ workspace_id: 'w', locale: 'fa', shortcut: 'hi', title: 't', body: 'b' });

describe('a refused save', () => {
  it('says that a saved reply’s shortcut is taken', async () => {
    const e = await refused(409, { error: 'Shortcut already exists for this locale', code: 'duplicate_shortcut' }, canned);
    expect(settingsErrorMessage(e, say(fa), 'x')).toBe(fa.canned.duplicateShortcut);
    expect(settingsErrorMessage(e, say(tr), 'x')).toBe(tr.canned.duplicateShortcut);
  });

  it('names the field the server did not take', async () => {
    const body = (field: string, error = 'Invalid payload') => ({ error, details: { [field]: ['Too long'] } });
    const contact = (field: string, call: () => Promise<unknown>) => refused(400, body(field), call);
    expect(contactSaveError(await contact('email', () => contactsApi.create({ workspace_id: 'w', email: 'x' })), say(fa)))
      .toBe('«ایمیل» را بررسی کنید؛ این مقدار ذخیره نمی‌شود.');
    expect(contactSaveError(await contact('name', () => contactsApi.update('c', { name: 'x' })), say(fa)))
      .toContain(`«${fa.contacts.colName}»`);
    expect(settingsErrorMessage(await refused(400, body('title'), canned), say(tr))).toContain(tr.canned.form.titleLabel);
    expect(settingsErrorMessage(await refused(400, body('first_name', 'Invalid input'), () => updateAccount({ first_name: 'x' })), say(fa)))
      .toContain(`«${fa.account.firstName}»`);
  });

  it('says that the plan locks the contact, not that the person may not', async () => {
    const e = await refused(403, { error: 'contact_locked', locked: true, limit: 1 }, () => contactsApi.update('c', { name: 'x' }));
    expect(contactSaveError(e, say(fa))).toBe(fa.contacts.locked.error);
  });

  it('gives the page’s sentence, else the general one, for a refusal nobody named', async () => {
    const e = await refused(500, { error: 'Something odd happened here' }, canned);
    expect(settingsErrorMessage(e, say(fa), fa.canned.createFailed)).toBe(fa.canned.createFailed);
    expect(contactSaveError(e, say(fa))).toBe(fa.settings.errors.generic);
    expect(contactSaveError(new TypeError('Failed to fetch'), say(fa))).toBe(fa.settings.errors.network);
  });

  it('puts the privacy refusals into words', async () => {
    const job = () => createJob({ subject_type: 'user', subject_id: 'u', action: 'export' });
    const words = async (status: number, body: unknown, call: () => Promise<unknown> = job) =>
      settingsErrorMessage(await refused(status, body, call), say(fa));
    expect(await words(409, { error: 'Exports are not available right now', code: 'EXPORT_UNAVAILABLE' })).toBe(fa.privacy.toast.exportUnavailable);
    // A password confirmation that ran out is no ended session.
    expect(await words(401, { error: 'Re-authentication required', code: 'REAUTH_REQUIRED' })).toBe(fa.privacy.errors.reauthRequired);
    expect(await words(429, { error: 'Rate limit exceeded for privacy jobs in this workspace' })).toBe(fa.privacy.errors.tooMany);
    expect(await words(410, { error: 'Export expired' }, () => mintDownloadToken('j'))).toBe(fa.privacy.errors.expired);
    expect(await words(429, { error: 'Download limit reached' }, () => mintDownloadToken('j'))).toBe(fa.privacy.errors.downloadLimit);
  });
});
