// @vitest-environment node
/**
 * The AI knowledge builder counts a draft once it is stored: a draft the
 * database refused is a failed generation, named as such, and not an article
 * the job made. The model's own confidence is a share of one, whatever scale
 * it answers in, so it always fits its column (numeric(4,3)).
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { makeFakeSupabase } from '../ai-agent/helpers/engineFixtures.js';

const site = vi.hoisted(() => ({ confidence: {} as Record<string, unknown>, generated: [] as string[] }));
const HOME = 'https://acme.test/';
const ABOUT = 'https://acme.test/about';
const PAGES: Record<string, string> = { [HOME]: '<a href="/about">about</a> home', [ABOUT]: 'about us' };

vi.mock('../../../server/services/ai-agent/crawler/safeCrawlFetch.js', () => ({
  safeCrawlFetch: async (url: string) => (url in PAGES
    ? { ok: true, status: 200, html: PAGES[url], finalUrl: url }
    : { ok: false, status: 404, error: 'http_404', finalUrl: url }),
}));
vi.mock('../../../server/services/ai/index.js', () => ({
  resolveAIConfig: async () => ({ provider: 'openai', model: 'test-model' }),
  executeAICompletion: async (_config: unknown, req: { prompt: string }) => {
    const url = /^Source URL: (\S+)/.exec(req.prompt)?.[1] ?? '';
    site.generated.push(url);
    return {
      text: JSON.stringify({ title: `Draft of ${url}`, slug: 'd', content_html: '<p>AI text</p>', locale: 'en', confidence: site.confidence[url] }),
      model: 'test-model', provider: 'openai',
    };
  },
}));

const { processJob } = await import('../../../worker/intelligence/processor.js');

type Row = Record<string, unknown>;

/** Runs one job; `refuse` answers the insert of a draft with an error. */
async function runJob(refuse: (row: Row) => { code: string; message: string } | null = () => null) {
  const fake = makeFakeSupabase({ ai_kb_jobs: [{ id: 'job-1', workspace_id: 'ws-1' }] });
  const sb = {
    ...fake,
    from(table: string) {
      const builder = fake.from(table);
      if (table !== 'ai_kb_generated_articles') return builder;
      const insert = builder.insert;
      builder.insert = (row: Row) => {
        const error = refuse(row);
        return error ? { select: () => ({ single: async () => ({ data: null, error }) }) } : insert(row);
      };
      return builder;
    },
  };
  await processJob(sb as never, {} as never, {
    id: 'job-1', workspace_id: 'ws-1', source_domain: 'acme.test', locale: 'en',
    plan_snapshot: { maxPages: 5, maxDepth: 1, maxArticles: 5 },
  } as never);
  const rows = (table: string) => (fake.__store[table] ?? []) as Row[];
  return {
    job: rows('ai_kb_jobs')[0],
    drafts: rows('ai_kb_generated_articles'),
    generatedUses: rows('ai_kb_usage').filter((r) => r.event_type === 'article_generated'),
    events: rows('ai_kb_job_events').map((e) => e.message),
  };
}

beforeEach(() => {
  site.confidence = {};
  site.generated = [];
});

describe('the confidence of a draft', () => {
  for (const [answered, stored] of [[0.9, 0.9], [95, 0.95], [1, 1], [250, 1], [-2, 0], ['80%', 0.7], [undefined, 0.7]] as const) {
    it(`${String(answered)} is stored as ${stored}`, async () => {
      site.confidence = { [HOME]: answered };
      const { drafts } = await runJob();
      expect(drafts.find((d) => String(d.source_urls).includes(HOME))?.confidence).toBe(stored);
    });
  }
});

describe('a draft the database refused', () => {
  const outOfRange = (row: Row) => (String(row.source_urls).includes(ABOUT) ? { code: '22P05', message: 'unsupported Unicode escape sequence' } : null);

  it('is not an article of the job, and the other pages go on', async () => {
    const { job, drafts, generatedUses, events } = await runJob(outOfRange);
    expect(site.generated).toEqual([HOME, ABOUT]);
    expect(drafts).toHaveLength(1);
    expect(generatedUses).toHaveLength(1);
    expect(job).toMatchObject({ status: 'partial', articles_generated: 1, credits_used: 1 });
    expect(events.filter((m) => m === 'Draft generated')).toHaveLength(1);
    expect(events).toContain('The draft could not be saved');
  });

  it('for a reason that is not the draft itself ends the generation: the next one would be paid for and lost too', async () => {
    const { job, drafts } = await runJob(() => ({ code: '57P01', message: 'terminating connection' }));
    expect(site.generated).toEqual([HOME]);
    expect(drafts).toHaveLength(0);
    expect(job).toMatchObject({ status: 'failed', articles_generated: 0, credits_used: 0, error_message: expect.stringContaining('The draft could not be saved') });
  });
});
