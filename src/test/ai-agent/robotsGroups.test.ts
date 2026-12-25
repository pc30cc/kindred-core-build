// @vitest-environment node
/**
 * Which rules of a site's robots.txt are ours
 * (server/services/ai-agent/crawler/robots.ts, for the website sources and
 * the SEO crawler): RFC 9309's groups. The file itself comes through the
 * crawler's transport, src/test/security/crawlerRobotsSsrf.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { getRobotsRules, isPathAllowedByRobots } from '../../../server/services/ai-agent/crawler/robots';

/** The paths of `asked` this robots.txt leaves to our crawler. */
async function allowed(lines: string[], asked = ['/products', '/private/x', '/cart']): Promise<string[]> {
  const rules = await getRobotsRules('https://shop.example/', 'AiAgentDataHubBot/1.0', {
    noCache: true,
    lookupImpl: async () => [{ address: '93.184.216.34', family: 4 }],
    fetchImpl: (async () => new Response(lines.join('\n'), { headers: { 'content-type': 'text/plain' } })) as typeof fetch,
  });
  return asked.filter((path) => isPathAllowedByRobots(path, rules));
}

describe('robots.txt', () => {
  it.each([
    ['a Crawl-delay', 'Crawl-delay: 10'],
    ['a Sitemap', 'Sitemap: https://shop.example/sitemap.xml'],
    ['a comment', '# the customer area'],
    ['a blank line', ''],
    ['a line that says nothing', 'hello'],
  ])('%s inside a group does not end it', async (_name, line) => {
    expect(await allowed(['User-agent: *', line, 'Disallow: /private', line, 'Disallow: /cart'])).toEqual(['/products']);
  });

  it('a User-agent line after a rule starts another group', async () => {
    expect(await allowed(['User-agent: BadBot', 'Disallow: /', 'User-agent: *', 'Disallow: /private']))
      .toEqual(['/products', '/cart']);
    // A rule with no path is one: nothing is closed to that crawler.
    expect(await allowed(['User-agent: GoodBot', 'Disallow:', 'User-agent: *', 'Disallow: /private']))
      .toEqual(['/products', '/cart']);
  });

  it('User-agent lines that stand together share the rules after them', async () => {
    expect(await allowed(['User-agent: BadBot', '# and ours', '', 'User-agent: AiAgentDataHubBot', 'Disallow: /private']))
      .toEqual(['/products', '/cart']);
  });

  it('the groups that name us count together, and then those for everyone do not', async () => {
    expect(await allowed([
      'User-agent: *', 'Disallow: /',
      'User-agent: aiagentdatahubbot', 'Disallow: /private',
      'User-agent: BadBot', 'Disallow: /products',
      'User-agent: AiAgentDataHubBot', 'Disallow: /cart',
    ])).toEqual(['/products']);
    expect(await allowed(['User-agent: *', 'Disallow: /private', 'User-agent: *', 'Disallow: /cart'])).toEqual(['/products']);
  });

  it('a User-agent line without a name is nobody\'s', async () => {
    expect(await allowed(['User-agent:', 'Disallow: /'])).toEqual(['/products', '/private/x', '/cart']);
  });
});
