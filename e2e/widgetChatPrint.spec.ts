/**
 * The visitor's chat printed or saved as a PDF (docs/visitor-widget/P6.md §8),
 * real Chromium: the files a build ships, the real loader, menu and Core, the
 * server's answer (shared/widgetControls.ts `ChatExport`) in memory.
 *
 * The browser's print window cannot be driven by a test, so `print()` of the
 * document's own frame is one that hands the document over; the PDF is that
 * document printed by Chromium (`page.pdf()`) and read back as text by the
 * reader the AI's files are read with. What the server leaves out of the rows
 * is server/services/widget/controls/exportChat.ts's own test, and the two
 * together e2e/chatControlsFullStack.spec.ts.
 *
 * Not seen here: the print windows themselves, of Firefox, Safari and iOS.
 * SHOTS_DIR=<folder> keeps the PDFs.
 */
import { test, expect, type Browser, type BrowserContext, type Page } from '@playwright/test';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { PDFParse } from 'pdf-parse';
import { hasRtlLetters, rtlPageText } from '../server/services/ai-agent/files/pdfRtlText.mjs';
import type { ChatExport, ChatExportRow } from '../shared/widgetControls';
import {
  buildWidgets, choose, CID, controlWords, ControlsSite, inChat, itemOf, openChat, openMenu, popOut, said, STRICT, TlsSite, WS, type ControlsOptions, type LanguageBuild, type Shown,
} from './harness/chatControlsSite';
import { SITE, word } from './harness/languageWidget';
import { resolveChromium } from './harness/widgetHarness';

test.use({ launchOptions: { executablePath: resolveChromium(), args: ['--ignore-certificate-errors'] } });

const builds = new Map<string, LanguageBuild>();
function buildFor(template: string): LanguageBuild {
  const brand = template.includes('intl') ? 'respok' : 'iran';
  if (!builds.has(brand)) builds.set(brand, buildWidgets(brand));
  return builds.get(brand)!;
}
test.afterAll(() => { for (const b of builds.values()) b.cleanup(); });

let server: TlsSite;
let context: BrowserContext;
test.beforeEach(async () => { server = await TlsSite.start(); });
test.afterEach(async () => { await context?.close(); server.stop(); });

/** What the document's own print() was called with: the document, and the two titles a browser may name the file by. */
interface Printed { html: string; title: string; top: string }
type Win = Window & { __printed: Printed[]; __leave: Array<() => void> };

async function site(browser: Browser, options: Partial<ControlsOptions>): Promise<ControlsSite> {
  context = await browser.newContext({ viewport: { width: 1100, height: 760 }, reducedMotion: 'reduce', ignoreHTTPSErrors: true, timezoneId: 'Asia/Tehran' });
  context.setDefaultTimeout(10_000);
  await context.addInitScript(() => {
    const top = window.top as unknown as Win;
    if ((window as Window) === window.top) { top.__printed = []; top.__leave = []; return; }
    window.print = () => {
      top.__printed.push({ html: document.documentElement.outerHTML, title: document.title, top: window.top!.document.title });
      top.__leave.push(() => window.dispatchEvent(new Event('afterprint')));
    };
  });
  const page = await context.newPage();
  const s = new ControlsSite(page, buildFor(options.template ?? 'default'), server, {
    template: 'default', offered: ['en'], controls: { export: true }, thread: [said('m1', 'visitor', 'Hello, where is my order?', 9), said('m2', 'agent', 'It left this morning.', 8)], ...options,
  });
  await s.serve();
  await s.visit();
  await openChat(page);
  return s;
}
/** The item pressed, and the document it brought to the print window. */
async function print(s: ControlsSite, at: Shown = s.page, win: Page = s.page): Promise<Printed> {
  const before = await win.evaluate(() => (window as unknown as Win).__printed.length);
  await choose(at, 'pdf');
  await expect.poll(() => win.evaluate(() => (window as unknown as Win).__printed.length)).toBe(before + 1);
  return win.evaluate(() => (window as unknown as Win).__printed.at(-1)!);
}
/** The print window closed: saved, printed or cancelled, a page is not told which. */
const leave = (page: Page) => page.evaluate(() => { (window as unknown as Win).__leave.at(-1)!(); });
const frames = (page: Page) => page.locator('iframe[data-gs-print]');

/** The document printed by Chromium on A4, the text of each sheet as it is read, and how far (mm) it stays from the sheet's upper and lower edge. */
async function pdfOf(s: ControlsSite, html: string, name: string): Promise<{ sheets: string[]; edges: number[][]; raw: string; info: Record<string, unknown> }> {
  s.pages.set('/printed', `<!doctype html>${html}`);
  const page = await context.newPage();
  await page.goto(`${s.home}printed`);
  await page.evaluate(() => document.fonts.ready);
  const data = await page.pdf({ format: 'A4' });
  await page.close();
  if (process.env.SHOTS_DIR) writeFileSync(path.join(process.env.SHOTS_DIR, `${name}.pdf`), data);
  const parser = new PDFParse({ data: new Uint8Array(data) });
  try {
    const sheets: string[] = [];
    const edges: number[][] = [];
    const { total } = await parser.getText({ partial: [1] });
    const file = await (parser as unknown as { load(): Promise<PdfFile> }).load();
    for (let n = 1; n <= total; n++) {
      const plain = (await parser.getText({ partial: [n] })).pages[0]?.text ?? '';
      const sheet = await file.getPage(n);
      const operators = await sheet.getOperatorList({ annotationMode: 0 });
      sheets.push((hasRtlLetters(plain) ? rtlPageText(operators, (id: string) => sheet.commonObjs.has(id) && sheet.commonObjs.get(id), sheet.view) : null) ?? plain);
      const at = (await sheet.getTextContent()).items.filter((i) => i.str.trim()).map((i) => i.transform[5]);
      edges.push([sheet.view[3] - Math.max(...at), Math.min(...at)].map((points) => points / 72 * 25.4));
    }
    return { sheets, edges, raw: data.toString('latin1'), info: (await parser.getInfo()).info as Record<string, unknown> };
  } finally { await parser.destroy(); }
}
interface PdfSheet { getOperatorList(o: object): Promise<unknown>; getTextContent(): Promise<{ items: Array<{ str: string; transform: number[] }> }>; commonObjs: { has(id: string): boolean; get(id: string): unknown }; view: number[] }
interface PdfFile { getPage(n: number): Promise<PdfSheet> }
/** Its letters and figures in their order: where a line breaks, and what joins or splits letters, is not text. */
const flat = (text: string) => text.normalize('NFKC').replace(/[\s\u200b-\u200f\u202a-\u202e\u2066-\u2069]+/g, '');

const fa = (n: number) => String(n).replace(/\d/g, (d) => '۰۱۲۳۴۵۶۷۸۹'[+d]);
const PF = controlWords('fa');
const START = Date.parse('2026-12-20T06:10:00.000Z');
/** Eighty-odd turns over three days, as people write: Persian with English names and figures in it, two ways of writing a number, a whole line in English, an answer of forty lines. */
function talk(): ChatExportRow[] {
  const visitor = [
    (n: number) => `سلام، سفارش من با شماره‌ی WY-${4100 + n} هنوز نرسیده است.`,
    (n: number) => `گوشی iPhone 15 Pro (رنگ مشکی، ۲۵۶ گیگابایت) را دارید؟ قیمتش ${fa(62 + n)}٬۵۰۰٬۰۰۰ تومان است؟`,
    (n: number) => `Can you also check order WY-${4100 + n}, please?`,
  ];
  const team = [
    (n: number) => `بله، با Express Courier فرستاده شد و تا ساعت ۱۴:۳۰ روز بعد می‌رسد؛ کد پیگیری آن ${8800200 + n} است.`,
    (n: number) => `موجود است. اگر امروز سفارش بدهید، گارانتی AppleCare+ هم ${n % 2 ? '۱۲' : '24'} ماهه می‌شود.\nبرای ثبت، نام و نشانی‌تان را بنویسید.`,
  ];
  return Array.from({ length: 84 }, (_, n): ChatExportRow => {
    const at = new Date(START + n * 47 * 60_000).toISOString();
    if (n === 1) return { at, who: 'system', kind: 'routing_agent_joined', meta: { agent_name: 'سارا' } };
    if (n === 40) return { at, who: 'team', name: 'سارا', file: null, text: Array.from({ length: 40 }, (_, i) => `${fa(i + 1)}. گام ${fa(i + 1)}: گزینه‌ی Settings > Update ${i + 1} را باز کنید و دکمه‌ی «تأیید» را بزنید.`).join('\n') };
    if (n % 2 === 0) return { at, who: 'visitor', name: null, file: n === 12 ? 'رسید خرید.pdf' : null, text: visitor[(n / 2) % 3](n) };
    return n % 5 === 0 ? { at, who: 'ai', name: null, file: null, text: team[1](n) } : { at, who: 'team', name: n % 3 ? 'سارا' : null, file: null, text: team[0](n) };
  });
}

test('a long Persian chat of a visitor nobody knows: several sheets of text that can be selected, and nothing in it but the chat', async ({ browser }) => {
  const rows = talk();
  const exported: ChatExport = { started_at: rows[0].at, ended_at: rows.at(-1)!.at, truncated: true, rows };
  const s = await site(browser, { offered: ['fa'], exported });
  await openMenu(s.page);
  await expect(itemOf(s.page, 'pdf').locator('span').first()).toHaveText(PF.pdf);
  await s.page.keyboard.press('Escape');
  const from = s.asked.length;
  const { html, title, top } = await print(s);
  expect(s.asked.slice(from).filter((a) => !a.path.endsWith('/poll'))).toEqual([{ method: 'GET', path: `/api/widget/conversations/${CID}/export`, visitor: s.owner }]);
  expect([title, top]).toEqual(['گفتگوی شما با Nilufar', 'گفتگوی شما با Nilufar']);

  const { sheets, edges, raw, info } = await pdfOf(s, html, 'persian');
  expect(sheets.length).toBeGreaterThanOrEqual(5);
  // Every sheet keeps its 16 mm, though Chromium's own margin, where it writes the page's address, is none.
  expect(edges.filter(([above, below]) => above < 16 || below < 16)).toEqual([]);
  expect(Math.max(...edges.map(([above]) => above))).toBeLessThan(30);
  const all = sheets.map(flat);
  const whole = all.join('');
  expect(info.Title).toBe('گفتگوی شما با Nilufar');

  // The head, in the visitor's language and calendar.
  for (const line of ['گفتگوی شما با Nilufar', PF.docStarted.replace('{date}', '۲۹ آذر ۱۴۰۵'), PF.docEnded.replace('{date}', '۲ دی ۱۴۰۵'), PF.docOlder.replace('{n}', '۸۴'), 'یکشنبه ۲۹ آذر ۱۴۰۵']) {
    expect([line, all[0].includes(flat(line))]).toEqual([line, true]);
  }
  // Each message once, in its order, under who wrote it and when; one of a few lines never cut in two by a sheet's end.
  const clock = (iso: string) => new Intl.DateTimeFormat('fa-IR-u-ca-persian', { timeStyle: 'short', timeZone: 'Asia/Tehran' }).format(new Date(iso));
  let cursor = 0;
  for (const r of rows) {
    const who = r.who === 'system' ? '' : r.who === 'visitor' ? word('fa', 'you') : r.name ?? (r.who === 'ai' ? word('fa', 'wyAiAssistant') : PF.docTeam);
    const says = r.who === 'system' ? null : flat(`${who} ${clock(r.at)} ${r.text}`);
    if (!says) continue;
    const found = whole.indexOf(says, cursor);
    expect([r.at, says.slice(0, 40), found >= cursor]).toEqual([r.at, says.slice(0, 40), true]);
    cursor = found + says.length;
    const together = all.filter((sheet) => sheet.includes(says)).length;
    expect([r.at, together]).toEqual([r.at, (r as { text: string }).text.includes('گام') ? 0 : 1]);
  }
  expect(whole).toContain(flat('سارا به گفتگو پیوست'));
  expect(whole).toContain(flat(PF.docFile.replace('{name}', 'رسید خرید.pdf')));

  // Nothing of the page, the visitor or the server.
  for (const secret of [CID, WS, s.owner!, server.url(SITE), 'localhost', 'http', '@', 'dvsid']) {
    expect([secret, whole.toLowerCase().includes(secret.toLowerCase())]).toEqual([secret, false]);
  }
  expect(html.replace(/<link[^>]*>/g, '')).not.toMatch(/https?:|localhost|<script|<a\b|<img|style=|data-gs|[0-9a-f]{8}-[0-9a-f]{4}/i);
  expect(raw).not.toMatch(/\/URI\s*\(|\/Annots/);
  // Persian is IRANSans on paper too.
  expect(raw.match(/\/FontName\s*\/[A-Z]{6}\+IRANSans/g)?.length ?? 0).toBeGreaterThan(0);
});

test('an English one of RESPOK\'s, left to right, on a page with a strict policy', async ({ browser }) => {
  const rows: ChatExportRow[] = [
    { at: '2026-12-20T06:10:00.000Z', who: 'visitor', name: null, text: 'Hello, where is my order 48213?', file: null },
    { at: '2026-12-20T06:12:00.000Z', who: 'team', name: 'Sara', text: 'It left this morning.\n\n"Tomorrow" <by noon> & not later.', file: 'receipt 48213.pdf' },
    { at: '2026-12-20T06:13:00.000Z', who: 'visitor', name: null, text: 'ممنون، منتظرم.', file: null },
  ];
  const refused: string[] = [];
  const s = await site(browser, { ...STRICT, template: 't1-intl', exported: { started_at: rows[0].at, ended_at: null, truncated: false, rows } });
  s.page.on('console', (m) => { if (/Content Security Policy|Refused to/.test(m.text())) refused.push(m.text()); });
  const { html } = await print(s);
  expect(refused).toEqual([]);
  const { sheets, raw } = await pdfOf(s, html, 'english');
  expect(sheets).toHaveLength(1);
  const text = sheets[0].replace(/\s+/g, ' ');
  for (const line of ['Your chat with Nilufar', 'Started: December 20, 2026 at 9:40 AM', 'You 9:40 AM Hello, where is my order 48213?', 'Sara 9:42 AM It left this morning. "Tomorrow" <by noon> & not later. Attached file: receipt 48213.pdf', 'ممنون، منتظرم.']) {
    expect(text.replace(/\u202f/g, ' ')).toContain(line);
  }
  expect(text).not.toContain('Ended:');
  expect(raw.match(/\/FontName\s*\/[A-Z]{6}\+Inter/g)?.length ?? 0).toBeGreaterThan(0);
});

test('cancelled, it leaves nothing: no word, no request, no frame, and the page as it was', async ({ browser }) => {
  const rows: ChatExportRow[] = [{ at: '2026-12-20T06:10:00.000Z', who: 'visitor', name: null, text: 'Hello', file: null }];
  const s = await site(browser, { controls: { export: true, window: true }, exported: { started_at: rows[0].at, ended_at: null, truncated: false, rows } });
  const look = () => s.page.evaluate(() => [document.title, document.documentElement.scrollWidth, document.documentElement.scrollHeight, location.href, history.length, document.body.children.length]);
  const was = await look();
  await print(s);
  await expect(frames(s.page)).toHaveCount(1);
  expect(await frames(s.page).evaluate((f: HTMLIFrameElement) => [f.getAttribute('aria-hidden'), f.tabIndex, getComputedStyle(f).visibility, f.contentDocument!.URL])).toEqual(['true', -1, 'hidden', 'about:srcdoc']);
  await expect(inChat(s.page, '[data-chat-note]').filter({ hasText: /\S/ })).toHaveCount(0);
  const from = s.asked.length;
  await leave(s.page);
  await s.page.mouse.click(20, 20);
  await expect(frames(s.page)).toHaveCount(0);
  await s.page.waitForTimeout(300);
  expect(await look()).toEqual(was);
  expect(s.asked.slice(from).filter((a) => !a.path.endsWith('/poll'))).toEqual([]);
  expect(s.messages).toEqual([]);

  // From the chat's own window the file has the same name.
  const { win, chat } = await popOut(s.page);
  const { title, top } = await print(s, chat, win);
  expect([title, top]).toEqual(['Your chat with Nilufar', 'Your chat with Nilufar']);
  await expect.poll(() => win.title()).toBe(controlWords('en').windowTitle.replace('{name}', 'Nilufar'));
  expect(s.errors).toEqual([]);
});
