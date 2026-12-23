// @vitest-environment node
/**
 * One job of the AI knowledge builder's worker (`processJob`), with the
 * crawler's socket, the AI call and the database faked. What only the real
 * data layer can show is in src/test/integration/aiKbBuilder379.pg.test.ts.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase } from '../ai-agent/helpers/engineFixtures.js';

const site = vi.hoisted(() => ({ pages: {} as Record<string, string>, generated: [] as string[] }));

vi.mock('../../../server/services/ai-agent/crawler/safeCrawlFetch.js', () => ({
  safeCrawlFetch: async (url: string) => (url in site.pages
    ? { ok: true, status: 200, html: site.pages[url], finalUrl: url }
    : { ok: false, status: 404, error: 'http_404', finalUrl: url }),
}));
vi.mock('../../../server/services/ai/index.js', () => ({
  resolveAIConfig: async () => ({ provider: 'openai', model: 'test-model' }),
  executeAICompletion: async (_config: unknown, req: { prompt: string }) => {
    const url = /^Source URL: (\S+)/.exec(req.prompt)?.[1] ?? '';
    site.generated.push(url);
    return {
      text: JSON.stringify({ title: `Draft of ${url}`, slug: 'd', content_html: '<p>AI text</p>', locale: 'en' }),
      model: 'test-model', provider: 'openai',
    };
  },
}));

const { processJob } = await import('../../../worker/intelligence/processor.js');

const HOME = 'https://acme.test/';
const ABOUT = 'https://acme.test/about';
type Row = Record<string, unknown>;

/** Runs one job; `checkFails` makes the read of earlier drafts fail for those pages. */
async function runJob(checkFails: string[] = []) {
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
    plan_snapshot: { maxPages: 5, maxDepth: 1, maxArticles: 5 },
  } as never);
  return {
    job: (fake.__store.ai_kb_jobs as Row[])[0],
    drafts: (fake.__store.ai_kb_generated_articles ?? []) as Row[],
  };
}

beforeEach(() => {
  site.pages = { [HOME]: '<a href="/about">about</a> home', [ABOUT]: 'about us' };
  site.generated = [];
});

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
