/**
 * Super Admin's shared border tone (src/index.css): the tone of a card nobody
 * coloured. A border with a colour of its own (the selected choice, a warning,
 * a hover) keeps it, so the rule loses to every colour utility and wins only
 * over the bare default border.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import postcss, { type Rule } from 'postcss';
import tailwindcss from 'tailwindcss';
import { beforeAll, describe, expect, it } from 'vitest';
import config from '../../../tailwind.config';

const STATES = ['border-primary', 'border-destructive', 'border-transparent', 'hover:border-primary'];
let sheet: HTMLStyleElement;

beforeAll(async () => {
  const { root } = await postcss([tailwindcss({
    ...config,
    content: [{ raw: `<b class="admin-main border rounded-lg rounded-xl ${STATES.join(' ')}"></b>` }],
  } as never)]).process(readFileSync(resolve(process.cwd(), 'src/index.css'), 'utf8'), { from: undefined });
  // Only what decides a border's colour, in the compiled order.
  const kept: string[] = [];
  (root as postcss.Root).walkRules((rule: Rule) => {
    if (rule.parent?.type !== 'root' || !/^\*|admin-main|^\.(hover\\:)?border-/.test(rule.selector)) return;
    rule.walkDecls('border-color', (d) => { kept.push(`${rule.selector} { border-color: ${plain(d.value)}; }`); });
  });
  sheet = document.createElement('style');
  sheet.textContent = kept.join('\n');
  document.head.appendChild(sheet);
}, 60_000);

/** jsdom keeps no colour whose value reads a variable: one plain colour per token. */
function plain(value: string): string {
  if (value.includes('--primary')) return 'rgb(1, 1, 1)';
  if (value.includes('--destructive')) return 'rgb(2, 2, 2)';
  if (value.includes('--border')) return value.includes('0.72') ? 'rgb(3, 3, 3)' : 'rgb(4, 4, 4)';
  return value;
}

function borderOf(className: string, admin = true): string {
  document.body.innerHTML = `<main class="${admin ? 'admin-main' : ''}"><div><button class="${className}"></button></div></main>`;
  return getComputedStyle(document.querySelector('button')!).borderTopColor;
}

describe('borders in Super Admin', () => {
  it('a card without a colour of its own has the shared tone', () => {
    expect(borderOf('rounded-lg border')).toBe('rgb(3, 3, 3)');
    expect(borderOf('rounded-xl border')).toBe('rgb(3, 3, 3)');
    expect(borderOf('rounded-lg border', false)).toBe('rgb(4, 4, 4)');
  });

  it('a selected, warning or bare choice keeps its own', () => {
    expect(borderOf('rounded-xl border border-primary')).toBe('rgb(1, 1, 1)');
    expect(borderOf('rounded-lg border border-destructive')).toBe('rgb(2, 2, 2)');
    expect(borderOf('rounded-lg border border-transparent')).toMatch(/transparent|rgba\(0, 0, 0, 0\)/);
  });
});
