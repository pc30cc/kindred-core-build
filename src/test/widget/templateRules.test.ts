/**
 * The widget template rules (docs/operations/WIDGET_TEMPLATE_RULES.md), run
 * against EVERY template the descriptors list: the chat widget's
 * CHAT_WIDGET_TEMPLATES and the call widget's CALL_WIDGET_TEMPLATES
 * (shared/widgetTemplates.ts). A new template is checked the moment it is
 * described there; nothing in this file names a template.
 *
 * What the rules keep out, each one a problem the widget once had:
 *   - font bytes inside a stylesheet (the 231 KB base64 fonts stylesheet),
 *     faces fetched whether or not the text needs them, the same font file
 *     shipped twice, font files nobody names;
 *   - faces declared inside a shadow-root stylesheet (never fetched in
 *     Chromium; elsewhere they pulled unhashed, uncached files);
 *   - a template that reaches the network, storage or another host;
 *   - templates, launchers and loaders that grow without anyone noticing:
 *     every shipped file has a size budget, measured as production ships it
 *     (minified by scripts/build/widgetBrand.mjs, gzip level 5 like nginx).
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { gzipSync } from 'node:zlib';
import { JSDOM } from 'jsdom';
import postcss from 'postcss';
import { CALL_WIDGET_TEMPLATES, CHAT_WIDGET_TEMPLATES, EDITION_CALL_WIDGET_TEMPLATES, EDITION_CHAT_WIDGET_TEMPLATES } from '../../../shared/widgetTemplates';
import { transformWidgetAsset } from '../../../scripts/build/widgetBrand.mjs';
import { callRuntimeFiles, runtimeForLocale } from '../../../scripts/build/runtimeLocales.mjs';
import { callPackFiles, chatLanguageFiles } from '../../../scripts/build/widgetLocales.mjs';
import { buildCallWidget } from './callWidgetBuildFixture';

const ROOT = process.cwd();
const CHAT_DIR = 'public/widget';
const CALL_DIR = 'public/call-widget';
const FONT_DIR = `${CHAT_DIR}/fonts`;

/**
 * Budgets, in bytes. JS/CSS: minified as shipped, then gzip level 5 (what a
 * visitor downloads). Fonts: the woff2 file itself (already compressed).
 * Raising one is a decision, not a fix: say why in the commit and in
 * docs/operations/WIDGET_TEMPLATE_RULES.md.
 */
export const BUDGETS = {
  chat: {
    /** Downloaded on EVERY page view of every customer site. */
    loader: 24_000,
    renderer: 20_000,
    stylesheet: 18_000,
    skin: 6_000,
    fontsStylesheet: 3_000,
    /** renderer + stylesheet + skin + fonts stylesheet, on the first open. */
    templateTotal: 40_000,
    /** Core's renderer features (runtime-ext.js), with a t1/t2 template's files. */
    ext: 8_000,
    /** Core's late features (runtime-late.js), after the first paint. */
    late: 12_000,
    /** One renderer's extras (presentation-<renderer>-x.js), after the first paint; not in templateTotal. */
    extras: 12_000,
    /** The launcher styles' stylesheet (runtime-fab.css), only for a workspace wearing one. */
    fab: 2_000,
    /** The home screen's cards (runtime-home.js), only for a workspace with some. */
    home: 2_000,
    /** Their stylesheet (runtime-home.css), likewise. */
    homeCss: 1_500,
    /** The place in the queue without Core features (runtime-queue.js), only while its option is on and the visitor waits. */
    queue: 1_500,
    /** The emoji search's keywords (runtime-emoji.js), on the search's first use (issue #340). */
    emoji: 4_000,
    /** The language selector (runtime-lang.js), only for a visitor with languages to choose from, once home is drawn. */
    lang: 2_000,
    /** Its stylesheet (runtime-lang.css), likewise. */
    langCss: 1_200,
    /** The workspace's own forms (runtime-form.js), only where one is asked: with the pre-chat or leave-a-message form, or a form in the thread. */
    form: 7_000,
    /** Their stylesheet (runtime-form.css), likewise. */
    formCss: 2_000,
    /** A guided flow (runtime-flow.js), only once a visitor starts one. */
    flow: 7_000,
    /** Its stylesheet (runtime-flow.css), likewise. */
    flowCss: 2_000,
    /** Product and coupon cards (runtime-shop.js), only once a message has one. */
    shop: 9_000,
    /** Their stylesheet (runtime-shop.css), likewise. */
    shopCss: 2_000,
    /** A visitor's tickets (runtime-ticket.js), only once they open them; the form in it is runtime-form.js's. */
    ticket: 7_000,
    /** Their stylesheet (runtime-ticket.css), likewise. */
    ticketCss: 2_000,
    /** The chat's menu, its questions and the rating's scale (runtime-menu.js), only for a workspace with `config.controls`, on the first open. */
    menu: 6_000,
    /** Their stylesheet (runtime-menu.css), likewise. */
    menuCss: 1_800,
    /** The separate window and the tabs in step (runtime-window.js), only where `controls.window` is on, once a tab has something to share. */
    window: 5_000,
    /** The printed conversation (runtime-print.js), only once a visitor asks for it. */
    print: 4_200,
    /** Its document's stylesheet (runtime-print.css), likewise. */
    printCss: 800,
    /**
     * Core itself (runtime.js as shipped: runtime-<id>.js), in its largest
     * language: everyone who opens the chat. Measured 80,901 (ru, both brands;
     * fa 78,838, which was 68,002 before the visitor widget brief and 95,538
     * with every feature's code still in it), rounded up by about 1 KB. A feature's code
     * goes in a part of its own (below), never in Core.
     */
    core: 81_900,
    /** Core's parts (runtime-part-<id>.js), each only where its option is on, with the first open's files. */
    /** Core's part for forms or tickets. */
    partForms: 5_000,
    /** Core's part for guided flows. */
    partFlows: 4_700,
    /** Core's part for tickets. */
    partTickets: 4_600,
    /** Core's part for the shop. */
    partShop: 3_300,
    /** Core's part for the chat controls or tickets. */
    partControls: 3_700,
    /** Core's part for languages to choose from. */
    partLang: 3_900,
    /** Core's part for home cards. */
    partHome: 1_800,
    /** Core's part for the call center's calls and a shown screen. */
    partCalls: 2_900,
    /** One language on its own (runtime-i18n-<file>.js), on a switch in the page; a pack language's first paint carries the same bytes in its runtime-<file>.js. */
    languagePack: 9_000,
    /** The call center's calls in the chat (runtime-calls.js), at the first open of a workspace that turned them on. */
    calls: 2_500,
    /** Their stylesheet (runtime-calls.css), likewise. */
    callsCss: 850,
    /** A screen shown in a call (runtime-share.js), in both widgets: only for a call of a workspace that shares them. */
    share: 5_000,
    /** Its stylesheet (runtime-share.css), likewise. */
    shareCss: 1_400,
  },
  /**
   * The call widget, after its 2026-10 redesign (the owner approved raising
   * these to what the design needs): each cap is the size measured on
   * 2026-10-19 plus max(250 B, 6%), rounded up to 100 B; the measured values
   * and the reasons are in WIDGET_TEMPLATE_RULES.md §5. Each template is
   * measured in its own brand's build (default: iran, intl: respok); the
   * files every template ships, in both (the larger counts).
   */
  call: {
    /** l.js as built (with this build's names): every page view of every site. Measured 2,254 (iran's dist l.js; this test computes 2,252 iran / 2,253 respok). */
    loader: 2_600,
    /**
     * The engine: page load. Measured 19,863 (iran), when every page load ran
     * runtime.js. A built l.js now runs runtime-core.js with one
     * runtime-i18n-<id>.js (the larger counts); runtime.js, whole, stays under
     * the same cap (the operator preview, the loader's fallback).
     */
    engine: 21_100,
    /** The core presentation (presentation-default.js): page load. Measured 9,816 (round 7b: WebYar's stage hold). */
    presentation: 10_500,
    /** The panel module: the visitor's first intent. Measured 17,445 (respok). */
    panel: 18_500,
    /** runtime.css (tokens, launcher, motion): page load. Measured 4,561. */
    runtimeCss: 4_900,
    /** The panel's stylesheet: the visitor's first intent. Measured 10,167. */
    panelCss: 10_800,
    /** The template's skin. Measured 1,886 (intl; default 323). */
    stylesheet: 2_200,
    /** l.js + registry + engine + core + runtime.css + skin + fonts stylesheet. Measured 39,806 (intl; default 38,315). */
    pageLoadTotal: 42_200,
    /** Panel module + its stylesheet. Measured 27,612 (intl; default 27,191). */
    firstOpenTotal: 29_300,
    /** The workspace's own texts on a switch (runtime-i18n-content.js), only where some are published in another language. */
    content: 1_000,
  },
  fonts: {
    file: 45_000,
    /** What a template's prepare() makes a Persian first paint download. */
    persianFirstPaint: 120_000,
    /** The same for an English or a Turkish first paint. */
    latinFirstPaint: 50_000,
  },
  /** One inline SVG in a template stylesheet, encoded. */
  inlineSvg: 2_048,
} as const;

const read = (path: string) => readFileSync(resolve(ROOT, path), 'utf8');
const exists = (path: string) => existsSync(resolve(ROOT, path));
const unique = <T,>(xs: Iterable<T>) => [...new Set(xs)];
type Brand = 'iran' | 'respok';
const shippedGzip = (path: string, brand: Brand = 'iran') => {
  const name = path.split('/').pop()!;
  const out = transformWidgetAsset(name, readFileSync(resolve(ROOT, path)), brand);
  return gzipSync(Buffer.from(out, 'utf8'), { level: 5 }).length;
};
/** The build brand of each edition's deployment (scripts/build/brand.mjs). */
const EDITION_BRAND = { iran: 'iran', international: 'respok' } as const satisfies Record<keyof typeof EDITION_CHAT_WIDGET_TEMPLATES, Brand>;
/** The brands whose builds ship a chat template to an edition that offers it. */
const brandsOf = (id: string) => unique((Object.keys(EDITION_CHAT_WIDGET_TEMPLATES) as Array<keyof typeof EDITION_CHAT_WIDGET_TEMPLATES>)
  .filter((e) => (EDITION_CHAT_WIDGET_TEMPLATES[e].offered as readonly string[]).includes(id))
  .map((e) => EDITION_BRAND[e]));

type ChatTemplate = { id: string; script: string; style: string; skin: string | null; fonts: string | null; extras: string | null };
type CallTemplate = { id: string; script: string; style: string; panel: { script: string; style: string } };
const chatTemplates = Object.values(CHAT_WIDGET_TEMPLATES) as ChatTemplate[];
const callTemplates = Object.values(CALL_WIDGET_TEMPLATES) as CallTemplate[];

// ─── Fonts stylesheet parsing ─────────────────────────────────────────────

interface Face { family: string; weight: number; file: string; ranges: Array<[number, number]> | null; block: string }

function parseRanges(value: string): Array<[number, number]> {
  return value.split(',').map((part) => {
    const m = part.trim().match(/^U\+([0-9A-F?]+)(?:-([0-9A-F]+))?$/i);
    if (!m) throw new Error(`unparseable unicode-range part "${part.trim()}"`);
    if (m[1].includes('?')) {
      return [parseInt(m[1].replace(/\?/g, '0'), 16), parseInt(m[1].replace(/\?/g, 'F'), 16)] as [number, number];
    }
    const lo = parseInt(m[1], 16);
    return [lo, m[2] ? parseInt(m[2], 16) : lo] as [number, number];
  });
}

function parseFaces(css: string): Face[] {
  const blocks = css.match(/@font-face\s*\{[^}]*\}/g) || [];
  return blocks.map((block) => {
    const family = (block.match(/font-family:\s*['"]?([^;'"]+)['"]?\s*;/) || [])[1];
    const weight = Number((block.match(/font-weight:\s*(\d+)\s*;/) || [])[1]);
    const file = (block.match(/url\((['"]?)fonts\/([a-z0-9-]+\.woff2)\1\)/) || [])[2];
    const range = (block.match(/unicode-range:\s*([^;]+);/) || [])[1];
    return { family, weight, file, ranges: range ? parseRanges(range) : null, block };
  });
}

const covers = (face: Face, cp: number) => !face.ranges || face.ranges.some(([lo, hi]) => cp >= lo && cp <= hi);

const fontsStylesheets = unique(chatTemplates.map((t) => t.fonts).filter((f): f is string => !!f));

// ─── Every template's files ───────────────────────────────────────────────

describe('template files: named by the convention, present, discoverable by the build', () => {
  for (const t of chatTemplates) {
    it(`chat template "${t.id}"`, () => {
      expect(t.script).toMatch(/^presentation-[a-z0-9-]+\.js$/);
      expect(t.style).toMatch(/^presentation-[a-z0-9-]+\.css$/);
      if (t.skin) expect(t.skin).toMatch(/^presentation-[a-z0-9-]+\.css$/);
      if (t.fonts) expect(t.fonts).toMatch(/^presentation-[a-z0-9-]+-fonts\.css$/);
      // A renderer's extras: its own name with -x (a skin names its renderer's).
      if (t.extras) expect(t.extras).toBe(t.script.replace(/\.js$/, '-x.js'));
      for (const f of [t.script, t.style, t.skin, t.fonts, t.extras].filter(Boolean) as string[]) {
        expect(exists(`${CHAT_DIR}/${f}`), `${CHAT_DIR}/${f}`).toBe(true);
      }
    });
  }
  for (const t of callTemplates) {
    it(`call template "${t.id}"`, () => {
      expect(t.script).toMatch(/^presentation-[a-z0-9-]+\.js$/);
      expect(t.style).toMatch(/^presentation-[a-z0-9-]+\.css$/);
      // The panel pair (lazy): a script and its stylesheet of the same name,
      // so scripts/call-widget-hash.js hashes both and l.js knows them.
      expect(t.panel.script).toMatch(/^presentation-[a-z0-9-]+\.js$/);
      expect(t.panel.style).toBe(t.panel.script.replace(/\.js$/, '.css'));
      for (const f of [t.script, t.style, t.panel.script, t.panel.style]) {
        expect(exists(`${CALL_DIR}/${f}`), `${CALL_DIR}/${f}`).toBe(true);
      }
    });
  }
});

/**
 * Every url() of a stylesheet, comments left out, each value whole: a quoted
 * one may hold its SVG's own parentheses (rotate(45), url(%23g)), and none
 * ends at an escaped quote or parenthesis (\" \' \)). `rest` is the sheet
 * without them, so a url( or a data: the reading missed shows there.
 */
function cssUrls(css: string): { urls: string[]; rest: string } {
  const urls: string[] = [];
  const rest = css.replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/url\(\s*(?:"((?:[^"\\]|\\[\s\S])*)"|'((?:[^'\\]|\\[\s\S])*)'|((?:[^"'()\s\\]|\\[\s\S])*))\s*\)/gi, (_m, dq?: string, sq?: string, bare?: string) => {
      urls.push(dq ?? sq ?? bare ?? '');
      return '';
    });
  return { urls, rest };
}

describe('template stylesheets carry no fonts and fetch nothing', () => {
  const FAB = `${CHAT_DIR}/runtime-fab.css`;
  const sheets = unique([
    ...chatTemplates.flatMap((t) => [t.style, t.skin].filter(Boolean).map((f) => `${CHAT_DIR}/${f}`)),
    ...callTemplates.flatMap((t) => [`${CALL_DIR}/${t.style}`, `${CALL_DIR}/${t.panel.style}`]),
    `${CALL_DIR}/runtime.css`,
    `${CHAT_DIR}/runtime.css`,
    // The launcher styles (the loader's shadow root, like runtime.css).
    FAB,
    // The call center's calls in the chat, and a screen shown in a call of either widget.
    `${CHAT_DIR}/runtime-calls.css`,
    `${CHAT_DIR}/runtime-share.css`,
    // The home cards' (Core links it into the same root) and the forms'.
    `${CHAT_DIR}/runtime-home.css`,
    `${CHAT_DIR}/runtime-form.css`,
    `${CHAT_DIR}/runtime-flow.css`,
    `${CHAT_DIR}/runtime-shop.css`,
    `${CHAT_DIR}/runtime-ticket.css`,
    `${CHAT_DIR}/runtime-menu.css`,
    `${CHAT_DIR}/runtime-print.css`,
  ]);
  for (const sheet of sheets) {
    it(sheet, () => {
      const css = read(sheet);
      // Faces belong to the template's document-level fonts stylesheet only:
      // a stylesheet in a shadow root never gets its faces fetched (Chromium),
      // and font bytes inline are downloaded by every visitor.
      expect(css).not.toMatch(/@font-face/);
      expect(css).not.toMatch(/\.woff2?\b|\.ttf\b|\.otf\b/);
      expect(css).not.toMatch(/data:(?:font|application\/(?:x-)?font)/i);
      // No other host, no extra request.
      expect(css).not.toMatch(/@import/);
      expect(css).not.toMatch(/https?:\/\//);
      // Only small inline SVGs may sit in url(), every one of them measured.
      const { urls, rest } = cssUrls(css);
      expect(rest, `a url() or data: in ${sheet} that was not measured`).not.toMatch(/url\(|data:/i);
      for (const u of urls) {
        expect(u, `url() in ${sheet}`).toMatch(/^data:image\/svg\+xml[,;]/);
        expect(Buffer.byteLength(u, 'utf8'), `inline SVG in ${sheet}`).toBeLessThanOrEqual(BUDGETS.inlineSvg);
      }
    });
  }

  it(`${FAB}: its glyphs are inline SVGs, so the ${BUDGETS.inlineSvg} B rule above measures each one`, () => {
    expect(sheets).toContain(FAB);
    const { urls } = cssUrls(read(FAB));
    expect(urls.length).toBeGreaterThan(0);
    for (const u of urls) expect(u).toMatch(/^data:image\/svg\+xml,/);
  });

  it('the url() reading takes each value whole: quoted SVGs with their own parentheses, escapes, URL(, comments', () => {
    const big = `data:image/svg+xml,%3Csvg viewBox='0 0 24 24'%3E%3Cpath transform='rotate(45 12 12)' fill='url(%23g)' d='M0 0h${'1'.repeat(BUDGETS.inlineSvg)}'/%3E%3C/svg%3E`;
    const small = 'data:image/svg+xml,%3Csvg/%3E';
    const { urls, rest } = cssUrls(`/* url(a.png) */ .a { --i: url("${big}"); } .b { background: URL( ${small} ) } .c { mask: url('${small}') }`);
    expect(urls).toEqual([big, small, small]);
    expect(rest).not.toMatch(/url\(|data:/i);
    expect(Buffer.byteLength(urls[0], 'utf8')).toBeGreaterThan(BUDGETS.inlineSvg);
    // An escaped quote or parenthesis does not end the value: the big tail after it is measured.
    const tail = `%2F%3E${'1'.repeat(BUDGETS.inlineSvg)}`;
    const dq = `data:image/svg+xml,%3Csvg d='\\")${tail}'`;
    const sq = `data:image/svg+xml,%3Csvg d="\\')${tail}"`;
    const bare = `data:image/svg+xml,%3Csvg\\)${tail}`;
    const escaped = cssUrls(`.e { --i: url("${dq}"); --j: url('${sq}'); --k: url( ${bare} ) }`);
    expect(escaped.urls).toEqual([dq, sq, bare]);
    for (const u of escaped.urls) expect(Buffer.byteLength(u, 'utf8')).toBeGreaterThan(BUDGETS.inlineSvg);
    expect(escaped.rest).not.toMatch(/url\(|data:/i);
    // A url() the reading cannot take whole stays in `rest`, where the rule sees it.
    expect(cssUrls('.d { background: url("data:image/svg+xml,x) }').rest).toMatch(/url\(/);
  });
});

// A browser without :has() (Chrome/WebView < 105, Safari < 15.4, Firefox <
// 121) drops a whole rule whose selector list holds one: the other
// selectors of that list lose their rule too (the chat header once showed
// both reply-time lines there). A :has() selector goes in a rule of its own.
describe('template stylesheets: a :has() selector never shares a rule with others', () => {
  const sheets = unique([
    ...chatTemplates.flatMap((t) => [t.style, t.skin].filter(Boolean).map((f) => `${CHAT_DIR}/${f}`)),
    ...callTemplates.flatMap((t) => [`${CALL_DIR}/${t.style}`, `${CALL_DIR}/${t.panel.style}`]),
    `${CALL_DIR}/runtime.css`,
    `${CHAT_DIR}/runtime.css`,
    `${CHAT_DIR}/runtime-calls.css`,
    `${CHAT_DIR}/runtime-share.css`,
    `${CHAT_DIR}/runtime-fab.css`,
    `${CHAT_DIR}/runtime-home.css`,
    `${CHAT_DIR}/runtime-form.css`,
    `${CHAT_DIR}/runtime-flow.css`,
    `${CHAT_DIR}/runtime-shop.css`,
    `${CHAT_DIR}/runtime-ticket.css`,
    `${CHAT_DIR}/runtime-menu.css`,
    `${CHAT_DIR}/runtime-print.css`,
  ]);
  for (const sheet of sheets) {
    it(sheet, () => {
      const mixed: string[] = [];
      postcss.parse(read(sheet)).walkRules((rule) => {
        const list = rule.selectors || [];
        const withHas = list.filter((sel) => sel.includes(':has('));
        if (withHas.length && withHas.length < list.length) mixed.push(`line ${rule.source?.start?.line}: ${list.join(', ')}`);
      });
      expect(mixed).toEqual([]);
    });
  }
});

// A box that scrolls and has round corners of its own left the open panel's own
// corners unpainted in one Chromium build (headless-shell 159, 2026-12): the
// round corners go on a wrapper that clips (`overflow: hidden`), and what is
// inside it scrolls. `.gs-lang-frame` and `.gs-lang-list` are the pattern.
describe('stylesheets of the chat widget: what scrolls has no round corners of its own', () => {
  /** Older than the rule, never seen with the fault. */
  const BEFORE = ['presentation-default.css .emoji-picker'];
  const scrolls = (decls: Record<string, string>) => Object.entries(decls).some(([prop, value]) => /^overflow(?:-[xy]|-block|-inline)?$/.test(prop) && /\b(?:auto|scroll)\b/.test(value));
  const round = (decls: Record<string, string>) => Object.entries(decls).some(([prop, value]) => /^border-(?:[a-z]+-){0,2}radius$/.test(prop) && !/^0(?:[a-z%]*)?(?:\s+0(?:[a-z%]*)?)*$/.test(value));
  /** What each selector gets from the whole stylesheet, wherever its rules are. */
  function roundScrollers(css: string): string[] {
    const bySelector = new Map<string, Record<string, string>>();
    postcss.parse(css).walkRules((rule) => {
      for (const selector of rule.selectors) {
        const decls = bySelector.get(selector) ?? {};
        rule.walkDecls((d) => { decls[d.prop] = d.value; });
        bySelector.set(selector, decls);
      }
    });
    return [...bySelector].filter(([, decls]) => scrolls(decls) && round(decls)).map(([selector]) => selector);
  }

  it('no selector gets both', () => {
    const sheets = readdirSync(resolve(ROOT, CHAT_DIR)).filter((f) => f.endsWith('.css'));
    expect(sheets.flatMap((f) => roundScrollers(read(`${CHAT_DIR}/${f}`)).map((s) => `${f} ${s}`))).toEqual(BEFORE);
  });

  it('the rule sees the fault: in one rule, in two, and one corner alone', () => {
    expect(roundScrollers('.a { border-radius: 12px; overflow-y: auto; }')).toEqual(['.a']);
    expect(roundScrollers('.a, .b { border-radius: 12px; } @media (max-width: 9px) { .b { overflow: hidden auto; } }')).toEqual(['.b']);
    expect(roundScrollers('.a { border-top-left-radius: 4px; overflow: scroll; }')).toEqual(['.a']);
    expect(roundScrollers('.f { border-radius: 12px; overflow: hidden; } .l { overflow-y: auto; border-radius: 0; }')).toEqual([]);
  });
});

describe('fonts: one document-level stylesheet per template, each face fetched only when its text is on screen', () => {
  for (const sheet of fontsStylesheets) {
    it(`${sheet}: every face is a hashed-by-build woff2 file with swap and a unicode-range`, () => {
      const css = read(`${CHAT_DIR}/${sheet}`);
      expect(css).not.toMatch(/data:|base64,/);
      expect(css).not.toMatch(/https?:\/\/|@import/);
      const faces = parseFaces(css);
      expect(faces.length).toBeGreaterThan(0);
      for (const face of faces) {
        expect(face.family, face.block).toBeTruthy();
        expect(Number.isInteger(face.weight), face.block).toBe(true);
        expect(face.block).toMatch(/font-display:\s*swap\s*;/);
        expect(face.block).toMatch(/font-style:\s*normal\s*;/);
        // Exactly one source, a woff2 file under fonts/ that exists.
        expect((face.block.match(/url\(/g) || []).length, face.block).toBe(1);
        expect(face.file, face.block).toBeTruthy();
        expect(exists(`${FONT_DIR}/${face.file}`), `${FONT_DIR}/${face.file}`).toBe(true);
        // A face without a range is fetched for any character: only a family's
        // LAST face (the fallback a browser without unicode-range uses) may
        // omit it, and only when an earlier face of the same family has one.
        if (!face.ranges) {
          const same = faces.filter((f) => f.family === face.family && f.weight === face.weight);
          expect(same[same.length - 1], `${face.family} ${face.weight}: only the last face may omit unicode-range`).toBe(face);
        }
      }
    });

    it(`${sheet}: no emoji or symbol block claimed, so they never download a face`, () => {
      for (const face of parseFaces(read(`${CHAT_DIR}/${sheet}`))) {
        if (!face.ranges) continue;
        for (const cp of [0x1f600, 0x1f44b, 0x2764, 0x2600]) {
          expect(covers(face, cp), `${face.family} ${face.weight} claims U+${cp.toString(16)}`).toBe(false);
        }
      }
    });
  }

  // The fonts stylesheet sits in the customer's own <head>, after the site's
  // CSS: a face there under a family the site may have too (IRANSans, Figtree)
  // redraws the site's text with the widget's file. The widgets' families
  // carry a name of their own, and the widgets' stylesheets name those.
  it('every face has a family name of the widgets\' own, and no stylesheet names a family nobody declares', () => {
    const families = new Set(fontsStylesheets.flatMap((s) => parseFaces(read(`${CHAT_DIR}/${s}`))).map((f) => f.family));
    expect(families.size).toBeGreaterThan(0);
    for (const f of families) expect(f, `"${f}" may be the site's own family`).toMatch(/WY$/);
    const SYSTEM = new Set(['Segoe UI', 'SF Mono', 'Noto Sans', 'Noto Sans Arabic', 'PingFang SC', 'Microsoft YaHei', 'Noto Sans SC', 'Noto Sans CJK SC',
      'Hiragino Sans', 'Yu Gothic UI', 'Noto Sans JP', 'Noto Sans CJK JP', 'Apple SD Gothic Neo', 'Malgun Gothic', 'Noto Sans KR', 'Noto Sans CJK KR']);
    const sheets = unique([
      ...fontsStylesheets.map((s) => `${CHAT_DIR}/${s}`),
      ...chatTemplates.flatMap((t) => [t.style, t.skin].filter(Boolean).map((f) => `${CHAT_DIR}/${f}`)),
      ...callTemplates.flatMap((t) => [`${CALL_DIR}/${t.style}`, `${CALL_DIR}/${t.panel.style}`]),
      `${CHAT_DIR}/runtime-calls.css`, `${CHAT_DIR}/runtime-share.css`,
      `${CALL_DIR}/runtime.css`, `${CHAT_DIR}/runtime.css`, `${CHAT_DIR}/runtime-fab.css`, `${CHAT_DIR}/runtime-home.css`, `${CHAT_DIR}/runtime-lang.css`,
      `${CHAT_DIR}/runtime-form.css`,
      `${CHAT_DIR}/runtime-flow.css`,
      `${CHAT_DIR}/runtime-shop.css`,
      `${CHAT_DIR}/runtime-ticket.css`,
      `${CHAT_DIR}/runtime-menu.css`,
      `${CHAT_DIR}/runtime-print.css`,
    ]);
    let named = 0;
    for (const sheet of sheets) {
      postcss.parse(read(sheet)).walkDecls(/^(?:font|font-family|--font|--wy-latin|--wy-script|--gs-presentation-font(?:-system)?)$/, (decl) => {
        for (const [, family] of decl.value.matchAll(/['"]([^'"]+)['"]/g)) {
          if (SYSTEM.has(family)) continue;
          named += 1;
          expect(families.has(family), `${sheet}:${decl.source?.start?.line} names "${family}"`).toBe(true);
        }
      });
    }
    expect(named).toBeGreaterThan(0);
  });

  // IRANSans has part of the Arabic script (its unicode-range says all of
  // it): a sentence of these would be drawn half in it (P2A.md §6.6).
  it('a language IRANSans is not for never has it in its stack, in every template of both widgets', () => {
    const LANGS = ['ar', 'ur', 'he', 'hi', 'zh', 'ja', 'ko'];
    for (const file of unique([
      ...chatTemplates.map((t) => `${CHAT_DIR}/${t.style}`), ...callTemplates.map((t) => `${CALL_DIR}/${t.style}`),
    ])) {
      const stacks: string[] = [];
      postcss.parse(read(file)).walkRules(/:lang\(ar\)/, (rule) => {
        for (const lang of LANGS) expect(rule.selector, `${file}: ${lang}`).toContain(`:lang(${lang})`);
        rule.walkDecls(/^(?:font-family|--font)$/, (decl) => { stacks.push(decl.value); });
      });
      expect(stacks, file).toHaveLength(1);
      expect(stacks[0], file).not.toContain('IRANSans');
      expect(stacks[0], file).toContain('system-ui');
    }
    for (const sheet of fontsStylesheets) {
      const system = /--gs-presentation-font-system:([^;]+);/.exec(read(`${CHAT_DIR}/${sheet}`));
      expect(system?.[1], sheet).toBeTruthy();
      expect(system![1]).not.toContain('IRANSans');
    }
  });

  it('every font file is named by a fonts stylesheet, and no two files are the same bytes', () => {
    const faces = fontsStylesheets.flatMap((s) => parseFaces(read(`${CHAT_DIR}/${s}`)));
    const named = new Set(faces.map((f) => f.file));
    // An OFL face's licence text may sit next to its files (for a family a stylesheet names).
    const all = readdirSync(resolve(ROOT, FONT_DIR));
    for (const f of all.filter((n) => n.endsWith('.txt'))) {
      const family = (f.match(/^OFL-([A-Za-z]+)\.txt$/) || [])[1];
      expect(family && faces.some((face) => face.family === `${family}WY`), `${FONT_DIR}/${f}: not the licence of a shipped family`).toBe(true);
    }
    const files = all.filter((n) => !n.endsWith('.txt'));
    for (const f of files) {
      expect(f).toMatch(/^[a-z0-9-]+\.woff2$/);
      expect(named.has(f), `${FONT_DIR}/${f} is shipped but no fonts stylesheet names it`).toBe(true);
    }
    const digests = files.map((f) => createHash('sha256').update(readFileSync(resolve(ROOT, FONT_DIR, f))).digest('hex'));
    expect(new Set(digests).size, 'two font files hold the same bytes: point both faces at one file').toBe(files.length);
  });

  it(`every font file is at most ${BUDGETS.fonts.file} bytes`, () => {
    for (const f of readdirSync(resolve(ROOT, FONT_DIR)).filter((n) => n.endsWith('.woff2'))) {
      const size = readFileSync(resolve(ROOT, FONT_DIR, f)).length;
      expect(size, `${FONT_DIR}/${f}`).toBeLessThanOrEqual(BUDGETS.fonts.file);
    }
  });
});

// ─── prepare(): what a first paint downloads ─────────────────────────────

/**
 * Boots the registry and the template's renderer in a bare window, calls
 * prepare(context) with a recording document.fonts.load, and returns the
 * font files the browser would fetch for those loads (the faces whose
 * family and weight match and whose unicode-range meets the sample text).
 */
async function firstPaintFonts(t: ChatTemplate, locale: string, opts: { hang?: boolean } = {}) {
  const dom = new JSDOM('<!doctype html><html><head></head><body></body></html>', { runScripts: 'outside-only' });
  const win = dom.window as unknown as Window & Record<string, unknown> & { eval: (s: string) => void };
  const loads: Array<{ spec: string; text: string }> = [];
  Object.defineProperty(win.document, 'fonts', {
    configurable: true,
    value: {
      load: (spec: string, text = 'BESbswy') => {
        loads.push({ spec, text });
        return opts.hang ? new Promise(() => {}) : Promise.resolve([]);
      },
    },
  });
  win.eval(read(`${CHAT_DIR}/presentation-registry.js`));
  win.eval(read(`${CHAT_DIR}/${t.script}`));
  const registry = win.__gs_presentation_registry as { resolve: (id: string) => { globalKey: string } } | undefined;
  const descriptor = registry?.resolve(t.id);
  const mod = descriptor ? (win[descriptor.globalKey] as { prepare?: (c?: unknown) => unknown }) : undefined;
  expect(mod, `renderer of "${t.id}" registers under its descriptor's globalKey`).toBeTruthy();

  const started = Date.now();
  let threw: unknown = null;
  let ready: unknown = null;
  try {
    ready = typeof mod!.prepare === 'function' ? mod!.prepare({ locale, templateId: t.id }) : null;
  } catch (e) { threw = e; }
  await Promise.resolve(ready);
  const elapsed = Date.now() - started;

  const faces = t.fonts ? parseFaces(read(`${CHAT_DIR}/${t.fonts}`)) : [];
  const files = new Set<string>();
  for (const { spec, text } of loads) {
    const m = spec.match(/^\s*(\d+)\s+\S+\s+['"]?([^'"]+?)['"]?\s*$/);
    expect(m, `document.fonts.load("${spec}")`).toBeTruthy();
    const weight = Number(m![1]);
    const family = m![2];
    const matching = faces.filter((f) => f.family === family && f.weight === weight);
    expect(matching.length, `prepare() asks for ${family} ${weight}, which ${t.fonts} does not declare`).toBeGreaterThan(0);
    for (const ch of text) {
      const cp = ch.codePointAt(0)!;
      for (const f of matching) if (covers(f, cp)) files.add(f.file);
    }
  }
  const bytes = [...files].reduce((n, f) => n + readFileSync(resolve(ROOT, FONT_DIR, f)).length, 0);
  dom.window.close();
  return { threw, elapsed, files: [...files], bytes };
}

describe('prepare(): bounded, never throws, warms only what the first paint draws', () => {
  for (const t of chatTemplates) {
    for (const locale of ['fa', 'en', 'tr']) {
      it(`"${t.id}" in ${locale}`, async () => {
        const r = await firstPaintFonts(t, locale);
        expect(r.threw).toBeNull();
        const budget = locale === 'fa' ? BUDGETS.fonts.persianFirstPaint : BUDGETS.fonts.latinFirstPaint;
        expect(r.bytes, `first paint fonts ${r.files.join(', ')}`).toBeLessThanOrEqual(budget);
      });
    }

    it(`"${t.id}" settles within 600 ms even if a font never arrives`, async () => {
      const r = await firstPaintFonts(t, 'fa', { hang: true });
      expect(r.threw).toBeNull();
      expect(r.elapsed).toBeLessThan(600);
    });
  }

  // The International skins draw Latin text in Figtree, whose Turkish letters
  // (ğ ş İ, on every Turkish first paint) are a file of their own; Template 1
  // and 2 keep Inter's one Latin file, Turkish included.
  const byId = (id: string) => chatTemplates.find((t) => t.id === id)!;
  for (const id of ['t1-intl', 't2-intl']) {
    it(`"${id}": Figtree's Latin file in English, both Figtree files in Turkish, IRANSans only in Persian`, async () => {
      expect((await firstPaintFonts(byId(id), 'en')).files).toEqual(['figtree-latin.woff2']);
      expect((await firstPaintFonts(byId(id), 'tr')).files.sort()).toEqual(['figtree-latin.woff2', 'figtree-tr.woff2']);
      expect((await firstPaintFonts(byId(id), 'fa')).files.every((f) => f.startsWith('iransans-'))).toBe(true);
    });
  }
  for (const id of ['t1', 't2']) {
    it(`"${id}": Inter's Latin file in English and in Turkish, never Figtree`, async () => {
      expect((await firstPaintFonts(byId(id), 'en')).files).toEqual(['inter-500-latin.woff2']);
      expect((await firstPaintFonts(byId(id), 'tr')).files).toEqual(['inter-500-latin.woff2']);
    });
  }
});

// ─── Renderers: pure presentation ─────────────────────────────────────────

describe('renderers reach no network, no storage and no other host', () => {
  const scripts = unique([
    ...chatTemplates.map((t) => `${CHAT_DIR}/${t.script}`),
    // A renderer's extras are renderer markup too.
    ...chatTemplates.flatMap((t) => (t.extras ? [`${CHAT_DIR}/${t.extras}`] : [])),
    ...callTemplates.flatMap((t) => [`${CALL_DIR}/${t.script}`, `${CALL_DIR}/${t.panel.script}`]),
    `${CHAT_DIR}/presentation-registry.js`,
    `${CALL_DIR}/presentation-registry.js`,
    // Core's emoji keywords: pure data, held to the same rules.
    `${CHAT_DIR}/runtime-emoji.js`,
    // The bridge to the call widget of the page, and a shown screen (the host asks the server).
    `${CHAT_DIR}/runtime-calls.js`,
    `${CHAT_DIR}/runtime-share.js`,
    // The home cards' markup, and the queue's place (Core asks for it).
    `${CHAT_DIR}/runtime-home.js`,
    `${CHAT_DIR}/runtime-queue.js`,
    // The language selector (Core asks for the language and keeps the choice).
    `${CHAT_DIR}/runtime-lang.js`,
    // The workspace's forms (Core asks, keeps and sends).
    `${CHAT_DIR}/runtime-form.js`,
    `${CHAT_DIR}/runtime-flow.js`,
    `${CHAT_DIR}/runtime-shop.js`,
    `${CHAT_DIR}/runtime-ticket.js`,
    // The chat's menu, the separate window and the printout (Core asks, keeps and sends).
    `${CHAT_DIR}/runtime-menu.js`,
    `${CHAT_DIR}/runtime-window.js`,
    `${CHAT_DIR}/runtime-print.js`,
  ]);
  for (const script of scripts) {
    it(script, () => {
      const src = read(script);
      for (const banned of [
        /\bfetch\s*\(/, /XMLHttpRequest/, /\bWebSocket\b/, /\bEventSource\b/, /sendBeacon/,
        /\blocalStorage\b/, /\bsessionStorage\b/, /\bindexedDB\b/, /document\.cookie/,
        /\bimport\s*\(/, /importScripts/, /\beval\s*\(/, /new\s+Function\s*\(/,
      ]) {
        expect(src, `${script} must not contain ${banned}`).not.toMatch(banned);
      }
      // No address of any host. XML namespace names (createElementNS) are
      // identifiers, not requests.
      const urls = src.match(/https?:\/\/[^\s'"`)]+/g) || [];
      const NAMESPACES = /^http:\/\/www\.w3\.org\/(?:2000\/svg|1999\/xlink|1999\/xhtml|1998\/Math\/MathML)$/;
      for (const url of urls) expect(url, `${script} names a host`).toMatch(NAMESPACES);
    });
  }
});

// ─── Size budgets, as shipped ─────────────────────────────────────────────

describe('size budgets (minified as shipped, gzip level 5)', () => {
  // Each brand's build ships its own loader (the RESPOK one without the Iran
  // region's kit): both are page-view bytes.
  for (const brand of ['iran', 'respok'] as const) {
    it(`chat loader.js ≤ ${BUDGETS.chat.loader} B in the ${brand} build: every page view of every site downloads it`, () => {
      expect(shippedGzip(`${CHAT_DIR}/loader.js`, brand)).toBeLessThanOrEqual(BUDGETS.chat.loader);
    });
  }

  // Each template in the build of every edition that offers it.
  for (const t of chatTemplates) {
    const brands = brandsOf(t.id);
    it(`chat template "${t.id}" (${brands.join(', ')})`, () => {
      expect(brands.length, 'a template no edition offers').toBeGreaterThan(0);
      for (const brand of brands) {
        const renderer = shippedGzip(`${CHAT_DIR}/${t.script}`, brand);
        const style = shippedGzip(`${CHAT_DIR}/${t.style}`, brand);
        const skin = t.skin ? shippedGzip(`${CHAT_DIR}/${t.skin}`, brand) : 0;
        const fonts = t.fonts ? shippedGzip(`${CHAT_DIR}/${t.fonts}`, brand) : 0;
        expect(renderer, `${t.script} (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.renderer);
        expect(style, `${t.style} (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.stylesheet);
        expect(skin, `${t.skin} (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.skin);
        expect(fonts, `${t.fonts} (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.fontsStylesheet);
        // The extras come after the first paint: not first-open bytes.
        expect(renderer + style + skin + fonts, `first-open template bytes (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.templateTotal);
        if (t.extras) expect(shippedGzip(`${CHAT_DIR}/${t.extras}`, brand), `${t.extras} (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.extras);
      }
    });
  }

  it(`Core's renderer features ≤ ${BUDGETS.chat.ext} B, late features ≤ ${BUDGETS.chat.late} B and emoji keywords ≤ ${BUDGETS.chat.emoji} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-ext.js`, brand), `runtime-ext.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.ext);
      expect(shippedGzip(`${CHAT_DIR}/runtime-late.js`, brand), `runtime-late.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.late);
      expect(shippedGzip(`${CHAT_DIR}/runtime-emoji.js`, brand), `runtime-emoji.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.emoji);
    }
  });

  // The launcher styles' stylesheet (issue #340): only a workspace wearing one downloads it.
  it(`chat runtime-fab.css ≤ ${BUDGETS.chat.fab} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-fab.css`, brand)).toBeLessThanOrEqual(BUDGETS.chat.fab);
    }
  });

  // Calls: the bridge for the workspaces that offer them in the chat, the shown screen for a live call that may share one (both widgets).
  it(`chat runtime-calls.js ≤ ${BUDGETS.chat.calls} B and .css ≤ ${BUDGETS.chat.callsCss} B, runtime-share.js ≤ ${BUDGETS.chat.share} B and .css ≤ ${BUDGETS.chat.shareCss} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-calls.js`, brand), `runtime-calls.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.calls);
      expect(shippedGzip(`${CHAT_DIR}/runtime-calls.css`, brand), `runtime-calls.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.callsCss);
      expect(shippedGzip(`${CHAT_DIR}/runtime-share.js`, brand), `runtime-share.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.share);
      expect(shippedGzip(`${CHAT_DIR}/runtime-share.css`, brand), `runtime-share.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.shareCss);
    }
  });

  // The workspace's forms: only the visitors who are asked download them.
  it(`chat runtime-form.js ≤ ${BUDGETS.chat.form} B and .css ≤ ${BUDGETS.chat.formCss} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-form.js`, brand), `runtime-form.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.form);
      expect(shippedGzip(`${CHAT_DIR}/runtime-form.css`, brand), `runtime-form.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.formCss);
    }
  });

  // Shopping cards: only the visitors whose chat has one download them.
  it(`chat runtime-shop.js ≤ ${BUDGETS.chat.shop} B and .css ≤ ${BUDGETS.chat.shopCss} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-shop.js`, brand), `runtime-shop.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.shop);
      expect(shippedGzip(`${CHAT_DIR}/runtime-shop.css`, brand), `runtime-shop.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.shopCss);
    }
  });

  // Tickets: only the visitors who open them download them.
  it(`chat runtime-ticket.js ≤ ${BUDGETS.chat.ticket} B and .css ≤ ${BUDGETS.chat.ticketCss} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-ticket.js`, brand), `runtime-ticket.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.ticket);
      expect(shippedGzip(`${CHAT_DIR}/runtime-ticket.css`, brand), `runtime-ticket.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.ticketCss);
    }
  });

  // What a visitor can do with their chat: only the workspaces that turned a part of it on.
  it(`chat runtime-menu.js ≤ ${BUDGETS.chat.menu} B and .css ≤ ${BUDGETS.chat.menuCss} B, runtime-window.js ≤ ${BUDGETS.chat.window} B, runtime-print.js ≤ ${BUDGETS.chat.print} B and .css ≤ ${BUDGETS.chat.printCss} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-menu.js`, brand), `runtime-menu.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.menu);
      expect(shippedGzip(`${CHAT_DIR}/runtime-menu.css`, brand), `runtime-menu.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.menuCss);
      expect(shippedGzip(`${CHAT_DIR}/runtime-window.js`, brand), `runtime-window.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.window);
      expect(shippedGzip(`${CHAT_DIR}/runtime-print.js`, brand), `runtime-print.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.print);
      expect(shippedGzip(`${CHAT_DIR}/runtime-print.css`, brand), `runtime-print.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.printCss);
    }
  });

  // Core: everyone who opens the chat. Its languages are cut from the one
  // runtime.js; a pack's carries that pack.
  const cores: Array<[string, string]> = [
    ...['fa', 'en', 'tr'].map((id): [string, string] => [`runtime-${id}.js`, runtimeForLocale(read(`${CHAT_DIR}/runtime.js`), id)]),
    ...chatLanguageFiles(ROOT).filter(([name]) => !name.startsWith('runtime-i18n-')),
  ];
  it(`chat runtime.js, as runtime-<id>.js, ≤ ${BUDGETS.chat.core} B in every language, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      for (const [name, source] of cores) {
        expect(gzipSync(Buffer.from(transformWidgetAsset('runtime.js', source, brand), 'utf8'), { level: 5 }).length, `${name} (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.core);
      }
    }
  }, 60_000);

  // Core's parts: only the workspaces with the option, on the first open.
  const { partForms, partFlows, partTickets, partShop, partControls, partLang, partHome, partCalls } = BUDGETS.chat;
  const parts = { forms: partForms, flows: partFlows, tickets: partTickets, shop: partShop, controls: partControls, lang: partLang, home: partHome, calls: partCalls };
  it('every runtime-part-*.js has its budget', () => {
    expect(readdirSync(CHAT_DIR).filter((f) => f.startsWith('runtime-part-')).sort()).toEqual(Object.keys(parts).map((id) => `runtime-part-${id}.js`).sort());
  });
  for (const [id, max] of Object.entries(parts)) {
    it(`chat runtime-part-${id}.js ≤ ${max} B, in both builds`, () => {
      for (const brand of ['iran', 'respok'] as const) expect(shippedGzip(`${CHAT_DIR}/runtime-part-${id}.js`, brand), `runtime-part-${id}.js (${brand})`).toBeLessThanOrEqual(max);
    });
  }

  // A guided flow: only the visitors who start one download it.
  it(`chat runtime-flow.js ≤ ${BUDGETS.chat.flow} B and .css ≤ ${BUDGETS.chat.flowCss} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-flow.js`, brand), `runtime-flow.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.flow);
      expect(shippedGzip(`${CHAT_DIR}/runtime-flow.css`, brand), `runtime-flow.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.flowCss);
    }
  });

  // The home cards and the queue's place: only the workspaces that use them download them.
  it(`chat runtime-home.js ≤ ${BUDGETS.chat.home} B, runtime-home.css ≤ ${BUDGETS.chat.homeCss} B and runtime-queue.js ≤ ${BUDGETS.chat.queue} B, in both builds`, () => {
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-home.js`, brand), `runtime-home.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.home);
      expect(shippedGzip(`${CHAT_DIR}/runtime-home.css`, brand), `runtime-home.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.homeCss);
      expect(shippedGzip(`${CHAT_DIR}/runtime-queue.js`, brand), `runtime-queue.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.queue);
    }
  });

  // The visitor languages: only where the Super Admin has set some up.
  it(`chat runtime-lang.js ≤ ${BUDGETS.chat.lang} B, runtime-lang.css ≤ ${BUDGETS.chat.langCss} B and every language's file ≤ ${BUDGETS.chat.languagePack} B, in both builds`, () => {
    const languages = chatLanguageFiles(ROOT).filter(([name]) => name.startsWith('runtime-i18n-'));
    expect(languages.length).toBeGreaterThanOrEqual(3);
    for (const brand of ['iran', 'respok'] as const) {
      expect(shippedGzip(`${CHAT_DIR}/runtime-lang.js`, brand), `runtime-lang.js (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.lang);
      expect(shippedGzip(`${CHAT_DIR}/runtime-lang.css`, brand), `runtime-lang.css (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.langCss);
      for (const [name, source] of languages) {
        const out = transformWidgetAsset('runtime.js', Buffer.from(source, 'utf8'), brand);
        expect(gzipSync(Buffer.from(out, 'utf8'), { level: 5 }).length, `${name} (${brand})`).toBeLessThanOrEqual(BUDGETS.chat.languagePack);
      }
    }
  });

  // The call widget. l.js as a build ships it: with that build's own names in
  // it, made as scripts/call-widget-hash.js makes them (in its order, each
  // file's shipped bytes' sha256, 12 hex) and the chat build's names for the
  // fonts stylesheet and LiveKit (scripts/widget-hash.js: md5, 8 hex).
  const CALL_BRANDS = ['iran', 'respok'] as const;
  // The engine cut by language (runtime-core.js, runtime-i18n-<id>.js), made
  // from runtime.js as the script makes it (scripts/build/runtimeLocales.mjs).
  const callGenerated = new Map(callRuntimeFiles(read(`${CALL_DIR}/runtime.js`)) as Array<[string, string]>);
  const callFiles = ['runtime.js', ...callGenerated.keys(), 'runtime.css', ...readdirSync(resolve(ROOT, CALL_DIR)).filter((f) => /^presentation-[a-z0-9-]+\.(js|css)$/.test(f)).sort()];
  const callSource = (path: string) => {
    const name = path.split('/').pop()!;
    return path.startsWith(`${CALL_DIR}/`) && callGenerated.has(name) ? Buffer.from(callGenerated.get(name)!, 'utf8') : readFileSync(resolve(ROOT, path));
  };
  const shippedBytes = (path: string, brand: Brand) => Buffer.from(transformWidgetAsset(path.split('/').pop()!, callSource(path), brand), 'utf8');
  const callGzip = (name: string, brand: Brand) => gzipSync(shippedBytes(`${CALL_DIR}/${name}`, brand), { level: 5 }).length;
  /** What a built l.js runs as the engine: the core with its largest language file. */
  const builtEngine = (brand: Brand) => callGzip('runtime-core.js', brand)
    + Math.max(...[...callGenerated.keys()].filter((n) => n.startsWith('runtime-i18n-')).map((n) => callGzip(n, brand)));
  const hex = (algorithm: 'sha256' | 'md5', bytes: Buffer, length: number) => createHash(algorithm).update(bytes).digest('hex').slice(0, length);
  const callBuilds = new Map<Brand, { files: Record<string, string>; packs?: string; livekit: string; fonts: string }>();
  const callBuild = (brand: Brand) => {
    if (!callBuilds.has(brand)) {
      // The visitor languages' one hash, of every file's name and bytes.
      const languages = callPackFiles(ROOT);
      const whole = languages.map(([name, text]) => `${name}\n${transformWidgetAsset(name, Buffer.from(text, 'utf8'), brand)}`).join('');
      callBuilds.set(brand, {
        ...(whole ? { packs: [hex('sha256', Buffer.from(whole, 'utf8'), 12), ...languages.map(([name]) => name.slice('runtime-i18n-'.length, -3))].join(' ') } : {}),
        files: Object.fromEntries(callFiles.map((f) => [f, f.replace(/\.(js|css)$/, `.${hex('sha256', shippedBytes(`${CALL_DIR}/${f}`, brand), 12)}.$1`)])),
        livekit: `/widget/vendor/livekit-client.umd.min.${hex('md5', readFileSync(resolve(ROOT, CHAT_DIR, 'vendor/livekit-client.umd.min.js')), 8)}.js`,
        fonts: `/widget/presentation-default-fonts.${hex('md5', shippedBytes(`${CHAT_DIR}/presentation-default-fonts.css`, brand), 8)}.css`,
      });
    }
    return callBuilds.get(brand)!;
  };
  /** l.js with this build's names in it; `chat` replaces the chat build's two names. */
  const builtLoaderSource = (brand: Brand, chat?: { livekit: string; fonts: string }) => {
    const { files, packs, livekit, fonts } = callBuild(brand);
    return transformWidgetAsset('l.js', readFileSync(resolve(ROOT, CALL_DIR, 'l.js')), brand, {
      define: { __CALL_WIDGET_BUILD__: JSON.stringify(JSON.stringify({ files, ...(packs ? { packs } : {}), livekit: chat?.livekit ?? livekit, fonts: chat?.fonts ?? fonts })) },
    });
  };
  const builtLoader = (brand: Brand) => gzipSync(Buffer.from(builtLoaderSource(brand), 'utf8'), { level: 5 }).length;

  it('the call l.js measured is the one a build ships: scripts/call-widget-hash.js, run on a scratch tree, writes the same names and the same l.js', () => {
    for (const brand of CALL_BRANDS) {
      const real = buildCallWidget(brand);
      try {
        // Every file's own name (its shipped bytes' sha256, 12 hex), in the
        // script's order: a repeated fake hash compresses better than real names.
        expect(Object.entries(callBuild(brand).files), `names (${brand})`).toEqual(Object.entries(real.manifest.files));
        // Given the chat manifest's names the scratch build was handed, the
        // very bytes the script writes (the define's encoding included).
        const src = builtLoaderSource(brand, { livekit: real.manifest.livekit!, fonts: real.manifest.fonts! });
        expect(src === real.loader, `l.js (${brand}) differs from the one scripts/call-widget-hash.js writes`).toBe(true);
      } finally {
        real.cleanup();
      }
    }
  }, 60_000);
  /** A file every template ships: measured in both builds, the larger counts. */
  const both = (path: string) => Math.max(...CALL_BRANDS.map((b) => shippedGzip(path, b)));
  /** The brand whose build ships a call template (the edition that offers it). */
  const callBrandOf = (id: string) => unique((Object.keys(EDITION_CALL_WIDGET_TEMPLATES) as Array<keyof typeof EDITION_CALL_WIDGET_TEMPLATES>)
    .filter((e) => (EDITION_CALL_WIDGET_TEMPLATES[e].offered as readonly string[]).includes(id))
    .map((e) => EDITION_BRAND[e]));

  it(`call l.js ≤ ${BUDGETS.call.loader} B as built, the engine ≤ ${BUDGETS.call.engine} B (built: the core and a language; runtime.js whole), runtime.css ≤ ${BUDGETS.call.runtimeCss} B, in both builds`, () => {
    for (const brand of CALL_BRANDS) expect(builtLoader(brand), `l.js built (${brand})`).toBeLessThanOrEqual(BUDGETS.call.loader);
    for (const brand of CALL_BRANDS) expect(builtEngine(brand), `runtime-core.js + runtime-i18n (${brand})`).toBeLessThanOrEqual(BUDGETS.call.engine);
    expect(both(`${CALL_DIR}/runtime.js`)).toBeLessThanOrEqual(BUDGETS.call.engine);
    expect(both(`${CALL_DIR}/runtime.css`)).toBeLessThanOrEqual(BUDGETS.call.runtimeCss);
    expect(both(`${CALL_DIR}/runtime-i18n-content.js`)).toBeLessThanOrEqual(BUDGETS.call.content);
  });

  for (const t of callTemplates) {
    const brands = callBrandOf(t.id);
    it(`call template "${t.id}" (${brands.join(', ')}): page load and first open`, () => {
      expect(brands.length, 'a template no edition offers').toBeGreaterThan(0);
      for (const brand of brands) {
        const core = shippedGzip(`${CALL_DIR}/${t.script}`, brand);
        const skin = shippedGzip(`${CALL_DIR}/${t.style}`, brand);
        const panel = shippedGzip(`${CALL_DIR}/${t.panel.script}`, brand);
        const panelCss = shippedGzip(`${CALL_DIR}/${t.panel.style}`, brand);
        expect(core, `${t.script} (${brand})`).toBeLessThanOrEqual(BUDGETS.call.presentation);
        expect(skin, `${t.style} (${brand})`).toBeLessThanOrEqual(BUDGETS.call.stylesheet);
        expect(panel, `${t.panel.script} (${brand})`).toBeLessThanOrEqual(BUDGETS.call.panel);
        expect(panelCss, `${t.panel.style} (${brand})`).toBeLessThanOrEqual(BUDGETS.call.panelCss);
        expect(panel + panelCss, `first open (${brand})`).toBeLessThanOrEqual(BUDGETS.call.firstOpenTotal);
        const pageLoad = builtLoader(brand) + shippedGzip(`${CALL_DIR}/presentation-registry.js`, brand) + builtEngine(brand)
          + core + shippedGzip(`${CALL_DIR}/runtime.css`, brand) + skin + shippedGzip(`${CHAT_DIR}/presentation-default-fonts.css`, brand);
        expect(pageLoad, `page load (${brand})`).toBeLessThanOrEqual(BUDGETS.call.pageLoadTotal);
      }
    });
  }

  it('the call caps are consistent: a total is never above the sum of its parts\' caps', () => {
    const c = BUDGETS.call;
    expect(c.firstOpenTotal).toBeLessThanOrEqual(c.panel + c.panelCss);
    expect(c.pageLoadTotal).toBeLessThanOrEqual(c.loader + c.engine + c.presentation + c.runtimeCss + c.stylesheet + BUDGETS.chat.fontsStylesheet);
  });
});
