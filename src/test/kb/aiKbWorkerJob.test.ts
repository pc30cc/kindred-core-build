// @vitest-environment node
/**
 * One job of the AI knowledge builder's worker (`processJob`), with the
 * crawler's socket, the AI call and the database faked. What only the real
 * data layer can show is in src/test/integration/aiKbBuilder379.pg.test.ts.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase } from '../ai-agent/helpers/engineFixtures.js';

const site = vi.hoisted(() => ({
  pages: {} as Record<string, string>,
  /** An address → where it redirects to. */
  redirects: {} as Record<string, string>,
  /** What was asked of the site, in order, and how long each answer took. */
  asked: [] as string[],
  answerMs: 0,
  generated: [] as string[],
  /** What the AI call does for an address, instead of answering with a draft. */
  ai: {} as Record<string, () => string>,
}));

vi.mock('../../../server/services/ai-agent/crawler/safeCrawlFetch.js', () => ({
  safeCrawlFetch: async (url: string) => {
    site.asked.push(url);
    if (site.answerMs) vi.setSystemTime(Date.now() + site.answerMs);
    const finalUrl = site.redirects[url] ?? url;
    return finalUrl in site.pages
      ? { ok: true, status: 200, html: site.pages[finalUrl], finalUrl }
      : { ok: false, status: 404, error: 'http_404', finalUrl };
  },
}));
vi.mock('../../../server/services/ai/index.js', () => ({
  resolveAIConfig: async () => ({ provider: 'openai', model: 'test-model' }),
  executeAICompletion: async (_config: unknown, req: { prompt: string }) => {
    const url = /^Source URL: (\S+)/.exec(req.prompt)?.[1] ?? '';
    if (site.ai[url]) return { text: site.ai[url](), model: 'test-model', provider: 'openai' };
    site.generated.push(url);
    return {
      text: JSON.stringify({ title: `Draft of ${url}`, slug: 'd', content_html: '<p>AI text</p>', locale: 'en' }),
      model: 'test-model', provider: 'openai',
    };
  },
}));

const { processJob } = await import('../../../worker/intelligence/processor.js');
const { toPublicAiKbJob } = await import('../../../server/services/ai-kb/dto.js');
const { AiBillingError } = await import('../../../server/services/ai-billing/errors.js');

const HOME = 'https://acme.test/';
const ABOUT = 'https://acme.test/about';
type Row = Record<string, unknown>;

/** Runs one job; `checkFails` makes the read of earlier drafts fail for those pages. */
async function runJob(checkFails: string[] = [], plan: Record<string, unknown> = {}) {
  const fake = makeFakeSupabase({ ai_kb_jobs: [{ id: 'job-1', workspace_id: 'ws-1' }] });
  const sb = {
    ...fake,
    from(table: string) {
      const builder = fake.from(table);
      if (table !== 'ai_kb_generated_articles') return builder;
      const contains = builder.contains;
      builder.contains = (col: string, value: string) => {
        contains(col, value);
        if (checkFails.some((url) => value.includes(`"${url}"`))) {
          builder.maybeSingle = async () => ({ data: null, error: { code: '57014', message: 'canceling statement' } });
        }
        return builder;
      };
      return builder;
    },
  };
  await processJob(sb as never, {} as never, {
    id: 'job-1', workspace_id: 'ws-1', source_domain: 'acme.test', locale: 'en',
    plan_snapshot: { maxPages: 5, maxDepth: 1, maxArticles: 5, ...plan },
  } as never);
  return {
    job: (fake.__store.ai_kb_jobs as Row[])[0],
    drafts: (fake.__store.ai_kb_generated_articles ?? []) as Row[],
    pages: (fake.__store.ai_kb_job_pages ?? []) as Row[],
  };
}

beforeEach(() => {
  site.pages = { [HOME]: '<a href="/about">about</a> home', [ABOUT]: 'about us' };
  site.redirects = {};
  site.asked = [];
  site.answerMs = 0;
  site.generated = [];
  site.ai = {};
});
afterEach(() => { vi.useRealTimers(); });

describe('pages an earlier scan may have done already', () => {
  it('new pages are generated', async () => {
    const { job, drafts } = await runJob();
    expect(site.generated).toEqual([HOME, ABOUT]);
    expect(drafts).toHaveLength(2);
    expect(job).toMatchObject({ status: 'completed', articles_generated: 2 });
  });

  it('a page whose earlier drafts cannot be read is left out, never generated on a guess', async () => {
    const { job, drafts } = await runJob([HOME]);
    expect(site.generated).toEqual([ABOUT]);
    expect(drafts).toHaveLength(1);
    expect(job).toMatchObject({ status: 'partial', articles_generated: 1 });
  });

  it('when none can be read the scan fails and nothing is charged', async () => {
    const { job, drafts } = await runJob([HOME, ABOUT]);
    expect(site.generated).toEqual([]);
    expect(drafts).toHaveLength(0);
    expect(job).toMatchObject({ status: 'failed', articles_generated: 0, credits_used: 0 });
    expect(job.error_message).toBeTruthy();
  });
});

describe('how far one scan goes on a site', () => {
  const links = (n: number, path: (i: number) => string) => Array.from({ length: n }, (_, i) => `<a href="${path(i)}">x</a>`).join(' ');

  it('a page of dead links ends the scan soon, with what could be read', async () => {
    site.pages = { [HOME]: links(5_000, (i) => `/gone-${i}`) };
    const { job } = await runJob([], { maxPages: 3 });
    expect(site.asked.length).toBeLessThanOrEqual(25);
    expect(job).toMatchObject({ status: 'completed', pages_crawled: 1, articles_generated: 1 });
    expect(job.pages_failed).toBe(site.asked.length - 1);
  });

  it('the tries grow with the plan\'s pages, five for each', async () => {
    site.pages = { [HOME]: links(5_000, (i) => `/gone-${i}`) };
    await runJob([], { maxPages: 20 });
    expect(site.asked).toHaveLength(100);
  });

  it('a site that answers slowly is left after a set time, and what was read is used', async () => {
    vi.useFakeTimers({ toFake: ['Date'] });
    site.answerMs = 15_000;
    site.pages = { [HOME]: links(5_000, (i) => `/slow-${i}`) };
    const { job } = await runJob([], { maxPages: 100 });
    // A quarter of an hour of answers that take 15 seconds each.
    expect(site.asked).toHaveLength(60);
    expect(job).toMatchObject({ status: 'completed', articles_generated: 1 });
  });

  it('unlimited pages, links and drafts go on over the site; a depth of 0 stays on the first page', async () => {
    site.pages = { [HOME]: links(8, (i) => `/p-${i}`), ...Object.fromEntries(Array.from({ length: 8 }, (_, i) => [`${new URL(HOME).origin}/p-${i}`, `page ${i}`])) };
    expect((await runJob([], { maxPages: -1, maxDepth: -1, maxArticles: -1 })).job).toMatchObject({ status: 'completed', pages_crawled: 9, articles_generated: 9 });
    expect((await runJob([], { maxPages: 5, maxDepth: 0 })).job).toMatchObject({ pages_crawled: 1 });
  });

  it('files are not pages: they are not asked for', async () => {
    site.pages = { [HOME]: `${links(60, (i) => `/files/catalog-${i}.pdf`)} <img> ${links(60, (i) => `/img/${i}.JPG?v=2`)} <a href="/about">about</a>`, [ABOUT]: 'about us' };
    const { job } = await runJob([], { maxPages: 3 });
    expect(site.asked).toEqual([HOME, ABOUT]);
    expect(job).toMatchObject({ pages_crawled: 2, pages_failed: 0 });
  });

  it('a page named after a script is a page', async () => {
    site.pages = { [HOME]: '<a href="/services/node.js">Node.js</a>', 'https://acme.test/services/node.js': 'Node.js development' };
    await runJob();
    expect(site.asked).toEqual([HOME, 'https://acme.test/services/node.js']);
  });

  it('one page linked many times, with and without www, is asked for once', async () => {
    site.pages = { [HOME]: '<a href="/about">a</a> <a href="/about#team">b</a> <a href="https://www.acme.test/about">c</a>', [ABOUT]: 'about us' };
    await runJob();
    expect(site.asked).toEqual([HOME, ABOUT]);
  });
});

describe('a page that redirects', () => {
  it('its links are read from where it ended, and that address is not read again', async () => {
    site.redirects = { [HOME]: 'https://acme.test/fa/' };
    site.pages = {
      'https://acme.test/fa/': '<a href="about">a</a> <a href="products/x">b</a> <a href="/fa/">home</a>',
      'https://acme.test/fa/about': 'about us', 'https://acme.test/fa/products/x': 'x',
    };
    const { job } = await runJob();
    expect(site.asked).toEqual([HOME, 'https://acme.test/fa/about', 'https://acme.test/fa/products/x']);
    expect(job).toMatchObject({ status: 'completed', pages_crawled: 3, pages_failed: 0, articles_generated: 3 });
  });

  it('its links start from its <base href>, and are read as they are meant', async () => {
    site.redirects = { [HOME]: 'https://acme.test/en/home' };
    site.pages = {
      'https://acme.test/en/home': '<base href=/shop/><!-- <a href="old">x</a> --><a href=list?a=1&amp;b=2>a</a>',
      'https://acme.test/shop/list?a=1&b=2': 'the list',
    };
    await runJob();
    expect(site.asked).toEqual([HOME, 'https://acme.test/shop/list?a=1&b=2']);
  });

  it('two addresses of one page make one draft', async () => {
    site.redirects = { 'https://acme.test/old': ABOUT };
    site.pages = { [HOME]: '<a href="/about">a</a> <a href="/old">b</a>', [ABOUT]: 'about us' };
    const { job, pages } = await runJob();
    expect(site.generated).toEqual([HOME, ABOUT]);
    expect(job).toMatchObject({ status: 'completed', pages_crawled: 2, articles_generated: 2 });
    // Not "skipped": the panel reads that as "an earlier scan made its draft".
    expect(pages.find((p) => p.url === 'https://acme.test/old')).toMatchObject({ status: 'fetched' });
  });

  it('a site that adds www keeps the addresses its earlier drafts are stored under', async () => {
    site.redirects = { [HOME]: 'https://www.acme.test/', [ABOUT]: 'https://www.acme.test/about' };
    site.pages = { 'https://www.acme.test/': '<a href="/about">a</a>', 'https://www.acme.test/about': 'about us' };
    const { drafts } = await runJob();
    expect(drafts.map((d) => d.source_urls)).toEqual([[HOME], [ABOUT]]);
  });

  it('a site that lives on another subdomain is read there', async () => {
    site.redirects = { [HOME]: 'https://shop.acme.test/' };
    site.pages = { 'https://shop.acme.test/': '<a href="/about">a</a>', 'https://shop.acme.test/about': 'about us' };
    await runJob();
    expect(site.asked).toEqual([HOME, 'https://shop.acme.test/about']);
  });
});

describe('why a scan stopped, as the panel is told it', () => {
  const fail = (message: string) => () => { throw new Error(message); };
  const outOfCredit = () => { throw new AiBillingError('ai_allowance_exhausted', 'AI balance exhausted for this workspace'); };
  const errorCode = (job: Row) => toPublicAiKbJob(job as never).error_code;

  it('the AI credit ran out before the first draft', async () => {
    site.ai = { [HOME]: outOfCredit };
    const { job } = await runJob();
    expect(job.status).toBe('failed');
    expect(errorCode(job)).toBe('credits_exhausted');
  });

  it('the AI credit ran out half way: the drafts stay, and the reason is told', async () => {
    site.ai = { [ABOUT]: outOfCredit };
    const { job, drafts } = await runJob();
    expect(drafts).toHaveLength(1);
    expect(job.status).toBe('partial');
    expect(errorCode(job)).toBe('credits_exhausted');
  });

  it.each([
    'AI runtime unreachable: fetch failed',
    'AI runtime returned HTTP 424',
    'AI runtime timed out after 65000ms',
  ])('the AI does not answer (%s): not the website\'s fault', async (message) => {
    site.ai = { [HOME]: fail(message), [ABOUT]: fail(message) };
    const { job } = await runJob();
    expect(job.status).toBe('failed');
    expect(errorCode(job)).toBe('provider_unavailable');
  });

  it.each([['', 'an empty answer'], ['{"title":"x"}', 'no text'], ['sorry', 'not JSON']])('the AI answers with no article (%s: %s)', async (text) => {
    site.ai = { [HOME]: () => text, [ABOUT]: () => text };
    const { job } = await runJob();
    expect(errorCode(job)).toBe('generation_failed');
  });

  it('no page could be read', async () => {
    site.pages = {};
    const { job } = await runJob();
    expect(job.status).toBe('failed');
    expect(errorCode(job)).toBe('crawl_failed');
  });

  it('a scan that did its work has no error', async () => {
    expect(errorCode((await runJob()).job)).toBeNull();
  });
});
