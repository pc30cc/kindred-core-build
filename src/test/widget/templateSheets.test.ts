/**
 * What every chat template's stylesheets keep on a customer's page, whatever
 * that page is (public/widget/presentation-*.css, each template's stylesheet
 * then its skin):
 *   - a help article's code block and table scroll on their own when they are
 *     wider than the panel, whose own scroller hides what is past its edge.
 * The same in Chromium, on a page with such CSS: e2e/widgetHostPage.spec.ts.
 *
 * @vitest-environment node
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { CHAT_WIDGET_TEMPLATES } from '../../../shared/widgetTemplates';

const DIR = 'public/widget';
const read = (p: string) => readFileSync(resolve(process.cwd(), p), 'utf8');
const templates = (Object.values(CHAT_WIDGET_TEMPLATES) as Array<{ id: string; style: string; skin: string | null }>)
  .map((t) => ({ id: t.id, sheets: [t.style, ...(t.skin ? [t.skin] : [])] }));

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
