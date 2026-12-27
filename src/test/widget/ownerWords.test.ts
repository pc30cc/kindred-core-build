/**
 * The status labels and the offline message the owner wrote in the
 * visitor's language stand where a template shows its built-in ones (the
 * SHIPPED runtime.js and every template), and an owner who wrote none sees
 * no change. What the owner wrote reads by its own first letter in every
 * language of the widget.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { boot, flush, resetWindow, win, type BootOptions, type Dict, type Harness } from './coreFeaturesHarness';
import { VISITOR_LANGUAGES } from '../../../shared/visitorLanguages';
import { chatPackOf, type VisitorLanguagePackFile } from '../../../shared/visitorLanguagePack';
import { chatPackScript, readPack } from '../../../scripts/build/widgetLocales.mjs';

const RENDERERS = ['default', 't1', 't2'] as const;
type Name = (typeof RENDERERS)[number];
const FSI = '\u2068';
const PDI = '\u2069';
const ON = 'Shop is open';
const OFF = 'Shop is closed';
const BACK = 'Back on Saturday at 9.';

const at = () => new Date().toISOString();
function start(renderer: Name, state: 'online' | 'offline', own: boolean, over: Dict = {}, more: Partial<BootOptions> = {}) {
  const { availability, ...config } = over as { availability?: Dict };
  return boot({
    renderer,
    config: {
      locale: 'en',
      ...config,
      availability: {
        state, offline_mode: 'capture_message', next_open_at: null,
        labels: { online: 'We are online', offline: 'We are offline', ...(own ? { own: { online: ON, offline: OFF } } : {}) },
        offline_message: own ? BACK : '',
        ...availability,
      },
    },
    conversations: [{ id: 'c1', status: 'open' }],
    history: { c1: [{ id: 'v-1', role: 'visitor', sender_type: 'visitor', text: 'Hello', time: at() }] },
    ...more,
  });
}
const text = (h: Harness) => (h.panel.textContent || '').replace(/[\u2068\u2069]/g, '');
const count = (s: string, part: string) => s.split(part).length - 1;
/** The panel's text without the hidden line for screen readers, which always said the label. */
const seen = (h: Harness) => {
  const copy = h.panel.cloneNode(true) as HTMLElement;
  copy.querySelectorAll('.sr-only').forEach((e) => e.remove());
  return copy.textContent || '';
};
async function chat(h: Harness) {
  await flush(30);
  h.runtime.open();
  h.runtime.__test.openConversation('c1');
  await flush(30);
}

beforeEach(resetWindow);
afterEach(() => { vi.restoreAllMocks(); });

describe('the owner\'s own status labels', () => {
  it.each(['t1', 't2'] as const)('%s: the offline label is the status word of the home page and the chat', async (renderer) => {
    const h = start(renderer, 'offline', true);
    await flush(30);
    h.runtime.open();
    await flush(10);
    expect(count(seen(h), OFF)).toBeGreaterThan(0);
    await chat(h);
    expect(h.q('[data-chat-header]')!.querySelector('.sr-only')).toBeTruthy();
    const head = h.q('[data-chat-header]')!.cloneNode(true) as HTMLElement;
    head.querySelectorAll('.sr-only').forEach((e) => e.remove());
    expect(head.textContent).toContain(OFF);
  });

  it.each(['t1', 't2'] as const)('%s: the online label too', async (renderer) => {
    const h = start(renderer, 'online', true);
    await flush(30);
    h.runtime.open();
    await flush(10);
    if (renderer === 't2') h.runtime.setTab('home');
    await flush(10);
    expect(seen(h)).toContain(ON);
  });

  it('default shows the offline label only where it shows a status word: with the offline message alone', async () => {
    const quiet = start('default', 'offline', true, { availability: { offline_mode: 'show_offline_message' } });
    await flush(30);
    quiet.runtime.open();
    await flush(10);
    expect(seen(quiet)).toContain(OFF);
    resetWindow();
    const h = start('default', 'offline', true);
    await flush(30);
    h.runtime.open();
    await flush(10);
    expect(seen(h)).not.toContain(OFF);
  });

  it.each(RENDERERS)('%s: with nothing written, the server\'s built-in labels change no word', async (renderer) => {
    const h = start(renderer, 'offline', false);
    await flush(30);
    h.runtime.open();
    await flush(10);
    expect(seen(h)).not.toContain('We are offline ');
    expect(h.env().config).toMatchObject({ words: {} });
    expect((h.env().t as (k: string) => string)('availOffline')).toBe("We're offline");
  });
});

describe('the owner\'s own offline message', () => {
  it.each(['t1', 't2'] as const)('%s: takes the place of the built-in away sentence in the chat', async (renderer) => {
    const h = start(renderer, 'offline', true);
    await chat(h);
    expect(h.q(renderer === 't1' ? '.ban b' : '.away > span:last-child')!.textContent).toContain(BACK);
    expect(count(text(h), BACK)).toBe(1);
  });

  it.each(RENDERERS)('%s: the leave-a-message form says it once', async (renderer) => {
    // t1 and t2 draw the form when the thread's own away reply cannot load.
    const h = start(renderer, 'offline', true, {}, { conversations: [], history: {}, late: 'fail' });
    await flush(30);
    h.runtime.setTab('chat');
    await flush(30);
    expect(h.q('[data-fb="message"]')).toBeTruthy();
    expect(count(text(h), BACK)).toBe(1);
    // And the words are whole again after the form.
    expect((h.env().config as { words: Dict }).words.awayT).toBe(BACK);
  });

  // The language's file brings the template's sentence: the form's title is
  // that one, never English, with the owner's message said under it, and as
  // well when the month's chats are used up (t2 draws it with the team online).
  it.each(['t1', 't2'] as const)('%s: over the form stands the sentence of the visitor\'s language, in every pack', async (renderer) => {
    const packs = VISITOR_LANGUAGES.filter((l) => !['en', 'fa', 'tr'].includes(l.id));
    expect(packs).toHaveLength(17);
    for (const { id, dir, intl } of packs) {
      const pack = readPack(id) as VisitorLanguagePackFile;
      for (const full of [false, true]) {
        resetWindow();
        new Function(chatPackScript(id, chatPackOf(pack, { dir, intl }))).call(window);
        const h = start(renderer, full && renderer === 't2' ? 'online' : 'offline', true,
          { locale: id, language: { id, dir, intl }, availability: full ? { quota_full: true } : {} }, { conversations: [], history: {}, late: 'fail' });
        await flush(12);
        h.runtime.setTab('chat');
        await flush(12);
        expect(h.q('[data-fb="message"]')).toBeTruthy();
        const title = h.q(renderer === 't1' ? '.ban b' : '.away > span:last-child')!;
        expect(`${id}: ${title.firstChild!.textContent}`).toBe(`${id}: ${pack[renderer].awayT}`);
        expect(count(text(h), full ? pack.core.quotaFullIntro : BACK)).toBe(1);
      }
    }
  }, 60_000);
});

describe('what the owner wrote reads by its own first letter', () => {
  const FA = 'به فروشگاه کاوه خوش آمدید!';
  const EN = 'Welcome to Kaveh!';
  const isolated = (t: string) => `${FSI}${t}${PDI}`;

  it.each(RENDERERS)('%s: a text of the other direction in the widget\'s own lines, in isolates; one of its direction as it is', async (renderer) => {
    for (const [locale, other, same] of [['en', FA, EN], ['tr', FA, EN], ['fa', EN, FA]]) {
      resetWindow();
      const h = start(renderer, 'offline', false, { locale, replyTimeText: other, availability: { offline_message: other, labels: { own: { offline: same } } } });
      await flush(20);
      const config = h.env().config as { replyTimeText: string; words: Dict };
      expect(config.replyTimeText).toBe(isolated(other));
      expect(config.words).toMatchObject({ awayT: isolated(other), away: same });
    }
  });

  it('line by line, once, and only by a letter: digits and marks have no direction', async () => {
    start('default', 'online', false);
    await flush(5);
    const own = (win.__gs_runtime as { ownText: (t: string, l: string) => string }).ownText;
    expect(own(`${FA}\n${EN}\n24/7 ✨\n`, 'en')).toBe(`${isolated(FA)}\n${EN}\n24/7 ✨\n`);
    expect(own(own(FA, 'tr'), 'tr')).toBe(isolated(FA));
    expect(own('۹ صبح تا ۵', 'fa')).toBe('۹ صبح تا ۵');
    expect(own('9 - 17 hafta içi!', 'fa-IR')).toBe(isolated('9 - 17 hafta içi!'));
    expect(own('', 'fa')).toBe('');
  });

  it.each(RENDERERS)('%s: the welcome is handed over as written (its block takes its own direction)', async (renderer) => {
    const h = start(renderer, 'online', false, { welcomeMessage: FA }, { conversations: [], history: {} });
    await flush(30);
    h.runtime.setTab('chat');
    await flush(20);
    const bubble = h.q('.welcome-bubble');
    if (renderer === 'default') h.runtime.setTab('home');
    await flush(10);
    expect((renderer === 'default' ? h.q('.home-welcome') : bubble)!.textContent).toBe(FA);
  });

  it('the blocks that are the owner\'s text alone, by their own paragraphs: in the panel, the bubble beside the launcher and its card', () => {
    const css = readFileSync('public/widget/runtime.css', 'utf8');
    expect(css).toContain('.home-welcome, .smart-title, .smart-body, .smart-cta, .prechat-privacy__text { unicode-bidi: plaintext; }');
    expect(css).toContain('.welcome-bubble { unicode-bidi: plaintext; text-align: start; }');
    expect(readFileSync('public/widget/smart-engine.js', 'utf8')).toContain('.smart-nudge .smart-title,.smart-nudge .smart-body,.smart-nudge .smart-cta{unicode-bidi:plaintext;}');
    expect(readFileSync('public/widget/loader.js', 'utf8')).toContain('.gs-fab-label span{unicode-bidi:plaintext;}');
  });
});
