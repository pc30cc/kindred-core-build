/**
 * A cache key changes with the file it is made from.
 *
 * `hashFiles` answers an empty string when nothing matches, so a key made from
 * a file that is not in the repository never changes: the first run saves the
 * cache, every later run finds it under the same key and none saves a newer one.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';

const DIR = '.github/workflows';
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(Boolean);

const patterns = readdirSync(DIR)
  .filter((f) => /\.ya?ml$/.test(f))
  .flatMap((f) =>
    [...readFileSync(path.join(DIR, f), 'utf8').matchAll(/hashFiles\(([^)]*)\)/g)].flatMap(([, args]) =>
      [...args.matchAll(/'([^']+)'/g)].map(([, pattern]) => [f, pattern] as const),
    ),
  );

describe('cache keys of the workflows', () => {
  it('are made from files', () => {
    expect(patterns.length).toBeGreaterThan(0);
  });

  it.each([...new Map(patterns.map((p) => [p.join(' '), p])).values()])(
    '%s: hashFiles(\'%s\') names a file of the repository',
    (_file, pattern) => {
      expect(tracked.some((f) => path.matchesGlob(f, pattern))).toBe(true);
    },
  );
});
