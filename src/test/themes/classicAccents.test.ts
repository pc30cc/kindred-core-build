/**
 * The Classic theme's accents (src/index.css, html[data-ui-accent]) in light
 * and in dark, on the colours the panel really wears: index.css's own tokens,
 * then the accent's, then the monochrome mode's, by specificity and order.
 *
 *   - Text reads at least 4.5:1 on a hovered or selected row (--accent and
 *     the side menu's), and in dark mode on the main button and as a link too.
 *   - In dark mode, and in the monochrome mode's both, the focus ring stands
 *     out from the page and from the side menu, 3:1.
 *   - The monochrome mode shows no trace of the accent, in either mode.
 *   - The panel themes (Art's family) outrank every accent.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss from 'postcss';
import { describe, expect, it } from 'vitest';
import { UI_ACCENT_SWATCH, type UiAccent } from '@/lib/ui-preferences';

type Mode = 'light' | 'dark';
type Tokens = Record<string, string>;
type Look = { accent: UiAccent; mode: Mode; mono?: boolean };

const css = postcss.parse(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'));
const ACCENTS = Object.keys(UI_ACCENT_SWATCH) as UiAccent[];
const MODES: Mode[] = ['light', 'dark'];

/** [ids, classes, elements] of the simple selectors used on <html>; :where() weighs nothing. */
function weight(selector: string): number {
  const counted = selector.replace(/:where\([^)]*\)/g, '');
  const classes = (counted.match(/\.[\w-]+|\[[^\]]+\]|:root/g) || []).length;
  return classes * 100 + (/^html/.test(counted) ? 1 : 0);
}

/** What <html> wears: every rule that names it, the heavier and then the later one winning. */
function worn({ accent, mode, mono = false }: Look): Tokens {
  const html = document.createElement('html');
  html.setAttribute('data-ui-accent', accent);
  html.setAttribute('data-ui-chroma', mono ? 'mono' : 'color');
  html.setAttribute('data-ui-skin', 'cloud');
  if (mode === 'dark') html.className = 'dark';
  const matching: Array<{ weight: number; tokens: Tokens }> = [];
  css.walkRules((rule) => {
    for (const selector of rule.selectors) {
      const plain = selector.replace(/^:root/, 'html').replace(/:where\(([^)]*)\)/g, '$1');
      if (!/^(html|\.dark)/.test(plain) || /[\s>+~]/.test(plain) || !html.matches(plain)) continue;
      const tokens: Tokens = {};
      rule.walkDecls(/^--/, (d) => { tokens[d.prop] = d.value; });
      matching.push({ weight: weight(selector), tokens });
    }
  });
  return Object.assign({}, ...matching.sort((a, b) => a.weight - b.weight).map((m) => m.tokens)) as Tokens;
}

function luminance(token: string): number {
  const [h, s, l] = /^([\d.]+)\s+([\d.]+)%\s+([\d.]+)%$/.exec(token)!.slice(1).map(Number);
  const a = (s / 100) * Math.min(l / 100, 1 - l / 100);
  const channel = (n: number) => {
    const k = (n + h / 30) % 12;
    const c = l / 100 - a * Math.max(-1, Math.min(k - 3, 9 - k, 1));
    return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(0) + 0.7152 * channel(8) + 0.0722 * channel(4);
}
function contrast(t: Tokens, text: string, on: string): number {
  const [hi, lo] = [luminance(t[text]), luminance(t[on])].sort((a, b) => b - a);
  return (hi + 0.05) / (lo + 0.05);
}

describe('text reads on what an accent colours', () => {
  const rows: Array<[string, string]> = [
    ['--foreground', '--accent'], ['--accent-foreground', '--accent'], ['--sidebar-accent-foreground', '--sidebar-accent'],
  ];
  const main: Array<[string, string]> = [
    ['--primary-foreground', '--primary'], ['--primary', '--background'], ['--primary', '--card'], ['--sidebar-primary', '--sidebar-background'],
  ];
  for (const accent of ACCENTS) {
    for (const mode of MODES) {
      it(`${accent}, ${mode}`, () => {
        const t = worn({ accent, mode });
        for (const [text, on] of mode === 'dark' ? [...rows, ...main] : rows) {
          expect(contrast(t, text, on), `${text} on ${on}`).toBeGreaterThanOrEqual(4.5);
        }
      });
    }
  }
});

describe('an accent is the colour people choose', () => {
  /** The hue of #RRGGBB, in degrees. */
  const hueOf = (hex: string) => {
    const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255);
    const max = Math.max(r, g, b);
    const d = max - Math.min(r, g, b);
    return 60 * (max === r ? ((g - b) / d + 6) % 6 : max === g ? (b - r) / d + 2 : (r - g) / d + 4);
  };
  it.each(ACCENTS)('%s: its swatch has the hue the panel then wears', (accent) => {
    const primary = Number(worn({ accent, mode: 'light' })['--primary'].split(' ')[0]);
    expect(Math.abs(primary - hueOf(UI_ACCENT_SWATCH[accent]))).toBeLessThan(8);
  });
});

describe('the focus ring stands out', () => {
  const rows: Array<[string, string]> = [['--ring', '--background'], ['--ring', '--card'], ['--sidebar-ring', '--sidebar-background']];
  const looks: Look[] = [
    ...MODES.map((mode): Look => ({ accent: 'blue', mode, mono: true })),
    ...ACCENTS.map((accent): Look => ({ accent, mode: 'dark' })),
  ];
  for (const look of looks) {
    it(`${look.mono ? 'monochrome' : look.accent}, ${look.mode}`, () => {
      const t = worn(look);
      for (const [ring, on] of rows) expect(contrast(t, ring, on), `${ring} on ${on}`).toBeGreaterThanOrEqual(3);
    });
  }
});

describe('what outranks an accent', () => {
  it.each(MODES)('the monochrome mode, %s: the same colours whatever the accent', (mode) => {
    const blue = worn({ accent: 'blue', mode, mono: true });
    for (const accent of ACCENTS) expect(worn({ accent, mode, mono: true }), accent).toEqual(blue);
  });

  it('a panel theme: its lightest block weighs more than every accent block', () => {
    const theme = weight(':root[data-panel-family="art"]');
    css.walkRules(/data-ui-accent/, (rule) => {
      for (const selector of rule.selectors) expect(weight(selector), selector).toBeLessThan(theme);
    });
  });
});
