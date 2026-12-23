/**
 * Page conditions and page lists are written as a person reads an address
 * (`/محصول/کفش`), and a browser hands it percent-encoded
 * (`/%D9%85%D8%AD…`): both sides are compared readable, in the source
 * (src/lib/widget/smartEngine.ts, which the server and the dashboard's
 * preview use) and in the shipped public/widget/smart-engine.js.
 *
 * @vitest-environment jsdom
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { JSDOM } from 'jsdom';
import { SmartEngine, type SmartAudienceCondition, type SmartEvalContext } from '../../lib/widget/smartEngine';

function shipped(): typeof SmartEngine {
  const dom = new JSDOM('<!doctype html><body></body>', { url: 'https://customer.example/', runScripts: 'outside-only' });
  const win = dom.window as unknown as { eval(src: string): void; __gs_smart_engine: typeof SmartEngine };
  win.eval(readFileSync(resolve(process.cwd(), 'public/widget/smart-engine.js'), 'utf8'));
  return win.__gs_smart_engine;
}

/** The page as the visitor's browser reports it. */
function ctxOf(address: string, referrer = ''): SmartEvalContext {
  const u = new URL(address);
  return { page: { url: u.href, path: u.pathname, hostname: u.hostname }, referrer: referrer && new URL(referrer).href } as SmartEvalContext;
}

const PAGE = 'https://shop.example/product/کفش-ورزشی?ref=home';
const ENCODED = new URL(PAGE).pathname;

const CASES: Array<[SmartAudienceCondition['field'], SmartAudienceCondition['operator'], string, boolean]> = [
  ['page_path', 'contains', 'کفش', true],
  ['page_path', 'equals', '/product/کفش-ورزشی', true],
  ['page_path', 'starts_with', '/product/کفش', true],
  ['page_path', 'ends_with', 'ورزشی', true],
  ['page_path', 'not_contains', 'کفش', false],
  ['page_path', 'not_equals', '/product/کفش-ورزشی', false],
  ['page_path', 'contains', 'کیف', false],
  ['page_url', 'contains', 'shop.example/product/کفش', true],
  // Pasted from the address bar, encoded: still the same page.
  ['page_path', 'equals', ENCODED, true],
  ['page_path', 'equals', ENCODED.toLowerCase(), true],
  ['page_path', 'contains', '/product/', true],
  ['referrer', 'contains', 'مجله', true],
];

describe('page conditions on a Persian address', () => {
  for (const [name, engine] of [['the source', SmartEngine], ['the shipped smart-engine.js', shipped()]] as const) {
    it.each(CASES)(`${name}: %s %s %j → %s`, (field, operator, value, expected) => {
      const ctx = ctxOf(PAGE, 'https://shop.example/مجله/راهنما');
      expect(engine.evaluateAudienceGroup({ match: 'all', conditions: [{ field, operator, value }] }, ctx)).toBe(expected);
    });

    it(`${name}: a page list on a Persian path, for this page and the ones under it`, () => {
      const path = new URL('https://shop.example/پرداخت/تایید').pathname;
      expect(engine.matchesPathPattern(new URL('https://shop.example/پرداخت/').pathname, '/پرداخت')).toBe(true);
      expect(engine.matchesPathPattern(path, '/پرداخت/*')).toBe(true);
      expect(engine.matchesPathPattern(path, new URL('https://shop.example/پرداخت').pathname + '*')).toBe(true);
      expect(engine.matchesPathPattern(path, '/سبد*')).toBe(false);
      // Already readable (the preview's path as typed): the same answer.
      expect(engine.matchesPathPattern('/پرداخت', '/پرداخت')).toBe(true);
    });

    it(`${name}: the AI nudge keeps off a Persian page it was told to, and to the ones it was given`, () => {
      const on = (address: string, lists: { includePaths?: string[]; excludePaths?: string[] }) => engine.evaluateAiProactiveEligibility(
        { mode: 'active', maxPerSession: 2, cooldownSeconds: 60, ...lists },
        {
          ...ctxOf(address), masterEnabled: true, device: 'desktop', visitor: { isReturning: true, sessionPageCount: 3 }, interaction: {},
          signals: { elapsedMs: 60_000, scrollPercent: 80, inactiveMs: 0, exitIntent: false },
        } as SmartEvalContext,
        { current: { path: new URL(address).pathname, ts: 1 }, recentPages: [], sessionPageCount: 3, returning: true },
        undefined,
      ).reasons[0];
      expect(on('https://shop.example/پرداخت', { excludePaths: ['/پرداخت'] })).toBe('AI_PATH_EXCLUDED');
      expect(on('https://shop.example/فروشگاه/کفش', { includePaths: ['/فروشگاه/*'] })).toBe('AI_ELIGIBLE');
      expect(on('https://shop.example/درباره-ما', { includePaths: ['/فروشگاه/*'] })).toBe('AI_PATH_NOT_INCLUDED');
    });

    it(`${name}: a message prints the page's path readable`, () => {
      expect(engine.renderSmartTemplate('{{page.path}} · {{page.title}}', { 'page.path': ENCODED, 'page.title': '%DA%A9' })).toBe('/product/کفش-ورزشی · %DA%A9');
    });

    it(`${name}: a site's Persian domain`, () => {
      const ctx = ctxOf('https://فروشگاه.ایران/');
      const on = (operator: 'equals' | 'contains' | 'not_equals', value: string) => engine.evaluateAudienceGroup({ match: 'all', conditions: [{ field: 'page_hostname', operator, value }] }, ctx);
      expect(on('equals', 'فروشگاه.ایران')).toBe(true);
      expect(on('contains', 'فروشگاه')).toBe(true);
      expect(on('not_equals', 'فروشگاه.ایران')).toBe(false);
      expect(on('equals', ctx.page.hostname)).toBe(true);
      expect(on('equals', 'دیگر.ایران')).toBe(false);
    });

    it(`${name}: what cannot be decoded stays as it is, and an encoded separator stays encoded`, () => {
      const path = (p: string, value: string) => engine.evaluateAudienceGroup({ match: 'all', conditions: [{ field: 'page_path', operator: 'equals', value }] }, { page: { url: '', path: p, hostname: '' } } as SmartEvalContext);
      expect(path('/100%', '/100%')).toBe(true);
      expect(path('/%DA%A9/%DA', '/ک/%DA')).toBe(true); // a cut address: its whole part is readable
      expect(path('/a%2Fb', '/a/b')).toBe(false);
      expect(path('/a%00b', '/a%00b')).toBe(true);
      expect(engine.renderSmartTemplate('{{page.path}}', { 'page.path': '/a%00%0Ab' })).toBe('/a%00%0Ab');
    });
  }
});
