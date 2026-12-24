// @vitest-environment node
/**
 * The panel and the widgets open in Safari before 16.4 (an iPhone that stays
 * on iOS 15). That engine has no lookbehind in its regular expressions, and
 * one such expression keeps the whole file it stands in from loading: a page
 * of the panel that never opens, a widget that never shows. The build leaves
 * it as it is. So nothing the browser loads may hold one: the panel with
 * every package it uses, the widgets and the other scripts of public/.
 * Server code may.
 */
import { buildSync } from 'esbuild';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = join(__dirname, '../../..');
const LOOKBEHIND = /\(\?<[=!]/;

describe('regular expressions the browser loads', () => {
  it('the panel, its packages included, has no lookbehind', () => {
    const empty = ['.css', '.svg', '.png', '.jpg', '.webp', '.gif', '.woff2', '.mp3', '.wav'];
    const { outputFiles } = buildSync({
      absWorkingDir: ROOT, entryPoints: ['src/main.tsx'], outdir: 'out', bundle: true, write: false, format: 'esm',
      tsconfig: 'tsconfig.app.json', jsx: 'automatic', logLevel: 'silent',
      loader: Object.fromEntries(empty.map((ext) => [ext, 'empty' as const])),
      // Only the browser build of push asks for it; it is not installed.
      external: ['firebase/messaging'],
    });
    const found: string[] = [];
    let file = '';
    for (const line of outputFiles.map((f) => f.text).join('\n').split('\n')) {
      // esbuild writes each module under a comment with its path.
      file = /^\s*\/\/ (\S+\.[cm]?[jt]sx?)$/.exec(line)?.[1] ?? file;
      if (LOOKBEHIND.test(line)) found.push(`${file}: ${line.trim().slice(0, 120)}`);
    }
    expect(file).not.toBe('');
    expect(found).toEqual([]);
  }, 60_000);

  it('the scripts of public/ have none either', () => {
    const scripts = (readdirSync(join(ROOT, 'public'), { recursive: true }) as string[]).filter((f) => f.endsWith('.js'));
    expect(scripts.length).toBeGreaterThan(20);
    expect(scripts.filter((f) => LOOKBEHIND.test(readFileSync(join(ROOT, 'public', f), 'utf8')))).toEqual([]);
  });
});
