/**
 * The workspace's own texts follow the visitor's language in the page
 * (docs/visitor-widget/P2D.md §5.6), with the SHIPPED runtime.js, the modules
 * and the real renderers: English to German to Persian and back leaves no
 * text of another language, a refused switch changes none, a topic pressed in
 * German is sent in German and opens its page, and the departments and the
 * smart messages are those of the language spoken now.
 *
 * @vitest-environment jsdom
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, type ApiAnswer, type BootOptions, type Dict, type Harness } from './coreFeaturesHarness';
import { visitorLanguage } from '../../../shared/visitorLanguages';
import { chatPackOf } from '../../../shared/visitorLanguagePack';
import { chatPackScript, readPack, readWidgetWords } from '../../../scripts/build/widgetLocales.mjs';

beforeEach(() => { vi.useRealTimers(); resetWindow(); localStorage.clear(); sessionStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); sessionStorage.clear(); });

const CDN = 'https://cdn.test/widget/';
const OFFERED = ['en', 'de', 'fa'];
const reference = readWidgetWords();
const packScript = (file: string) => {
  const language = visitorLanguage(file)!;
  const { id, dir, intl } = language;
  return chatPackScript(id, id === 'de' ? chatPackOf(readPack('de'), language) : { dir, intl, core: reference.core[id] });
};
const PAGE: Record<string, string> = { en: 'https://shop.example/en', de: 'https://shop.example/de', fa: 'https://shop.example/fa' };
const DEPARTMENTS = ['sales', 'support'];
const caps = { chat: true, audio: false, video: false };

/** GET /config in `id`: each text of the workspace ends in its language, `·de·`. */
const configIn = (id: string): Dict => {
  const own = (text: string) => `${text}·${id}·`;
  const { dir, intl, file } = visitorLanguage(id)!;
  return {
    enabled: true, locale: id, widgetLanguage: 'auto',
    language: {
      id, dir, intl, options: OFFERED.map((o) => { const l = visitorLanguage(o)!; return { id: l.id, name: l.name, dir: l.dir }; }),
      packUrl: `${CDN}runtime-i18n-${file}.12345678.js`, styleUrl: `${CDN}runtime-lang.12345678.css`,
    },
    welcomeMessage: own('welcome'), launcherText: own('launcher'), replyTimeText: own('reply'), placeholderText: own('write'),
    offlineMessage: own('away'), fab: { icon: 'orb', label: own('fab') },
    availability: { state: 'online', offline_message: own('away'), labels: { online: own('on'), offline: own('off'), own: { online: own('on'), offline: own('off') } } },
    homeCards: [{ id: 'c1', type: 'contact', title: own('card'), text: own('body') }],
    templateOptions: {
      topics: [{ label: own('order'), icon: 'truck' }, { label: own('demo'), icon: 'clock', url: PAGE[id] }],
      askExamples: [own('question')], homeTopics: true,
    },
    smart: { rules: [{ id: 'r1', content_config: { default_locale: id, locales: { [id]: { title: own('smart'), body: own('hello'), cta_label: '' } } } }] },
    aiAgent: { visitorFacing: false, handoffPrechatMessageLocalized: { [id]: own('handoff') } },
    teamMembers: [], features: { chat: true, knowledgeBase: false },
  };
};
const list = (id: string): ApiAnswer => ({
  body: { mode: 'multi', channel: 'chat', default_department_id: null, visible_departments: DEPARTMENTS.map((d) => ({ id: d, name: `${d}·${id}·`, capabilities: caps, online: true })) },
});
const localeOf = (url: string) => new URL(url).searchParams.get('locale');

async function start(renderer: BootOptions['renderer'], opts: BootOptions & { from?: string; config?: Dict; answer?: (id: string) => ApiAnswer | Promise<ApiAnswer> } = {}): Promise<Harness> {
  const { from = 'en', answer, ...rest } = opts;
  if (from === 'de') new Function(packScript('de')).call(window);
  const first = configIn(from);
  const h = boot({
    renderer, pack: packScript, ...rest,
    config: {
      ...first, templateId: renderer, workspaceId: 'ws-test',
      modules: { lang: `${CDN}runtime-lang.12345678.js`, home: `${CDN}runtime-home.12345678.js` }, homeStyleUrl: `${CDN}runtime-home.12345678.css`, loaderVersion: 'v9',
      ...rest.config,
    },
    api: (u, init) => rest.api?.(u, init) ?? (u.includes('/api/widget/config?')
      ? (answer ?? ((id) => ({ body: configIn(id) })))(new URL(u).searchParams.get('ui_language')!)
      : u.includes('/departments/visible') ? { body: { mode: 'general', visible_departments: [], default_department_id: null } } : undefined),
  });
  await flush(20);
  await new Promise((r) => setTimeout(r, 340));
  await flush(20);
  h.shadow.querySelectorAll('link[data-gs-home]').forEach((l) => l.dispatchEvent(new Event('load')));
  await flush(5);
  h.runtime.__test.setConnectionState('online');
  return h;
}
async function speak(h: Harness, id: string): Promise<void> {
  h.runtime.__test.language!.pick(id);
  await flush(40);
  await new Promise((r) => setTimeout(r, 70));
}
/** The languages of the workspace's texts on screen: text, labels, placeholders, data. */
const marks = (h: Harness) => [...new Set(h.panel.outerHTML.match(/·(en|de|fa)·/g) ?? [])].map((m) => m.slice(1, -1));
/** The page's own configuration, which Core, the renderer and the smart engine read. */
const live = (h: Harness) => h.env().config as Dict;
const composer = (h: Harness) => h.q<HTMLTextAreaElement>('[data-msg-input]')!;
const sent = (h: Harness) => h.posts.filter((p) => p.url === 'chat:sendMessage').map((p) => p.body.text);
const chip = (h: Harness, label: string) => Array.from(h.body.querySelectorAll<HTMLElement>('[data-topic]')).find((c) => c.getAttribute('data-topic') === label)!;

describe.each(['default', 't1', 't2'] as const)('%s', (renderer) => {
  it('English, German, Persian, English in one page: home and the chat hold the workspace\'s texts in the language spoken, and no other', async () => {
    const h = await start(renderer);
    expect(marks(h)).toEqual(['en']);
    for (const id of ['de', 'fa', 'en']) {
      await speak(h, id);
      expect(h.panel.lang).toBe(id);
      expect(marks(h), `home in ${id}`).toEqual([id]);
      expect(h.body.textContent).toContain(`card·${id}·`);
      h.runtime.setTab('chat');
      await flush(30);
      expect(composer(h).placeholder).toContain(`·${id}·`);
      expect(marks(h), `the chat in ${id}`).toEqual([id]);
      h.runtime.setTab('home');
      await flush(30);
    }
  });

  it('the placeholder changes under what is being typed', async () => {
    const h = await start(renderer);
    h.runtime.setTab('chat');
    await flush(20);
    typeInto(composer(h), 'half a sent');
    await speak(h, 'de');
    expect(composer(h).value).toBe('half a sent');
    expect(composer(h).placeholder).toContain('·de·');
    expect(composer(h).getAttribute('aria-label') ?? '·de·').toContain('·de·');
  });

  it('a switch that is refused leaves every text as it was', async () => {
    const h = await start(renderer, { answer: () => ({ status: 503, body: {} }) });
    const before = JSON.stringify(live(h));
    expect(before).toContain('handoff·en·');
    await speak(h, 'de');
    expect(h.panel.lang).toBe('en');
    expect(marks(h)).toEqual(['en']);
    expect(JSON.stringify(live(h))).toBe(before);
  });

  it('a topic pressed in German sends the German; one with a page opens the German\'s', async () => {
    const h = await start(renderer, { conversations: [] });
    await speak(h, 'de');
    h.runtime.setTab('chat');
    await flush(30);
    const opened = vi.spyOn(window, 'open').mockReturnValue(null);
    click(chip(h, 'demo·de·'));
    await flush(10);
    expect(opened.mock.calls.map((c) => c[0])).toEqual([PAGE.de]);
    expect(sent(h)).toEqual([]);
    click(chip(h, 'order·de·'));
    await flush(20);
    expect(sent(h)).toEqual(['order·de·']);
  });
});

describe('departments', () => {
  const requests = (h: Harness) => h.fetches.filter((u) => u.includes('/departments/visible')).map(localeOf);
  const names = (h: Harness) => Array.from(h.body.querySelectorAll('.dept-option')).map((o) => o.textContent!.match(/\w+·\w+·/)?.[0]);

  it('are asked for in the language spoken, and again on a switch; the old names stay until the new ones are here', async () => {
    let release!: (a: ApiAnswer) => void;
    const h = await start('default', { api: (u) => (!u.includes('/departments/visible') ? undefined : localeOf(u) === 'de' ? new Promise<ApiAnswer>((r) => { release = r; }) : list(localeOf(u)!)) });
    h.runtime.setTab('chat');
    await flush(30);
    expect(names(h)).toEqual(['sales·en·', 'support·en·']);
    await speak(h, 'de');
    expect(names(h)).toEqual(['sales·en·', 'support·en·']);
    release(list('de'));
    await flush(30);
    expect(names(h)).toEqual(['sales·de·', 'support·de·']);
    expect(requests(h)).toEqual(['en', 'de']);
  });

  it('an answer in the language before comes too late to be shown', async () => {
    const held: Record<string, (a: ApiAnswer) => void> = {};
    const h = await start('default', { api: (u) => (u.includes('/departments/visible') ? new Promise<ApiAnswer>((r) => { held[localeOf(u)!] = r; }) : undefined) });
    h.runtime.setTab('chat');
    await flush(30);
    expect(Object.keys(held)).toEqual(['en']);
    await speak(h, 'de');
    held.de(list('de'));
    await flush(30);
    held.en(list('en'));
    await flush(30);
    expect(names(h)).toEqual(['sales·de·', 'support·de·']);
    expect(sessionStorage.getItem('gs:dept:ws-test')).not.toContain('·en·');
  });

  it('kept for the tab in another language, they are asked for again; in the same one they are not', async () => {
    const kept = (lang: string) => sessionStorage.setItem('gs:dept:ws-test', JSON.stringify({ modes: { chat: { ...(list('en').body as Dict), lang, at: Date.now() } }, selectedId: null }));
    for (const [lang, asked] of [['de', ['en']], ['en', []]] as const) {
      resetWindow();
      sessionStorage.clear();
      kept(lang);
      const h = await start('default', { api: (u) => (u.includes('/departments/visible') ? list(localeOf(u)!) : undefined) });
      h.runtime.setTab('chat');
      await flush(30);
      expect(requests(h), lang).toEqual(asked);
      expect(names(h)).toEqual(['sales·en·', 'support·en·']);
    }
  });
});

it('the smart rules the engine holds and the hand-over\'s line change in place', async () => {
  const h = await start('default');
  const rules = (live(h).smart as { rules: Array<Dict> }).rules;
  const [rule] = rules;
  await speak(h, 'de');
  expect((live(h).smart as { rules: unknown }).rules).toBe(rules);
  expect(rules[0]).toBe(rule);
  expect(JSON.stringify(rule)).toContain('hello·de·');
  expect(JSON.stringify(rule)).not.toContain('·en·');
  expect(live(h).aiAgent).toEqual({ visitorFacing: false, handoffPrechatMessageLocalized: { de: 'handoff·de·' } });
});

describe('the help center', () => {
  const article = (id: string) => ({ slug: 'a', title: `title·${id}·`, excerpt: `short·${id}·`, category_id: 'k1' });
  /** Every answer in the language it is asked for in; `read`: what was asked, in order. */
  function helpIn(read: string[], held?: (url: string, answer: ApiAnswer) => ApiAnswer | Promise<ApiAnswer>) {
    return (u: string): ApiAnswer | Promise<ApiAnswer> | undefined => {
      const kind = /\/api\/widget\/kb\/(\w+)/.exec(u)?.[1];
      if (!kind) return undefined;
      const id = localeOf(u)!;
      read.push(`${kind} ${id}`);
      const answer: ApiAnswer = { body: kind === 'categories' ? { categories: [{ id: 'k1', name: `orders·${id}·`, description: `about·${id}·`, article_count: 1 }], articles: [article(id)], article_total: 1 }
        : kind === 'article' ? { article: { ...article(id), content: `<p>body·${id}·</p>` } }
          : { results: [{ ...article(id), id: 'a' }] } };
      return held ? held(u, answer) : answer;
    };
  }
  const settings = { features: { chat: true, knowledgeBase: true } };

  it.each(['default', 't1', 't2'] as const)('%s: the article that was left open is read in the new language', async (renderer) => {
    const read: string[] = [];
    const h = await start(renderer, { config: settings, api: helpIn(read) });
    h.runtime.setTab('help', 'a');
    await flush(40);
    expect(h.body.textContent).toContain('body·en·');
    h.runtime.setTab('home');
    await flush(20);
    await speak(h, 'de');
    h.runtime.setTab('help');
    await flush(40);
    expect(h.body.textContent).toContain('body·de·');
    expect(marks(h)).toEqual(['de']);
    expect(read.filter((r) => r.startsWith('article '))).toEqual(['article en', 'article de']);
  });

  it('a category that was left open keeps its place, under its new name', async () => {
    const read: string[] = [];
    const h = await start('t2', { config: settings, api: helpIn(read) });
    h.runtime.setTab('help');
    await flush(40);
    click(h.body.querySelector<HTMLElement>('[data-kb-category="k1"]')!);
    await flush(20);
    expect(h.body.textContent).toContain('orders·en·');
    h.runtime.setTab('home');
    await speak(h, 'de');
    h.runtime.setTab('help');
    await flush(40);
    expect(h.body.textContent).toContain('orders·de·');
    expect(marks(h)).toEqual(['de']);
  });

  it('results on screen are searched again in the new language', async () => {
    const read: string[] = [];
    const d = await start('t2', { config: settings, api: helpIn(read) });
    d.runtime.setTab('help');
    await flush(40);
    typeInto(d.q<HTMLInputElement>('[data-kb-search]')!, 'short');
    await new Promise((r) => setTimeout(r, 450));
    await flush(40);
    expect(d.body.textContent).toContain('title·en·');
    d.runtime.setTab('home');
    await speak(d, 'fa');
    d.runtime.setTab('help');
    await flush(40);
    expect(read.filter((r) => r.startsWith('search '))).toEqual(['search en', 'search fa']);
    expect(marks(d)).toEqual(['fa']);
  });

  const search = async (h: Harness, words: string) => {
    typeInto(h.q<HTMLInputElement>('[data-kb-search]')!, words);
    await new Promise((r) => setTimeout(r, 450));
    await flush(40);
  };

  it.each(['t1', 't2'] as const)('%s: the same words searched again after a switch are asked again in the new language, and once', async (renderer) => {
    const read: string[] = [];
    const h = await start(renderer, { config: settings, api: helpIn(read) });
    h.runtime.setTab('help');
    await flush(40);
    await search(h, 'short');
    expect(h.body.textContent).toContain('title·en·');
    await search(h, '');
    h.runtime.setTab('home');
    await speak(h, 'de');
    h.runtime.setTab('help');
    await flush(40);
    await search(h, 'short');
    expect(h.body.textContent).toContain('title·de·');
    expect(marks(h)).toEqual(['de']);
    await search(h, '');
    await search(h, 'short');
    expect(read.filter((r) => r.startsWith('search '))).toEqual(['search en', 'search de']);
  });

  it('results on their way when the language changes are not painted, nor kept, as the new one\'s', async () => {
    const read: string[] = [];
    let late: (() => void) | undefined;
    const h = await start('t2', {
      config: settings,
      api: helpIn(read, (u, answer) => (u.includes('/search') && localeOf(u) === 'en' ? new Promise<ApiAnswer>((r) => { late = () => r(answer); }) : answer)),
    });
    h.runtime.setTab('help');
    await flush(40);
    await search(h, 'short');
    expect(h.fetches.filter((u) => u.includes('/search')).map(localeOf)).toEqual(['en']);
    h.runtime.setTab('home');
    await speak(h, 'de');
    h.runtime.setTab('help');
    await flush(20);
    late!();
    await flush(60);
    expect(h.body.textContent).toContain('title·de·');
    expect(marks(h)).toEqual(['de']);
  });

  it('the articles offered over the composer are asked for again in the new language, a late answer of the old one dropped', async () => {
    new Function(readFileSync(resolve(process.cwd(), 'public/widget/presentation-t2-x.js'), 'utf8')).call(window);
    new Function(readFileSync(resolve(process.cwd(), 'public/widget/runtime-late.js'), 'utf8')).call(window);
    const asked: string[] = [];
    let hold: ((a: ApiAnswer) => void) | null = null;
    let holding = false;
    const offered = (id: string): ApiAnswer => ({ body: { results: [{ slug: 'a', title: `offer·${id}·`, snippet: '', matches: [], readingMinutes: 1 }] } });
    const h = await start('t2', {
      config: settings, conversations: [],
      api: (u) => {
        if (!u.includes('/kb-suggest')) return helpIn([])(u);
        asked.push(localeOf(u)!);
        return holding ? new Promise<ApiAnswer>((r) => { hold = r; }) : offered(localeOf(u)!);
      },
    });
    const pause = async () => { await new Promise((r) => setTimeout(r, 470)); await flush(20); };
    const tray = () => h.q('[data-composer-zone] > [data-kb-suggest]')?.textContent ?? '';
    h.runtime.setTab('chat');
    await flush(30);
    typeInto(composer(h), 'delivery');
    await pause();
    expect(tray()).toContain('offer·en·');
    await speak(h, 'de');
    expect(tray()).not.toContain('·en·');
    await pause();
    expect(tray()).toContain('offer·de·');
    expect(asked).toEqual(['en', 'de']);
    // Nothing on screen yet, the German answer on its way.
    holding = true;
    typeInto(composer(h), 'delivery time');
    await pause();
    const german = hold!;
    holding = false;
    await speak(h, 'fa');
    german(offered('de'));
    await flush(20);
    expect(tray()).not.toContain('·de·');
    await pause();
    expect(tray()).toContain('offer·fa·');
    expect(asked).toEqual(['en', 'de', 'de', 'fa']);
  });

  it('a list that was asked for in the language before is not kept as the new one', async () => {
    const read: string[] = [];
    let late: (() => void) | undefined;
    const h = await start('default', {
      config: settings,
      api: helpIn(read, (u, answer) => (u.includes('/categories') && localeOf(u) === 'en' ? new Promise<ApiAnswer>((r) => { late = () => r(answer); }) : answer)),
    });
    await speak(h, 'de');
    late!();
    await flush(40);
    h.runtime.setTab('help');
    await flush(40);
    expect(read.at(-1)).toBe('categories de');
    expect(marks(h)).toEqual(['de']);
  });
});
