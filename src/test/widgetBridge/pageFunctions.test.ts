import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

// The worker runs through tsx, which wraps every named function in a `__name`
// helper. A function passed to the page (evaluate, waitForFunction, …) is
// serialised and run there, where `__name` does not exist: one named function
// inside it fails the whole call ("ReferenceError: __name is not defined").
const PAGE_CALL = /\.(evaluate|evaluateAll|evaluateHandle|waitForFunction|addInitScript|\$eval|\$\$eval)\s*\(/g;
const NAMED = [
  /\b(const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(async\s*)?(\([^;]*?\)\s*(:[^=;]*)?=>|[A-Za-z_$][\w$]*\s*=>)/,
  /\b(const|let|var)\s+[A-Za-z_$][\w$]*\s*=\s*(async\s+)?function\b/,
  /\bfunction\s+[A-Za-z_$][\w$]*\s*\(/,
  /\bclass\s+[A-Za-z_$]/,
];

function pageCallArguments(source: string): string[] {
  const out: string[] = [];
  for (const match of source.matchAll(PAGE_CALL)) {
    let depth = 0; let i = match.index! + match[0].length - 1;
    const start = i;
    for (; i < source.length; i++) {
      if (source[i] === '(') depth++;
      else if (source[i] === ')' && --depth === 0) break;
    }
    out.push(source.slice(start, i + 1));
  }
  return out;
}

describe('functions the widget bridge worker sends to the page', () => {
  const dir = join(process.cwd(), 'worker/widget-bridge');
  const files = readdirSync(dir).filter(name => name.endsWith('.ts'));
  it('finds the page calls to check', () => {
    const total = files.reduce((n, name) => n + pageCallArguments(readFileSync(join(dir, name), 'utf8')).length, 0);
    expect(total).toBeGreaterThan(10);
  });
  for (const name of files) {
    it(`${name} declares no named function inside a page function`, () => {
      const offenders = pageCallArguments(readFileSync(join(dir, name), 'utf8'))
        .filter(body => NAMED.some(pattern => pattern.test(body)))
        .map(body => body.slice(0, 160));
      expect(offenders).toEqual([]);
    });
  }
  it('catches the mistake it guards against', () => {
    const bad = "page.evaluate(async () => { const attempt = async (call: () => void) => call(); })";
    expect(pageCallArguments(bad).some(body => NAMED.some(pattern => pattern.test(body)))).toBe(true);
  });
});
