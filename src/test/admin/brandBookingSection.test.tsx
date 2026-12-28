/**
 * Super Admin → Widget settings: the brand's booking link
 * (docs/visitor-widget/P2C.md §3). Only a full https address is sent, an
 * emptied field as none; what is stored is shown; a refusal is said in the
 * dashboard's language and the edit stays; before migration 461c it is read
 * only; a failed read has its own state.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));
const { BrandBookingSection } = await import('@/components/admin/widget/BrandBookingSection');

const B = en.widgetCatalog.booking;
const srv = {
  stored: {} as Record<string, unknown>,
  puts: [] as unknown[],
  read: 200,
  answer: null as { status: number; error: string } | null,
};

beforeEach(() => {
  toast.mockClear();
  Object.assign(srv, { stored: { edition: 'international', ready: true, bookingUrl: null, updatedAt: null }, puts: [], read: 200, answer: null });
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as { bookingUrl: string | null };
      srv.puts.push(body);
      if (srv.answer) return new Response(JSON.stringify({ error: srv.answer.error }), { status: srv.answer.status });
      srv.stored = { ...srv.stored, ...body };
    } else if (srv.read !== 200) return new Response('{}', { status: srv.read });
    return new Response(JSON.stringify(srv.stored), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

function mount(locale: 'en' | 'fa' = 'en') {
  const words = locale === 'en' ? en : fa;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={words}><BrandBookingSection /></I18nProvider>
    </QueryClientProvider>,
  );
}
const field = (words = B) => screen.findByLabelText(words.label) as Promise<HTMLInputElement>;
const save = () => screen.getByRole('button', { name: B.admin.save }) as HTMLButtonElement;

describe('the brand\'s booking link', () => {
  it('only a full https address is saved; then it is what the field shows', async () => {
    mount();
    const input = await field();
    expect(document.body.textContent).toContain(B.admin.ownOnly);
    expect(document.body.textContent).toContain(B.admin.empty);
    expect(save().disabled).toBe(true);
    for (const wrong of ['http://example.com', 'example.com/demo', 'https://user:pw@example.com/']) {
      fireEvent.change(input, { target: { value: wrong } });
      expect(input.getAttribute('aria-invalid'), wrong).toBe('true');
      expect(document.getElementById(input.getAttribute('aria-describedby')!)!.textContent).toBe(B.errors.invalid_booking_url);
      expect(save().disabled).toBe(true);
    }
    fireEvent.change(input, { target: { value: ' https://example.com/demo ' } });
    fireEvent.click(save());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: B.admin.saved })));
    expect(srv.puts).toEqual([{ bookingUrl: 'https://example.com/demo' }]);
    expect(input.value).toBe('https://example.com/demo');
    expect(save().disabled).toBe(true);
  });

  it('a longer address is kept whole and refused, never cut into another one', async () => {
    mount();
    const input = await field();
    const long = `https://example.com/book?token=${'a'.repeat(310)}`;
    // What a paste does in a browser: the field's own maxLength cuts it (jsdom does not).
    fireEvent.change(input, { target: { value: input.maxLength >= 0 ? long.slice(0, input.maxLength) : long } });
    expect(input.value).toBe(long);
    expect(document.getElementById(input.getAttribute('aria-describedby')!)!.textContent).toContain('300');
    expect(save().disabled).toBe(true);
  });

  it('emptied, it is saved as none', async () => {
    srv.stored.bookingUrl = 'https://example.com/demo';
    mount();
    const input = await field();
    expect(input.value).toBe('https://example.com/demo');
    fireEvent.change(input, { target: { value: '' } });
    fireEvent.click(save());
    await waitFor(() => expect(srv.puts).toEqual([{ bookingUrl: null }]));
  });

  it.each([['booking_migration_required', 409, 'booking_migration_required'], ['internal', 500, 'generic']] as const)('%s: said in the dashboard\'s language; the edit stays', async (error, status, text) => {
    srv.answer = { status, error };
    mount('fa');
    const words = fa.widgetCatalog.booking;
    const input = await field(words);
    fireEvent.change(input, { target: { value: 'https://example.com/demo' } });
    fireEvent.click(screen.getByRole('button', { name: words.admin.save }));
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: words.admin.saveFailed, description: words.errors[text], variant: 'destructive' })));
    expect(input.value).toBe('https://example.com/demo');
  });

  it('before migration 461c it is read only and says why', async () => {
    srv.stored.ready = false;
    mount();
    expect((await field()).disabled).toBe(true);
    expect(save().disabled).toBe(true);
    expect(screen.getByText(B.admin.migrationNote)).toBeTruthy();
  });

  it('a failed read says so and can be tried again', async () => {
    srv.read = 503;
    mount();
    expect(await screen.findByText(B.admin.loadFailed)).toBeTruthy();
    srv.read = 200;
    fireEvent.click(screen.getByRole('button', { name: B.admin.retry }));
    await field();
  });
});
