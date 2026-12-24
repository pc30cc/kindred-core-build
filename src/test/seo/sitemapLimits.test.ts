// @vitest-environment node
/**
 * Reading a site's sitemaps, over a real connection to a small local site:
 *
 *   · a sitemap may be a gzip file, unpacked under the same size cap;
 *   · the sitemaps of a crawl stay inside the part of its bytes and time they
 *     were given, and one there was no room for is not reported as broken;
 *   · what is kept of a sitemap is its addresses, not its text.
 */
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { setFlagsFromString } from 'node:v8';
import { runInNewContext } from 'node:vm';
import { gzipSync } from 'node:zlib';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { discoverAndFetchSitemaps, type DiscoverSitemapsArgs } from '../../../server/services/seo/crawler/sitemap.js';
import { seoFetch } from '../../../server/services/seo/crawler/seoFetch.js';

const MB = 1024 * 1024;

let server: Server;
let origin: string;
let site: Record<string, { body: string | Buffer | (() => string); after?: number; headers?: Record<string, string> }>;
let asked: string[];

beforeAll(async () => {
  server = createServer((req, res) => {
    asked.push(req.url!);
    const file = site[req.url!];
    if (!file) { res.writeHead(404).end(); return; }
    setTimeout(() => {
      res.writeHead(200, file.headers);
      res.end(typeof file.body === 'function' ? file.body() : file.body);
    }, file.after ?? 0);
  });
  await new Promise<void>((done) => { server.listen(0, '127.0.0.1', done); });
  origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
afterAll(() => { server.closeAllConnections(); server.close(); });
beforeEach(() => {
  // The transport refuses an address of this machine outside development.
  vi.stubEnv('NODE_ENV', 'development');
  vi.stubEnv('AI_KB_ALLOW_LOCAL', '1');
  site = {};
  asked = [];
});
afterEach(() => { vi.unstubAllEnvs(); });

const urlset = (...paths: string[]) => `<?xml version="1.0"?><urlset>${paths.map((p) => `<url><loc>${origin}${p}</loc></url>`).join('')}</urlset>`;
const index = (...paths: string[]) => `<sitemapindex>${paths.map((p) => `<sitemap><loc>${origin}${p}</loc></sitemap>`).join('')}</sitemapindex>`;
/** A sitemap of one address and `size` characters. */
const padded = (path: string, size: number) => `${urlset(path)}<!-- ${'نقشه '.repeat(Math.ceil(size / 5))} -->`;

const discover = (declared: string[], limits: Partial<DiscoverSitemapsArgs> = {}) => discoverAndFetchSitemaps({
  canonicalHost: '127.0.0.1', canonicalUrl: origin, userAgent: 'test',
  robotsDeclaredSitemaps: declared.map((p) => origin + p),
  maxBytes: 50 * MB, deadline: Date.now() + 60_000, ...limits,
});
const paths = (urls: string[]) => urls.map((u) => u.replace(origin, ''));

describe('a compressed sitemap', () => {
  it('is read like any other, alone or named by an index', async () => {
    site = {
      '/index.xml.gz': { body: gzipSync(index('/pages.xml.gz', '/posts.xml')), headers: { 'content-type': 'application/x-gzip' } },
      '/pages.xml.gz': { body: gzipSync(urlset('/a', '/ب')), headers: { 'content-type': 'application/xml', 'content-encoding': 'gzip' } },
      '/posts.xml': { body: urlset('/c') },
    };
    const { sitemaps, truncatedBy } = await discover(['/index.xml.gz']);
    expect(sitemaps.map((s) => [paths([s.url])[0], s.status, s.urlCount, paths(s.urls)])).toEqual([
      ['/index.xml.gz', 'valid', 2, []],
      ['/pages.xml.gz', 'valid', 2, ['/a', '/%D8%A8']],
      ['/posts.xml', 'valid', 1, ['/c']],
    ]);
    expect(truncatedBy).toBeNull();
  });

  it('that is broken, or something else, is not a sitemap', async () => {
    site = {
      '/cut.xml.gz': { body: gzipSync(urlset('/a')).subarray(0, 40) },
      '/photo.gz': { body: gzipSync('not a sitemap') },
    };
    const { sitemaps } = await discover(['/cut.xml.gz', '/photo.gz']);
    expect(sitemaps.map((s) => [s.status, s.errorMessage])).toEqual([['invalid', 'not_a_sitemap'], ['invalid', 'not_a_sitemap']]);
  });

  it('is as large as what it holds', async () => {
    site = { '/big.gz': { body: gzipSync('a'.repeat(3 * MB)) } };
    const options = { userAgent: 'test', timeoutMs: 10_000, isUrlAllowed: () => true, isContentTypeAllowed: () => true, gunzip: true };
    expect(await seoFetch(`${origin}/big.gz`, { ...options, maxBytes: 2 * MB })).toMatchObject({ ok: false, error: 'page_too_large', contentLength: 2 * MB });
    expect(await seoFetch(`${origin}/big.gz`, { ...options, maxBytes: 4 * MB })).toMatchObject({ ok: true, contentLength: 3 * MB });
  });
});

describe('the limits of the crawl', () => {
  it('stop the sitemaps at the bytes they were given', async () => {
    const files = Array.from({ length: 8 }, (_, i) => `/s${i}.xml`);
    site = Object.fromEntries(files.map((path, i) => [path, { body: padded(`/p${i}`, MB / 2) }]));
    const whole = await discover(files);
    expect(whole.sitemaps.map((s) => s.status)).toEqual(files.map(() => 'valid'));
    expect(whole.truncatedBy).toBeNull();
    const each = whole.bytesRead / files.length;

    asked = [];
    const part = await discover(files, { maxBytes: 3.5 * each });
    // The fourth does not fit: it is not a broken sitemap, and none is asked for after it.
    expect(part.sitemaps.map((s) => [s.status, ...paths(s.urls)])).toEqual([['valid', '/p0'], ['valid', '/p1'], ['valid', '/p2']]);
    expect(part.truncatedBy).toBe('max_total_bytes');
    expect(part.bytesRead).toBeLessThanOrEqual(3.5 * each);
    expect(asked).toEqual(files.slice(0, 4));
  });

  it('stop the sitemaps at the time they were given', async () => {
    site = { '/a.xml': { body: urlset('/a') }, '/slow.xml': { body: urlset('/b'), after: 5000 }, '/c.xml': { body: urlset('/c') } };
    const startedAt = Date.now();
    const { sitemaps, truncatedBy } = await discover(['/a.xml', '/slow.xml', '/c.xml'], { deadline: startedAt + 700 });
    expect(Date.now() - startedAt).toBeLessThan(4000);
    expect(sitemaps.map((s) => [s.status, ...paths(s.urls)])).toEqual([['valid', '/a']]);
    expect(truncatedBy).toBe('max_duration');
    expect(asked).toEqual(['/a.xml', '/slow.xml']);
  });
});

describe('a site with more sitemaps, or more addresses in one, than are read', () => {
  it('says so when a sitemap it announces was not read', async () => {
    const files = Array.from({ length: 21 }, (_, i) => `/s${i}.xml`);
    site = Object.fromEntries(files.map((path, i) => [path, { body: urlset(`/p${i}`) }]));
    const whole = await discover(files.slice(0, 20));
    expect(whole.sitemaps).toHaveLength(20);
    expect(whole.truncatedBy).toBeNull();

    const part = await discover(files);
    expect(part.sitemaps.map((s) => s.url)).toEqual(whole.sitemaps.map((s) => s.url));
    expect(part.truncatedBy).toBe('max_sitemaps');

    // The index is one of the twenty.
    site['/index.xml'] = { body: index(...files.slice(0, 20)) };
    expect((await discover(['/index.xml'])).truncatedBy).toBe('max_sitemaps');
    site['/index.xml'] = { body: index(...files.slice(0, 19)) };
    expect((await discover(['/index.xml'])).truncatedBy).toBeNull();
    // One that is named again was read.
    expect((await discover(['/index.xml', '/s0.xml'])).truncatedBy).toBeNull();
  });

  it('reads one that is named more than once, once', async () => {
    const files = Array.from({ length: 15 }, (_, i) => `/s${i}.xml`);
    site = Object.fromEntries(files.map((path, i) => [path, { body: urlset(`/p${i}`) }]));
    site['/index.xml'] = { body: index('/index.xml', ...files) };
    site['/news.xml'] = { body: urlset('/news') };
    const { sitemaps, truncatedBy } = await discover(['/index.xml', ...files, '/news.xml']);
    const all = ['/index.xml', ...files, '/news.xml'];
    expect(paths(sitemaps.map((s) => s.url))).toEqual(all);
    expect(asked).toEqual(all);
    expect(truncatedBy).toBeNull();
  });

  it('says so when a sitemap holds more addresses, and still reads the next one', async () => {
    const many = (count: number) => urlset(...Array.from({ length: count }, (_, i) => `/p${i}`));
    site = { '/long.xml': { body: many(20_001) }, '/next.xml': { body: urlset('/next') } };
    const part = await discover(['/long.xml', '/next.xml']);
    expect(part.sitemaps.map((s) => [s.urlCount, s.urls.length])).toEqual([[20_000, 20_000], [1, 1]]);
    expect(part.truncatedBy).toBe('max_sitemaps');

    site['/long.xml'].body = many(20_000);
    expect((await discover(['/long.xml', '/next.xml'])).truncatedBy).toBeNull();
  });

  it('is not one whose unannounced sitemap was not looked for', async () => {
    const files = Array.from({ length: 20 }, (_, i) => `/gone${i}.xml`);
    const { sitemaps, truncatedBy } = await discover(files);
    expect(sitemaps.map((s) => s.status)).toEqual(files.map(() => 'unreachable'));
    expect(truncatedBy).toBeNull();
  });
});

describe('what is kept of the sitemaps', () => {
  it('is their addresses, not their text', async () => {
    setFlagsFromString('--expose-gc');
    const gc = runInNewContext('gc') as () => void;
    /** What strings and objects take. Buffers waiting to be freed come and go on their own. */
    const inUse = async () => {
      for (let i = 0; i < 3; i++) { gc(); await new Promise((r) => { setImmediate(r); }); }
      const { heapUsed, external, arrayBuffers } = process.memoryUsage();
      return heapUsed + external - arrayBuffers;
    };
    const files = Array.from({ length: 12 }, (_, i) => `/s${i}.xml`);
    // Made when asked for, so that the site itself holds none of it.
    site = Object.fromEntries(files.map((path, i) => [path, { body: () => padded(`/p${i}`, 2 * MB) }]));
    site['/index.xml'] = { body: () => `${index(...files)}<!-- ${'نقشه '.repeat(MB / 5)} -->` };
    const before = await inUse();
    const { sitemaps, bytesRead } = await discover(['/index.xml'], { maxBytes: 200 * MB });
    const kept = (await inUse()) - before;
    expect(sitemaps.flatMap((s) => paths(s.urls))).toEqual(files.map((_, i) => `/p${i}`));
    expect(bytesRead).toBeGreaterThan(40 * MB);
    expect(kept).toBeLessThan(6 * MB);
  }, 60_000);
});
