/**
 * An article's translation tab (src/features/contentTranslation/
 * ArticleTranslationTab.tsx) inside the article editor, against a small copy
 * of the server's rules (docs/visitor-widget/P2D.md §8): when the tab is
 * there, what a save sends, what may be published, what a refusal keeps, and
 * that nothing is written, translated or paid by itself.
 */
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router-dom';
import { factsChanged } from '../../../server/services/contentTranslation/facts';
import type { ContentTextView } from '../../../shared/contentTranslation';

const h = vi.hoisted(() => ({ may: { manage: true, publish: true, sources: true }, locale: 'en' }));
vi.mock('@/i18n', async () => {
  const dicts: Record<string, unknown> = { en: (await import('@/i18n/locales/en')).default, fa: (await import('@/i18n/locales/fa')).default };
  const t = (k: string, vars: Record<string, unknown> = {}) => {
    const v = k.split('.').reduce<unknown>((o, part) => (o as Record<string, unknown> | undefined)?.[part], dicts[h.locale]);
    return typeof v === 'string' ? v.replace(/\{\{(\w+)\}\}/g, (_, name) => String(vars[name] ?? '')) : k;
  };
  return { useTranslation: () => ({ t, locale: h.locale, dir: h.locale === 'fa' ? 'rtl' : 'ltr' }) };
});
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }), useWorkspacePath: () => (p: string) => p }));
vi.mock('@/hooks/usePlatformRegion', () => ({ usePlatformRegion: () => ({ allowedLocales: ['en'], canSwitchLanguage: false }) }));
vi.mock('@/hooks/useWorkspaceMembers', () => ({ useWorkspaceMembers: () => ({ data: [] }) }));
vi.mock('@/hooks/useAiWalletSummary', () => ({ useAiWalletSummary: () => ({ data: undefined }) }));
vi.mock('@/hooks/useEdition', () => ({ useEdition: () => ({ formatAmount: (amount: number) => String(amount) }) }));
vi.mock('@/features/auth/AuthContext', () => ({ useAuth: () => ({ user: { id: 'u-1' } }) }));
vi.mock('@/hooks/useKnowledgeBase', async (original) => ({ ...(await original<object>()), useKBPermissions: () => h.may }));
vi.mock('@/components/app/knowledge/RichTextEditor', () => ({
  default: ({ value, onChange, dir }: { value: string; onChange: (v: string) => void; dir: string }) => (
    <textarea data-testid="body" dir={dir} value={value} onChange={(e) => onChange(e.target.value)} />
  ),
}));

import ArticleEditorPage from '@/pages/app/knowledge/ArticleEditorPage';
import { UnsavedChangesGate } from '@/features/unsaved/UnsavedChangesGate';

// ─── The server, as far as this tab asks it ───────────────────────────────

const FIELDS = ['title', 'excerpt', 'content'] as const;
type Field = (typeof FIELDS)[number];
const LABELS: Record<Field, string> = { title: 'articleTitle', excerpt: 'articleExcerpt', content: 'articleContent' };
interface Row { id: string; revision: number; draft: { text: string; state: 'generated' | 'reviewed'; hash: string } | null; published: { text: string; hash: string } | null }

const original: Record<Field, string> = { title: 'Refunds', excerpt: 'How refunds work', content: '<h2>Steps</h2><p>Write to us<script>window.bad = 1</script></p>' };
let rows: Map<string, Row>;
let hashes: Record<Field, string>;
let overview: Record<string, unknown>;
let article: Record<string, unknown>;
/** Some plan that can be bought has translations. */
let onSale: boolean;
let requests: Array<{ method: string; path: string; body: Record<string, unknown> }>;
const at = (language: string, field: string) => `${language}/${field}`;

function view(language: string, field: Field): ContentTextView {
  const row = rows.get(at(language, field));
  const outdated = (hash: string) => hash !== hashes[field];
  const status = row?.draft ? (outdated(row.draft.hash) ? 'outdated' : `draft_${row.draft.state}`)
    : row?.published ? (outdated(row.published.hash) ? 'outdated' : 'published') : 'missing';
  return {
    kind: 'kb_article', item_id: 'a-1', field, format: field === 'content' ? 'html' : 'text', max: { title: 300, excerpt: 2_000, content: 500_000 }[field],
    label: { key: `contentTranslation.fields.${LABELS[field]}` }, screen: 'knowledge-base/articles/a-1', source: original[field], source_hash: hashes[field], source_language: 'en',
    own: null, status, id: row?.id ?? null, revision: row?.revision ?? 0,
    draft: row?.draft ? { text: row.draft.text, state: row.draft.state, origin: 'manual', outdated: outdated(row.draft.hash), too_long: false } : null,
    published: row?.published ? { text: row.published.text, origin: 'manual', at: '2026-12-26T10:00:00Z', outdated: outdated(row.published.hash), served: !outdated(row.published.hash) || !factsChanged(original[field], row.published.text, language) } : null,
  } as ContentTextView;
}
const draft = (language: string, field: Field, text: string, state: 'generated' | 'reviewed', hash = hashes[field]) =>
  rows.set(at(language, field), { id: at(language, field), revision: 1, draft: { text, state, hash }, published: null });
const live = (language: string, field: Field, text: string, hash = hashes[field]) =>
  rows.set(at(language, field), { id: at(language, field), revision: 1, draft: null, published: { text, hash } });

const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

function serve(url: string, init: RequestInit = {}): Response {
  const { pathname, searchParams } = new URL(url, 'https://panel.test');
  if (pathname.startsWith('/api/knowledge-base')) return json({ article, articles: [article] });
  if (pathname === '/api/plans') return json({ plans: [{ entitlements: { content_translation: onSale } }] });
  const path = pathname.replace('/api/content-translations/ws-1', '') || '/';
  const method = init.method ?? 'GET';
  const body = init.body ? JSON.parse(String(init.body)) : {};
  if (method !== 'GET') requests.push({ method, path, body });
  if (path === '/') return json(overview);
  if (method === 'GET') return json({ texts: FIELDS.filter((field) => original[field]).map((field) => view(searchParams.get('language')!, field)), next: null });
  const named = (body.rows ?? [body]) as Array<{ id: string; revision: number }>;
  if (method === 'PUT') {
    const key = at(body.language, body.field);
    const row = rows.get(key);
    if (body.source_hash !== hashes[body.field as Field]) return json({ error: 'source_changed', code: 'source_changed', text: view(body.language, body.field) }, 409);
    if (body.revision !== (row?.revision ?? 0)) return json({ error: 'translation_changed', code: 'translation_changed', text: view(body.language, body.field) }, 409);
    rows.set(key, { id: key, revision: body.revision + 1, draft: { text: body.text, state: 'reviewed', hash: body.source_hash }, published: row?.published ?? null });
    return json({ text: view(body.language, body.field) });
  }
  if (path.startsWith('/ai')) return json({ languages: {} });
  if (named.some((one) => rows.get(one.id)?.revision !== one.revision)) return json({ error: 'translation_changed', code: 'translation_changed' }, 409);
  for (const { id } of named) {
    const row = rows.get(id)!;
    row.revision += 1;
    if (path === '/review') row.draft!.state = 'reviewed';
    if (path === '/publish') { row.published = { text: row.draft!.text, hash: row.draft!.hash }; row.draft = null; }
    if (path === '/unpublish') row.published = null;
    if (method === 'DELETE') row.draft = null;
  }
  return json({ text: null });
}

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  Element.prototype.scrollIntoView ??= () => {};
  Element.prototype.hasPointerCapture ??= () => false;
});
beforeEach(() => {
  h.may = { manage: true, publish: true, sources: true };
  h.locale = 'en';
  rows = new Map();
  hashes = { title: 't1', excerpt: 'e1', content: 'c1' };
  requests = [];
  onSale = true;
  overview = { ready: true, allowed: true, ai: true, languages: ['en', 'de', 'ar'], source_language: 'en', kinds: [{ id: 'kb_article', group: 'help', can_publish: true, total: 3, counts: {} }] };
  article = { id: 'a-1', title: original.title, slug: 'refunds', content: original.content, excerpt: original.excerpt, locale: 'en', status: 'published', updated_at: 'v1', locked: false };
  vi.stubGlobal('fetch', vi.fn(async (url: string, init?: RequestInit) => serve(url, init)));
});
afterEach(() => vi.unstubAllGlobals());

let client: QueryClient;
let where = '';
function Where() { const { pathname, search } = useLocation(); where = pathname + search; return null; }
function open(path = '/articles/a-1?tab=translations&language=de') {
  client = new QueryClient({ defaultOptions: { queries: { retry: false } } });
  return render(
    <QueryClientProvider client={client}>
      <MemoryRouter initialEntries={[path]}>
        <UnsavedChangesGate>
          <Where />
          <Routes>
            <Route path="/articles/new" element={<ArticleEditorPage />} />
            <Route path="/articles/:id" element={<ArticleEditorPage />} />
            <Route path="*" element={null} />
          </Routes>
        </UnsavedChangesGate>
      </MemoryRouter>
    </QueryClientProvider>,
  );
}
const part = (field: Field) => document.querySelector<HTMLElement>(`[data-article-part="${field}"]`)!;
const words = (field: Field) => part(field).querySelector<HTMLTextAreaElement>('textarea')!;
const type = (field: Field, text: string) => fireEvent.change(words(field), { target: { value: text } });
const action = (what: string) => document.querySelector<HTMLButtonElement>(`[data-action="${what}"]`);
const press = (what: string) => act(async () => { fireEvent.click(action(what)!); });
const status = (field: Field) => part(field).querySelector('[data-status]')!.getAttribute('data-status');
const ready = () => waitFor(() => expect(part('content')).toBeTruthy());

describe('where the tab is', () => {
  it('beside the article, in the languages the widget offers besides its own, at the address the translations page links to', async () => {
    live('de', 'title', 'Erstattungen');
    open();
    await ready();
    expect(words('title').value).toBe('Erstattungen');
    expect(words('title').getAttribute('lang')).toBe('de');
    expect(screen.getByLabelText(/^Title in .*German/)).toBe(words('title'));
    expect(document.querySelector('[data-article-translations]')!.getAttribute('data-article-translations')).toBe('de');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Article' }), { button: 0 });
    await waitFor(() => expect(screen.getByDisplayValue('refunds')).toBeTruthy());
    expect(where).toBe('/articles/a-1');
    expect(requests).toEqual([]);
  });

  it.each([
    ['the widget speaks one language', () => { overview.languages = ['en']; }],
    ['the server has no table yet', () => { overview.ready = false; }],
    ['the article is over the plan’s limit', () => { article.locked = true; }],
    ['the person may not write articles', () => { h.may = { manage: false, publish: false, sources: false }; }],
    ['the overview cannot be read', () => { overview = { error: 'x' }; }],
    ['no plan has translations and none is stored', () => { overview.allowed = false; onSale = false; }],
  ])('nowhere while %s: the editor as it was', async (_name, given) => {
    given();
    open();
    expect(await screen.findByDisplayValue('refunds')).toBeTruthy();
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    expect(screen.queryByRole('tab')).toBeNull();
    expect(document.querySelector('[data-article-translations]')).toBeNull();
  });

  it('a new article, and one with changes, are saved first', async () => {
    const { unmount } = open('/articles/new?tab=translations');
    expect(await screen.findByText(/Save the article first/)).toBeTruthy();
    unmount();

    open('/articles/a-1');
    fireEvent.change(await screen.findByDisplayValue('refunds'), { target: { value: 'money-back' } });
    fireEvent.mouseDown(await screen.findByRole('tab', { name: 'Translations' }), { button: 0 });
    expect(await screen.findByText(/changes that are not saved yet/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Back to the article' }));
    expect(await screen.findByDisplayValue('money-back')).toBeTruthy();
  });
});

describe('writing a translation', () => {
  it('shows the original, cleaned, and writes nothing until Save is pressed', async () => {
    open('/articles/a-1?tab=translations&language=ar');
    await ready();
    const shown = part('content').querySelector('[data-original]')!;
    expect(shown.querySelector('h2')!.textContent).toBe('Steps');
    expect(shown.querySelector('script')).toBeNull();
    expect(words('title').getAttribute('dir')).toBe('rtl');
    expect(screen.getByTestId('body').getAttribute('dir')).toBe('rtl');
    type('title', 'المبالغ المستردة');
    expect(requests).toEqual([]);
    await press('save');
    expect(requests).toEqual([{ method: 'PUT', path: '/texts', body: { kind: 'kb_article', item_id: 'a-1', field: 'title', language: 'ar', text: 'المبالغ المستردة', source_hash: 't1', id: null, revision: 0 } }]);
    await waitFor(() => expect(status('title')).toBe('draft_reviewed'));
    expect(status('content')).toBe('missing');
  });

  it('is published only when every part has a current text, all of them in one request', async () => {
    open();
    await ready();
    type('title', 'Erstattungen');
    type('excerpt', 'So geht es');
    expect(action('publish')!.disabled).toBe(true);
    expect(action('save')!.disabled).toBe(false);
    type('content', '<h2>Schritte</h2>');
    expect(action('publish')!.disabled).toBe(false);
    await press('publish');
    await waitFor(() => expect(status('content')).toBe('published'));
    expect(requests.map((r) => `${r.method} ${r.path}`)).toEqual(['PUT /texts', 'PUT /texts', 'PUT /texts', 'POST /publish']);
    expect(requests[3].body).toEqual({ rows: FIELDS.map((field) => ({ id: `de/${field}`, revision: 1 })) });
  });

  it('an emptied part cannot be saved', async () => {
    live('de', 'title', 'Erstattungen');
    open();
    await ready();
    type('content', '<p></p>');
    expect(action('save')).toBeNull();
    type('title', '   ');
    expect(action('save')!.disabled).toBe(true);
    type('title', 'x'.repeat(301));
    expect(action('save')!.disabled).toBe(true);
  });

  it('what the AI wrote is reviewed before it can be published', async () => {
    for (const field of FIELDS) draft('de', field, `KI ${field}`, 'generated');
    open();
    await ready();
    expect(action('publish')).toBeNull();
    await press('review');
    await waitFor(() => expect(action('publish')).toBeTruthy());
    expect(requests.at(-1)).toMatchObject({ path: '/review', body: { rows: FIELDS.map((field) => ({ id: `de/${field}`, revision: 1 })) } });
    await press('publish');
    await waitFor(() => expect(status('title')).toBe('published'));
  });

  it('an original that changed: the translation is kept by saving it for the new text', async () => {
    for (const field of FIELDS) live('de', field, `Alt ${field}`);
    hashes.content = 'c2';
    open();
    await ready();
    expect(status('content')).toBe('outdated');
    await press('still-right');
    expect(requests).toEqual([{ method: 'PUT', path: '/texts', body: expect.objectContaining({ field: 'content', text: 'Alt content', source_hash: 'c2', revision: 1 }) }]);
    await waitFor(() => expect(action('publish')!.disabled).toBe(false));
    // Only the changed part has a draft.
    await press('publish');
    expect(requests.at(-1)!.body).toEqual({ rows: [{ id: 'de/content', revision: 2 }] });
  });

  it('an original with another number in it: visitors read the whole original, and the part it is in says why', async () => {
    const before = original.content;
    original.content = '<h2>Steps</h2><p>Write to us within 14 days</p>';
    try {
      live('de', 'title', 'Erstattungen');
      live('de', 'excerpt', 'Alt', 'e0');
      live('de', 'content', '<p>Schreiben Sie uns innerhalb von 30 Tagen</p>', 'c0');
      open();
      await ready();
      expect(part('content').textContent).toContain('A number, price, date, code or link here is not the original’s');
      // The summary changed in its words only: its translation is right, but not read while the text is not.
      expect(part('excerpt').textContent).toContain('The original changed after this was translated.');
      for (const field of FIELDS) expect(part(field).textContent, field).not.toContain('Visitors still read this translation.');
      live('de', 'content', '<p>Schreiben Sie uns innerhalb von 14 Tagen</p>', 'c0');
      await act(async () => { await client.invalidateQueries(); });
      await waitFor(() => expect(part('content').textContent).toContain('Visitors still read this translation.'));
      expect(part('excerpt').textContent).toContain('Visitors still read this translation.');
    } finally {
      original.content = before;
    }
  });

  it('a text somebody else changed: what was typed stays, theirs is shown, and the next save goes over it knowingly', async () => {
    draft('de', 'title', 'Meins', 'reviewed');
    open();
    await ready();
    type('title', 'Neu');
    Object.assign(rows.get('de/title')!, { revision: 5, draft: { text: 'Von jemand anderem', state: 'reviewed', hash: 't1' } });
    await press('save');
    await waitFor(() => expect(part('title').querySelector('[data-saved-now]')!.textContent).toBe('Von jemand anderem'));
    expect(words('title').value).toBe('Neu');
    expect(rows.get('de/title')!.draft!.text).toBe('Von jemand anderem');
    await press('save');
    await waitFor(() => expect(rows.get('de/title')!.draft!.text).toBe('Neu'));
    expect(requests.at(-1)!.body.revision).toBe(5);
    await waitFor(() => expect(part('title').querySelector('[role="alert"]')).toBeNull());
  });

  it('a new read of the article while words are typed: it says what changed, and Save does not go over it unseen', async () => {
    draft('de', 'title', 'Meins', 'reviewed');
    draft('de', 'excerpt', 'Kurz', 'reviewed');
    open();
    await ready();
    type('title', 'Neu, vom alten Titel');
    // A colleague rewrote it and the original changed; the window came back to the front.
    Object.assign(rows.get('de/title')!, { revision: 2, draft: { text: 'Von jemand anderem', state: 'reviewed', hash: 't1' } });
    original.title = 'Refunds and returns';
    hashes.title = 't2';
    try {
      await act(async () => { await client.invalidateQueries(); });
      await waitFor(() => expect(part('title').querySelector('[data-original]')!.textContent).toBe('Refunds and returns'));
      expect(part('title').querySelector('[role="alert"]')!.textContent).toMatch(/original/i);
      expect(words('title').value).toBe('Neu, vom alten Titel');
      await press('save');
      expect(requests.at(-1)!.body).toMatchObject({ source_hash: 't1', id: 'de/title', revision: 1 });
      expect(rows.get('de/title')!.draft).toMatchObject({ text: 'Von jemand anderem', hash: 't1' });
      // Told so, beside the buttons too, the person decides.
      await waitFor(() => expect(document.querySelector('[data-problem]')!.textContent).toMatch(/^Title: /));
      expect(words('title').value).toBe('Neu, vom alten Titel');
      await press('save');
      await waitFor(() => expect(rows.get('de/title')!.draft).toMatchObject({ text: 'Neu, vom alten Titel', hash: 't2' }));
      expect(rows.get('de/excerpt')!.revision).toBe(1);
      expect(part('title').querySelector('[role="alert"]')).toBeNull();
    } finally {
      original.title = 'Refunds';
    }
  });

  it('characters are counted as the server counts them: an emoji is one', async () => {
    open();
    await ready();
    type('title', `${'x'.repeat(298)}🎁🚚`);
    expect(action('save')!.disabled).toBe(false);
    expect(within(part('title')).getByText('300 of 300 characters')).toBeTruthy();
    type('title', `${'x'.repeat(299)}🎁🚚`);
    expect(action('save')!.disabled).toBe(true);
  });

  it('leaving typed words asks first', async () => {
    open();
    await ready();
    type('title', 'Neu');
    fireEvent.mouseDown(screen.getByRole('tab', { name: 'Article' }), { button: 0 });
    const question = await screen.findByTestId('unsaved-changes');
    fireEvent.click(within(question).getAllByRole('button')[0]);
    expect(words('title').value).toBe('Neu');
    expect(where).toContain('tab=translations');
  });
});

describe('taking back, deleting and the AI', () => {
  it('takes the language back only after the question', async () => {
    for (const field of FIELDS) live('de', field, `Text ${field}`);
    open();
    await ready();
    await press('unpublish');
    expect(requests).toEqual([]);
    const question = await screen.findByRole('alertdialog');
    await act(async () => { fireEvent.click(within(question).getByRole('button', { name: 'Take back this language' })); });
    await waitFor(() => expect(status('title')).toBe('missing'));
    expect(requests).toEqual([{ method: 'POST', path: '/unpublish', body: { rows: FIELDS.map((field) => ({ id: `de/${field}`, revision: 1 })) } }]);
  });

  it('without the plan: nothing to write, publish or translate; drafts can be deleted and texts taken back', async () => {
    overview.allowed = false;
    overview.ai = false;
    live('de', 'title', 'Erstattungen');
    draft('de', 'excerpt', 'Entwurf', 'reviewed');
    open();
    await ready();
    expect((await screen.findByRole('link', { name: 'See plans' })).closest('[data-translations-locked]')!.getAttribute('data-translations-locked')).toBe('on-sale');
    expect(document.querySelector('[data-article-translations] textarea')).toBeNull();
    expect(part('title').querySelector('[data-translation]')!.textContent).toBe('Erstattungen');
    for (const what of ['save', 'publish', 'review', 'ai', 'still-right']) expect(action(what), what).toBeNull();
    await press('discard');
    await act(async () => { fireEvent.click(within(await screen.findByRole('alertdialog')).getByRole('button', { name: 'Delete drafts' })); });
    await waitFor(() => expect(status('excerpt')).toBe('missing'));
    expect(requests.map((r) => r.method)).toEqual(['DELETE']);
    expect(action('unpublish')).toBeTruthy();
  });

  it('with no plan on sale that has it: what is stored under a plain note, with no lock and no way to the plans', async () => {
    onSale = false;
    Object.assign(overview, { allowed: false, ai: false, kinds: [{ id: 'kb_article', group: 'help', can_publish: true, total: 3, counts: { de: { published: 1, missing: 2 } } }] });
    live('de', 'title', 'Erstattungen');
    open();
    await ready();
    await act(async () => { await new Promise((done) => setTimeout(done, 20)); });
    const note = document.querySelector('[data-translations-locked="not-sold"]')!;
    expect(note.textContent).toContain('is not part of your plan');
    expect(note.querySelector('a, .lucide-lock')).toBeNull();
    expect(part('title').querySelector('[data-translation]')!.textContent).toBe('Erstattungen');
    expect(action('unpublish')).toBeTruthy();
  });

  it('who may not publish writes drafts only', async () => {
    overview.kinds = [{ id: 'kb_article', group: 'help', can_publish: false, total: 3, counts: {} }];
    for (const field of FIELDS) draft('de', field, 'fertig', 'reviewed');
    open();
    await ready();
    expect(action('publish')).toBeNull();
    type('title', 'neu');
    expect(action('publish')).toBeNull();
    expect(action('save')!.disabled).toBe(false);
  });

  it('AI Translate asks the free estimate for what is missing, and starts nothing', async () => {
    live('de', 'title', 'Erstattungen');
    open();
    await ready();
    await press('ai');
    await screen.findByRole('dialog');
    await waitFor(() => expect(requests.length).toBe(1));
    expect(requests[0]).toMatchObject({ path: '/ai/estimate', body: { languages: ['de'], texts: ['excerpt', 'content'].map((field) => ({ kind: 'kb_article', item_id: 'a-1', field })) } });
    expect(requests[0].body.again).toBeUndefined();
  });
});
