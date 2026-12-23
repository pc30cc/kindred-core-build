/**
 * Every package of every build comes from the public npm registry.
 *
 * A lockfile records the address of each package's archive, and both npm and
 * Bun download from that address, not from the configured registry. A lockfile
 * written in a hosted editor or behind a mirror carries that service's
 * addresses, so the images and CI would depend on a cache nobody here runs.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';

const REGISTRY = 'https://registry.npmjs.org/';
const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8' }).split('\0');
const npmLocks = tracked.filter((f) => f.endsWith('package-lock.json'));
const bunLocks = tracked.filter((f) => /(^|\/)bun\.lockb?$/.test(f));

describe('the lockfiles', () => {
  it('are the ones this test knows how to read', () => {
    expect(npmLocks).toEqual(expect.arrayContaining(['package-lock.json', 'server/package-lock.json']));
    expect(bunLocks).toContain('bun.lockb');
    expect(tracked.filter((f) => /(^|\/)(yarn\.lock|pnpm-lock\.yaml|npm-shrinkwrap\.json)$/.test(f))).toEqual([]);
  });

  it.each(npmLocks)('%s: every archive comes from the npm registry, with its hash', (file) => {
    const { packages } = JSON.parse(readFileSync(file, 'utf8')) as {
      packages: Record<string, { resolved?: string; integrity?: string; link?: boolean }>;
    };
    const odd = Object.entries(packages)
      .filter(([, p]) => p.resolved && !p.link && !(p.resolved.startsWith(REGISTRY) && p.integrity))
      .map(([path, p]) => `${path}: ${p.resolved}`);
    expect(odd).toEqual([]);
  });

  it.each(bunLocks)('%s names no other registry', (file) => {
    // Bun writes an address only for a package that is not from the default registry.
    const addresses = readFileSync(file, 'latin1').match(/https?:\/\/[\w.-]+\/[\w./-]*/g) ?? [];
    expect(addresses.filter((a) => !a.startsWith(REGISTRY) && /npm|registry|\.tgz/.test(a))).toEqual([]);
  });
});
