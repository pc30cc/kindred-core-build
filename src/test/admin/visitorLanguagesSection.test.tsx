/**
 * Super Admin → Widget settings → Visitor languages, on the page: the list in
 * the order a widget shows it, one save for all of it, a language without
 * files that cannot be turned on, the fallback, what a refused save says in
 * the dashboard's language, and the page before migration 449.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import { VISITOR_LANGUAGES, isPackLanguage } from '../../../shared/visitorLanguages';

const toast = vi.hoisted(() => vi.fn());
vi.mock('@/hooks/use-toast', () => ({ toast }));
const { VisitorLanguagesSection } = await import('@/components/admin/widget/VisitorLanguagesSection');

type Row = Record<string, unknown>;
const state = { stored: {} as Row, puts: [] as Row[], answer: null as { status: number; body: Row } | null };
const W = en.visitorLanguages.admin;

beforeAll(() => {
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});
beforeEach(() => {
  toast.mockClear();
  state.puts = [];
  state.answer = null;
  state.stored = {
    edition: 'international', ready: true, enabled: ['en', 'de'], fallback: 'de', regionLanguages: ['en', 'tr'], updatedAt: null,
    languages: VISITOR_LANGUAGES.map(({ id, name, english, dir }) => ({
      id, name, english, dir, builtIn: !isPackLanguage(id), shipped: id !== 'fr', review: isPackLanguage(id) && id !== 'fr' ? 'machine' : null,
    })),
  };
  vi.stubGlobal('fetch', vi.fn(async (_url: string, init?: RequestInit) => {
    if (init?.method === 'PUT') {
      const body = JSON.parse(String(init.body)) as Row;
      state.puts.push(body);
      if (state.answer) return new Response(JSON.stringify(state.answer.body), { status: state.answer.status });
      state.stored = { ...state.stored, ...body };
    }
    return new Response(JSON.stringify(state.stored), { status: 200 });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

async function mount(locale: 'en' | 'fa' = 'en') {
  const words = locale === 'en' ? en : fa;
  render(
    <QueryClientProvider client={new QueryClient({ defaultOptions: { queries: { retry: false } } })}>
      <I18nProvider initialLocale={locale} initialTranslations={words}><VisitorLanguagesSection /></I18nProvider>
    </QueryClientProvider>,
  );
  await screen.findByText(words.visitorLanguages.admin.title);
}
const row = (id: string) => document.querySelector<HTMLElement>(`[data-visitor-language="${id}"]`)!;
const chosen = () => Array.from(document.querySelectorAll('ol [data-visitor-language]')).map((el) => el.getAttribute('data-visitor-language'));
const toggle = (id: string) => within(row(id)).getByRole('switch') as HTMLButtonElement;
const save = () => screen.getByRole('button', { name: W.save }) as HTMLButtonElement;

describe('the list', () => {
  it('turned on, moved and saved whole; nothing to save before', async () => {
    await mount();
    expect(chosen()).toEqual(['en', 'de']);
    expect(document.querySelectorAll('[data-visitor-language]')).toHaveLength(20);
    expect(save().disabled).toBe(true);
    fireEvent.click(toggle('ar'));
    fireEvent.click(within(row('ar')).getByRole('button', { name: 'Move العربية up' }));
    expect(chosen()).toEqual(['en', 'ar', 'de']);
    expect((within(row('en')).getByRole('button', { name: 'Move English up' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(save());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: W.saved })));
    expect(state.puts).toEqual([{ enabled: ['en', 'ar', 'de'], fallback: 'de' }]);
    expect(save().disabled).toBe(true);
  });

  it('turning the fallback off leaves none; a machine translation says so; one without files cannot be turned on', async () => {
    await mount();
    expect(row('de').textContent).toContain(W.machine);
    expect(row('fr').textContent).toContain(W.notShipped);
    expect(toggle('fr').disabled).toBe(true);
    fireEvent.click(toggle('de'));
    fireEvent.click(save());
    await waitFor(() => expect(state.puts).toEqual([{ enabled: ['en'], fallback: null }]));
  });

  it('says which of the platform\'s own languages it takes away, and that an empty list changes nothing', async () => {
    await mount();
    expect(screen.getByRole('status').textContent).toContain('Türkçe');
    fireEvent.click(toggle('en'));
    fireEvent.click(toggle('de'));
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.body.textContent).toContain('English · Türkçe');
    expect(document.querySelector('#visitor-language-fallback')).toBeNull();
  });
});

describe('what cannot be saved', () => {
  it('a refusal in the dashboard\'s language, naming the language; the edit stays', async () => {
    state.answer = { status: 409, body: { error: 'visitor_language_not_shipped', id: 'ar' } };
    await mount('fa');
    fireEvent.click(toggle('ar'));
    fireEvent.click(screen.getByRole('button', { name: fa.visitorLanguages.admin.save }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0][0]).toMatchObject({
      variant: 'destructive', description: fa.visitorLanguages.errors.visitor_language_not_shipped.replace('{{language}}', 'العربية'),
    });
    expect(chosen()).toEqual(['en', 'de', 'ar']);
  });

  it('before migration 449 the page is read only and says why', async () => {
    Object.assign(state.stored, { ready: false, enabled: [], fallback: null });
    await mount();
    expect(screen.getByText(W.migrationNote)).toBeTruthy();
    for (const control of screen.getAllByRole('switch') as HTMLButtonElement[]) expect(control.disabled).toBe(true);
    expect(save().disabled).toBe(true);
  });
});
