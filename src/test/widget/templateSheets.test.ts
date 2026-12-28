/**
 * What every chat template's stylesheets keep on a customer's page, whatever
 * that page is (public/widget/presentation-*.css, each template's stylesheet
 * then its skin):
 *   - a help article's code block and table scroll on their own when they are
 *     wider than the panel, whose own scroller hides what is past its edge;
 *   - a colour comes from a custom property somebody defines;
 *   - a button filled with the accent has the accent's ink, so a light brand
 *     colour stays readable;
 *   - lengths are px: `rem` is the customer's <html> font size, also inside
 *     a shadow root;
 *   - a height in `dvh` has the same height in `vh` before it, for a browser
 *     that does not know the unit;
 *   - a numbered step's paragraphs and lists stand under each other, and the
 *     numbers start where the article says;
 *   - an e-mail or phone field, always left to right, lines up with its form.
 *   - a rule for the longer visitor languages leaves the three the widgets
 *     were drawn with (English, Persian, Turkish) as they are.
 * The same in Chromium, on a page with such CSS: e2e/widgetHostPage.spec.ts.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { CHAT_WIDGET_TEMPLATES } from '../../../shared/widgetTemplates';
import { transformWidgetAsset } from '../../../scripts/build/widgetBrand.mjs';

const DIR = 'public/widget';
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const templates = (Object.values(CHAT_WIDGET_TEMPLATES) as Array<{ id: string; style: string; skin: string | null }>)
  .map((t) => ({ id: t.id, sheets: [t.style, ...(t.skin ? [t.skin] : [])] }));
const sheets = [...new Set(templates.flatMap((t) => t.sheets)), 'runtime.css', 'runtime-fab.css', 'runtime-home.css', 'runtime-form.css', 'runtime-flow.css', 'runtime-shop.css', 'runtime-ticket.css', 'runtime-menu.css', 'runtime-calls.css', 'runtime-share.css'];

/** The declarations the stylesheets give `selector` itself, outside any at-rule; a later one wins. */
function declared(files: string[], selector: string): Record<string, string> {
  const out: Record<string, string> = {};
  for (const f of files) {
    postcss.parse(read(`${DIR}/${f}`)).walkRules((rule) => {
      if (rule.parent?.type !== 'root' || !rule.selectors.includes(selector)) return;
      rule.walkDecls((d) => { out[d.prop] = d.value; });
    });
  }
  return out;
}

describe('a rule for the longer visitor languages', () => {
  it('leaves English, Persian and Turkish out, all three, in every stylesheet of both widgets', () => {
    let seen = 0;
    for (const dir of [DIR, 'public/call-widget']) {
      for (const file of readdirSync(resolve(process.cwd(), dir)).filter((f) => f.endsWith('.css'))) {
        postcss.parse(read(`${dir}/${file}`)).walkRules((rule) => {
          for (const [, list] of rule.selector.matchAll(/:not\(((?:[^()]|\([^()]*\))*)\)/g)) {
            const out = [...list.matchAll(/:lang\(([\w-]+)\)/g)].map((m) => m[1]);
            if (!out.length) continue;
            seen += 1;
            expect(out.sort(), `${dir}/${file}: ${rule.selector}`).toEqual(['en', 'fa', 'tr']);
          }
        });
      }
    }
    expect(seen).toBeGreaterThan(5);
  });
});

describe('a help article wider than the panel', () => {
  for (const t of templates) {
    it(`${t.id}: a code block scrolls in its own box, read from its start`, () => {
      const pre = declared(t.sheets, '.kb-article-body pre');
      expect(pre['overflow-x']).toBe('auto');
      expect(pre['max-width']).toBe('100%');
      expect(pre.direction).toBe('ltr');
    });

    it(`${t.id}: a table scrolls in its own box`, () => {
      const table = declared(t.sheets, '.kb-article-body table');
      // overflow applies to a block, not to a table box.
      expect(table).toMatchObject({ display: 'block', 'overflow-x': 'auto', 'max-width': '100%' });
    });
  }
});

describe('a numbered list in a help article', () => {
  for (const t of templates) {
    it(`${t.id}: a step stacks what it holds, its number beside it`, () => {
      const li = declared(t.sheets, '.kb-article-body ol > li');
      const badge = declared(t.sheets, '.kb-article-body ol > li::before');
      // A row would put a second paragraph or a list beside the first one.
      expect(li.display).toBeUndefined();
      if (badge.content) {
        expect(li.position).toBe('relative');
        expect(badge).toMatchObject({ position: 'absolute', 'inset-inline-start': '0' });
      }
    });

    it(`${t.id}: a template's own numbers start and count as the article's list does`, () => {
      const counter = /^counter\((\w+)\)$/.exec(declared(t.sheets, '.kb-article-body ol > li::before').content ?? '')?.[1];
      if (!counter) return; // the browser's own numbers
      // `--wy-ol`: Core's sanitizer, on a list with a start of its own (runtime.js).
      expect(declared(t.sheets, '.kb-article-body ol')['counter-reset']).toBe(`${counter} var(--wy-ol, 0)`);
      const li = declared(t.sheets, '.kb-article-body ol > li');
      expect(li['counter-increment']).toBe(counter);
      // A list inside a step starts at its own 1.
      expect(li['--wy-ol']).toBe('initial');
      expect(declared(t.sheets, '.kb-article-body ol[reversed] > li')['counter-increment']).toBe(`${counter} -1`);
    });
  }
});

describe('forms', () => {
  it('default and intl: a left-to-right field stands at the right only in a right-to-left form', () => {
    const sheet = ['presentation-default.css', 'presentation-intl.css'];
    expect(declared(sheet, ".prechat-input[dir='ltr']")['text-align']).toBeUndefined();
    expect(declared(sheet, "[dir='rtl'] .prechat-input[dir='ltr']")['text-align']).toBe('right');
  });
});

describe('heights', () => {
  it.each(sheets)('%s: a value in dvh follows the same one in vh, also as shipped', (f) => {
    const of = (css: string) => {
      const found: string[] = [];
      let dynamic = 0;
      postcss.parse(css).walkDecls((d) => {
        if (!/\d[dsl]vh\b/.test(d.value)) return;
        dynamic += 1;
        const before = d.prev();
        const plain = d.value.replace(/(\d)[dsl]vh\b/g, '$1vh');
        if (before?.type !== 'decl' || before.prop !== d.prop || before.value !== plain) found.push(`${d.prop}: ${d.value}`);
      });
      return { found, dynamic };
    };
    const source = of(read(`${DIR}/${f}`));
    const shipped = of(String(transformWidgetAsset(f, read(`${DIR}/${f}`), 'both')));
    expect(source.found).toEqual([]);
    expect(shipped.found).toEqual([]);
    expect(shipped.dynamic).toBe(source.dynamic);
  });
});

describe('custom properties', () => {
  it('a stylesheet reads only properties that a stylesheet or a script of the widget defines', () => {
    const bare = (s: string) => s.replace(/\/\*[\s\S]*?\*\//g, '');
    const files = readdirSync(DIR).filter((f) => /\.(css|js)$/.test(f));
    const defined = new Set(files.flatMap((f) => {
      const src = bare(read(`${DIR}/${f}`));
      return [...src.matchAll(/(--[a-z][\w-]*)\s*:/gi), ...src.matchAll(/setProperty\(\s*['"](--[\w-]+)/g)].map((m) => m[1]);
    }));
    const missing = sheets.flatMap((f) => [...new Set([...bare(read(`${DIR}/${f}`)).matchAll(/var\((--[\w-]+)/g)].map((m) => m[1]))]
      .filter((name) => !defined.has(name)).map((name) => `${f}: ${name}`));
    expect(missing).toEqual([]);
  });
});

describe('default and intl: what stands on the accent wears its ink (--wy-on-accent)', () => {
  const DEFAULT = ['presentation-default.css'];

  it('the voice player follows the brand colour, in both bubbles', () => {
    expect(declared(DEFAULT, '.wy-ap-play')).toMatchObject({ background: 'var(--wy-accent)', color: 'var(--wy-on-accent)' });
    expect(declared(DEFAULT, '.wy-ap-progress').background).toBe('var(--wy-accent)');
    // The visitor's bubble is the accent: the player there is its ink.
    expect(declared(DEFAULT, '.msg.visitor .wy-ap-play')).toMatchObject({ background: 'var(--wy-on-accent)', color: 'var(--wy-accent)' });
    expect(declared(DEFAULT, '.msg.visitor .wy-ap-progress').background).toBe('var(--wy-on-accent)');
    expect(declared(DEFAULT, '.msg.visitor .msg-att-loading').color).toBe('var(--wy-on-accent)');
  });

  it('a Smart Engagement button: home card, chat message and the bubble beside the launcher', () => {
    expect(declared(DEFAULT, '.smart-cta').color).toBe('var(--wy-on-accent)');
    expect(declared(DEFAULT, '.smart-nudge .smart-cta')).toMatchObject({ background: 'var(--wy-accent)', color: 'var(--wy-on-accent)' });
  });
});

describe('lengths', () => {
  it.each(sheets)('%s has no rem: it is the font size of the customer\'s <html>', (f) => {
    const found: string[] = [];
    postcss.parse(read(`${DIR}/${f}`)).walkDecls((d) => {
      if (/\d(?:\.\d+)?rem\b/.test(d.value)) found.push(`line ${d.source?.start?.line}: ${d.prop}: ${d.value}`);
    });
    expect(found).toEqual([]);
  });

  it.each(['loader.js', 'smart-engine.js'])('%s: neither do the rules its script writes', (f) => {
    expect(read(`${DIR}/${f}`)).not.toMatch(/\d(?:\.\d+)?rem\b/);
  });
});
