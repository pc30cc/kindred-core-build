/**
 * The translations page (docs/visitor-widget/P2D.md §9.1), the shipped page
 * over an in-memory server (./fakeServer.ts): what a person writes, publishes
 * and takes back, what a refused save keeps, and what each kind of workspace
 * sees instead.
 */
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import TranslationsPage from '@/pages/app/TranslationsPage';
import { answerWith, hasUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { contentServer, type Original } from './fakeServer';
import { actionsOf, card, plansRead, press, show } from './harness';

const toasts = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));
vi.mock('@/lib/toast', () => ({ toast: toasts }));
vi.mock('@/hooks/useWorkspace', () => ({ useCurrentWorkspace: () => ({ id: 'ws-1' }), useWorkspacePath: () => (path: string) => `/acme${path}` }));

const TEXTS: Original[] = [
  { kind: 'widget_text', field: 'welcome', source: 'Welcome!', max: 40 },
  { kind: 'widget_text', field: 'placeholder', source: 'Write here', label: 'contentTranslation.fields.placeholder', format: 'label' },
  { kind: 'topic', item: 't1', field: 'label', source: 'Delivery', label: 'contentTranslation.fields.topicLabel' },
];
const WELCOME = { kind: 'widget_text', item_id: '', field: 'welcome' };
const welcome = 'widget_text//welcome';
const texts = () => structuredClone(TEXTS);
const box = (key: string) => within(card(key)).getByRole('textbox') as HTMLTextAreaElement;
const type = (key: string, words: string) => fireEvent.change(box(key), { target: { value: words } });
const badge = (key: string) => card(key).querySelector('[data-status]')!.getAttribute('data-status');
const ready = (key = welcome) => waitFor(() => card(key));

beforeAll(() => {
  Element.prototype.scrollIntoView ??= () => {};
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.clearAllMocks(); });

describe('a text, by hand', () => {
  it('opens at the first language with something to translate, and publishes what is typed only when asked', async () => {
    const server = contentServer(texts());
    show(server, <TranslationsPage />);
    await ready();
    expect(server.calls.find((c) => c.path.startsWith('/texts'))!.path).toContain('language=de');
    expect(badge(welcome)).toBe('missing');
    expect(card(welcome).querySelector('[data-original]')!.textContent).toBe('Welcome!');
    expect(box(welcome).getAttribute('lang')).toBe('de');
    expect(within(card(welcome)).getByText('0 of 40 characters')).toBeTruthy();

    type(welcome, 'Willkommen!');
    expect(server.sent('PUT /texts')).toHaveLength(0);
    fireEvent.click(press(welcome, 'publish'));
    await waitFor(() => expect(badge(welcome)).toBe('published'));
    expect(server.sent('PUT /texts')).toEqual([{ ...WELCOME, language: 'de', text: 'Willkommen!', source_hash: 'h:Welcome!', id: null, revision: 0, publish: true }]);
    expect(hasUnsavedChanges()).toBe(false);
    expect(box(welcome).value).toBe('Willkommen!');
    await waitFor(() => expect(document.querySelector('[data-language="de"] [data-language-progress]')!.getAttribute('data-language-progress')).toBe('1/3'));
  });

  it('saves a draft, publishes it, takes it back and deletes it, each after its own press', async () => {
    const server = contentServer(texts());
    show(server, <TranslationsPage />);
    await ready();
    type(welcome, 'Willkommen!');
    fireEvent.click(press(welcome, 'save'));
    await waitFor(() => expect(badge(welcome)).toBe('draft_reviewed'));
    fireEvent.click(press(welcome, 'publish'));
    await waitFor(() => expect(badge(welcome)).toBe('published'));

    fireEvent.click(press(welcome, 'unpublish'));
    expect(server.sent('POST /unpublish')).toHaveLength(0);
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Take back' }));
    await waitFor(() => expect(badge(welcome)).toBe('draft_reviewed'));

    fireEvent.click(press(welcome, 'discard'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Cancel' }));
    expect(server.sent('DELETE /texts')).toHaveLength(0);
    fireEvent.click(press(welcome, 'discard'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Delete draft' }));
    await waitFor(() => expect(badge(welcome)).toBe('missing'));
  });

  it('keeps what was typed when someone else saved meanwhile, and shows theirs; the next save is over what was seen', async () => {
    const server = contentServer(texts());
    show(server, <TranslationsPage />);
    await ready();
    type(welcome, 'Meins');
    server.write(WELCOME, 'de', { draft: 'Ihres', state: 'reviewed', draftOf: 'h:Welcome!' });
    fireEvent.click(press(welcome, 'save'));
    await waitFor(() => expect(card(welcome).querySelector('[data-saved-now]')?.textContent).toBe('Ihres'));
    expect(within(card(welcome)).getByRole('alert').textContent).toContain('Someone changed this translation meanwhile');
    expect(box(welcome).value).toBe('Meins');
    expect(server.view(WELCOME, 'de').draft!.text).toBe('Ihres');

    fireEvent.click(press(welcome, 'save'));
    await waitFor(() => expect(server.view(WELCOME, 'de').draft!.text).toBe('Meins'));
    await waitFor(() => expect(within(card(welcome)).queryByRole('alert')).toBeNull());
  });

  it('leaves the typed words to copy when the language got words on its own screen', async () => {
    const server = contentServer(texts());
    show(server, <TranslationsPage />);
    await ready();
    type(welcome, 'Meins');
    server.originals[0].own = { de: 'Vom Besitzer' };
    fireEvent.click(press(welcome, 'save'));
    await waitFor(() => expect(badge(welcome)).toBe('own'));
    expect(card(welcome).querySelector('[data-typed-left]')!.textContent).toContain('Meins');
    expect(hasUnsavedChanges()).toBe(true);
    fireEvent.click(press(welcome, 'undo'));
    expect(hasUnsavedChanges()).toBe(false);
    expect(actionsOf(welcome)).toEqual([]);
  });

  it('counts characters as the server does: a label with emoji that fits can be reviewed, typed and published', async () => {
    const server = contentServer(texts());
    server.write(WELCOME, 'de', { draft: `${'x'.repeat(38)}🎁🚚`, state: 'generated', draftOf: 'h:Welcome!', origin: 'ai' });
    show(server, <TranslationsPage />);
    await ready();
    expect(within(card(welcome)).getByText('40 of 40 characters')).toBeTruthy();
    expect(press(welcome, 'review').disabled).toBe(false);
    type(welcome, `${'y'.repeat(38)}🎁🚚`);
    expect(press(welcome, 'publish').disabled).toBe(false);
    type(welcome, `${'y'.repeat(39)}🎁🚚`);
    expect(press(welcome, 'publish').disabled).toBe(true);
  });

  it('refuses a text longer than its place before it is sent', async () => {
    const server = contentServer(texts());
    show(server, <TranslationsPage />);
    await ready();
    type(welcome, 'x'.repeat(41));
    expect(press(welcome, 'save').disabled).toBe(true);
    expect(press(welcome, 'publish').disabled).toBe(true);
    expect(within(card(welcome)).getByText('This is longer than its place allows. Shorten it to 40 characters.')).toBeTruthy();
  });

  it('marks a translation whose original changed, says visitors still read it, and one press says it is still right', async () => {
    const server = contentServer(texts());
    server.write(WELCOME, 'de', { live: 'Willkommen!', liveOf: 'h:Hello!' });
    show(server, <TranslationsPage />);
    await ready();
    expect(badge(welcome)).toBe('outdated');
    expect(card(welcome).querySelector('[data-outdated-note]')!.textContent).toContain('Visitors still read this translation.');
    fireEvent.click(press(welcome, 'still-right'));
    await waitFor(() => expect(badge(welcome)).toBe('published'));
    expect(server.sent('PUT /texts')).toEqual([expect.objectContaining({ text: 'Willkommen!', source_hash: 'h:Welcome!', publish: true })]);
  });

  it('says that visitors read the original where a number in it is another one by now, until the translation is published again', async () => {
    const server = contentServer([{ ...TEXTS[0], source: 'Free delivery from $75' }, { ...TEXTS[1], source: 'Write to us, we answer' }]);
    server.write(WELCOME, 'de', { live: 'Kostenlose Lieferung ab 50 $', liveOf: 'h:Free delivery from $50' });
    server.write({ ...WELCOME, field: 'placeholder' }, 'de', { live: 'Schreiben Sie uns', liveOf: 'h:Write to us' });
    show(server, <TranslationsPage />);
    await ready();
    const note = (key: string) => card(key).querySelector('[data-outdated-note]')?.textContent ?? '';
    expect(note(welcome)).toContain('A number, price, date, code or link here is not the original’s, so visitors read the original until you publish this again.');
    expect(note(welcome)).not.toContain('Visitors still read');
    expect(note('widget_text//placeholder')).toContain('Visitors still read this translation.');

    // A draft that waits: what is published is still not what visitors read now.
    type(welcome, 'Kostenlose Lieferung ab 75 $');
    fireEvent.click(press(welcome, 'save'));
    await waitFor(() => expect(badge(welcome)).toBe('draft_reviewed'));
    expect(card(welcome).querySelector('[data-live]')).toBeNull();
    expect(note(welcome)).toContain('visitors read the original');
    fireEvent.click(press(welcome, 'publish'));
    await waitFor(() => expect(badge(welcome)).toBe('published'));
    expect(note(welcome)).toBe('');
  });

  it('shows a text that is in the language already, and one with own words there, without a field', async () => {
    const server = contentServer([{ ...TEXTS[0], language: 'de' }, { ...TEXTS[1], own: { de: 'Hier schreiben' } }]);
    show(server, <TranslationsPage />, '/acme/translations?language=de');
    await ready();
    expect(card(welcome).querySelector('textarea, input')).toBeNull();
    expect(within(card(welcome)).getByText(/already in/)).toBeTruthy();
    expect(actionsOf(welcome)).toEqual(['write']);
    expect(card('widget_text//placeholder').querySelector('textarea, input')).toBeNull();
    expect(within(card('widget_text//placeholder')).getByText('Hier schreiben')).toBeTruthy();
    expect(actionsOf('widget_text//placeholder')).toEqual([]);

    // The language is only the workspace's likely one: a person can still write it, the AI is not offered.
    fireEvent.click(press(welcome, 'write'));
    expect(actionsOf(welcome)).toEqual([]);
    type(welcome, 'Willkommen!');
    fireEvent.click(press(welcome, 'publish'));
    await waitFor(() => expect(badge(welcome)).toBe('published'));
  });
});

describe('finding a text', () => {
  it('a link leads to one field; another language asks before typed words are lost', async () => {
    const server = contentServer(texts());
    show(server, <TranslationsPage />, '/acme/translations?kind=widget_text&field=placeholder&language=fr');
    await ready('widget_text//placeholder');
    expect(document.getElementById('content-text')).toBe(card('widget_text//placeholder'));

    type(welcome, 'Bienvenue');
    const asked = vi.fn();
    answerWith(asked);
    fireEvent.click(document.querySelector('[data-language="de"]')!);
    expect(asked).toHaveBeenCalledTimes(1);
    expect(box(welcome).value).toBe('Bienvenue');
    act(() => (asked.mock.calls[0][0] as () => void)());
    await waitFor(() => expect(screen.getByTestId('where').textContent).toContain('language=de'));
    await waitFor(() => expect(box(welcome).value).toBe(''));
    expect(hasUnsavedChanges()).toBe(false);
  });

  it('searches, and says when nothing matches', async () => {
    const server = contentServer(texts());
    show(server, <TranslationsPage />);
    await ready();
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'Write' } });
    await waitFor(() => expect(document.querySelectorAll('[data-content-text]')).toHaveLength(1));
    fireEvent.change(screen.getByRole('searchbox'), { target: { value: 'zzz' } });
    expect(await screen.findByText('No text matches this.')).toBeTruthy();
  });

  it('reads a long list page by page', async () => {
    const server = contentServer(texts());
    server.page = 1;
    show(server, <TranslationsPage />);
    await ready();
    expect(document.querySelectorAll('[data-content-text]')).toHaveLength(1);
    fireEvent.click(screen.getByRole('button', { name: 'Show more' }));
    await ready('widget_text//placeholder');
    expect(screen.queryByRole('button', { name: 'Show more' })).toBeNull();
  });
});

describe('a page that is published as a whole', () => {
  const ARTICLE: Original[] = [
    { kind: 'kb_article', item: 'a1', field: 'title', source: 'Shipping', label: 'contentTranslation.fields.articleTitle' },
    { kind: 'kb_article', item: 'a1', field: 'content', source: '<p>Long</p>', label: 'contentTranslation.fields.articleContent', format: 'html' },
  ];
  const key = (field: string) => ({ kind: 'kb_article', item_id: 'a1', field });

  it('has one publish button for all parts, only once every part is ready, and leaves the article text to its own page', async () => {
    const server = contentServer(ARTICLE);
    server.write(key('title'), 'de', { draft: 'Versand', state: 'reviewed', draftOf: 'h:Shipping' });
    const { unmount } = show(server, <TranslationsPage />);
    await ready('kb_article/a1/title');
    expect(actionsOf('kb_article/a1/title')).not.toContain('publish');
    expect(card('kb_article/a1/content').querySelector('textarea, input')).toBeNull();
    expect((document.querySelector('[data-action="publish-item"]') as HTMLButtonElement).disabled).toBe(true);
    unmount();

    server.write(key('content'), 'de', { draft: '<p>Lang</p>', state: 'reviewed', draftOf: 'h:<p>Long</p>' });
    show(server, <TranslationsPage />);
    await ready('kb_article/a1/title');
    fireEvent.click(document.querySelector('[data-action="publish-item"]')!);
    await waitFor(() => expect(badge('kb_article/a1/content')).toBe('published'));
    expect(badge('kb_article/a1/title')).toBe('published');
    expect((server.sent('POST /publish') as Array<{ rows: unknown[] }>).map((one) => one.rows.length)).toEqual([2]);
  });
});

describe('all of a language at once', () => {
  it('asks once with the count, reviews without publishing, then publishes; a text changed meanwhile holds no other back', async () => {
    const server = contentServer(texts());
    for (const one of TEXTS) server.write({ kind: one.kind, item_id: one.item ?? '', field: one.field }, 'de', { draft: `de ${one.source}`, state: 'generated', draftOf: `h:${one.source}`, origin: 'ai' });
    show(server, <TranslationsPage />);
    await ready();
    fireEvent.click(screen.getByRole('button', { name: 'Mark all as reviewed' }));
    const dialog = screen.getByRole('alertdialog');
    expect(dialog.textContent).toContain('3 AI drafts');
    fireEvent.click(within(dialog).getByRole('button', { name: 'Mark all as reviewed' }));
    await waitFor(() => expect(badge(welcome)).toBe('draft_reviewed'));
    expect(server.sent('POST /publish')).toHaveLength(0);

    fireEvent.click(await screen.findByRole('button', { name: 'Publish all reviewed' }));
    // Someone edits one between the list's read and the publish.
    server.answers.set('POST /publish', Array.from({ length: 3 }, () => ({ status: 409, body: { code: 'translation_changed' } })));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Publish all reviewed' }));
    await waitFor(() => expect(toasts.warning).toHaveBeenCalled());
    expect(String(toasts.warning.mock.calls[0][0])).toMatch(/^1 texts were left/);
    expect([...server.rows.values()].filter((row) => row.live !== null)).toHaveLength(2);
    await waitFor(() => expect(screen.queryByRole('alertdialog')).toBeNull());
  });

  it('is not offered to whoever may not publish', async () => {
    const server = contentServer(texts(), { canPublish: false });
    server.write(WELCOME, 'de', { draft: 'Willkommen!', state: 'reviewed', draftOf: 'h:Welcome!' });
    show(server, <TranslationsPage />);
    await ready();
    expect(actionsOf(welcome)).not.toContain('publish');
    expect(screen.queryByRole('button', { name: 'Publish all reviewed' })).toBeNull();
    type(welcome, 'Hallo');
    expect(actionsOf(welcome)).toEqual(['save', 'undo', 'discard']);
  });
});

describe('what a workspace sees instead', () => {
  const state = (name: string) => waitFor(() => {
    const found = document.querySelector<HTMLElement>(`[data-translations-state="${name}"]`);
    expect(found).not.toBeNull();
    return found!;
  });

  it('one language: a sentence and the way to the widget’s languages', async () => {
    const server = contentServer(texts(), { languages: ['en'] });
    show(server, <TranslationsPage />);
    expect(within(await state('one-language')).getByRole('link').getAttribute('href')).toBe('/acme/widget?tab=appearance');
    expect(server.calls.some((c) => c.path.startsWith('/texts'))).toBe(false);
  });

  it('no text, and a server before the migration', async () => {
    show(contentServer([]), <TranslationsPage />);
    await state('no-texts');
    cleanup();
    show(contentServer(texts(), { ready: false }), <TranslationsPage />);
    await state('not-ready');
  });

  it('a plan without it: a locked view where a translation can only be taken back or its draft deleted', async () => {
    const server = contentServer(texts(), { allowed: false, ai: false });
    server.write(WELCOME, 'de', { live: 'Willkommen!', liveOf: 'h:Welcome!', draft: 'Hallo!', state: 'generated', draftOf: 'h:Welcome!' });
    show(server, <TranslationsPage />);
    expect((await within(await state('locked')).findByRole('link', { name: 'See plans' })).getAttribute('href')).toBe('/acme/billing');
    await ready();
    expect(box(welcome).readOnly).toBe(true);
    expect(actionsOf(welcome)).toEqual(['discard', 'unpublish']);
    expect(document.querySelector('[data-translations-bulk]')).toBeNull();
    fireEvent.click(press(welcome, 'unpublish'));
    fireEvent.click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Take back' }));
    await waitFor(() => expect(server.view(WELCOME, 'de').published).toBeNull());
  });

  it('with no plan on sale that has it: the same view with a plain note and no way to the plans; with nothing stored, one sentence', async () => {
    const server = contentServer(texts(), { allowed: false, ai: false, onSale: false });
    server.write(WELCOME, 'de', { live: 'Willkommen!', liveOf: 'h:Welcome!' });
    show(server, <TranslationsPage />);
    await plansRead(server);
    const page = await state('locked');
    expect(page.querySelector('[data-translations-locked="not-sold"]')!.textContent).toContain('is not part of your plan');
    expect(page.querySelector('a[href$="/billing"]')).toBeNull();
    expect(page.querySelector('.lucide-lock')).toBeNull();
    await ready();
    expect(actionsOf(welcome)).toEqual(['unpublish']);
    cleanup();
    const empty = contentServer(texts(), { allowed: false, onSale: false });
    show(empty, <TranslationsPage />);
    await plansRead(empty);
    expect((await state('locked')).textContent).toBe('Content in several languages is not part of your plan');
    expect(empty.calls.some((c) => c.path.startsWith('/texts'))).toBe(false);
  });

  it('without the AI: a sentence, and everything by hand', async () => {
    show(contentServer(texts(), { ai: false }), <TranslationsPage />);
    await ready();
    expect(screen.getByText(/AI Translate needs the AI Assistant/)).toBeTruthy();
    expect(document.querySelectorAll('[data-action^="ai"]')).toHaveLength(0);
    type(welcome, 'Willkommen!');
    expect(actionsOf(welcome)).toContain('publish');
  });

  it('a failed read: why, and a way to try again', async () => {
    const server = contentServer(texts());
    server.answers.set('GET /', [{ status: 403, body: { code: 'content_permission_required' } }]);
    show(server, <TranslationsPage />);
    expect(await screen.findByText(/Your role does not have permission/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: /try again|retry/i }));
    await ready();
  });
});
