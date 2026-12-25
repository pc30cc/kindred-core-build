/**
 * What a failure says on screen: a sentence in the panel's language, never a
 * code, a JSON body, the status of an answer or a library's words. A Super
 * Admin page keeps the reason, under the sentence.
 */
import { act, render, renderHook } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const sonner = vi.hoisted(() => ({ error: vi.fn(), success: vi.fn() }));
vi.mock('sonner', () => ({ toast: Object.assign(vi.fn(), sonner) }));

import { I18nProvider } from '@/i18n';
import type { Locale } from '@/i18n/config';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { toast } from '@/lib/toast';
import { useToast, toast as pageToast } from '@/hooks/use-toast';
import { isMachineText, readableError } from '@/lib/errorText';
import { SettingsRequestError, settingsErrorMessage } from '@/lib/settingsErrors';

const MESSAGES = { en, fa, tr };
const speak = (locale: Locale) => {
  localStorage.setItem('app-locale-choice', locale);
  render(<I18nProvider initialLocale={locale} initialTranslations={MESSAGES[locale]}><i /></I18nProvider>);
};
const shown = () => {
  const [title, options] = sonner.error.mock.lastCall as [unknown, { description?: unknown } | undefined];
  return { title, description: options?.description };
};

const MACHINE = [
  'internal_error', 'WORKSPACE_LIMIT_REACHED', 'http_500', 'HTTP_502', 'provider_error: upstream said no', 'invalid_token (401)',
  'unknown', 'plan:limit_reached', 'FORBIDDEN',
  'HTTP 500', 'API error: 500', 'Request failed: 403', 'Request failed (500)', 'Load failed: HTTP 502', 'Logout failed (HTTP 500)', '/api/x → 500',
  'Internal Server Error', 'Bad Gateway', 'Not Found',
  '{"error":"internal_error"}', '[{"code":"too_small"}]', '<!DOCTYPE html><html></html>',
  'Unexpected token < in JSON at position 0', 'Unexpected end of JSON input', "Cannot read properties of undefined (reading 'id')",
  'The operation was aborted.', 'signal is aborted without reason',
  'duplicate key value violates unique constraint "contacts_pkey"', 'relation "contacts" does not exist',
  'permission denied for table contacts', 'invalid input syntax for type uuid: "x"', 'canceling statement due to statement timeout',
  'connect ECONNREFUSED 127.0.0.1:5432',
];
const NOT_REACHED = ['Failed to fetch', 'TypeError: Failed to fetch', 'Load failed', 'NetworkError when attempting to fetch resource.', 'network_error'];
const SENTENCES = [
  'Current password is incorrect', 'This e-mail is already in use.', 'Password must be at least 8 characters',
  'The file is larger than 10 MB (file_too_large)', 'At most 500 rows: 512 were given', 'Too many attempts. Try again in 5 minutes.',
  'این شماره قبلاً ثبت شده است.', 'فقط PNG یا JPG', 'Bu alan adı zaten kayıtlı.', 'Failed', 'Not saved', 'photo_1.png', 'example.com', 'This file type does not exist here',
  'Google Search Console request timed out.',
];

beforeEach(() => { sonner.error.mockClear(); window.history.replaceState(null, '', '/acme/inbox'); });
afterEach(() => localStorage.clear());

describe('an error on screen', () => {
  it('tells a machine\'s words from a sentence', () => {
    expect(MACHINE.filter((text) => !isMachineText(text))).toEqual([]);
    expect(NOT_REACHED.filter((text) => !isMachineText(text))).toEqual([]);
    expect(SENTENCES.filter((text) => isMachineText(text))).toEqual([]);
    expect([undefined, null, '', 500, {}].filter(isMachineText)).toEqual([]);
  });

  it.each(['en', 'fa', 'tr'] as const)('is one general sentence in the panel\'s language (%s)', (locale) => {
    speak(locale);
    const { generic, network } = MESSAGES[locale].settings.errors;
    for (const text of MACHINE) {
      toast.error(text);
      expect(shown()).toEqual({ title: generic, description: undefined });
    }
    for (const text of NOT_REACHED) {
      toast.error(text);
      expect(shown().title).toBe(network);
    }
  });

  it.each(['en', 'fa', 'tr'] as const)('says what the plan has no room for, and where it is upgraded (%s)', (locale) => {
    speak(locale);
    const { limit, limits, feature } = MESSAGES[locale].planRefusal;
    const answers: Array<[string, string]> = [
      ['Limit reached: max_contacts', limits.max_contacts],
      ['Limit reached: storage_mb', limits.storage_mb],
      ['Limit reached: some_other_limit', limit],
      ['Feature not available on your current plan', feature],
      ["Module 'email' is not enabled", feature],
      ["Channel 'whatsapp' is not available on your plan", feature],
    ];
    for (const [text, says] of answers) {
      expect(readableError(new Error(text), 'Upload failed')).toBe(says);
      toast.error('Not saved', { description: text });
      expect(shown()).toEqual({ title: 'Not saved', description: says });
      toast.error(text);
      expect(shown().title).toBe(says);
      // The menu's own name for the page the plan is upgraded on.
      expect(says).toContain(MESSAGES[locale].nav.billing);
    }
    // The settings pages say the same, never that the person has no permission.
    expect(settingsErrorMessage(new SettingsRequestError('Limit reached: storage_mb', 403), ((k: string) => k) as never)).toBe(limits.storage_mb);
  });

  it('leaves the sentences written for people as they are, and the known phrases translated', () => {
    speak('fa');
    toast.error('این شماره قبلاً ثبت شده است.', { description: 'فقط PNG یا JPG' });
    expect(shown()).toEqual({ title: 'این شماره قبلاً ثبت شده است.', description: 'فقط PNG یا JPG' });
    toast.error('Failed to delete');
    expect(shown().title).toBe('حذف ناموفق بود');
  });

  it('puts a machine\'s description into words too, and says the general sentence once', () => {
    speak('tr');
    toast.error('Kaydedilmedi', { description: 'update_failed' });
    expect(shown()).toEqual({ title: 'Kaydedilmedi', description: tr.settings.errors.generic });
    toast.error('update_failed', { description: 'Request failed: 500' });
    expect(shown()).toEqual({ title: tr.settings.errors.generic, description: undefined });
  });

  it('keeps the reason under the sentence on a Super Admin page', () => {
    speak('fa');
    window.history.replaceState(null, '', '/admin/plans');
    toast.error('relation "plans" does not exist');
    expect(shown()).toEqual({ title: fa.settings.errors.generic, description: 'relation "plans" does not exist' });
    toast.error('ذخیره نشد', { description: 'slug_taken' });
    expect(shown()).toEqual({ title: 'ذخیره نشد', description: 'slug_taken' });
    // A workspace whose name begins with "admin" is no Super Admin page.
    window.history.replaceState(null, '', '/administration/inbox');
    toast.error('slug_taken');
    expect(shown().description).toBeUndefined();
  });

  it('holds for the page toast of an error, and leaves the other toasts alone', () => {
    speak('en');
    const { result } = renderHook(() => useToast());
    act(() => { pageToast({ title: 'Not saved', description: 'internal_error', variant: 'destructive' }); });
    expect(result.current.toasts[0]).toMatchObject({ title: 'Not saved', description: en.settings.errors.generic });
    act(() => { pageToast({ title: 'Copied', description: 'webyar_token' }); });
    expect(result.current.toasts[0]).toMatchObject({ title: 'Copied', description: 'webyar_token' });
  });

  it('prints in a page the sentence, the page\'s own words for a code, or that the server was not reached', () => {
    speak('en');
    expect(readableError(new Error('This e-mail is already in use.'), 'Not saved')).toBe('This e-mail is already in use.');
    expect(readableError(new Error('update_failed'), 'Not saved')).toBe('Not saved');
    expect(readableError(new Error('update_failed'))).toBe(en.settings.errors.generic);
    expect(readableError(new TypeError('Failed to fetch'), 'Not saved')).toBe(en.settings.errors.network);
    expect(readableError(undefined, 'Not saved')).toBe('Not saved');
  });
});
