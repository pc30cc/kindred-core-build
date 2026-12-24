// @vitest-environment node
/**
 * What the SEO vendor's status codes mean is one rule for every keyword
 * endpoint: a throttled competitor lookup is a rate limit (tried again later),
 * a wrong field is a wrong field, and only the vendor's own money and account
 * codes name its credit and its account. Numbers kept in whole-number columns
 * are whole when they leave the adapter.
 */
import { describe, expect, it } from 'vitest';
import { createDataForSeoKeywordsAdapter } from '../../../server/services/seo/keywords/providers/dataforseo';
import { createDataForSeoAdapter } from '../../../server/services/seo/backlinks/providers/dataforseo';
import { classifyExplorerCompetitorScanError } from '../../../worker/seo-explorer/processCompetitorScan';

const answering = (body: unknown) => (async () => new Response(JSON.stringify(body), { status: 200 })) as never;
const keywords = (body: unknown) => createDataForSeoKeywordsAdapter({ login: 'l', password: 'p' } as never, { fetchImpl: answering(body) });

describe('the vendor status of a competitor lookup', () => {
  const EXPECTED: Array<[number, string, boolean]> = [
    [40202, 'keywords_rate_limited', true],
    [40209, 'keywords_rate_limited', true],
    [40200, 'keywords_insufficient_credit', false],
    [40100, 'keywords_auth_failed', false],
    [40104, 'keywords_account_unverified', false],
    [40501, 'keywords_invalid_input', false],
    [50000, 'keywords_provider_error', false],
  ];
  for (const [status, code, retryable] of EXPECTED) {
    it(`${status} is ${code}, for the task and for the whole answer`, async () => {
      for (const body of [
        { status_code: 20000, tasks: [{ status_code: status, status_message: 'm' }] },
        { status_code: status, status_message: 'm', tasks: [{ status_code: 20000, result: [] }] },
      ]) {
        const error = await keywords(body).fetchCompetingDomains({ target: 'rival.test', limit: 10 }).then(() => null, (e: unknown) => e);
        expect(error).toMatchObject({ code });
        expect(classifyExplorerCompetitorScanError(error)).toMatchObject({ category: code, retryable });
      }
    });
  }
});

describe('numbers kept in whole-number columns', () => {
  const ok = (items: unknown[]) => ({ status_code: 20000, tasks: [{ status_code: 20000, result: [{ total_count: items.length, items }] }] });

  it('a traffic estimate is rounded, and never larger than the column', async () => {
    const item = (etv: unknown) => ({ keyword_data: { keyword: 'k', keyword_info: {} }, ranked_serp_element: { serp_item: { etv } } });
    const { items } = await keywords(ok([item(79.8), item(0.2), item(9e12), item(null)])).fetchRankedKeywords({ target: 'rival.test', limit: 10 });
    expect(items.map((i) => i.trafficEstimate)).toEqual([80, 0, 2_147_483_647, null]);
  });

  it('a backlink keeps whole ranks', async () => {
    const adapter = createDataForSeoAdapter({ login: 'l', password: 'p' } as never, { fetchImpl: answering(ok([
      { url_from: 'https://a.test/p', url_to: 'https://rival.test/', domain_from: 'a.test', rank: 12.4, domain_from_rank: 40.6, backlink_spam_score: 1.5 },
    ])) } as never);
    const { items } = await adapter.fetchBacklinks({ target: 'rival.test', limit: 10 } as never);
    expect(items[0]).toMatchObject({ pageRank: 12, domainRank: 41, spamScore: 2 });
  });
});
