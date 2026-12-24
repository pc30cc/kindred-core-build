// @vitest-environment node
/**
 * Every writing route behind requirePlatformAdmin has its words in
 * shared/adminTrail.ts, or is said there to change nothing; every line there
 * names a route that exists, a page of Super Admin and words in the three
 * languages. The routes are read from the sources: where each router is
 * mounted, and what it answers.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ADMIN_NAV } from '@/components/layout/adminNav';
import { adminAuditSupportEn, adminAuditSupportFa, adminAuditSupportTr } from '@/i18n/adminPages/auditSupport';
import { ADMIN_CHANGES, DRY_RUNS, NOT_A_CHANGE } from '../../../shared/adminTrail';

const ROOT = join(__dirname, '../../..');
const sources = new Map<string, string>([
  ['server/index.ts', readFileSync(join(ROOT, 'server/index.ts'), 'utf8')],
  ...(readdirSync(join(ROOT, 'server/routes'), { recursive: true }) as string[])
    .filter((f) => f.endsWith('.ts') && !f.endsWith('.test.ts'))
    .map((f): [string, string] => [`server/routes/${f}`, readFileSync(join(ROOT, 'server/routes', f), 'utf8')]),
]);

/** Where each router is mounted: 'xRouter' -> its parent and path. */
const mounts = new Map<string, Array<{ parent: string; path: string }>>();
for (const text of sources.values()) {
  for (const [, parent, args] of text.matchAll(/^(\w+)\.use\(([^;]*?)\);/gms)) {
    const path = /^\s*['"]([^'"]+)['"]/.exec(args)?.[1] ?? '';
    for (const [name] of args.matchAll(/\b\w+Router\b/g)) mounts.set(name, [...(mounts.get(name) ?? []), { parent, path }]);
  }
}
const prefixes = (router: string): string[] =>
  router === 'app' ? [''] : (mounts.get(router) ?? []).flatMap((m) => prefixes(m.parent).map((p) => `${p}${m.path}`.replace(/\/$/, '')));

/** The names that end up in requirePlatformAdmin, in one file. */
function gatesOf(text: string): RegExp {
  const names = ['requirePlatformAdmin', 'watchAdminRequest'];
  for (const [, name, body] of text.matchAll(/^async function (\w+)\((?:[^{]|\{[^}]*\})*?\{\n([\s\S]*?)^\}/gm)) {
    if (/requirePlatformAdmin\(/.test(body)) names.push(name);
  }
  return new RegExp(`\\b(?:${names.join('|')})\\b`);
}

const writes = new Set<string>();
for (const text of sources.values()) {
  const gate = gatesOf(text);
  const gatedPaths = [...text.matchAll(/^(\w+)\.use\(\s*(?:['"]([^'"]+)['"]\s*,\s*)?([^;]*?)\);/gms)]
    .filter(([, , , args]) => gate.test(args) && !/Router\b/.test(args)).map(([, router, path]) => ({ router, path: path ?? '' }));
  const routes = [...text.matchAll(/^(\w+Router)\.(get|post|put|patch|delete)\(\s*['"]([^'"]*)['"]/gm)];
  routes.forEach((route, i) => {
    const [, router, method, path] = route;
    if (method === 'get') return;
    const handler = text.slice(route.index, routes[i + 1]?.index).split(/^\}\)+;/m)[0];
    for (const prefix of prefixes(router)) {
      const full = `${prefix}${path}`.replace(/\/+$/, '');
      const gated = full.startsWith('/api/admin/') || gate.test(handler) || gatedPaths.some((g) => g.router === router && path.startsWith(g.path));
      if (gated) writes.add(`${method.toUpperCase()} ${full}`);
    }
  });
}

describe('the words of the change trail', () => {
  it('start in front of every route of Super Admin', () => {
    const index = sources.get('server/index.ts')!;
    const mounted = index.indexOf('withChangeInProgress(req, next)');
    expect(mounted).toBeGreaterThan(0);
    expect(mounted).toBeLessThan(index.indexOf("app.use('/api/auth'"));
    for (const [, path] of index.slice(0, mounted).matchAll(/^app\.use\('(\/api\/[^']+)',.*Router\);/gm)) {
      expect([...ADMIN_CHANGES.keys()].some((r) => r.includes(` ${path}/`)), path).toBe(false);
    }
  });

  it('cover every writing route of Super Admin, and only routes that exist', () => {
    expect(writes.size).toBeGreaterThan(150);
    const named = [...ADMIN_CHANGES.keys(), ...NOT_A_CHANGE];
    expect([...writes].filter((r) => !named.includes(r)).sort(), 'add these to shared/adminTrail.ts').toEqual([]);
    expect(named.filter((r) => !writes.has(r)).sort(), 'no such route').toEqual([]);
    expect(named.length).toBe(new Set(named).size);
    // A route that can only count is a change too, and reads the word itself.
    expect([...DRY_RUNS].filter((r) => !ADMIN_CHANGES.has(r))).toEqual([]);
    expect(sources.get('server/routes/adminRetention.ts')).toContain('dryRun: parsed.data.dryRun');
  });

  it('name a page of Super Admin, and a thing and what happened that have words', () => {
    const pages = ADMIN_NAV.map((item) => item.key);
    for (const { things, verbs } of [adminAuditSupportEn, adminAuditSupportFa, adminAuditSupportTr].map((x) => x.audit.trail)) {
      for (const [route, { page, what, verb }] of ADMIN_CHANGES) {
        expect(pages, route).toContain(page);
        expect((things as Record<string, string>)[what], `${route}: ${what}`).toBeTruthy();
        expect((verbs as Record<string, string>)[verb], `${route}: ${verb}`).toBeTruthy();
      }
    }
  });
});
