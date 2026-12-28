/**
 * The ports of the browser specs that run on the real stack
 * (e2e/harness/setupFullStack.ts). Two of them on one port talk to each
 * other's server, in one run or in two on one machine: every port has a
 * default of its own, taken from the environment first, and below 32768
 * (Linux gives the ones above to outgoing connections).
 */
import { describe, expect, it } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';

const STACK = 'e2e/harness/setupFullStack.ts';
const SPECS = readdirSync('e2e').filter((f) => f.endsWith('.spec.ts')).map((f) => `e2e/${f}`)
  .filter((f) => readFileSync(f, 'utf8').includes('process.env.E2E_FULL_STACK'));

/** The ports a file names (`const PORT = …;`), as they come out with this environment. */
function portsOf(file: string, env: Record<string, string>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const [, name, value] of readFileSync(file, 'utf8').matchAll(/^const (\w*PORT(?:_BASE)?) = (.+);$/gm)) {
    out[name] = new Function('process', ...Object.keys(out), `return ${value}`)({ env }, ...Object.values(out)) as number;
  }
  return out;
}

describe('ports of the full-stack specs', () => {
  it('are looked for in every one of them', () => {
    expect(SPECS.length).toBeGreaterThanOrEqual(12);
    expect(portsOf(STACK, {})).toMatchObject({ PORT_BASE: 24120, EXPRESS_PORT: 24122, PROXY_PORT: 8080 });
  });

  it('are nobody else\'s, and below the ports of outgoing connections', () => {
    const taken = new Map<number, string>();
    for (const file of [STACK, ...SPECS]) {
      for (const port of new Set(Object.values(portsOf(file, {})))) {
        expect(port, file).toBeGreaterThan(1023);
        expect(port, file).toBeLessThan(32768);
        expect(taken.get(port), `${port}: ${file} and ${taken.get(port)}`).toBeUndefined();
        taken.set(port, file);
      }
    }
  });

  it.each(SPECS)('%s takes them from the environment, and writes no address of its own', (file) => {
    const source = readFileSync(file, 'utf8');
    const named = [...source.matchAll(/process\.env\.(E2E_\w+_PORT)\b/g)].map((m) => m[1]);
    const usual = Object.values(portsOf(file, {}));
    const moved = Object.values(portsOf(file, Object.fromEntries(named.map((name, i) => [name, String(20000 + i * 100)]))));
    expect(moved.filter((port) => usual.includes(port))).toEqual([]);
    // (5432 is PostgreSQL's, in the default of E2E_PG_SUPERUSER_DSN; 443 the SEO audit's own site, which its crawler reads nowhere else.)
    expect((source.match(/(?:localhost|127\.0\.0\.1):\d+/g) ?? []).filter((at) => !/:(?:5432|443)$/.test(at))).toEqual([]);
  });
});
