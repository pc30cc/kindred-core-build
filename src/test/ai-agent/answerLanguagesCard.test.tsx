/**
 * AI section → Behavior page: the card of the languages the assistant answers
 * in (src/pages/app/ai-agent/persona/AnswerLanguagesSection.tsx; plan key
 * ai_multilingual_answers). The shipped card, its API client and the real
 * catalogues over a server in memory that keeps the shared rule; the routes
 * themselves: answerLanguageRoutes.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter } from 'react-router-dom';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { hasUnsavedChanges, leaveFreely } from '@/features/unsaved/unsavedChanges';
import { aiAnswerLanguages, type AnswerLanguagesView } from '../../../shared/aiAnswerLanguages';
import { visitorLanguage } from '../../../shared/visitorLanguages';

const role = vi.hoisted(() => ({ now: 'owner' as string | null, loading: false }));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }), useWorkspacePath: () => (path: string) => `/acme${path}` }));
vi.mock('@/hooks/useWorkspaceRole', () => ({ useWorkspaceRole: () => ({ data: role.now, isLoading: role.loading }) }));
vi.mock('@/lib/toast', () => ({ toast }));
const { AnswerLanguagesSection } = await import('@/pages/app/ai-agent/persona/AnswerLanguagesSection');

const row = (id: string) => { const l = visitorLanguage(id)!; return { id: l.id, name: l.name, english: l.english, dir: l.dir }; };
const server = {
  view: {} as AnswerLanguagesView,
  contents: { allowed: true, languages: ['en', 'de'], kinds: [{ id: 'ai_text', group: 'ai', can_publish: true, total: 2, counts: {} }] } as Record<string, unknown>,
  saves: [] as Record<string, unknown>[],
  answer: null as { status: number; body: unknown } | null,
  reads: 0,
  /** Some plan that can be bought has them. */
  onSale: true,
  fetch: vi.fn(async (input: string, init?: RequestInit) => {
    const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
    if (String(input).includes('/api/content-translations/')) return reply(200, { ready: true, ai: true, source_language: 'en', ...server.contents });
    if (String(input).endsWith('/api/plans')) return reply(200, { plans: [{ entitlements: { ai_multilingual_answers: server.onSale } }] });
    if (!String(input).includes('/api/ai-agent/answer-languages')) return reply(404, {});
    if (init?.method !== 'PUT') { server.reads += 1; return reply(200, server.view); }
    const body = JSON.parse(String(init.body)) as { enabled: boolean; languages?: string[] | null };
    server.saves.push(body);
    if (server.answer) { const { status, body: said } = server.answer; server.answer = null; return reply(status, said); }
    const chosen = body.languages === undefined ? server.view.chosen : body.languages;
    const { published, always: today } = server.view;
    server.view = {
      ...server.view, enabled: body.enabled, chosen,
      effective: [...aiAnswerLanguages({ planValue: true, switchOn: body.enabled, chosen, published: published.map((l) => l.id), today })],
    };
    return reply(200, server.view);
  }),
};
const DICT = { en, fa, tr };

function show(locale: keyof typeof DICT = 'en', settingsVersion = 'v1') {
  const client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  const tree = (version: string) => (
    <QueryClientProvider client={client}>
      <I18nProvider initialLocale={locale} initialTranslations={DICT[locale]}>
        <MemoryRouter future={{ v7_startTransition: true, v7_relativeSplatPath: true }}><AnswerLanguagesSection workspaceId="ws-1" settingsVersion={version} /></MemoryRouter>
      </I18nProvider>
    </QueryClientProvider>
  );
  const page = render(tree(settingsVersion));
  return { again: (version: string) => page.rerender(tree(version)) };
}
const words = en.aiAgent.answerLanguages;
const card = () => screen.findByRole('region', { name: words.title });
const box = (name: RegExp) => screen.getByRole('checkbox', { name });
const saveButton = () => screen.getByRole('button', { name: words.save });

beforeEach(() => {
  Object.assign(role, { now: 'owner', loading: false });
  Object.assign(server, { saves: [], answer: null, reads: 0, onSale: true });
  Object.assign(server.contents, { allowed: true, languages: ['en', 'de'] });
  server.view = {
    ready: true, available: true, offered: true, enabled: false, chosen: null, published: ['en', 'tr', 'de', 'ar', 'ja'].map(row), always: ['en', 'tr'], effective: ['en', 'tr'], pinned: null,
  };
  vi.stubGlobal('fetch', server.fetch);
});
afterEach(() => { cleanup(); leaveFreely(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('who sees what', () => {
  it('is not there when the platform publishes no other language, with the key or without it', async () => {
    for (const view of [{ published: ['en', 'tr'].map(row) }, { available: false, offered: false, published: [] }]) {
      Object.assign(server.view, { available: true, ...view });
      server.fetch.mockClear();
      show();
      await waitFor(() => expect(server.fetch).toHaveBeenCalled());
      await new Promise((done) => { setTimeout(done, 20); });
      expect(document.querySelector('[data-answer-languages]')).toBeNull();
      cleanup();
    }
  });

  it('without the plan key it is locked, names no language and leads to the plans', async () => {
    Object.assign(server.view, { available: false, published: [], effective: [], chosen: null });
    show();
    const region = await card();
    expect(await within(region).findByText(en.billing.plans.feat.ai_multilingual_answers)).toBeInTheDocument();
    expect(within(region).getByRole('link', { name: words.upgrade })).toHaveAttribute('href', '/acme/billing');
    expect(within(region).queryByRole('switch')).toBeNull();
    expect(region.textContent).not.toMatch(/German|Deutsch|Arabic|English|Turkish/);
  });

  it('with no plan on sale that has it: not there; one that is stored as on is shown with a plain note, no lock and no way to the plans', async () => {
    server.onSale = false;
    server.contents.allowed = false;
    Object.assign(server.view, { available: false, published: [], effective: [], chosen: null });
    const plansRead = async () => {
      await waitFor(() => expect(server.fetch.mock.calls.some(([url]) => String(url).endsWith('/api/plans'))).toBe(true));
      await new Promise((done) => { setTimeout(done, 20); });
    };
    show();
    await plansRead();
    expect(screen.queryByRole('region')).toBeNull();
    cleanup();
    server.fetch.mockClear();
    server.view.enabled = true;
    show();
    await plansRead();
    const region = await card();
    expect(region).toHaveTextContent(words.locked);
    expect(within(region).getByRole('switch', { name: words.switch })).toBeChecked();
    expect(within(region).getByRole('switch')).toBeDisabled();
    expect(within(region).queryByRole('link')).toBeNull();
    expect(region.querySelector('.lucide-lock')).toBeNull();
    expect(region.textContent).not.toMatch(/German|Deutsch|Arabic|English|Turkish/);
  });

  it('a member sees it and can change nothing', async () => {
    role.now = 'agent';
    Object.assign(server.view, { enabled: true, chosen: ['de'] });
    show();
    const region = await card();
    expect(within(region).getByRole('switch')).toBeDisabled();
    for (const one of [...within(region).getAllByRole('radio'), ...within(region).getAllByRole('checkbox')]) expect(one).toBeDisabled();
    expect(within(region).queryByRole('button', { name: words.save })).toBeNull();
    expect(region).toHaveTextContent(words.viewOnly);
  });

  it('nobody is told they may not change it while their role is not known yet', async () => {
    role.loading = true;
    show();
    await waitFor(() => expect(server.reads).toBe(1));
    expect(screen.queryByRole('region')).toBeNull();
  });

  it('before the migration it says so and offers nothing to press', async () => {
    server.view.ready = false;
    show();
    expect(await card()).toHaveTextContent(words.notReady);
    expect(screen.getByRole('switch')).toBeDisabled();
    expect(screen.queryByRole('button', { name: words.save })).toBeNull();
  });
});

describe('the owner', () => {
  it('turns it on for all published languages; nothing is sent before Save', async () => {
    show();
    await card();
    expect(screen.queryByRole('checkbox')).toBeNull();
    expect(saveButton()).toBeDisabled();
    const toggle = screen.getByRole('switch', { name: words.switch });
    expect(toggle).toHaveAccessibleDescription(/English.*and.*Turkish/);
    fireEvent.click(toggle);
    expect(screen.getByRole('radio', { name: words.all })).toBeChecked();
    // What is on is seen, today's as always on; own names in their own direction.
    expect(box(/^العربية · Arabic/)).toBeChecked();
    expect(screen.getByText('العربية')).toHaveAttribute('dir', 'rtl');
    expect(screen.getByText('العربية')).toHaveAttribute('lang', 'ar');
    expect(document.querySelector('[data-answer-language="tr"]')).toHaveTextContent(words.always);
    expect(server.saves).toEqual([]);
    expect(hasUnsavedChanges()).toBe(true);
    fireEvent.click(saveButton());
    await waitFor(() => expect(toast.success).toHaveBeenCalledWith(words.saved));
    expect(server.saves).toEqual([{ workspaceId: 'ws-1', enabled: true, languages: null }]);
    expect(hasUnsavedChanges()).toBe(false);
    expect(saveButton()).toBeDisabled();
  });

  it('chooses: starts from all, cannot save none of them, and today\'s cannot be taken off', async () => {
    server.view.enabled = true;
    show();
    await card();
    fireEvent.click(screen.getByRole('radio', { name: words.some }));
    expect(box(/Türkçe/)).toBeDisabled();
    fireEvent.click(box(/日本語/));
    fireEvent.click(box(/العربية/));
    fireEvent.click(box(/Deutsch/));
    expect(screen.getByRole('alert')).toHaveTextContent(words.choose);
    expect(saveButton()).toBeDisabled();
    fireEvent.click(box(/Deutsch/));
    expect(screen.queryByRole('alert')).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(server.view.effective).toEqual(['en', 'tr', 'de']));
    expect(server.saves).toEqual([{ workspaceId: 'ws-1', enabled: true, languages: ['de'] }]);
    // Off again: the list is not sent, and stays.
    await waitFor(() => expect(screen.getByRole('switch')).toBeEnabled());
    fireEvent.click(screen.getByRole('switch'));
    fireEvent.click(saveButton());
    await waitFor(() => expect(server.saves[1]).toEqual({ workspaceId: 'ws-1', enabled: false }));
    await waitFor(() => expect(server.view.chosen).toEqual(['de']));
  });

  it('Discard brings the saved choice back', async () => {
    Object.assign(server.view, { enabled: true, chosen: ['de'] });
    show();
    await card();
    fireEvent.click(box(/日本語/));
    fireEvent.click(screen.getByRole('button', { name: words.discard }));
    expect(box(/日本語/)).not.toBeChecked();
    expect(box(/Deutsch/)).toBeChecked();
    expect(server.saves).toEqual([]);
  });

  it('one that is no longer published is shown as such, and can be taken off', async () => {
    Object.assign(server.view, { enabled: true, chosen: ['de', 'ko'] });
    show();
    await card();
    expect(document.querySelector('[data-answer-language="ko"]')).toHaveTextContent(words.notOffered);
    fireEvent.click(box(/한국어/));
    expect(document.querySelector('[data-answer-language="ko"]')).toBeNull();
    fireEvent.click(saveButton());
    await waitFor(() => expect(server.saves).toEqual([{ workspaceId: 'ws-1', enabled: true, languages: ['de'] }]));
  });

  it('nothing published any more while it is on: said, and it can still be turned off', async () => {
    Object.assign(server.view, { enabled: true, published: ['en', 'tr'].map(row) });
    show();
    expect((await card()).textContent).toMatch(/offers no other language now.*English.*Turkish/);
    expect(screen.getByRole('switch')).toBeEnabled();
  });

  it('a refused save keeps the choice, says why in words, and reads the list again when that is why', async () => {
    Object.assign(server.view, { enabled: true, chosen: ['de'] });
    show();
    await card();
    fireEvent.click(box(/日本語/));
    server.answer = { status: 400, body: { error: 'answer_language_not_published', language: 'ja' } };
    server.view = { ...server.view, published: ['en', 'tr', 'de', 'ar'].map(row) };
    fireEvent.click(saveButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(words.errors.answer_language_not_published);
    await waitFor(() => expect(document.querySelector('[data-answer-language="ja"]')).toHaveTextContent(words.notOffered));
    expect(box(/日本語/)).toBeChecked();
    server.answer = { status: 500, body: {} };
    fireEvent.click(saveButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(words.errors.generic));
    expect(toast.success).not.toHaveBeenCalled();
  });

  it('a workspace that always answers in its own language is told that this changes nothing', async () => {
    Object.assign(server.view, { enabled: true, pinned: 'tr' });
    show();
    await card();
    expect(document.querySelector('[data-answer-languages-pinned="tr"]')!.textContent).toMatch(/Every answer is in .Turkish./);
  });

  it('the page\'s own save of what it depends on reads it again, without losing the choice', async () => {
    const { again } = show();
    await card();
    fireEvent.click(screen.getByRole('switch'));
    server.view = { ...server.view, always: ['en'], pinned: 'en' };
    again('v2');
    await waitFor(() => expect(document.querySelector('[data-answer-languages-pinned="en"]')).not.toBeNull());
    expect(screen.getByRole('switch')).toBeChecked();
    expect(server.reads).toBe(2);
  });

  it('leads to the workspace\'s own AI texts where its plan can translate them, and says nothing of them elsewhere', async () => {
    show();
    await card();
    expect(await screen.findByText(words.texts)).toBeInTheDocument();
    expect(screen.getByText(words.textsUse)).toBeInTheDocument();
    expect(document.querySelector('[data-translate-link="ai_text"]')).toHaveAttribute('href', '/acme/translations?kind=ai_text');
    cleanup();
    server.contents.allowed = false;
    show();
    await card();
    await waitFor(() => expect(server.fetch.mock.calls.filter(([url]) => String(url).includes('content-translations'))).toHaveLength(2));
    expect(screen.queryByText(words.texts)).toBeNull();
    expect(document.querySelector('[data-translate-link]')).toBeNull();
  });
});

describe.each(['fa', 'tr'] as const)('in %s', (locale) => {
  it('every text is there, translated, with the same values in it', async () => {
    const flat = (texts: object, at = ''): Array<[string, string]> => Object.entries(texts).flatMap(([key, value]) =>
      (typeof value === 'string' ? [[`${at}${key}`, value] as [string, string]] : flat(value as object, `${at}${key}.`)));
    const own = new Map(flat(DICT[locale].aiAgent.answerLanguages));
    for (const [key, text] of flat(words)) {
      expect(own.get(key), key).not.toBe(text);
      expect([...(own.get(key) ?? '').matchAll(/\{\{\w+\}\}/g)].map(String), key).toEqual([...text.matchAll(/\{\{\w+\}\}/g)].map(String));
    }
    Object.assign(server.view, { enabled: true, chosen: ['de'], pinned: 'en' });
    show(locale);
    const region = await screen.findByRole('region', { name: DICT[locale].aiAgent.answerLanguages.title });
    // The language in its own name and in the panel's words, never in English; no key left bare.
    expect(document.querySelector('[data-answer-language="de"]')!.textContent).toContain({ fa: 'آلمانی', tr: 'Almanca' }[locale]);
    expect(region.textContent).not.toMatch(/German|aiAgent\.|\{\{|WebYar|RESPOK/);
  });
});
