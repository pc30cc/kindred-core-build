/**
 * Switching the panel's language keeps the page: nothing unmounts (a call, a
 * half-written reply, an unsaved form), the words and the direction change
 * together once the new language is here, and dates and digits follow it.
 *
 * @vitest-environment jsdom
 */
import { useEffect } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { I18nProvider, useI18n } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { formatDate, setAppDateLocale } from '@/lib/date';

const life = { mounts: 0, unmounts: 0 };
let api: ReturnType<typeof useI18n>;
function Page() {
  api = useI18n();
  useEffect(() => {
    life.mounts += 1;
    return () => { life.unmounts += 1; };
  }, []);
  return (
    <div data-testid="page" data-locale={api.locale} data-dir={api.dir}>
      <input aria-label="reply" />
      <p data-testid="word">{api.t('common.save')}</p>
      <p data-testid="count">{12}</p>
      <p data-testid="date">{formatDate('2026-11-02T10:00:00Z')}</p>
    </div>
  );
}
const start = (initialLocale: 'fa' | 'en', initialTranslations: typeof en) => render(
  <I18nProvider initialLocale={initialLocale} initialTranslations={initialTranslations}><Page /></I18nProvider>,
);

afterEach(() => { cleanup(); localStorage.clear(); setAppDateLocale('en'); life.mounts = 0; life.unmounts = 0; vi.restoreAllMocks(); });

describe('a switch of the language', () => {
  it('keeps what is on the page, and changes words and direction together', async () => {
    start('fa', fa);
    fireEvent.change(screen.getByLabelText('reply'), { target: { value: 'half-written' } });
    act(() => api.setLocale('tr'));
    // Until the Turkish words are here the page stays as it was, whole.
    expect(screen.getByTestId('page').dataset).toMatchObject({ locale: 'fa', dir: 'rtl' });
    expect(screen.getByTestId('word').textContent).toBe(fa.common.save);
    await waitFor(() => expect(screen.getByTestId('page').dataset).toMatchObject({ locale: 'tr', dir: 'ltr' }));
    expect(screen.getByTestId('word').textContent).toBe(tr.common.save);
    expect(document.documentElement.dir).toBe('ltr');
    expect((screen.getByLabelText('reply') as HTMLInputElement).value).toBe('half-written');
    expect(life).toEqual({ mounts: 1, unmounts: 0 });
  });

  it('writes digits and dates in the language the page now has', async () => {
    start('fa', fa);
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('۱۲'));
    act(() => api.setLocale('en'));
    await waitFor(() => expect(screen.getByTestId('page').dataset.locale).toBe('en'));
    expect(screen.getByTestId('count').textContent).toBe('12');
    expect(screen.getByTestId('date').textContent).toContain('2026');
    act(() => api.setLocale('fa'));
    await waitFor(() => expect(screen.getByTestId('count').textContent).toBe('۱۲'));
    expect(screen.getByTestId('date').textContent).toMatch(/[۰-۹]/);
  });
});

describe('a page that starts without its words', () => {
  it('shows nothing until they are here', async () => {
    render(<I18nProvider initialLocale="tr"><Page /></I18nProvider>);
    expect(screen.queryByTestId('page')).toBeNull();
    expect((await screen.findByTestId('word')).textContent).toBe(tr.common.save);
  });
});
