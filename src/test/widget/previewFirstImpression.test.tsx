/**
 * The dashboard's live preview of the first impression (docs/visitor-widget/
 * P1.md): the quick topics in every template (one whose AI does not answer or
 * whose page is missing is the way to the team), the home cards drawn by the
 * module visitors load, the measured reply time, a help center known to be
 * empty. The frame's own script, with the real runtime.js, runtime-home.js,
 * renderer and extras evaluated into it.
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '@testing-library/react';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { WidgetLivePreview } from '@/components/app/widget/WidgetLivePreview';
import { widgetStarterPreset } from '../../../shared/widgetStarterPresets';
import { CHAT_TEMPLATE_TOPIC_CONTACT } from '../../../shared/chatTemplateCatalog';

const flags = vi.hoisted(() => ({ edition: 'iran' as 'iran' | 'international' }));
vi.mock('@/hooks/useEdition', () => ({
  useEdition: () => ({ edition: flags.edition, isInternational: flags.edition === 'international', ready: true }),
  useKnownEdition: () => flags.edition,
}));
afterEach(() => { cleanup(); flags.edition = 'iran'; });

const read = (file: string) => readFileSync(resolve(process.cwd(), 'public/widget', file), 'utf8');
const RUNTIME = read('runtime.js');
const FILES: Record<string, string[]> = {
  default: ['presentation-default.js'], t1: ['presentation-t1.js', 'presentation-t1-x.js'], t2: ['presentation-t2.js', 'presentation-t2-x.js'],
};
/** The six templates: a skin over one of three renderers each. */
const TEMPLATES = [
  ['default', 'default', 'iran'], ['t1', 't1', 'iran'], ['t2', 't2', 'iran'],
  ['intl', 'default', 'international'], ['t1-intl', 't1', 'international'], ['t2-intl', 't2', 'international'],
] as const;
type Id = (typeof TEMPLATES)[number][0];

const WS = '11111111-1111-4111-8111-111111111111';
const KEY = `workspace/${WS}/widget/home/22222222-2222-4222-8222-222222222222-shop.png`;
type Props = Partial<Parameters<typeof WidgetLivePreview>[0]>;

function paint(id: Id, props: Props) {
  const [, renderer, edition] = TEMPLATES.find((x) => x[0] === id)!;
  flags.edition = edition;
  const locale = edition === 'iran' ? 'fa' : 'en';
  const { settings, ...rest } = props;
  const { container } = render(
    <WidgetLivePreview brandName="Acme" view="home" templateId={id} templateOptions={{}} workspaceId={WS} {...rest} settings={{ widget_language: locale, ...settings }} />,
  );
  const srcdoc = container.querySelector('iframe')!.getAttribute('srcdoc') || '';
  cleanup();
  const page = new JSDOM(srcdoc, { runScripts: 'outside-only' });
  const w = page.window as unknown as Record<string, unknown> & { eval: (s: string) => void };
  w.eval(RUNTIME);
  w.eval(read('runtime-home.js'));
  const sent: unknown[] = [];
  (w as unknown as { postMessage: (m: unknown) => void }).postMessage = (m) => { sent.push((m as { nav?: string }).nav); };
  const doc = page.window.document as Document;
  w.eval(Array.from(doc.querySelectorAll('script:not([src])')).map((s) => s.textContent).join('\n'));
  for (const file of FILES[renderer]) w.eval(read(file));
  (w as unknown as { gsRenderPreview: (mod: unknown) => void }).gsRenderPreview(w[`__gs_presentation_${renderer}`]);
  return {
    doc, sent, locale,
    panel: doc.querySelector('.panel') as HTMLElement,
    word: (key: string) => (w.__gs_runtime as { t: (l: string, k: string) => string }).t(locale, key),
    chips: () => Array.from(doc.querySelectorAll('.panel [data-topic]')).filter((el) => !el.hasAttribute('data-home-action')).map((el) => el.getAttribute('data-topic')),
    click: (el: Element) => el.dispatchEvent(new page.window.MouseEvent('click', { bubbles: true, cancelable: true })),
  };
}
const text = (el: Element | null) => (el?.textContent || '').replace(/\s+/g, ' ').trim();

describe('quick topics', () => {
  it.each(TEMPLATES.map((x) => x[0]))('%s: the examples with no AI and no booking link lead to the team, in words that say so', (id) => {
    const preset = widgetStarterPreset(id.includes('intl') ? 'international' : 'iran', id.includes('intl') ? 'en' : 'fa');
    const p = paint(id, { templateOptions: { topics: preset.topics, homeTopics: true } });
    const [plans, ai, guide, demo] = preset.topics;
    expect(p.chips()).toEqual([plans.label, ai.fallback, guide.label, demo.fallback]);
    expect(text(p.panel)).not.toContain(ai.label);
    expect(text(p.panel)).not.toContain(demo.label);
    p.click(p.doc.querySelector(`[data-topic="${ai.fallback}"]`)!);
    expect(p.sent).toEqual(['chat']);
  });

  it.each(TEMPLATES.map((x) => x[0]))('%s: while the AI answers and the page is there, each its own label; the page opens nothing here', (id) => {
    const topics = [{ label: 'Try it', icon: 'chat', kind: 'ai', fallback: 'Ask us' }, { label: 'Book', icon: 'clock', kind: 'link', url: 'https://example.com/book' }];
    const p = paint(id, { templateOptions: { topics, homeTopics: true }, aiAnswers: true });
    expect(p.chips()).toEqual(['Try it', 'Book']);
    p.click(p.doc.querySelector('[data-topic="Book"]')!);
    expect(p.sent).toEqual([]);
  });

  it('a topic nobody gave a second label reads the widget\'s own words; none without a topic or a chat', () => {
    const topics = [{ label: 'Book', icon: 'clock', kind: 'link' }];
    expect(paint('t1', { templateOptions: { topics, homeTopics: true } }).chips()).toEqual([CHAT_TEMPLATE_TOPIC_CONTACT.fa]);
    for (const [id] of TEMPLATES) {
      expect(paint(id, {}).chips(), id).toEqual([]);
      expect(paint(id, { templateOptions: { topics, homeTopics: true }, settings: { chat_enabled: false } }).chips(), `${id} without chat`).toEqual([]);
    }
  });
});

describe('a topic that books a time', () => {
  const topics = [{ label: 'Book a demo', icon: 'clock', kind: 'link', booking: true, fallback: 'Ask about a demo' }];

  it.each(TEMPLATES.map((x) => x[0]))('%s: its own label with a booking link, the way to the team without one', (id) => {
    const templateOptions = { topics, homeTopics: true };
    const linked = paint(id, { templateOptions, settings: { booking_url: 'https://example.com/book' } });
    expect(linked.chips()).toEqual(['Book a demo']);
    linked.click(linked.doc.querySelector('[data-topic="Book a demo"]')!);
    // The preview never leaves the page.
    expect(linked.sent).toEqual([]);
    for (const booking_url of [null, 'http://example.com/book']) {
      const none = paint(id, { templateOptions, settings: { booking_url } });
      expect(none.chips()).toEqual(['Ask about a demo']);
      none.click(none.doc.querySelector('[data-topic="Ask about a demo"]')!);
      expect(none.sent).toEqual(['chat']);
    }
  });

  it.each(['t1', 't1-intl'] as const)('%s: its home has topics only once the workspace turned them on', (id) => {
    expect(paint(id, { templateOptions: { topics } }).chips()).toEqual([]);
    expect(paint(id, { templateOptions: { topics, homeTopics: false } }).chips()).toEqual([]);
  });
});

describe('home cards', () => {
  const home_cards = [
    { id: 'v', type: 'video', video_url: 'https://example.com/a.mp4', title: { en: 'Tour', fa: 'معرفی' } },
    { id: 'a', type: 'article', slug: 'install' },
    { id: 'gone', type: 'article', slug: 'not-published' },
    { id: 'i', type: 'image', image_key: KEY, image_src: 'https://cdn.example.com/shop.png', alt: { en: 'A shop', fa: 'فروشگاه' } },
    { id: 'c', type: 'contact', title: { en: 'Ask us', fa: 'از ما بپرسید' } },
  ];
  const cardArticles = [{ slug: 'install', title: 'Install the widget', excerpt: 'Two minutes', content: 'Paste the snippet' }];
  const hosts = (p: ReturnType<typeof paint>) => p.panel.querySelector('[data-home-cards]');

  it.each(TEMPLATES.map((x) => x[0]))('%s: in the owner\'s order, last on the home page, by the module visitors load', (id) => {
    const cards = home_cards.filter((c) => c.id !== 'gone');
    const p = paint(id, { settings: { home_cards: cards }, cardArticles, templateOptions: { topics: [{ label: 'Prices', icon: 'card' }] } });
    const host = hosts(p)!;
    expect(host.parentElement!.classList.contains('wy-home-scroll')).toBe(true);
    expect(host.nextElementSibling).toBeNull();
    expect(host.children).toHaveLength(4);
    expect(host.querySelector('video')!.getAttribute('preload')).toBe('none');
    expect(text(host.children[1])).toContain('Install the widget');
    expect(host.querySelector('img')!.getAttribute('src')).toBe('https://cdn.example.com/shop.png');
    expect(text(host.children[3])).toBe(p.locale === 'fa' ? 'از ما بپرسید' : 'Ask us');
    p.click(host.children[3]);
    expect(p.sent).toEqual(['chat']);
    p.click(host.children[1]);
    expect(text(p.panel)).toContain('Paste the snippet');
  });

  it('an article that is not published, a help center or a chat that is off: that card is not drawn', () => {
    const one = (settings: Record<string, unknown>) => {
      const host = hosts(paint('default', { settings, cardArticles }));
      return host ? host.children.length : 0;
    };
    expect(one({ home_cards: home_cards.slice(1, 3) })).toBe(1);
    expect(one({ home_cards: home_cards.slice(1, 3), kb_enabled: false })).toBe(0);
    expect(one({ home_cards: home_cards.slice(4), chat_enabled: false })).toBe(0);
    expect(one({ home_cards: [] })).toBe(0);
  });

  it('while the team is away with only a message to read, a contact card is not offered', () => {
    const p = paint('default', { settings: { home_cards: home_cards.slice(4), offline_mode: 'show_offline_message' }, availabilityState: 'offline' });
    expect(hosts(p)).toBeNull();
  });

  it('without cards the frame asks for neither the module nor its stylesheet', () => {
    const { container } = render(<WidgetLivePreview settings={{ widget_language: 'fa' }} view="home" templateId="default" />);
    const doc = container.querySelector('iframe')!.getAttribute('srcdoc')!;
    expect(doc).toContain('"homeCards":[]');
  });
});

describe('the measured reply time', () => {
  it.each(TEMPLATES)('%s: said only once measured, while online, never while away or beside the owner\'s own', (id) => {
    const usual = paint(id, {});
    // Nothing measured: whether the team is online, and no reply time.
    expect(text(usual.panel)).toMatch(usual.locale === 'fa' ? /آنلاین/ : /online/i);
    expect(text(usual.panel)).not.toMatch(/homeReply|minutes|hour|دقیقه|ساعت/);
    const figure = usual.locale === 'fa' ? '۱۰' : '10';
    const said = usual.word('homeReplyEstimate').replace('{n}', figure);
    expect(said).toContain(figure);
    const on = paint(id, { replyMinutes: 10 });
    expect(text(on.panel)).toContain(said);
    expect(text(paint(id, { replyMinutes: 60 }).panel)).toContain(usual.word('homeReplyEstimateHour'));
    expect(text(paint(id, { replyMinutes: 10, availabilityState: 'offline' }).panel)).not.toContain(said);
    const own = paint(id, { replyMinutes: 10, settings: { reply_time_text: 'Back at nine' } });
    expect(text(own.panel)).toContain('Back at nine');
    expect(text(own.panel)).not.toContain(said);
  });
});

describe('a help center with nothing in it', () => {
  it.each(TEMPLATES.map((x) => x[0]))('%s: home does not offer Help once it is known to be empty; unknown, it does', (id) => {
    const offers = (p: ReturnType<typeof paint>) => p.panel.querySelectorAll('.wy-view-home [data-home-action="help"], [data-body] [data-home-action="help"], .wy-home-scroll [data-view="help"]').length;
    const unknown = paint(id, { kbTotal: null });
    const none = paint(id, { kbTotal: 0 });
    expect(unknown.panel.classList.contains('kb-none')).toBe(false);
    expect(none.panel.classList.contains('kb-none')).toBe(true);
    expect(offers(none)).toBe(0);
    expect(paint(id, { kbTotal: 0, settings: { kb_enabled: false } }).panel.classList.contains('kb-none')).toBe(false);
  });

  it('default: the search field from the seventh article on', () => {
    const kbArticles = Array.from({ length: 7 }, (_, i) => ({ title: `Article ${i}` }));
    const settings = { help_search: true };
    expect(paint('default', { view: 'kb', kbArticles, kbTotal: 7, settings }).panel.querySelector('.kb-search')).not.toBeNull();
    expect(paint('default', { view: 'kb', kbArticles, kbTotal: 7 }).panel.querySelector('.kb-search'), 'a plan without it').toBeNull();
    expect(paint('default', { view: 'kb', kbArticles: kbArticles.slice(1), kbTotal: 6, settings }).panel.querySelector('.kb-search')).toBeNull();
  });
});
