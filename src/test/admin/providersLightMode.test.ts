/**
 * Super Admin follows the person's light or dark mode, and so do its
 * provider panels (src/features/providers): a pale text colour is for dark
 * mode only, beside a deep one for light, and no dialog wears the always-dark
 * scope (.admin-scope, the first-run page's).
 */
import { readFileSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const DIR = resolve(process.cwd(), 'src/features/providers');
const files = readdirSync(DIR).filter((f) => f.endsWith('.tsx'));

describe('the provider panels in light mode', () => {
  it.each(files)('%s', (file) => {
    const code = readFileSync(resolve(DIR, file), 'utf8');
    const pale = [...code.matchAll(/[\w:-]*\btext-[a-z]+-[1-4]00\b/g)].map((m) => m[0]);
    expect(pale.filter((name) => !name.startsWith('dark:'))).toEqual([]);
    expect(code).not.toContain('admin-scope');
  });
});
