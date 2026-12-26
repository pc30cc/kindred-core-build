/**
 * The visitor changes the widget's language in the page
 * (docs/visitor-widget/P2A.md §7), with the SHIPPED runtime.js,
 * runtime-lang.js, runtime-kb.js, the real renderers and the packs that ship:
 * where the selector is and when it is asked for, that everything on screen
 * speaks the new language, and that the visitor's session, conversation,
 * draft, file and pending message are exactly what they were.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { boot, click, flush, resetWindow, typeInto, type ApiAnswer, type BootOptions, type Dict, type Harness } from './coreFeaturesHarness';
import { VISITOR_LANGUAGES, visitorLanguage } from '../../../shared/visitorLanguages';
import { chatPackOf } from '../../../shared/visitorLanguagePack';
import { chatPackScript, readPack, readWidgetWords } from '../../../scripts/build/widgetLocales.mjs';

beforeEach(() => { vi.useRealTimers(); resetWindow(); localStorage.clear(); });
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); localStorage.clear(); });

const RENDERERS = ['default', 't1', 't2'] as const;
type RendererId = (typeof RENDERERS)[number];
const CDN = 'https://cdn.test/widget/';
const reference = readWidgetWords();
const OFFERED = ['fa', 'en', 'de', 'ar'];
const BUILT_IN = ['en', 'fa', 'tr'];
const packOf = (id: string) => readPack(id) as Record<string, Record<string, string>>;
const core = (id: string): Record<string, string> => (BUILT_IN.includes(id) ? reference.core[id] : packOf(id).core);

/** The file a switch loads, as the build writes it. */
function packScript(file: string): string {
  const language = VISITOR_LANGUAGES.find((l) => l.file === file)!;
  const { id, dir, intl } = language;
  return chatPackScript(id, BUILT_IN.includes(id) ? { dir, intl, core: reference.core[id] } : chatPackOf(readPack(id), language));
}
const languageConfig = (id: string, offered = OFFERED) => {
  const { dir, intl, file } = visitorLanguage(id)!;
  return {
    id, dir, intl,
    options: offered.map((o) => { const l = visitorLanguage(o)!; return { id: l.id, name: l.name, dir: l.dir }; }),
    packUrl: `${CDN}runtime-i18n-${file}.12345678.js`,
    styleUrl: `${CDN}runtime-lang.12345678.css`,
  };
};
/** What GET /config says in `id`, as far as a language goes, plus keys a switch must leave alone. */
const configIn = (id: string): Dict => ({
  enabled: true, locale: id, widgetLanguage: id, language: languageConfig(id),
  welcomeMessage: `welcome ${id}`, launcherText: `launcher ${id}`,
  availability: { state: 'online', labels: { online: `online ${id}`, offline: `offline ${id}` } },
  teamMembers: [{ name: `Sara ${id}`, avatar: null, online: true }],
  aiAgent: { visitorFacing: true }, features: { chat: false, knowledgeBase: false }, templateId: 'other', workspaceId: 'other',
});

function start(renderer: RendererId, opts: BootOptions & { from?: string; answer?: (id: string) => ApiAnswer | Promise<ApiAnswer> } = {}): Harness {
  const { from = 'fa', answer, ...rest } = opts;
  if (!BUILT_IN.includes(from)) new Function(packScript(visitorLanguage(from)!.file)).call(window);
  return boot({
    renderer, pack: packScript, ...rest,
    config: {
      ...configIn(from), templateId: renderer, workspaceId: 'ws-test', aiAgent: { visitorFacing: false }, features: { chat: true, knowledgeBase: true },
      modules: { lang: `${CDN}runtime-lang.12345678.js` }, ...rest.config,
    },
    api: (u, init) => rest.api?.(u, init) ?? (u.includes('/api/widget/config?')
      ? (answer ?? ((id) => ({ body: configIn(id) })))(new URL(u).searchParams.get('ui_language')!) : undefined),
  });
}
const links = (h: Harness) => Array.from(h.shadow.querySelectorAll<HTMLLinkElement>('link[data-gs-lang]'));
const styled = async (h: Harness) => { await flush(20); links(h).at(-1)!.dispatchEvent(new Event('load')); await flush(5); };
const selector = (h: Harness) => h.q('.gs-lang');
const button = (h: Harness) => h.q<HTMLButtonElement>('.gs-lang-btn')!;
const pick = async (h: Harness, id: string) => { click(button(h)); click(h.q(`.gs-lang-list [data-lang="${id}"]`)); await flush(30); await new Promise((r) => setTimeout(r, 70)); };
const configReads = (h: Harness) => h.fetches.filter((u) => u.includes('/api/widget/config?')).map((u) => new URL(u).searchParams.get('ui_language'));
const composer = (h: Harness) => h.q<HTMLTextAreaElement>('[data-msg-input]')!;
/** Every text and label in the panel, in one string (the selector's own names aside). */
const said = (root: Element) => {
  const copy = root.cloneNode(true) as Element;
  copy.querySelectorAll('.gs-lang, [class="sr-only"][role="status"]').forEach((n) => n.remove());
  const out = [copy.textContent || ''];
  copy.querySelectorAll('*').forEach((el) => ['aria-label', 'title', 'placeholder', 'alt', 'data-tip'].forEach((a) => { if (el.getAttribute(a)) out.push(el.getAttribute(a)!); }));
  return out.join('\n');
};
const PERSIAN = /[\u0600-\u06ff]/;

for (const renderer of RENDERERS) {
  describe(renderer, () => {
    it('nothing to choose: nothing is asked for and home has no selector', async () => {
      const h = boot({ renderer });
      await flush(40);
      expect(h.scripts.filter((s) => /runtime-(lang|i18n)/.test(s))).toEqual([]);
      expect(links(h)).toEqual([]);
      expect(selector(h)).toBeNull();
      expect(configReads(h)).toEqual([]);
      expect(h.runtime.__test.language).toBeNull();
    });

    it('one line at the end of home, with its stylesheet, once home is drawn in an open panel', async () => {
      const h = start(renderer, { open: false });
      await flush(20);
      expect(h.scripts.filter((s) => s.includes('runtime-lang'))).toEqual([]);
      h.runtime.open();
      await flush(20);
      expect(h.scripts.filter((s) => s.includes('runtime-lang'))).toHaveLength(1);
      expect(selector(h), 'waits for its stylesheet').toBeNull();
      await styled(h);
      const node = selector(h)!;
      expect(node.parentElement!.classList.contains('wy-home-scroll')).toBe(true);
      expect(node.parentElement!.lastElementChild).toBe(node);
      expect(button(h).textContent).toBe('فارسی');
      h.runtime.setTab('list'); await flush(20);
      expect(selector(h)).toBeNull();
      h.runtime.setTab('home'); await flush(20);
      expect(selector(h), 'the same one').toBe(node);
    });

    it('its file does not come: no control', async () => {
      const h = start(renderer, { lang: 'fail' });
      await styled(h);
      await flush(20);
      expect(selector(h)).toBeNull();
      expect(h.q('.wy-home-scroll')).not.toBeNull();
    });

    it('a language chosen as the panel opens: the opening\'s own focus, 300 ms on, does not take the visitor\'s', async () => {
      // The fakes answer in a few ticks: the pick is over well before it.
      const late: Array<() => void> = [];
      const real = globalThis.setTimeout;
      vi.spyOn(globalThis, 'setTimeout').mockImplementation(((fn: () => void, ms?: number, ...rest: unknown[]) => {
        if (ms === 300) { late.push(fn); return 0; }
        return real(fn, ms, ...rest);
      }) as unknown as typeof setTimeout);
      const h = start(renderer);
      await styled(h);
      await pick(h, 'de');
      expect(h.shadow.activeElement).toBe(button(h));
      expect(late.length).toBeGreaterThan(0);
      late.forEach((fn) => fn());
      expect(h.shadow.activeElement).toBe(button(h));
    });

    it('Persian to German: every word of home, the frame, the list and Help, and its direction', async () => {
      const h = start(renderer, {
        conversations: [{ id: 'c1', status: 'open' }],
        kb: { categories: [{ id: 'k1', name: 'Cat', article_count: 1 }], articles: [{ slug: 'a', title: 'Article', excerpt: '', category_id: 'k1' }] },
        config: { workspaceName: 'Shop', brandName: 'Shop' },
      });
      await styled(h);
      h.runtime.setTab('home'); await flush(20);
      await pick(h, 'de');
      expect(h.q('.gs-lang-note')!.textContent).toBe('');
      expect(configReads(h)).toEqual(['de']);
      expect(h.panel.getAttribute('dir')).toBe('ltr');
      expect(h.panel.lang).toBe('de');
      expect(button(h).textContent).toBe('Deutsch');
      expect(h.shadow.activeElement).toBe(button(h));
      expect(h.shadow.textContent).toContain(core('de').langChanged);
      expect(localStorage.getItem('gs:lang:ws-test')).toBe('de');
      expect(h.languageChanges()).toBe(1);
      const frame = (h.env().config as Dict);
      expect([frame.locale, frame.welcomeMessage, frame.launcherText]).toEqual(['de', 'welcome de', 'launcher de']);
      // Only the language's keys of the answer are taken.
      expect([frame.workspaceId, frame.templateId, (frame.features as Dict).chat]).toEqual(['ws-test', renderer, true]);
      for (const tab of ['home', 'list', 'help', 'chat']) {
        h.runtime.setTab(tab);
        await flush(30);
        expect(said(h.panel), `${tab} says nothing in Persian`).not.toMatch(PERSIAN);
      }
      expect(composer(h).getAttribute('placeholder')).toBeTruthy();
    });

    it('two colleagues of one name keep their own faces, and one without a name is called as the language does', async () => {
      const team = (word: string) => [
        { name: 'Ali', avatar: 'https://cdn.test/one.png', online: true },
        { name: 'Ali', avatar: 'https://cdn.test/two.png', online: true },
        { name: word, avatar: 'https://cdn.test/three.png', online: true },
      ];
      const h = start(renderer, {
        from: 'en', config: { teamMembers: team('Operator') },
        answer: (id) => ({ body: { ...configIn(id), teamMembers: team('اپراتور') } }),
      });
      await styled(h);
      const faces = () => Array.from(h.body.querySelectorAll('img')).map((i) => /(one|two|three)\.png/.exec(i.src)?.[1]).filter(Boolean);
      const before = faces();
      expect(before.slice(0, 2)).toEqual(['one', 'two']);
      await pick(h, 'fa');
      expect(h.panel.lang).toBe('fa');
      expect(faces()).toEqual(before);
      expect(said(h.panel)).not.toContain('Operator');
    });

    it('a refused file says why in the language spoken now', async () => {
      const h = start(renderer, { config: { attachments: { enabled: true, maxSizeMb: 1, allowedMimes: ['image/png'] } } });
      await flush(20);
      h.runtime.setTab('chat'); await flush(30);
      const input = h.q<HTMLInputElement>('input[type="file"]')!;
      const choose = async (file: File) => {
        Object.defineProperty(input, 'files', { configurable: true, value: [file] });
        input.dispatchEvent(new Event('change', { bubbles: true }));
        await flush(20);
      };
      const why = () => h.q('[data-attach-sub]')!.textContent;
      const words = (id: string, key: string, what: string) => core(id)[key].replace(/\{(types|size)\}/, what);
      await choose(new File(['x'], 'note.exe', { type: 'application/x-msdownload' }));
      expect(why()).toBe(words('fa', 'typeNotAllowedList', 'PNG'));
      h.runtime.__test.language!.pick('de'); await flush(40);
      expect(why()).toBe(words('de', 'typeNotAllowedList', 'PNG'));
      await choose(new File([new Uint8Array(1024 * 1024 + 1)], 'big.png', { type: 'image/png' }));
      expect(why()).toBe(words('de', 'tooLargeMax', `1 ${core('de').sizeMB}`));
      h.runtime.__test.language!.pick('fa'); await flush(40);
      expect(why()).toBe(words('fa', 'tooLargeMax', `۱ ${core('fa').sizeMB}`));
    });

    it('there and back is the widget it was', async () => {
      const h = start(renderer, { config: { workspaceName: 'Shop', brandName: 'Shop' } });
      await styled(h);
      h.runtime.setTab('chat'); await flush(30);
      h.runtime.setTab('home'); await flush(30);
      const before = said(h.panel);
      const markup = h.panel.outerHTML;
      await pick(h, 'ar');
      expect(h.panel.getAttribute('dir')).toBe('rtl');
      expect(said(h.panel)).not.toBe(before);
      await pick(h, 'en');
      expect(h.panel.getAttribute('dir')).toBe('ltr');
      expect(said(h.panel)).not.toMatch(PERSIAN);
      await pick(h, 'fa');
      expect(said(h.panel)).toBe(before);
      expect(h.panel.querySelectorAll('*').length).toBe(new DOMParser().parseFromString(markup, 'text/html').querySelectorAll('body *').length - 1);
      expect(localStorage.getItem('gs:lang:ws-test')).toBe('fa');
    });

    it('the visitor, their conversation and what they wrote stay; the thread is in the new language', async () => {
      const h = start(renderer, {
        realtime: true, conversations: [{ id: 'c1', status: 'open' }], hint: { tab: 'chat', conversationId: 'c1' },
        history: { c1: [{ id: 'm1', sender: 'visitor', body: 'hello there', created_at: '2026-12-25T08:00:00Z' }, { id: 'm2', sender: 'agent', body: 'hi, how can we help', created_at: '2026-12-25T08:01:00Z' }] },
        config: { workspaceName: 'Shop', brandName: 'Shop' },
      });
      await flush(40);
      typeInto(composer(h), 'half a sent');
      const field = composer(h);
      const subscribed = [...h.subscriptions];
      const posts = h.posts.length;
      h.runtime.__test.language!.pick('de');
      await flush(40);
      expect(h.panel.lang).toBe('de');
      expect(composer(h)).toBe(field);
      expect(field.value).toBe('half a sent');
      expect(h.body.textContent).toContain('hello there');
      expect(h.body.textContent).toContain('hi, how can we help');
      expect(h.subscriptions).toEqual(subscribed);
      expect(h.posts.length, 'nothing is sent').toBe(posts);
      expect(said(h.panel)).not.toMatch(PERSIAN);
      h.runtime.__test.setConnectionState('online');
      h.runtime.__test.send('one more');
      await flush(10);
      expect(h.posts.filter((p) => p.url === 'chat:sendMessage')).toHaveLength(1);
      const chat = h.runtime.__test.chatState() as unknown as { conversationId?: string };
      expect(chat.conversationId ?? 'c1').toBe('c1');
    });
  });
}


describe('a switch that waits, fails or comes too late', () => {
  const notes = (h: Harness) => h.q('.gs-lang-note')!.textContent;

  it('says it is busy until the answer is in, and asks for the language file once', async () => {
    let answer: (() => void) | undefined;
    const h = start('t2', { answer: (id) => new Promise((res) => { answer = () => res({ body: configIn(id) }); }) });
    await styled(h);
    await pick(h, 'de');
    expect(button(h).getAttribute('aria-busy')).toBe('true');
    expect(h.panel.lang).toBe('fa');
    answer!(); await flush(30);
    expect(button(h).getAttribute('aria-busy')).toBe('false');
    expect(h.panel.lang).toBe('de');
    await pick(h, 'fa'); answer!(); await flush(30);
    await pick(h, 'de'); answer!(); await flush(30);
    expect(h.scripts.filter((x) => x.includes('runtime-i18n-')).map((x) => x.slice(CDN.length))).toEqual(['runtime-i18n-de.12345678.js']);
  });

  it('two quick picks: the last one is spoken, whichever answers first', async () => {
    const held: Record<string, () => void> = {};
    const h = start('t1', { answer: (id) => new Promise((res) => { held[id] = () => res({ body: configIn(id) }); }) });
    await styled(h);
    const language = h.runtime.__test.language!;
    language.pick('de'); language.pick('ar');
    await flush(5);
    held.ar(); await flush(30);
    expect(h.panel.lang).toBe('ar');
    held.de(); await flush(30);
    expect(h.panel.lang).toBe('ar');
    expect(language.current).toBe('ar');
    expect(localStorage.getItem('gs:lang:ws-test')).toBe('ar');
    expect(h.languageChanges()).toBe(1);
  });

  it('a request that never answers: after 15 seconds the list is there again, and says it did not work', async () => {
    let late: (() => void) | undefined;
    let held = true;
    const h = start('t2', { answer: (id) => (held ? new Promise((res) => { late = () => res({ body: configIn(id) }); }) : { body: configIn(id) }) });
    await styled(h);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    h.runtime.__test.language!.pick('de');
    await vi.advanceTimersByTimeAsync(14_000);
    expect(button(h).getAttribute('aria-busy')).toBe('true');
    await vi.advanceTimersByTimeAsync(1_500);
    vi.useRealTimers();
    expect(button(h).getAttribute('aria-busy')).toBe('false');
    expect(notes(h)).toBe(core('fa').langFailed);
    // The answer that comes after all changes nothing any more; another pick does.
    late!(); await flush(30);
    expect(h.panel.lang).toBe('fa');
    held = false;
    await pick(h, 'ar');
    expect(h.panel.lang).toBe('ar');
    expect(notes(h)).toBe('');
  });

  const failures: Array<[string, BootOptions & { answer?: (id: string) => ApiAnswer }]> = [
    ['/config fails', { answer: () => ({ status: 503 }) }],
    ['the language is not offered any more', { answer: () => ({ body: configIn('en') }) }],
    ['the language file does not come', { pack: 'fail' }],
    ['the language file is on another origin', { answer: (id) => ({ body: { ...configIn(id), language: { ...languageConfig(id), packUrl: 'https://evil.test/widget/runtime-i18n-de.12345678.js' } } }) }],
    ['the file came without its language', { pack: () => '' }],
  ];
  for (const [name, opts] of failures) {
    it(`${name}: the widget keeps its language and says so`, async () => {
      const h = start('default', opts);
      await styled(h);
      const before = said(h.panel);
      await pick(h, 'de');
      expect(notes(h)).toBe(core('fa').langFailed);
      expect(button(h).getAttribute('aria-busy')).toBe('false');
      expect(said(h.panel)).toBe(before);
      expect(h.panel.lang).toBe('fa');
      expect(localStorage.getItem('gs:lang:ws-test')).toBeNull();
      expect(h.scripts.some((x) => x.includes('evil.test'))).toBe(false);
      expect(h.languageChanges()).toBe(0);
    });
  }

  it('a site that refuses storage: the switch works all the same', async () => {
    const h = start('t2');
    await styled(h);
    vi.spyOn(Storage.prototype, 'setItem').mockImplementation(() => { throw new Error('denied'); });
    await pick(h, 'de');
    expect(h.panel.lang).toBe('de');
    expect(notes(h)).toBe('');
  });

  it('the open list is not taken away by a repaint of home; the repaint comes when it closes', async () => {
    const h = start('t1');
    await styled(h);
    button(h).click();
    const scroller = h.q('.wy-home-scroll');
    h.runtime.refreshIdentity(); await flush(20);
    expect(h.q('.wy-home-scroll')).toBe(scroller);
    expect(h.shadow.activeElement!.getAttribute('data-lang')).toBe('fa');
    h.shadow.activeElement!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }));
    await flush(20);
    expect(h.q('.wy-home-scroll')).not.toBe(scroller);
    expect(h.shadow.activeElement).toBe(button(h));
    expect(h.runtime.isOpen()).toBe(true);
  });

  it('a list opened while the panel is still opening stays open: the focus the panel gives itself does not close it', async () => {
    const h = start('default', { open: false });
    h.runtime.open();
    await styled(h);
    button(h).click();
    await new Promise((r) => setTimeout(r, 400));
    expect(button(h).getAttribute('aria-expanded')).toBe('true');
    expect(h.shadow.activeElement!.getAttribute('data-lang')).toBe('fa');
  });

  it('`ctx.language.open()` shows the list from any view', async () => {
    const h = start('t2');
    await flush(20);
    h.runtime.setTab('help'); await flush(20);
    h.runtime.__test.language!.open();
    await styled(h);
    expect(h.panel.getAttribute('data-view')).toBe('home');
    expect(h.q<HTMLElement>('.gs-lang-frame')!.hidden).toBe(false);
  });
});

describe('what the visitor is in the middle of', () => {
  it('a file ready to send, and a message on its way: the same ones, once', async () => {
    let answered: ((a: ApiAnswer) => void) | undefined;
    const h = start('t2', {
      chat: 'real', config: { attachments: { enabled: true, maxSizeMb: 10, allowedMimes: ['text/plain'] }, workspaceName: 'Shop', brandName: 'Shop' },
      api: (u, init) => (init?.method === 'POST' && /\/api\/widget\/message(\?|$)/.test(u) ? new Promise((res) => { answered = res; }) : undefined),
    });
    await flush(20);
    h.runtime.setTab('chat'); await flush(30);
    h.runtime.__test.setConnectionState('online');
    h.runtime.__test.send('on its way');
    await flush(10);
    const sent = () => h.posts.filter((p) => /\/api\/widget\/message(\?|$)/.test(p.url));
    expect(sent()).toHaveLength(1);
    const rows = () => Array.from(h.body.querySelectorAll('.msg-row')).filter((r) => r.textContent!.includes('on its way')).length;
    expect(rows()).toBe(1);
    const file = new File(['text'], 'note.txt', { type: 'text/plain' });
    const input = h.q<HTMLInputElement>('input[type="file"]')!;
    Object.defineProperty(input, 'files', { configurable: true, value: [file] });
    input.dispatchEvent(new Event('change', { bubbles: true }));
    await flush(20);
    expect(h.q('[data-attach-name]')!.textContent).toBe('note.txt');
    const uploads = h.fetches.filter((u) => u.includes('/attachments/')).length;
    h.runtime.__test.language!.pick('de'); await flush(40);
    expect(h.panel.lang).toBe('de');
    expect(h.q('[data-attach-name]')!.textContent).toBe('note.txt');
    expect(h.q('[data-attach-name]')!.closest<HTMLElement>('[hidden]')).toBeNull();
    expect(h.fetches.filter((u) => u.includes('/attachments/')).length).toBe(uploads);
    expect(sent()).toHaveLength(1);
    expect(rows()).toBe(1);
    answered!({ body: { conversation_id: 'c9', message: { id: 'm9', body: 'on its way', sender: 'visitor', client_message_id: sent()[0].body.client_message_id } } });
    await flush(20);
    expect(rows()).toBe(1);
    expect(sent()).toHaveLength(1);
    expect(said(h.panel)).not.toMatch(PERSIAN);
  });

  it('a message says which language the widget speaks, and only while there are visitor languages', async () => {
    const bodies = async (h: Harness) => {
      await flush(20);
      h.runtime.setTab('chat'); await flush(30);
      h.runtime.__test.setConnectionState('online');
      h.runtime.__test.send('12345');
      await flush(10);
      return h.posts.filter((p) => /\/api\/widget\/message(\?|$)/.test(p.url)).map((p) => p.body);
    };
    const h = start('default', { chat: 'real', from: 'en' });
    await flush(20);
    h.runtime.__test.language!.pick('fa'); await flush(40);
    expect((await bodies(h)).map((b) => b.ui_language)).toEqual(['fa']);
    const plain = await bodies(boot({ renderer: 'default', chat: 'real' }));
    expect(plain).toHaveLength(1);
    expect(plain[0]).not.toHaveProperty('ui_language');
  });

  it('a voice message being recorded is not cut off: no switch until it is done', async () => {
    const h = start('t1', { media: true, config: { attachments: { enabled: true, voiceNotesEnabled: true, allowedMimes: [] } } });
    await flush(20);
    h.runtime.setTab('chat'); await flush(30);
    click(h.q('[data-mic-btn]')); await flush(10);
    expect(h.q('.is-recording')).not.toBeNull();
    h.runtime.__test.language!.pick('de'); await flush(30);
    expect(configReads(h)).toEqual([]);
    expect(h.q('.is-recording')).not.toBeNull();
    click(h.q('[data-rec-cancel]')); await flush(10);
    h.runtime.__test.language!.pick('de'); await flush(30);
    expect(h.panel.lang).toBe('de');
  });

  it('a call goes on in the same surface, its controls named in the new language', async () => {
    const h = start('default', { config: { workspaceName: 'Shop', brandName: 'Shop' } });
    await flush(20);
    h.runtime.__test.callSurface({ phase: 'connected', kind: 'audio', operatorName: 'Sara', startedAt: Date.now() });
    await flush(10);
    const surface = h.q('[data-call-surface]')!;
    const labels = () => Array.from(surface.querySelectorAll('[aria-label]')).map((e) => e.getAttribute('aria-label')!);
    expect(labels().join(' ')).toMatch(PERSIAN);
    h.runtime.__test.language!.pick('de'); await flush(30);
    expect(h.q('[data-call-surface]')).toBe(surface);
    expect(labels().length).toBeGreaterThan(0);
    expect(labels().join(' ')).not.toMatch(PERSIAN);
    expect(surface.textContent).not.toMatch(PERSIAN);
  });
});

describe('a page in a pack language', () => {
  for (const renderer of RENDERERS) {
    it(`${renderer}: German from the first paint, then Persian without a trace of it`, async () => {
      const h = start(renderer, { from: 'de', config: { workspaceName: 'Shop', brandName: 'Shop' } });
      await styled(h);
      expect(h.panel.getAttribute('dir')).toBe('ltr');
      for (const tab of ['home', 'list', 'help', 'chat']) {
        h.runtime.setTab(tab); await flush(20);
        const text = said(h.panel);
        for (const key of ['start', 'homeWelcome', 'newConversation', 'typeMessage'].filter((k) => core('en')[k] && core('en')[k] !== core('de')[k])) expect(text).not.toContain(core('en')[key]);
      }
      h.runtime.setTab('home'); await flush(20);
      await pick(h, 'fa');
      expect(h.panel.getAttribute('dir')).toBe('rtl');
      expect(h.panel.lang).toBe('fa');
      expect(said(h.panel)).toMatch(PERSIAN);
      expect((h.env().config as { intl: string }).intl).toBe('fa-IR');
    });
  }
});
