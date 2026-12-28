/**
 * Widget → Appearance → Home screen cards (HomeCardsEditor) and the measured
 * reply time (ReplyEstimateSetting): what the owner can do, what goes to the
 * server and when, what is said when it cannot be saved. The picture routes
 * are a recorded fetch; the rules are shared/widgetHomeCards.ts itself.
 */
import { useState } from 'react';
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, cleanup, fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { I18nProvider } from '@/i18n';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { HomeCardsEditor, type HomeCardsEditorProps } from '@/components/app/widget/HomeCardsEditor';
import { homeCardsProblem, newHomeCard } from '@/components/app/widget/homeCardsDraft';
import { ReplyEstimateSetting } from '@/components/app/widget/ReplyEstimateSetting';
import { HOME_CARD_TYPES, cleanHomeCardsInput, type PanelHomeCard } from '../../../shared/widgetHomeCards';

const toasts = vi.hoisted(() => [] as Array<{ title?: string; description?: string }>);
vi.mock('@/hooks/use-toast', () => ({ toast: (t: { title?: string; description?: string }) => { toasts.push(t); } }));

const WS = '11111111-1111-4111-8111-111111111111';
const KEY = (n: number) => `workspace/${WS}/widget/home/${String(n).repeat(8)}-1111-4111-8111-111111111111-shop.png`;
const C = en.homeCards;

beforeAll(() => {
  (globalThis as { ResizeObserver?: unknown }).ResizeObserver ??= class { observe() {} unobserve() {} disconnect() {} };
  const proto = window.HTMLElement.prototype as unknown as Record<string, unknown>;
  proto.hasPointerCapture ??= () => false;
  proto.releasePointerCapture ??= () => undefined;
  proto.scrollIntoView ??= () => undefined;
  // jsdom's File has no arrayBuffer().
  (File.prototype as { arrayBuffer?: unknown }).arrayBuffer ??= function read(this: File) {
    return new Promise((done, failed) => {
      const reader = new FileReader();
      reader.onload = () => done(reader.result);
      reader.onerror = () => failed(reader.error);
      reader.readAsArrayBuffer(this);
    });
  };
});

let requests: Array<{ url: string; method: string; body: Record<string, unknown> }> = [];
let answer: (method: string) => { status: number; body: unknown };
beforeEach(() => {
  toasts.length = 0;
  requests = [];
  answer = (method) => ({ status: 200, body: method === 'POST' ? { key: KEY(2), url: 'https://cdn.example.com/2.png' } : { ok: true } });
  vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => {
    const method = init.method ?? 'GET';
    requests.push({ url: String(url), method, body: JSON.parse(String(init.body ?? '{}')) });
    const { status, body } = answer(method);
    return new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

const contact = (id: string, title: string): PanelHomeCard => ({ id, type: 'contact', title: { en: title } });

function mount(start: PanelHomeCard[], props: Partial<HomeCardsEditorProps> = {}) {
  const lists: PanelHomeCard[][] = [];
  const out = { lists, last: () => lists.at(-1)! };
  function Live() {
    const [cards, setCards] = useState(start);
    return (
      <HomeCardsEditor
        workspaceId={WS} cards={cards} saved={start} allowed locales={['en']}
        articles={[{ slug: 'install', title: 'Install the widget' }, { slug: 'plans', title: 'Plans' }]} articlesFailed={false}
        kbEnabled chatEnabled
        onChange={(next) => { lists.push(next); setCards(next); }}
        {...props}
      />
    );
  }
  const view = render(<I18nProvider initialLocale="en" initialTranslations={en}><Live /></I18nProvider>);
  return { ...out, view };
}
const order = () => Array.from(document.querySelectorAll('[data-home-card]')).map((el) => el.getAttribute('data-home-card'));
async function add(type: string) {
  fireEvent.keyDown(document.querySelector('[data-add-card]')!, { key: 'Enter' });
  await waitFor(() => expect(document.querySelector(`[data-add-card-type="${type}"]`)).not.toBeNull());
  fireEvent.click(document.querySelector(`[data-add-card-type="${type}"]`)!);
  // The menu hands the focus back once it is closed.
  await waitFor(() => expect(document.querySelector('[role="menu"]')).toBeNull());
  await act(async () => { await new Promise((r) => setTimeout(r, 0)); });
}
const row = (id: string) => within(document.querySelector<HTMLElement>(`[data-home-card="${id}"]`)!);

describe('adding a card', () => {
  it('every type starts unfinished (never saved as it is) with an id the server takes', () => {
    for (const type of HOME_CARD_TYPES) {
      const card = newHomeCard(type, []);
      expect(card.id).toMatch(/^[a-z0-9-]{1,32}$/);
      expect(homeCardsProblem([card], WS), type).not.toBeNull();
    }
  });

  it('a contact card: said to be unfinished until its title is written, then the whole list is valid', async () => {
    const m = mount([]);
    expect(screen.getByText(C.empty)).toBeTruthy();
    await add('contact');
    expect(document.querySelector('[data-cards-unsaved]')!.textContent).toBe(C.notes.unfinished);
    expect(screen.getByText(C.problems.title_required)).toBeTruthy();
    fireEvent.change(screen.getByLabelText(C.fields.title), { target: { value: 'Ask us' } });
    expect(document.querySelector('[data-cards-unsaved]')).toBeNull();
    expect(cleanHomeCardsInput(m.last(), WS)).toMatchObject({ ok: true, value: [{ type: 'contact', title: { en: 'Ask us' } }] });
  });

  it('an article card is chosen from the published articles, found by title', async () => {
    const m = mount([]);
    await add('article');
    fireEvent.click(screen.getByRole('button', { name: C.fields.article }));
    const search = await screen.findByPlaceholderText(C.fields.searchArticle);
    fireEvent.change(search, { target: { value: 'instal' } });
    await waitFor(() => expect(document.querySelectorAll('[data-article]')).toHaveLength(1));
    fireEvent.click(document.querySelector('[data-article="install"]')!);
    expect(m.last()[0]).toMatchObject({ type: 'article', slug: 'install' });
    expect(homeCardsProblem(m.last(), WS)).toBeNull();
  });

  it('a video says whether it plays here or opens in a new tab, and marks a wrong address', async () => {
    mount([]);
    await add('video');
    const url = screen.getByLabelText(C.fields.video);
    fireEvent.change(url, { target: { value: 'https://example.com/a.mp4' } });
    expect(screen.getByText(C.fields.videoFile)).toBeTruthy();
    fireEvent.change(url, { target: { value: 'https://example.com/watch' } });
    expect(screen.getByText(C.fields.videoLink)).toBeTruthy();
    fireEvent.change(url, { target: { value: 'http://example.com/watch' } });
    expect(url.getAttribute('aria-invalid')).toBe('true');
    expect(screen.getByText(C.problems.invalid_url)).toBeTruthy();
    // A longer one stays whole and is refused: the field never cuts it into another address.
    const long = `https://example.com/watch?token=${'a'.repeat(310)}`;
    const max = (url as HTMLInputElement).maxLength;
    fireEvent.change(url, { target: { value: max >= 0 ? long.slice(0, max) : long } });
    expect((url as HTMLInputElement).value).toBe(long);
    expect(screen.getByText(C.problems.invalid_url).textContent).toContain('300');
    // A cover from another site would tell that site the visitor's page.
    expect(screen.getByText(C.fields.posterHint)).toBeTruthy();
  });

  it('four cards at most', () => {
    mount(['a', 'b', 'c', 'd'].map((id) => contact(id, id)));
    expect(document.querySelector('[data-add-card]')).toBeNull();
  });
});

describe('order and removal', () => {
  const three = () => ['a', 'b', 'c'].map((id) => contact(id, id));

  it('the buttons move a card, are off at the ends, and say where it went', () => {
    const m = mount(three());
    expect((row('a').getByRole('button', { name: 'Move card 1 up' }) as HTMLButtonElement).disabled).toBe(true);
    expect((row('c').getByRole('button', { name: 'Move card 3 down' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(row('a').getByRole('button', { name: 'Move card 1 down' }));
    expect(m.last().map((c) => c.id)).toEqual(['b', 'a', 'c']);
    expect(screen.getByText('Card moved to place 2')).toBeTruthy();
  });

  it('dragging the handle onto another card puts it there', () => {
    const m = mount(three());
    const dataTransfer = { setData: () => undefined, setDragImage: () => undefined, effectAllowed: '' };
    fireEvent.dragStart(document.querySelector('[data-home-card="c"] [data-card-handle]')!, { dataTransfer });
    fireEvent.dragOver(document.querySelector('[data-home-card="a"]')!, { dataTransfer });
    fireEvent.drop(document.querySelector('[data-home-card="a"]')!, { dataTransfer });
    expect(m.last().map((c) => c.id)).toEqual(['c', 'a', 'b']);
    expect(order()).toEqual(['c', 'a', 'b']);
  });

  it('a card is removed', () => {
    const m = mount(three());
    fireEvent.click(row('b').getByRole('button', { name: 'Remove card 2' }));
    expect(m.last().map((c) => c.id)).toEqual(['a', 'c']);
  });
});

describe('languages', () => {
  it('one text per language, the other languages\' kept; an emptied one is gone', () => {
    const m = mount([contact('a', 'Ask us')], { locales: ['fa', 'en', 'tr'] });
    fireEvent.click(screen.getByRole('button', { name: en.widgetCatalog.languages.fa }));
    const field = screen.getByLabelText(C.fields.title) as HTMLInputElement;
    expect(field.value).toBe('');
    // What a visitor of this language reads meanwhile.
    expect(field.placeholder).toBe('Ask us');
    fireEvent.change(field, { target: { value: 'از ما بپرسید' } });
    expect((m.last()[0] as { title: unknown }).title).toEqual({ en: 'Ask us', fa: 'از ما بپرسید' });
    fireEvent.change(screen.getByLabelText(C.fields.title), { target: { value: '' } });
    expect((m.last()[0] as { title: unknown }).title).toEqual({ en: 'Ask us' });
  });
});

describe('pictures', () => {
  const picture = (extra: object): PanelHomeCard => ({ id: 'p', type: 'image', alt: { en: 'A shop' }, ...extra } as PanelHomeCard);
  const file = (type = 'image/png', size = 10) => new File([new Uint8Array(size)], 'shop.png', { type });
  const choose = async (f: File) => {
    await act(async () => { fireEvent.change(document.querySelector('input[type="file"]')!, { target: { files: [f] } }); });
  };

  it('an upload puts the key on the card in the address\'s place, and shows the picture', async () => {
    const m = mount([picture({ image_url: 'https://other.example.com/a.png' })]);
    expect(screen.getByText(C.fields.remotePicture)).toBeTruthy();
    await choose(file());
    await waitFor(() => expect(m.lists.length).toBe(1));
    expect(requests[0]).toMatchObject({ method: 'POST', body: { contentType: 'image/png', fileName: 'shop.png' } });
    expect(requests[0].url).toContain(`/api/widget-settings/${WS}/home-image`);
    expect(m.last()[0]).toEqual({ id: 'p', type: 'image', alt: { en: 'A shop' }, image_key: KEY(2), image_src: 'https://cdn.example.com/2.png' });
    expect(document.querySelector<HTMLImageElement>('[data-card-picture] img')!.src).toBe('https://cdn.example.com/2.png');
    // What is stored is the key alone.
    const saved = cleanHomeCardsInput(m.last(), WS);
    expect(saved.ok && saved.value).toEqual([{ id: 'p', type: 'image', alt: { en: 'A shop' }, image_key: KEY(2) }]);
  });

  it('an uploaded picture given up before the save is deleted; a stored one is left to the save', async () => {
    mount([picture({ image_key: KEY(1), image_src: 'https://cdn.example.com/1.png' })]);
    await choose(file());
    await waitFor(() => expect(document.querySelector<HTMLImageElement>('[data-card-picture] img')!.src).toContain('2.png'));
    expect(requests.map((r) => r.method)).toEqual(['POST']);
    fireEvent.click(screen.getByRole('button', { name: C.fields.removePicture }));
    await waitFor(() => expect(requests.map((r) => r.method)).toEqual(['POST', 'DELETE']));
    expect(requests[1].body).toEqual({ key: KEY(2) });
  });

  it('a card removed while its picture travels: the picture is deleted, the card stays removed', async () => {
    let release: () => void = () => undefined;
    const held = new Promise<void>((r) => { release = r; });
    const plain = globalThis.fetch;
    vi.stubGlobal('fetch', async (url: string, init: RequestInit = {}) => { if (init.method === 'POST') await held; return plain(url, init); });
    const m = mount([picture({ image_url: 'https://other.example.com/a.png' })]);
    await choose(file());
    fireEvent.click(screen.getByRole('button', { name: 'Remove card 1' }));
    await act(async () => { release(); });
    await waitFor(() => expect(requests.map((r) => r.method)).toEqual(['POST', 'DELETE']));
    expect(m.last()).toEqual([]);
  });

  it('leaving the page with an unfinished list deletes what was uploaded for it; a list on its way keeps it', async () => {
    const m = mount([{ id: 'p', type: 'image', alt: {} } as PanelHomeCard]);
    await choose(file());
    await waitFor(() => expect(m.lists.length).toBe(1));
    m.view.unmount();
    expect(requests.map((r) => r.method)).toEqual(['POST', 'DELETE']);
    requests = [];
    const ok = mount([picture({ image_url: 'https://other.example.com/a.png' })]);
    await choose(file());
    await waitFor(() => expect(ok.lists.length).toBe(1));
    ok.view.unmount();
    expect(requests.map((r) => r.method)).toEqual(['POST']);
  });

  it('a file of another kind, too large or empty never leaves the browser; a refusal says why', async () => {
    mount([picture({ image_url: 'https://other.example.com/a.png' })]);
    await choose(file('image/svg+xml'));
    await choose(file('image/png', 2 * 1024 * 1024 + 1));
    await choose(file('image/png', 0));
    expect(requests).toEqual([]);
    answer = () => ({ status: 502, body: { error: 'upload_failed' } });
    await choose(file());
    await waitFor(() => expect(toasts).toHaveLength(4));
    expect(toasts.map((t) => t.description)).toEqual([C.errors.unsupported_image_type, C.errors.file_too_large, C.errors.empty_file, C.errors.upload_failed]);
  });
});

describe('what visitors do not see is said', () => {
  const article: PanelHomeCard = { id: 'a', type: 'article', slug: 'gone' };
  const note = () => document.querySelector('[data-card-note]')?.textContent;

  it.each([
    ['an article no longer published', [article], {}, C.notes.articleGone],
    ['the help center switched off', [article], { kbEnabled: false }, C.notes.helpOff],
    ['articles that could not be read', [article], { articles: undefined, articlesFailed: true }, C.notes.articlesFailed],
    ['no published article', [article], { articles: [] }, C.notes.noArticles],
    ['the chat switched off', [contact('c', 'Ask')], { chatEnabled: false }, C.notes.chatOff],
  ])('%s', (_name, cards, props, text) => {
    mount(cards as PanelHomeCard[], props as Partial<HomeCardsEditorProps>);
    expect(note()).toBe(text);
  });

  it('nothing is said while the articles load', () => {
    mount([article], { articles: undefined });
    expect(note()).toBeUndefined();
  });

  it('a plan without the cards: read only, with the removal of one or of all', () => {
    const m = mount([contact('c', 'Ask'), contact('d', 'Call')], { allowed: false });
    expect(screen.getByText(C.notes.locked)).toBeTruthy();
    const titles = screen.getAllByLabelText(C.fields.title) as HTMLInputElement[];
    expect(titles.map((el) => el.disabled)).toEqual([true, true]);
    expect(document.querySelector('[data-add-card]')).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'Remove card 1' }));
    expect((m.last() as Array<{ id: string }>).map((c) => c.id)).toEqual(['d']);
    fireEvent.click(screen.getByRole('button', { name: C.removeAll }));
    expect(m.last()).toEqual([]);
  });

  it('every reason the shared rule can give has words in every language', () => {
    // The type's own list, kept whole by the compiler.
    const problems: Record<NonNullable<ReturnType<typeof homeCardsProblem>>['problem'], true> = {
      not_a_list: true, too_many: true, too_large: true, invalid_type: true, invalid_id: true, duplicate_id: true, invalid_slug: true,
      invalid_url: true, invalid_image: true, invalid_flow: true, image_deleted: true, title_required: true, alt_required: true, text_too_long: true,
    };
    for (const locale of [en, fa, tr]) expect(Object.keys(locale.homeCards.problems).sort()).toEqual(Object.keys(problems).sort());
  });
});

describe('the measured reply time', () => {
  const now = () => document.querySelector('[data-reply-estimate-now]')?.textContent;
  const ok = { sample: 64, minSample: 20, windowDays: 28, minutes: 10, reason: 'ok' as const };
  const show = (props: Partial<Parameters<typeof ReplyEstimateSetting>[0]>) => {
    const onChange = vi.fn();
    render(
      <I18nProvider initialLocale="en" initialTranslations={en}>
        <ReplyEstimateSetting enabled={false} allowed ownText={null} estimate={ok} failed={false} onChange={onChange} {...props} />
      </I18nProvider>,
    );
    return onChange;
  };

  it.each([
    ['the figure and how many conversations it is from', {}, 'Now: about 10 minutes, from 64 conversations.'],
    ['an hour in words', { estimate: { ...ok, minutes: 60 } }, 'Now: about an hour, from 64 conversations.'],
    ['too few', { estimate: { ...ok, sample: 7, minutes: null, reason: 'too_few' } }, 'Not enough conversations yet (7 of 20): visitors see whether your team is online.'],
    ['too slow', { estimate: { ...ok, minutes: null, reason: 'too_slow' } }, 'Replies take too long to show a time (64 conversations): visitors see whether your team is online.'],
    ['could not be read', { estimate: { ...ok, minutes: null, reason: 'unavailable' } }, en.replyEstimate.unavailable],
    ['the request failed', { estimate: undefined, failed: true }, en.replyEstimate.unavailable],
    ['loading', { estimate: undefined }, en.replyEstimate.loading],
    ['the owner\'s own text wins', { ownText: 'Back soon' }, en.replyEstimate.ownText],
    ['a hidden line', { ownText: '' }, en.replyEstimate.hidden],
  ])('says: %s', (_name, props, text) => {
    show(props as Partial<Parameters<typeof ReplyEstimateSetting>[0]>);
    expect(now()).toBe(text);
  });

  it('is off until turned on, and cannot be without the plan\'s reply-time note', () => {
    const onChange = show({});
    const sw = screen.getByRole('switch', { name: en.replyEstimate.label });
    expect(sw.getAttribute('aria-checked')).toBe('false');
    fireEvent.click(sw);
    expect(onChange).toHaveBeenCalledWith(true);
    cleanup();
    show({ allowed: false, enabled: true });
    expect((screen.getByRole('switch') as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByRole('switch').getAttribute('aria-checked')).toBe('false');
    expect(now()).toBeUndefined();
  });
});
