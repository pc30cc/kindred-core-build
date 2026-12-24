// @vitest-environment node
/**
 * Each brand's build carries its own downloads only (vite.config.ts,
 * brand-public-files): the plugins of its edition and its own Android app with
 * its sidecar. assertDist.mjs, which every frontend image runs, says so when
 * the other brand's are there. A build of neither brand keeps both.
 */
import { existsSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import type { Plugin } from 'vite';
import { afterEach, beforeAll, describe, expect, it } from 'vitest';
import { checkDist } from '../../../scripts/build/assertDist.mjs';

const downloads = readdirSync('public/downloads', { recursive: true, withFileTypes: true })
  .filter((entry) => entry.isFile())
  .map((entry) => join(entry.parentPath, entry.name).replace(/^public\//, ''));
const ofRespok = downloads.filter((file) => /respok/i.test(file));
const ofIran = downloads.filter((file) => !ofRespok.includes(file));

let dist = '';
let config: (env: { mode: string; command: 'build' }) => { plugins: unknown[] };

beforeAll(async () => {
  config = (await import('../../../vite.config')).default as unknown as typeof config;
}, 60_000);
afterEach(() => {
  delete process.env.VITE_BRAND;
  rmSync(dist, { recursive: true, force: true });
});

/** What is left of public/downloads in a dist this brand's build has written. */
async function built(brand: 'iran' | 'respok' | 'both'): Promise<string[]> {
  dist = mkdtempSync(join(tmpdir(), 'brand-dist-'));
  for (const file of downloads) {
    mkdirSync(join(dist, dirname(file)), { recursive: true });
    writeFileSync(join(dist, file), '');
  }
  process.env.VITE_BRAND = brand;
  const plugin = config({ mode: 'production', command: 'build' }).plugins.flat(3)
    .find((p) => (p as Plugin | null)?.name === 'brand-public-files') as { writeBundle: (options: { dir: string }) => Promise<void> };
  await plugin.writeBundle({ dir: dist });
  return downloads.filter((file) => existsSync(join(dist, file)));
}

describe("a build's downloads", () => {
  it("are the Iran region's in its build", async () => {
    expect(await built('iran')).toEqual(ofIran);
    expect(checkDist(dist, 'iran')).toEqual([]);
  });

  it("are RESPOK's in its build", async () => {
    expect(await built('respok')).toEqual(ofRespok);
    expect(checkDist(dist, 'respok')).toEqual([]);
  });

  it('are both in a build of neither', async () => {
    expect(await built('both')).toEqual(downloads);
    expect(checkDist(dist, 'both')).toEqual([]);
  });

  it("stop the image when they are the other brand's too", async () => {
    await built('both');
    expect(checkDist(dist, 'iran')).toContain('RESPOK file in the Iran build: downloads/RESPOK-Android.apk');
    expect(checkDist(dist, 'respok')).toContain('Iran file in the RESPOK build: downloads/Webyar-Android.apk');
  });
});
