// @vitest-environment node
/**
 * What a crawl of a website source keeps of each page
 * (server/services/ai-agent/crawler/crawlWebsiteSource.ts), over in-memory
 * tables: only the site's transport, robots.txt and the embeddings are stood
 * in for; the pages' chunks are written by the real indexer.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { KnowledgeTables, type Row } from './helpers/knowledgeTables';

const WS = 'ws-1';
const SOURCE = 'aaaaaaaa-0000-4000-8000-000000000001';
const ROOT = 'https://shop.example/';
const text = (about: string) => `About ${about}. ${'Shipping and returns. '.repeat(20)}`;
const html = (about: string, links: string[] = []) =>
  `<html><head><title>${about}</title></head><body><p>${text(about)}</p>${links.map((l) => `<a href="${l}">x</a>`).join('')}</body></html>`;

let db: KnowledgeTables;
let site: Record<string, string>;
/** Addresses that answer after a redirect to another one. */
let answersAt: Record<string, string>;

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => db.client() }));
vi.mock('../../../server/services/ai-agent/crawler/safeCrawlFetch.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/crawler/safeCrawlFetch.js')>()),
  safeCrawlFetch: async (url: string) => (
    site[url] ? { ok: true, status: 200, html: site[url], finalUrl: answersAt[url] ?? url } : { ok: false, error: 'timeout', finalUrl: url }
  ),
}));
vi.mock('../../../server/services/ai-agent/crawler/robots.js', () => ({
  getRobotsRules: async () => ({ allow: [], disallow: [] }),
  isPathAllowedByRobots: () => true,
}));
vi.mock('../../../server/services/ai-agent/embeddings/index.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/ai-agent/embeddings/index.js')>()),
  resolveEmbeddingProvider: async () => null,
}));

import { crawlWebsiteSource } from '../../../server/services/ai-agent/crawler/crawlWebsiteSource';

const crawl = () => crawlWebsiteSource({} as never, {
  workspaceId: WS, sourceId: SOURCE, baseUrl: ROOT, rootHost: 'shop.example',
  include: ['/'], exclude: [], maxPages: 50, maxDepth: 2, workerId: 'w', jobId: 'j',
});
/** The knowledge the assistant can answer from: page address -> what its text is about. */
const known = () => Object.fromEntries(db.table('ai_knowledge_chunks')
  .filter((c) => c.status === 'active')
  .map((c) => [c.source_url, String(c.content).match(/About ([^.]+)\./)?.[1]]));
const pageRow = (url: string) => db.table('ai_source_pages').find((p) => p.url === url);

beforeEach(() => {
  db = new KnowledgeTables();
  site = {};
  answersAt = {};
});

describe('a page of a website source has knowledge of its own', () => {
  // The two addresses had one id while ids were a 32-bit hash and the length.
  const XAN = `${ROOT}p/xan`;
  const XC0 = `${ROOT}p/xc0`;
  const XAN_OLD_ID = 'ae0df7b8:1a';

  it('whatever the addresses of the others are', async () => {
    site = { [ROOT]: html('Home', [XAN, XC0]), [XAN]: html('Blue lamp'), [XC0]: html('Red chair') };
    expect((await crawl()).pages_fetched).toBe(3);
    expect(known()).toEqual({ [ROOT]: 'Home', [XAN]: 'Blue lamp', [XC0]: 'Red chair' });
    expect(pageRow(XAN)?.url_hash).not.toBe(pageRow(XC0)?.url_hash);
  });

  it('under the id it already has, so nothing is indexed again', async () => {
    const oldId: Row = { workspace_id: WS, source_id: SOURCE, url: XAN, url_hash: XAN_OLD_ID };
    db.rows.ai_source_pages = [{ id: 'page-xan', ...oldId }];
    site = { [ROOT]: html('Home', [XAN, XC0]), [XAN]: html('Blue lamp'), [XC0]: html('Red chair') };
    await crawl();
    const chunk = db.table('ai_knowledge_chunks').find((c) => c.source_url === XAN);
    expect(chunk?.source_id).toBe(`${SOURCE}:${XAN_OLD_ID}`);
    expect(pageRow(XAN)).toMatchObject({ id: 'page-xan', url_hash: XAN_OLD_ID, status: 'fetched' });
    expect(known()).toEqual({ [ROOT]: 'Home', [XAN]: 'Blue lamp', [XC0]: 'Red chair' });

    // A page that does not load this time keeps its knowledge under that id.
    delete site[XAN];
    await crawl();
    expect(known()[XAN]).toBe('Blue lamp');
  });

  it('the ids it has cannot be read: the crawl fails before it touches a page', async () => {
    site = { [ROOT]: html('Home') };
    db.failOn.add('ai_source_pages:select');
    await expect(crawl()).rejects.toThrow('source_pages_read_failed');
    expect(db.table('ai_knowledge_chunks')).toHaveLength(0);
  });
});

describe('a page left with a short text', () => {
  const PAGE = `${ROOT}p/lamp`;
  const OTHER = `${ROOT}p/chair`;
  const short = (about: string) => `<html><body><p>About ${about}. No longer sold.</p></body></html>`;
  beforeEach(() => {
    site = { [ROOT]: html('Home', [PAGE, OTHER]), [PAGE]: html('Blue lamp'), [OTHER]: html('Red chair') };
  });

  it('is known by that text, and no longer by what it said before', async () => {
    await crawl();
    site[PAGE] = short('the lamp');
    const summary = await crawl();
    expect(summary).toMatchObject({ pages_fetched: 3, pages_failed: 0, errors: [] });
    expect(known()).toEqual({ [ROOT]: 'Home', [PAGE]: 'the lamp', [OTHER]: 'Red chair' });
    expect(pageRow(PAGE)).toMatchObject({ status: 'fetched', chunks_created: 1 });
    // The next sync finds the same.
    await crawl();
    expect(known()[PAGE]).toBe('the lamp');
  });

  it('is not indexed when nothing was known of it', async () => {
    site[PAGE] = short('the lamp');
    await crawl();
    expect(known()).toEqual({ [ROOT]: 'Home', [OTHER]: 'Red chair' });
  });

  it('nor when it has no text at all: it is drawn by scripts', async () => {
    await crawl();
    site[PAGE] = '<html><body><div id="root"></div></body></html>';
    await crawl();
    expect(known()[PAGE]).toBe('Blue lamp');
  });

  it('like most of the site is not its text: a bot check, or a site drawn by scripts', async () => {
    await crawl();
    site[PAGE] = short('your browser');
    site[OTHER] = short('your browser');
    await crawl();
    expect(known()).toEqual({ [ROOT]: 'Home', [PAGE]: 'Blue lamp', [OTHER]: 'Red chair' });
  });

  it('that cannot be written is a failed page, and what was known stays', async () => {
    await crawl();
    site[PAGE] = short('the lamp');
    db.failOn.add('ai_knowledge_chunks:upsert');
    const summary = await crawl();
    expect(summary.errors).toContain(`chunk_write_failed: ${PAGE}`);
    expect(pageRow(PAGE)).toMatchObject({ status: 'failed', warning: 'chunk_write_failed' });
    expect(known()[PAGE]).toBe('Blue lamp');
  });
});

describe('a page is read once its text is in the index', () => {
  const PAGE = `${ROOT}prices`;
  const indexed = (url: string) => db.table('ai_knowledge_chunks')
    .filter((c) => c.source_url === url && c.status === 'active').map((c) => String(c.content));

  it('a long page with an emoji where its text is cut is indexed whole', async () => {
    const title = `Prices ${'p'.repeat(232)}\u{1F600}`; // the page's title is cut at 240 too
    const long = `${'a'.repeat(3999 - `${title} `.length)}\u{1F600}${'b'.repeat(4000)}`;
    site = { [ROOT]: html('Home', [PAGE]), [PAGE]: `<title>${title}</title><p>${long}</p>` };
    const summary = await crawl();
    expect(summary).toMatchObject({ pages_fetched: 2, pages_failed: 0, errors: [] });
    expect(indexed(PAGE).join('')).toContain(long);
    expect(pageRow(PAGE)).toMatchObject({ status: 'fetched', title: title.slice(0, 239) });
  });

  it('its text cannot be written: the page failed, and what was known of it stays', async () => {
    site = { [ROOT]: html('Home', [PAGE]), [PAGE]: html('Old prices') };
    await crawl();
    site[PAGE] = html('New prices');
    site[ROOT] = html('New home', [PAGE]);
    db.failOn.add('ai_knowledge_chunks:upsert');
    const summary = await crawl();
    expect(summary).toMatchObject({ pages_seen: 2, pages_fetched: 0, pages_failed: 2, chunks_created: 0 });
    expect(summary.errors).toEqual([`chunk_write_failed: ${ROOT}`, `chunk_write_failed: ${PAGE}`]);
    expect(pageRow(PAGE)).toMatchObject({ status: 'failed', http_status: 200, warning: 'chunk_write_failed' });
    expect(known()).toEqual({ [ROOT]: 'Home', [PAGE]: 'Old prices' });
  });
});

describe('a relative link', () => {
  const read = () => db.table('ai_source_pages').filter((p) => p.status === 'fetched').map((p) => String(p.url)).sort();

  it('starts from the folder the page answered at', async () => {
    // Stored without its closing slash; the site answers it at /docs/.
    site = {
      [ROOT]: html('Home', ['docs/']),
      [`${ROOT}docs`]: html('Docs', ['install.html', '../prices']),
      [`${ROOT}docs/install.html`]: html('Install'),
      [`${ROOT}prices`]: html('Prices'),
    };
    answersAt = { [`${ROOT}docs`]: `${ROOT}docs/` };
    expect(await crawl()).toMatchObject({ pages_failed: 0, errors: [] });
    expect(read()).toEqual([ROOT, `${ROOT}docs`, `${ROOT}docs/install.html`, `${ROOT}prices`]);
  });

  it.each([
    ['the page\'s <base href>', '<base href="/shop/">', `${ROOT}shop/lamp`],
    ['a <base href> without quotes, after another attribute', '<BASE target=_top href=/shop/>', `${ROOT}shop/lamp`],
    ['the address, when its <base> has no href', '<base target="_blank">', `${ROOT}lamp`],
    ['the address, when its <base href> is not one', '<base href="http://">', `${ROOT}lamp`],
  ])('starts from %s', async (_name, base, target) => {
    site = { [ROOT]: `<head>${base}</head>${html('Home', ['lamp'])}`, [target]: html('Lamp') };
    await crawl();
    expect(read()).toEqual([ROOT, target]);
  });
});
