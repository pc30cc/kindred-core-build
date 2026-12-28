/**
 * The printed conversation (docs/visitor-widget/P6.md §8), with the SHIPPED
 * runtime-print.js: its document, piece by piece, and what becomes of it. What
 * is asserted is read out of the frame the module makes. How it comes out on
 * paper (its pages, its faces, the text of the PDF) is
 * e2e/widgetChatPrint.spec.ts, in a real browser.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { ChatExport, ChatExportRow } from '../../../../shared/widgetControls';
import { CONTROL_WORDS } from '../../../../shared/widgetControlsWords';

type Win = Record<string, unknown>;
const w = window as unknown as Win;
const MODULE = readFileSync(resolve(process.cwd(), 'public/widget/runtime-print.js'), 'utf8');
const SHEETS: Array<[string, string]> = [['https://cdn.test/print.abc.css', 'https://cdn.test/print.css'], ['https://cdn.test/fonts.abc.css', '']];
const frames = () => Array.from(document.querySelectorAll<HTMLIFrameElement>('iframe[data-gs-print]'));
const docOf = () => frames()[0].contentDocument!;
const wait = (ms = 0) => new Promise((r) => setTimeout(r, ms));

const paper = (over: Win = {}): Win => ({
  words: CONTROL_WORDS.en, locale: 'en', dir: 'ltr', dates: 'en-US', name: 'Nilufar', you: 'You', ai: 'AI assistant',
  system: (r: { kind: string; meta: { agent_name?: string } }) => (r.kind === 'routing_agent_joined' ? `${r.meta.agent_name} joined the conversation` : ''), sheets: SHEETS, ...over,
});
const at = (day: number, hour: number, minute = 0) => new Date(2026, 11, day, hour, minute).toISOString();
const row = (who: 'visitor' | 'team' | 'ai', text: string, over: Partial<ChatExportRow> = {}): ChatExportRow => ({ at: at(26, 9), who, name: null, text, file: null, ...over } as ChatExportRow);
const export_ = (rows: ChatExportRow[], over: Partial<ChatExport> = {}): ChatExport => ({ started_at: at(26, 9), ended_at: null, truncated: false, rows, ...over });

interface Run { said: string[]; printed: number; titles: string[]; doc: Document }
/** Printed, with each stylesheet answering as `sheets` says; the browser's window is `print`. */
async function run(chatOf: ChatExport, over: { paper?: Win; sheets?: (href: string) => 'load' | 'error' | 'never'; print?: (at: Window) => void } = {}): Promise<Run> {
  const out: Run = { said: [], printed: 0, titles: [], doc: null as unknown as Document };
  const add = document.body.appendChild.bind(document.body);
  const spy = vi.spyOn(document.body, 'appendChild').mockImplementation(((node: HTMLIFrameElement) => {
    const made = add(node);
    if (node.tagName === 'IFRAME') {
      const win = node.contentWindow as unknown as Win & Window;
      const doc = win.document;
      win.print = () => { out.printed += 1; out.titles.push(document.title); out.doc = doc; over.print?.(win); };
      Object.defineProperty(doc, 'fonts', { configurable: true, value: { ready: Promise.resolve() } });
      const answered = new WeakSet<Element>();
      const look = new (win as unknown as { MutationObserver: typeof MutationObserver }).MutationObserver(() => {
        doc.querySelectorAll('link').forEach((l) => {
          if (answered.has(l)) return;
          answered.add(l);
          const how = over.sheets?.(l.href) ?? 'load';
          if (how !== 'never') setTimeout(() => l.dispatchEvent(new Event(how)), 0);
        });
      });
      look.observe(doc.head, { childList: true });
    }
    return made;
  }) as never);
  const { create } = w.__gs_mod_print as { create: (p: Win) => { print: (c: ChatExport, done: (what: string) => void) => void } };
  create({ ...paper(), ...over.paper }).print(chatOf, (what) => out.said.push(what));
  for (let i = 0; i < 40 && !out.said.length; i++) await wait(5);
  spy.mockRestore();
  return out;
}
const text = (el: Element | null | undefined) => (el?.textContent ?? '').replace(/\s+/g, ' ').trim();

beforeEach(() => {
  vi.useRealTimers();
  document.body.innerHTML = '';
  document.title = 'Shoes & bags';
  delete w.__gs_mod_print;
  new Function(MODULE).call(window);
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
  window.dispatchEvent(new Event('pointerdown'));
});

describe('the document', () => {
  it('says whose chat it is and when it was, then each message with who, when and what', async () => {
    const { said, printed, doc } = await run(export_([
      row('visitor', 'Hello, where is my order?', { at: at(26, 9, 5) }),
      { at: at(26, 9, 6), who: 'system', kind: 'routing_agent_joined', meta: { agent_name: 'Sara' } },
      row('team', 'It left this morning.', { at: at(26, 9, 7), name: 'Sara' }),
      row('ai', 'Anything else?', { at: at(26, 9, 8), name: null }),
      row('team', 'Here is the receipt.', { at: at(27, 10), name: null, file: 'receipt 12.pdf' }),
    ], { ended_at: at(27, 11) }));
    expect([said, printed]).toEqual([['shown'], 1]);
    expect([doc.documentElement.lang, doc.documentElement.dir, doc.documentElement.className]).toEqual(['en', 'ltr', 'gs-doc']);
    expect(text(doc.querySelector('h1'))).toBe('Your chat with Nilufar');
    const head = Array.from(doc.querySelectorAll('header p')).map(text);
    expect(head).toHaveLength(3);
    expect(head[0]).toMatch(/^Started: December 26, 2026 at 9:00.AM$/);
    expect(head[1]).toMatch(/^Ended: December 27, 2026 at 11:00.AM$/);
    expect(head[2]).toMatch(/^Printed: /);
    expect(Array.from(doc.querySelectorAll('header time')).slice(0, 2).map((t) => t.getAttribute('datetime'))).toEqual([at(26, 9), at(27, 11)]);
    // One heading for each day, and the rows in their order.
    expect(Array.from(doc.querySelectorAll('main > *')).map((el) => `${el.tagName} ${text(el)}`.replace(/\u202f/g, ' '))).toEqual([
      'H2 Saturday, December 26, 2026',
      'SECTION You 9:05 AMHello, where is my order?',
      'P Sara joined the conversation 9:06 AM',
      'SECTION Sara 9:07 AMIt left this morning.',
      'SECTION AI assistant 9:08 AMAnything else?',
      'H2 Sunday, December 27, 2026',
      `SECTION ${CONTROL_WORDS.en.docTeam} 10:00 AMHere is the receipt.Attached file: receipt 12.pdf`,
    ]);
    expect(Array.from(doc.querySelectorAll('main time')).map((t) => t.getAttribute('datetime'))).toEqual([at(26, 9, 5), at(26, 9, 6), at(26, 9, 7), at(26, 9, 8), at(27, 10)]);
    expect(Array.from(doc.querySelectorAll('[data-who]')).map((el) => el.getAttribute('data-who'))).toEqual(['visitor', 'team', 'ai', 'team']);
  });

  it('is in the visitor\'s language, its numbers and dates too', async () => {
    const { doc } = await run(export_([row('visitor', 'سلام', { at: at(26, 9, 5) })], { truncated: true }), {
      paper: { words: CONTROL_WORDS.fa, locale: 'fa', dir: 'rtl', dates: 'fa-IR-u-ca-persian', name: 'نیلوفر', you: 'شما', ai: 'دستیار' },
    });
    expect([doc.documentElement.lang, doc.documentElement.dir]).toEqual(['fa', 'rtl']);
    expect(doc.title).toBe('گفتگوی شما با نیلوفر');
    // The day as Persian writes it, which Intl's own full date is not; in either calendar.
    expect(text(doc.querySelector('h2'))).toBe('شنبه ۵ دی ۱۴۰۵');
    expect(text(doc.querySelector('header p'))).toBe('شروع: ۵ دی ۱۴۰۵ ساعت ۹:۰۰');
    expect(text(doc.querySelector('.gs-doc-older'))).toBe(CONTROL_WORDS.fa.docOlder.replace('{n}', '۱'));
    expect(text((await run(export_([row('visitor', 'سلام', { at: at(26, 9, 5) })]), { paper: { words: CONTROL_WORDS.fa, locale: 'fa', dir: 'rtl', dates: 'fa-IR-u-ca-gregory' } })).doc.querySelector('h2'))).toBe('شنبه ۲۶ دسامبر ۲۰۲۶');
  });

  it('says that it is not the whole of a longer chat, and only then', async () => {
    const rows = Array.from({ length: 1200 }, (_, n) => row('visitor', `m${n}`));
    expect(text((await run(export_(rows, { truncated: true }))).doc.querySelector('.gs-doc-older'))).toBe('This chat is longer. Only the newest messages are printed here: 1,200.');
    expect((await run(export_(rows.slice(0, 3)))).doc.querySelector('.gs-doc-older')).toBeNull();
  });

  it('takes every text as text, each in its own direction, with its lines', async () => {
    const evil = '<img src=x onerror="window.__evil=1"> <b>bold</b>\nsecond line';
    const { doc } = await run(export_([
      row('team', evil, { name: '<i>Sara</i>', file: '<u>f</u>.pdf' }),
      { at: at(26, 9), who: 'system', kind: 'routing_agent_joined', meta: { agent_name: '<s>x</s>' } },
    ]), { paper: { name: '<em>Shop</em>' } });
    expect(doc.querySelector('img, i, u, s, em')).toBeNull();
    expect(doc.querySelector('.gs-doc-text')!.textContent).toBe(evil);
    expect(doc.querySelector('.gs-doc-text')!.getAttribute('dir')).toBe('auto');
    expect(doc.querySelector('.gs-doc-who b')!.textContent).toBe('<i>Sara</i>');
    expect(doc.querySelector('.gs-doc-who b')!.getAttribute('dir')).toBe('auto');
    expect(doc.querySelector('.gs-doc-file bdi')!.textContent).toBe('<u>f</u>.pdf');
    expect(w.__evil).toBeUndefined();
    expect(doc.querySelectorAll('script, a, form, style, [style], [onclick], [onerror]')).toHaveLength(0);
  });

  it('leaves out a system line the thread has no sentence for, and a message\'s missing text', async () => {
    const { doc } = await run(export_([{ at: at(26, 9), who: 'system', kind: 'conversation_closed', meta: {} }, row('team', '', { name: 'Sara', file: 'a.png' })]));
    expect(doc.querySelector('.gs-doc-line')).toBeNull();
    expect(doc.querySelector('.gs-doc-text')).toBeNull();
    expect(text(doc.querySelector('.gs-doc-file'))).toBe('Attached file: a.png');
  });

  it('names its file by its title, without what a name cannot have', async () => {
    const name = 'A/B\\C: "Shop" <1>|?*\u202e\u2066cod\u0007 \u200cنیم\u200cفاصله';
    const { doc, titles } = await run(export_([row('visitor', 'x')]), { paper: { name } });
    expect(doc.title).toBe('Your chat with A B C Shop 1 cod \u200cنیم\u200cفاصله');
    // Some browsers name the file after the page instead: it has the name only while the window is open.
    expect(titles).toEqual([doc.title]);
    expect(document.title).toBe('Shoes & bags');
    expect((await run(export_([row('visitor', 'x')]), { paper: { name: 'x'.repeat(500) } })).doc.title.length).toBeLessThanOrEqual(120);
  });

  it('leaves the page a title it gave itself while the window was open', async () => {
    await run(export_([row('visitor', 'x')]), { print: () => { document.title = '(1) Shoes & bags'; } });
    expect(document.title).toBe('(1) Shoes & bags');
  });
});

describe('the frame', () => {
  it('is hidden from the visitor and from a screen reader, with no address of the page in it', async () => {
    await run(export_([row('visitor', 'x')]));
    const [frame] = frames();
    expect([frame.getAttribute('aria-hidden'), frame.tabIndex, frame.hasAttribute('src')]).toEqual(['true', -1, false]);
    expect(frame.style.visibility).toBe('hidden');
    expect(frame.style.position).toBe('fixed');
    expect(frame.srcdoc || frame.getAttribute('srcdoc') || (frame as unknown as Win).srcdoc).not.toContain('Nilufar');
  });

  it('waits for its stylesheets, takes the plain name of one that is gone, and goes on without them after four seconds', async () => {
    const tried: string[] = [];
    const first = await run(export_([row('visitor', 'x')]), { sheets: (href) => { tried.push(href); return /abc/.test(href) ? 'error' : 'load'; } });
    expect(first.said).toEqual(['shown']);
    expect(tried).toEqual(['https://cdn.test/print.abc.css', 'https://cdn.test/fonts.abc.css', 'https://cdn.test/print.css']);
    expect(Array.from(first.doc.querySelectorAll('link')).map((l) => l.href)).toEqual(['https://cdn.test/print.css']);

    const slow = await run(export_([row('visitor', 'x')]), { sheets: () => 'never' });
    expect([slow.said, slow.printed]).toEqual([[], 0]);
    await wait(4000);
    expect([slow.said, slow.printed]).toEqual([['shown'], 1]);
  }, 15_000);

  it('is kept while the window may be open, and goes with the visitor\'s next press once it was closed', async () => {
    const { doc } = await run(export_([row('visitor', 'x')]));
    window.dispatchEvent(new Event('pointerdown'));
    expect(frames()).toHaveLength(1); // (iOS: the page can be touched behind it)
    doc.defaultView!.dispatchEvent(new Event('afterprint'));
    expect(frames()).toHaveLength(1);
    window.dispatchEvent(new Event('pointerdown'));
    expect(frames()).toHaveLength(0);
    // By the keyboard too.
    const again = await run(export_([row('visitor', 'x')]));
    again.doc.defaultView!.dispatchEvent(new Event('afterprint'));
    window.dispatchEvent(new Event('keydown'));
    expect(frames()).toHaveLength(0);
  });

  it('goes with the next printout, and after ten minutes', async () => {
    await run(export_([row('visitor', 'first')]));
    await run(export_([row('visitor', 'second')]));
    expect(frames()).toHaveLength(1);
    expect(text(docOf().querySelector('.gs-doc-text'))).toBe('second');
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    const { create } = w.__gs_mod_print as { create: (p: Win) => { print: (c: ChatExport, done: (what: string) => void) => void } };
    const said: string[] = [];
    create({ ...paper(), sheets: [] }).print(export_([row('visitor', 'x')]), (what) => said.push(what));
    (frames()[0].contentWindow as unknown as Win).print = () => {};
    await vi.advanceTimersByTimeAsync(50);
    expect(said).toEqual(['shown']);
    await vi.advanceTimersByTimeAsync(599_000);
    expect(frames()).toHaveLength(1);
    await vi.advanceTimersByTimeAsync(2_000);
    expect(frames()).toHaveLength(0);
  });

  it('is gone, and said to have failed, when it cannot be made or printed', async () => {
    const { said } = await run(export_([row('visitor', 'x')]), { print: () => { throw new Error('refused'); } });
    expect([said, frames().length, document.title]).toEqual([['failed'], 0, 'Shoes & bags']);
    const bad = await run({ ...export_([]), rows: null as never });
    expect([bad.said, frames().length]).toEqual([['failed'], 0]);
  });

  it('asks nothing of anybody: no request, nothing kept', async () => {
    const fetched = vi.fn();
    vi.stubGlobal('fetch', fetched);
    localStorage.clear();
    await run(export_([row('visitor', 'x')]));
    window.dispatchEvent(new Event('pointerdown'));
    expect(fetched).not.toHaveBeenCalled();
    expect(localStorage.length).toBe(0);
    vi.unstubAllGlobals();
  });
});
