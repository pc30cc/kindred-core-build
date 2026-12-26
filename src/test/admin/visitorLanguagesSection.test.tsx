/**
 * Super Admin → Widget settings → Visitor languages, on the page
 * (docs/visitor-widget/P2C.md §6): each language off, in preview or
 * published; the published ones in the order a widget shows them; one save
 * for all of it; what the automatic checks say, and a language that did not
 * pass or has no files that cannot be published; a machine translation that
 * asks first; the fallback; the preview, which asks no route and saves
 * nothing; what a refused save says; an older backend; and the page before
 * migration 449.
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
// The layout this build has: the fit measured with it stands.
vi.mock('@/lib/widgetLayoutPrint', () => ({ WIDGET_LAYOUT_PRINT: 'layout-now' }));
vi.mock('@/features/branding/BrandingContext', () => ({ useBrandingContext: () => ({ branding: null, platformName: 'Acme' }) }));
const { VisitorLanguagesSection } = await import('@/components/admin/widget/VisitorLanguagesSection');

type Row = Record<string, unknown>;
const state = { stored: {} as Row, puts: [] as Row[], asked: [] as string[], answer: null as { status: number; body: Row } | null };
const W = en.visitorLanguages.admin;
const PASSED = {
  print: 'w', words: { total: 400, sameAsEnglish: 7, problems: [] },
  fit: { at: '2026-12-25', print: 'layout-now', words: 'w', chat: [320, 390, 768, 1440], call: [390, 1440], cut: [] },
};
const language = (id: string) => (state.stored.languages as Row[]).find((l) => l.id === id)!;

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
});
beforeEach(() => {
  toast.mockClear();
  state.puts = [];
  state.asked = [];
  state.answer = null;
  state.stored = {
    edition: 'international', ready: true, enabled: ['en', 'de'], preview: ['he'], fallback: 'de', regionLanguages: ['en', 'tr'], updatedAt: null,
    languages: VISITOR_LANGUAGES.map(({ id, name, english, dir }) => ({
      id, name, english, dir, builtIn: !isPackLanguage(id), shipped: id !== 'fr',
      review: !isPackLanguage(id) || id === 'fr' ? null : id === 'es' ? 'native' : 'machine',
      checks: id === 'fr' ? null : PASSED,
    })),
  };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => {
    state.asked.push(String(url));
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
const ids = (within_: string) => Array.from(document.querySelectorAll(`${within_} [data-visitor-language]`)).map((el) => el.getAttribute('data-visitor-language'));
const published = () => ids('ol');
const previewed = () => ids('[data-visitor-languages-preview]');
const option = (id: string, to: 'disabled' | 'preview' | 'published') => row(id).querySelector<HTMLButtonElement>(`[data-state-option="${to}"]`)!;
const set = (id: string, to: 'disabled' | 'preview' | 'published') => fireEvent.click(option(id, to));
const save = () => screen.getByRole('button', { name: W.save }) as HTMLButtonElement;
const saved = () => waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: W.saved })));

describe('the states', () => {
  it('each language is off, in preview or published; nothing to save before a change', async () => {
    await mount();
    expect(published()).toEqual(['en', 'de']);
    expect(previewed()).toEqual(['he']);
    expect(document.querySelectorAll('[data-visitor-language]')).toHaveLength(20);
    expect(option('he', 'preview').getAttribute('aria-checked')).toBe('true');
    expect(option('ar', 'disabled').getAttribute('aria-checked')).toBe('true');
    expect(save().disabled).toBe(true);
  });

  it('published, moved and saved whole, with what is in preview; the focus stays on the language', async () => {
    await mount();
    set('es', 'published');
    expect(document.activeElement).toBe(option('es', 'published'));
    fireEvent.click(within(row('es')).getByRole('button', { name: 'Move Español up' }));
    expect(published()).toEqual(['en', 'es', 'de']);
    expect((within(row('en')).getByRole('button', { name: 'Move English up' }) as HTMLButtonElement).disabled).toBe(true);
    set('ar', 'preview');
    expect(document.activeElement).toBe(option('ar', 'preview'));
    expect(within(row('ar')).queryByRole('button', { name: 'Move العربية up' })).toBeNull();
    fireEvent.click(save());
    await saved();
    expect(state.puts).toHaveLength(1);
    expect(state.puts[0]).toEqual({ enabled: ['en', 'es', 'de'], preview: expect.any(Array), fallback: 'de' });
    expect([...(state.puts[0].preview as string[])].sort()).toEqual(['ar', 'he']);
    expect(save().disabled).toBe(true);
  });

  it('the last one leaving preview is sent as an empty list, not left out', async () => {
    await mount();
    set('he', 'disabled');
    fireEvent.click(save());
    await saved();
    expect(state.puts).toEqual([{ enabled: ['en', 'de'], preview: [], fallback: 'de' }]);
  });

  it('back to preview takes the fallback with it', async () => {
    await mount();
    set('de', 'preview');
    expect(published()).toEqual(['en']);
    fireEvent.click(save());
    await saved();
    expect(state.puts[0]).toMatchObject({ enabled: ['en'], fallback: null });
  });

  it('a machine translation asks before it is published; one a person read, or published already, does not', async () => {
    await mount();
    expect(row('de').textContent).toContain(W.machine);
    set('ar', 'published');
    expect(screen.getByRole('alertdialog').textContent).toContain(W.confirmMachine);
    fireEvent.click(screen.getByRole('button', { name: W.confirmCancel }));
    expect(published()).toEqual(['en', 'de']);
    set('ar', 'published');
    fireEvent.click(screen.getByRole('button', { name: W.confirmPublish }));
    expect(published()).toEqual(['en', 'de', 'ar']);
    set('es', 'published');
    set('de', 'disabled');
    set('de', 'published');
    expect(screen.queryByRole('alertdialog')).toBeNull();
    expect(published()).toEqual(['en', 'ar', 'es', 'de']);
  });

  it('says which of the platform\'s own languages it takes away, and that an empty list changes nothing', async () => {
    await mount();
    expect(screen.getByRole('status').textContent).toContain('Türkçe');
    set('en', 'disabled');
    set('de', 'disabled');
    expect(screen.queryByRole('status')).toBeNull();
    expect(document.body.textContent).toContain('\u2068English\u2069 · \u2068Türkçe\u2069');
    expect(document.querySelector('#visitor-language-fallback')).toBeNull();
  });

  it('names each language in the dashboard\'s language', async () => {
    await mount('fa');
    expect(row('de').textContent).toContain('Deutsch');
    expect(row('de').textContent).toContain(new Intl.DisplayNames(['fa'], { type: 'language' }).of('de'));
  });
});

describe('the checks', () => {
  it('what passed: the words and the measured widths', async () => {
    await mount();
    expect(row('ar').querySelector('[data-language-check="ok"]')!.textContent).toContain(W.checks.ok);
    expect(row('ar').querySelector('[data-language-fit="fits"]')!.textContent).toContain('320 · 390 · 768 · 1440 px');
  });

  it('a fault names its word and holds back publishing, not preview; one published already is not taken away', async () => {
    const broken = { ...PASSED, words: { ...PASSED.words, problems: [{ at: 'chat.intro', check: 'placeholders', problem: '{name} is missing' }] } };
    language('es').checks = broken;
    language('de').checks = broken;
    await mount();
    const told = row('es').querySelector('[data-language-check="failed"]')!.textContent!;
    expect(told).toContain('chat.intro');
    expect(told).toContain(W.checks.problems.placeholders);
    expect(told).toContain(W.checks.failed);
    expect(option('es', 'published').disabled).toBe(true);
    expect(option('es', 'preview').disabled).toBe(false);
    expect(row('de').textContent).toContain(W.checks.failedLive);
    set('de', 'disabled');
    expect(option('de', 'published').disabled).toBe(false);
  });

  it('a language nobody checked cannot be published; one without files can be neither seen nor published', async () => {
    language('ar').checks = null;
    await mount();
    expect(row('ar').textContent).toContain(W.checks.none);
    expect(option('ar', 'published').disabled).toBe(true);
    expect(row('fr').textContent).toContain(W.notShipped);
    expect(option('fr', 'preview').disabled).toBe(true);
    expect(option('fr', 'published').disabled).toBe(true);
    expect(within(row('fr')).queryByRole('button', { name: /See the widget/ })).toBeNull();
  });

  it('a layout cut off, never measured or measured with another version is said as such and holds nothing back', async () => {
    language('ar').checks = { ...PASSED, fit: { ...PASSED.fit, cut: ['t1 · chat · 320 · send'] } };
    language('es').checks = { ...PASSED, fit: { ...PASSED.fit, print: 'layout-before' } };
    language('it').checks = { ...PASSED, fit: null };
    await mount();
    expect(row('ar').querySelector('[data-language-fit="cut"]')!.textContent).toContain('t1 · chat · 320 · send');
    expect(row('es').querySelector('[data-language-fit="stale"]')!.textContent).toContain(W.checks.stale);
    expect(row('it').querySelector('[data-language-fit="unmeasured"]')!.textContent).toContain(W.checks.unmeasured);
    for (const id of ['ar', 'es', 'it']) expect(option(id, 'published').disabled, id).toBe(false);
  });
});

describe('seeing a language', () => {
  it('shows the widget in it, in every template, screen and size of the edition; asks no widget route and saves nothing', async () => {
    await mount();
    const asked = state.asked.length;
    fireEvent.click(within(row('ar')).getByRole('button', { name: W.checkOf.replace('{{language}}', 'العربية') }));
    const dialog = await screen.findByRole('dialog');
    const frame = await waitFor(() => {
      const found = dialog.querySelector('iframe');
      expect(found).not.toBeNull();
      return found!;
    });
    // The pack's own words are in the frame.
    const { default: pack } = await import('../../../shared/visitorPacks/ar.json');
    const word = (pack as unknown as { core: Record<string, string> }).core.homeStartChat;
    expect(word).toBeTruthy();
    expect(frame.getAttribute('srcdoc')).toContain(word);
    expect(frame.getAttribute('srcdoc')).toContain('"templateId":"intl"');
    const size = () => dialog.querySelector('[data-preview-device]')!.getAttribute('data-preview-device');
    expect(size()).toBe('phone');
    fireEvent.click(within(dialog).getByRole('button', { name: W.look.desktop }));
    expect(size()).toBe('desktop');
    const views = within(dialog).getByRole('group', { name: W.look.view });
    expect(within(views).getAllByRole('button')).toHaveLength(6);
    fireEvent.click(within(views).getByRole('button', { name: en.widgetPage.preview.view.prechat }));
    expect(within(views).getByRole('button', { name: en.widgetPage.preview.view.prechat }).getAttribute('aria-pressed')).toBe('true');
    fireEvent.keyDown(within(dialog).getByRole('combobox', { name: W.look.template }), { key: 'Enter' });
    const templates = await screen.findAllByRole('option');
    expect(templates.map((el) => el.textContent)).toEqual([en.widgetCatalog.names.intl, en.widgetCatalog.names['t1-intl'], en.widgetCatalog.names['t2-intl']]);
    fireEvent.click(templates[1]);
    await waitFor(() => expect(dialog.querySelector('iframe')!.getAttribute('srcdoc')).toContain('"templateId":"t1-intl"'));
    // The dashboard's own platform settings (its edition), which every page has read; nothing of a widget.
    expect(state.asked.slice(asked).filter((url) => !url.endsWith('/api/platform/public/config'))).toEqual([]);
    expect(state.puts).toEqual([]);
    expect(option('ar', 'disabled').getAttribute('aria-checked')).toBe('true');
  });
});

describe('what cannot be saved', () => {
  it.each(['visitor_language_not_shipped', 'visitor_language_check_failed'] as const)('%s: in the dashboard\'s language, naming the language; the edit stays', async (code) => {
    state.answer = { status: 409, body: { error: code, id: 'es' } };
    await mount('fa');
    set('es', 'published');
    fireEvent.click(screen.getByRole('button', { name: fa.visitorLanguages.admin.save }));
    await waitFor(() => expect(toast).toHaveBeenCalled());
    expect(toast.mock.calls[0][0]).toMatchObject({
      variant: 'destructive', description: fa.visitorLanguages.errors[code].replace('{{language}}', 'Español'),
    });
    expect(published()).toEqual(['en', 'de', 'es']);
  });

  it('a backend from before the states: publishing works, preview waits, and nothing it does not know is sent', async () => {
    delete state.stored.preview;
    for (const l of state.stored.languages as Row[]) delete l.checks;
    await mount();
    expect(document.querySelector('[data-language-check], [data-language-fit]')).toBeNull();
    expect(option('es', 'preview').disabled).toBe(true);
    set('es', 'published');
    fireEvent.click(save());
    await saved();
    expect(state.puts).toEqual([{ enabled: ['en', 'de', 'es'], fallback: 'de' }]);
  });

  it('before migration 449 the page is read only and says why', async () => {
    Object.assign(state.stored, { ready: false, enabled: [], preview: [], fallback: null });
    await mount();
    expect(screen.getByText(W.migrationNote)).toBeTruthy();
    const controls = [...document.querySelectorAll<HTMLButtonElement>('[role="radio"]')];
    expect(controls).toHaveLength(60);
    for (const control of controls) expect(control.disabled).toBe(true);
    expect(save().disabled).toBe(true);
  });
});

describe('the reply e-mail in the visitor\'s language', () => {
  const mailSwitch = () => screen.getByRole('switch', { name: W.mail.label }) as HTMLButtonElement;

  it('is saved at once, by itself, and keeps what was changed in the list', async () => {
    state.stored.mail = { ready: true, enabled: false };
    await mount();
    expect(mailSwitch().getAttribute('aria-checked')).toBe('false');
    expect(screen.getByText(/gets the email in it: \u2068Deutsch\u2069\./)).toBeTruthy();
    set('es', 'published');
    state.answer = { status: 200, body: { mail: { ready: true, enabled: true } } };
    fireEvent.click(mailSwitch());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({ title: W.mail.turnedOn })));
    expect(state.puts).toEqual([{ enabled: true }]);
    expect(state.asked.at(-1)).toMatch(/\/api\/admin\/visitor-languages\/mail$/);
    await waitFor(() => expect(mailSwitch().getAttribute('aria-checked')).toBe('true'));
    expect(published()).toEqual(['en', 'de', 'es']);
    expect(save().disabled).toBe(false);
  });

  it('a refused save leaves it as it was and says why', async () => {
    state.stored.mail = { ready: true, enabled: false };
    await mount();
    state.answer = { status: 409, body: { error: 'ai_languages_migration_required' } };
    fireEvent.click(mailSwitch());
    await waitFor(() => expect(toast).toHaveBeenCalledWith(expect.objectContaining({
      title: W.mail.failed, description: en.visitorLanguages.errors.ai_languages_migration_required,
    })));
    expect(mailSwitch().getAttribute('aria-checked')).toBe('false');
  });

  it('cannot be turned on before its database update, says when it would change nothing, and is not shown by an older backend', async () => {
    state.stored = { ...state.stored, enabled: ['en'], fallback: null, mail: { ready: false, enabled: false } };
    await mount('fa');
    const F = fa.visitorLanguages.admin.mail;
    expect((screen.getByRole('switch', { name: F.label }) as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(F.migrationNote)).toBeTruthy();
    expect(screen.getByText(F.nothingYet)).toBeTruthy();
    cleanup();
    delete state.stored.mail;
    await mount();
    expect(document.querySelector('[data-visitor-mail]')).toBeNull();
  });
});
