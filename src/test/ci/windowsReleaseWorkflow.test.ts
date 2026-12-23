/**
 * The Windows release (.github/workflows/desktop-native.yml, "Publish release").
 *
 * The installed apps' update feed and the installer people download come from the
 * newest public release, so one is public only once the installer is in it, and
 * an upload that failed fails the job.
 */
import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { parse as parseYaml } from 'yaml';

const workflow = parseYaml(readFileSync('.github/workflows/desktop-native.yml', 'utf8')) as {
  jobs: { build: { steps: { name?: string; run?: string }[] } };
};
const step = workflow.jobs.build.steps.find((s) => s.name === 'Publish release');
/** The step's commands, its comments left out. */
const lines = (step?.run ?? '').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));
const at = (part: string) => lines.findIndex((l) => l.includes(part));

describe('the Windows release', () => {
  it('is public only once the installer is in it', () => {
    expect(lines[at('vpk upload')]).not.toContain('--publish');
    expect(at('vpk upload')).toBeGreaterThan(-1);
    expect(at('gh release upload')).toBeGreaterThan(at('vpk upload'));
    expect(at('--draft=false')).toBeGreaterThan(at('gh release upload'));
  });

  it('fails when an upload fails, or when the release does not become public', () => {
    // PowerShell goes on after a native command that failed, and the next one hides its exit code.
    for (const upload of ['vpk upload', 'gh release upload']) {
      expect(lines[at(upload) + 1], upload).toMatch(/^if \(\$LASTEXITCODE\) \{ throw /);
    }
    // What the release is after the edit decides, whatever the edit answered.
    expect(lines[at('--draft=false') + 1]).toMatch(/^\$draft = gh release view .*isDraft/);
    expect(lines[at('--draft=false') + 2]).toMatch(/^if \(\$draft -ne 'false'\) \{ throw /);
  });
});
