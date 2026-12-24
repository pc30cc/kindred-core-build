/**
 * The Mac release (.github/workflows/macos.yml).
 *
 * An installed app accepts an update by one thing, its signature with the key in
 * SPARKLE_PRIVATE_KEY. So that key and the feed repositories' tokens are read in
 * a job of their own, which builds nothing and installs nothing, and everything
 * the build downloads is named by version and hash: a release is made of what
 * the repository says, not of what is newest that day.
 */
import { describe, expect, it } from 'vitest';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { parse as parseYaml } from 'yaml';

interface Step {
  name?: string;
  uses?: string;
  run?: string;
  env?: Record<string, string>;
  with?: Record<string, string>;
}
interface Job {
  needs?: string | string[];
  if?: string;
  strategy?: { 'fail-fast'?: boolean; matrix: { include: Record<string, string>[] } };
  steps: Step[];
}
const read = (p: string) => readFileSync(p, 'utf8');
const jobsOf = (file: string) => (parseYaml(read(`.github/workflows/${file}`)) as { jobs: Record<string, Job> }).jobs;
/** A script's commands: comments out, continued lines joined. */
const commands = (script: string) =>
  script.replace(/\s*\\\n\s*/g, ' ').split('\n').map((l) => l.trim()).filter((l) => l && !l.startsWith('#'));

const SHA256 = /^[0-9a-f]{64}$/;

describe('the Mac release', () => {
  const jobs = jobsOf('macos.yml');
  const { version, build, publish } = jobs;
  const project = parseYaml(read('macos/project.yml')) as {
    options: { postGenCommand?: string };
    packages: Record<string, { url: string; exactVersion?: string }>;
  };
  const resolvedPath = 'macos/Package.resolved';

  it('reads the update key and the feed tokens in the publish job alone', () => {
    expect(Object.keys(jobs)).toEqual(['version', 'build', 'publish']);
    for (const job of [version, build]) {
      expect(JSON.stringify(job)).not.toMatch(/SPARKLE_PRIVATE_KEY|RELEASES_TOKEN|secrets\[/);
    }
    const withSecrets = publish.steps.filter((s) => JSON.stringify(s).includes('secrets'));
    expect(withSecrets.map((s) => Object.keys(s.env ?? {}))).toEqual([['SPARKLE_PRIVATE_KEY', 'TOKEN']]);
  });

  it('publishes from a job that builds and installs nothing', () => {
    for (const { uses } of publish.steps.filter((s) => s.uses)) expect(uses).toMatch(/^actions\/(checkout|download-artifact)@/);
    const run = publish.steps.map((s) => s.run ?? '').join('\n');
    expect(run).not.toMatch(/\b(brew|pip3?|npm|npx|xcodegen|xcodebuild|swift)\b|make-dmg/);
    // Its one tool from outside is Sparkle's own signer, of the version the app is built with.
    const tool = publish.steps.find((s) => s.env?.SPARKLE_VERSION);
    expect(tool?.env?.SPARKLE_VERSION).toBe(project.packages.Sparkle.exactVersion);
    expect(tool?.env?.SPARKLE_SHA256).toMatch(SHA256);
    expect(tool?.run).toMatch(/\$SPARKLE_SHA256 .*\| shasum -a 256 -c/);
  });

  it('publishes what this run built and tested, one brand never waiting for the other', () => {
    expect(publish.needs).toEqual(['version', 'build']);
    expect(publish.if).toContain("needs.version.outputs.publish == 'true'");
    // `needs: build` is failed when either brand failed: the job runs anyway, and the brand
    // that did not build has no artifact to publish.
    expect(publish.if).toContain('!cancelled()');
    for (const job of [build, publish]) expect(job.strategy?.['fail-fast']).toBe(false);
    const brands = (job: Job) => job.strategy?.matrix.include.map(({ brand, app, prefix }) => ({ brand, app, prefix }));
    expect(brands(publish)).toEqual(brands(build));
    const upload = build.steps.at(-1);
    const download = publish.steps.find((s) => s.uses?.startsWith('actions/download-artifact@'));
    expect(upload?.uses).toMatch(/^actions\/upload-artifact@/);
    expect(download?.with?.name).toBe(upload?.with?.name);
  });

  it('builds with XcodeGen at one version, checked by its hash', () => {
    for (const job of [version, build, publish]) for (const s of job.steps) expect(s.run ?? '').not.toMatch(/brew (install|upgrade)/);
    const tools = build.steps.find((s) => s.env?.XCODEGEN_VERSION);
    expect(tools?.env?.XCODEGEN_VERSION).toMatch(/^\d+\.\d+\.\d+$/);
    expect(tools?.env?.XCODEGEN_SHA256).toMatch(SHA256);
    expect(tools?.run).toMatch(/\$XCODEGEN_SHA256 .*\| shasum -a 256 -c/);
  });

  it('builds with the packages of macos/Package.resolved, down to the commit', () => {
    const { pins } = JSON.parse(read(resolvedPath)) as {
      pins: { location: string; state: { revision: string; version: string } }[];
    };
    for (const pin of pins) expect(pin.state.revision, pin.location).toMatch(/^[0-9a-f]{40}$/);
    for (const [name, { url, exactVersion }] of Object.entries(project.packages)) {
      expect(exactVersion, name).toBeDefined();
      expect(pins.find((p) => p.location === url)?.state.version, name).toBe(exactVersion);
    }
    // XcodeGen writes the project without that file; the command it runs afterwards puts it
    // where Xcode reads it.
    const dir = mkdtempSync(path.join(tmpdir(), 'macos-project-'));
    try {
      cpSync(resolvedPath, path.join(dir, 'Package.resolved'));
      execFileSync('bash', ['-c', project.options.postGenCommand ?? 'false'], { cwd: dir });
      const inProject = path.join(dir, 'Webyar.xcodeproj/project.xcworkspace/xcshareddata/swiftpm/Package.resolved');
      expect(existsSync(inProject) && readFileSync(inProject, 'utf8')).toBe(read(resolvedPath));
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
    // And a build for release takes those or stops.
    const builds = [
      ...build.steps.flatMap((s) => commands(s.run ?? '')),
      ...commands(read('macos/scripts/make-dmg.sh')),
      ...commands(read('macos/scripts/release-local.sh')),
    ].filter((c) => c.startsWith('xcodebuild '));
    expect(builds).toHaveLength(3);
    for (const c of builds) expect(c).toContain(' -disableAutomaticPackageResolution ');
  });

  it('makes the DMG with the Python packages of requirements.txt, by hash', () => {
    const installs = commands(read('macos/scripts/make-dmg.sh')).filter((c) => c.includes('pip install'));
    expect(installs).toHaveLength(1);
    expect(installs[0]).toContain('--require-hashes');
    expect(installs[0]).toContain('--only-binary :all:');
    expect(installs[0]).toContain('-r scripts/dmg/requirements.txt');
    const wanted = commands(read('macos/scripts/dmg/requirements.txt'));
    expect(wanted.map((l) => l.split('==')[0])).toEqual(['dmgbuild', 'ds_store', 'mac_alias']);
    for (const line of wanted) expect(line).toMatch(/^\w+==[\d.]+ --hash=sha256:[0-9a-f]{64}$/);
  });
});
