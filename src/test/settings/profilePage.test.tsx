/**
 * Settings → Profile saves each field as it is left, so an answer often
 * arrives while the next field is being typed: it never replaces what the
 * person typed, and the first/last split they chose stays. The password
 * dialog opens empty however it was closed. A photo that could not be removed
 * is said so.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));
const languages = vi.hoisted(() => ({ switcher: false }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePanelLanguages: () => ({ locales: ['en', 'fa', 'tr'], switcher: languages.switcher }) }));
const edition = vi.hoisted(() => ({ value: 'international' as 'international' | 'iran' }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ edition: edition.value }) }));
vi.mock('@/features/phone-verification/AccountPhoneField', () => ({
  AccountPhoneField: ({ fallback }: { fallback: React.ReactNode }) => <>{fallback}</>,
}));

const { normalizeOwnPhone } = await import('../../../server/services/phoneVerification/phone.js');
const { default: ProfilePage } = await import('@/pages/app/settings/ProfilePage');

let stored: { full_name: string; phone: string; avatar_url?: string };
let saves: Array<Record<string, string>>;

beforeEach(() => {
  stored = { full_name: 'Mohammad Karimi', phone: '' };
  saves = [];
  toast.mockReset();
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'DELETE') return new Response(JSON.stringify({ error: 'x' }), { status: 500 });
    if (init?.method === 'PATCH') {
      const body = JSON.parse(String(init.body)) as Record<string, string>;
      saves.push(body);
      if (body.first_name !== undefined) stored.full_name = [body.first_name.trim(), body.last_name.trim()].filter(Boolean).join(' ');
      if (body.phone !== undefined) {
        // The server's own check, and the stored form.
        const number = normalizeOwnPhone(body.phone, edition.value);
        if (body.phone && number.ok !== true) return new Response(JSON.stringify({ error: 'phone_invalid', code: 'phone_invalid' }), { status: 400 });
        stored.phone = number.ok === true ? number.e164 : '';
      }
      return new Response(JSON.stringify({ success: true, profile: { phone: stored.phone || null } }));
    }
    return new Response(JSON.stringify({
      id: 'u1', email: 'a@example.com', email_confirmed_at: 'x', phone: stored.phone || null, created_at: 'x',
      profile: { id: 'u1', email: 'a@example.com', full_name: stored.full_name, avatar_url: stored.avatar_url ?? null, preferred_locale: 'en' },
    }));
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const A = en.account;
const field = (id: string) => document.getElementById(id) as HTMLInputElement;
const type = (id: string, value: string) => fireEvent.change(field(id), { target: { value } });
const settle = () => act(async () => { await new Promise((r) => setTimeout(r, 30)); });

async function mount(locale: 'en' | 'fa' = 'en') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  render(
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={locale === 'fa' ? (fa as unknown as typeof en) : en}><ProfilePage /></I18nProvider>
    </QueryClientProvider>,
  );
  await waitFor(() => expect(field('firstName')?.value).toBe('Mohammad'));
  return client;
}

describe('name', () => {
  it('a last name being typed stays when the first name has been saved', async () => {
    await mount();
    type('firstName', 'Mohammad Reza');
    fireEvent.blur(field('firstName'));
    type('lastName', 'Ahmadi');
    await settle();
    expect(stored.full_name).toBe('Mohammad Reza Karimi');
    expect([field('firstName').value, field('lastName').value]).toEqual(['Mohammad Reza', 'Ahmadi']);

    fireEvent.blur(field('lastName'));
    await settle();
    expect(stored.full_name).toBe('Mohammad Reza Ahmadi');
    expect([field('firstName').value, field('lastName').value]).toEqual(['Mohammad Reza', 'Ahmadi']);

    // The name is the stored one: leaving a field again saves nothing.
    fireEvent.blur(field('firstName'));
    await settle();
    expect(saves).toHaveLength(2);
  });

  it('a name changed elsewhere shows in the fields nobody edited', async () => {
    const client = await mount();
    stored.full_name = 'Sara Karimi';
    await act(async () => { await client.invalidateQueries({ queryKey: ['account', 'me'] }); });
    await waitFor(() => expect([field('firstName').value, field('lastName').value]).toEqual(['Sara', 'Karimi']));
  });

  it('a phone number being typed stays when a name save answers', async () => {
    await mount();
    type('firstName', 'Ali');
    fireEvent.blur(field('firstName'));
    type('phone', '+90 530');
    await settle();
    expect(field('firstName').value).toBe('Ali');
    expect(field('phone').value).toBe('+90 530');
    type('phone', '+90 530 123 45 67');
    fireEvent.blur(field('phone'));
    await settle();
    expect(stored.phone).toBe('+905301234567');
  });

  it('a phone number is shown as it was stored; one that is refused stays, said under the field', async () => {
    edition.value = 'international';
    await mount();
    type('phone', '0049 170 1234567');
    fireEvent.blur(field('phone'));
    await waitFor(() => expect(field('phone').value).toBe('+491701234567'));

    type('phone', '0170 1234567');
    fireEvent.blur(field('phone'));
    expect(await screen.findByRole('alert')).toHaveTextContent(en.workspaceInfo.phoneInvalidIntl);
    expect(field('phone').value).toBe('0170 1234567');
    expect(stored.phone).toBe('+491701234567');
    expect(toast).not.toHaveBeenCalled();

    type('phone', '');
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.blur(field('phone'));
    await settle();
    expect([stored.phone, field('phone').value]).toEqual(['', '']);
  });
});

describe('language', () => {
  afterEach(() => { languages.switcher = false; localStorage.clear(); });

  it('shows the language in use, and another choice changes the page and is saved', async () => {
    languages.switcher = true;
    // The account still says English; the panel is in Persian.
    await mount('fa');
    const picker = () => screen.getByRole('combobox');
    expect(picker()).toHaveTextContent('فارسی');
    HTMLElement.prototype.scrollIntoView ??= () => undefined;
    fireEvent.keyDown(picker(), { key: 'Enter' });
    fireEvent.click(await screen.findByRole('option', { name: 'Türkçe' }));
    await waitFor(() => expect(screen.getByRole('heading', { level: 1 })).toHaveTextContent(tr.account.title));
    expect(saves).toEqual([{ preferred_locale: 'tr' }]);
    expect(picker()).toHaveTextContent('Türkçe');
  });
});

describe('an emptied name', () => {
  it('is not saved, and the page does not say it was', async () => {
    await mount();
    // Nothing is saved yet: the page says how it saves, not that it did.
    expect(screen.queryByText(A.autoSaved)).toBeNull();
    expect(screen.getByText(A.savesItself)).toBeTruthy();
    type('firstName', ' ');
    fireEvent.blur(field('firstName'));
    await settle();
    expect(saves).toEqual([]);
    expect(screen.getByRole('alert').textContent).toBe(A.nameRequired);
    expect(screen.queryByText(A.autoSaved)).toBeNull();
    expect(screen.getByText(A.saveError)).toBeTruthy();
    type('firstName', 'Reza');
    fireEvent.blur(field('firstName'));
    await waitFor(() => expect(stored.full_name).toBe('Reza Karimi'));
    await screen.findByText(A.autoSaved);
    expect(screen.queryByRole('alert')).toBeNull();
  });

  it('takes no more than the server does', async () => {
    await mount();
    expect([field('firstName').maxLength, field('lastName').maxLength]).toEqual([60, 60]);
  });
});

describe('photo', () => {
  it('one that could not be removed is still there, and it is said', async () => {
    stored.avatar_url = 'https://files.example/a.png';
    await mount();
    fireEvent.click(screen.getByRole('button', { name: A.removeImage }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: A.avatarRemoveFailed, variant: 'destructive',
    })));
    expect(screen.getByRole('button', { name: A.removeImage })).toBeTruthy();
  });
});

describe('change password', () => {
  it('Cancel keeps nothing that was typed', async () => {
    await mount();
    const open = () => fireEvent.click(screen.getByRole('button', { name: A.changePassword }));
    const inputs = () => [...document.querySelectorAll<HTMLInputElement>('input[type="password"]')];
    open();
    inputs().forEach((input) => fireEvent.change(input, { target: { value: 'secret-1' } }));
    fireEvent.click(screen.getByRole('button', { name: A.cancel }));
    await waitFor(() => expect(inputs()).toHaveLength(0));
    open();
    expect(inputs().map((input) => input.value)).toEqual(['', '', '']);
  });
});
