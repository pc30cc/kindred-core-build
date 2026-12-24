/**
 * A help article's address: the path every place stores, and the full link,
 * which exists only where the help center's host answers for the workspace.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { ServerConfig } from '../../../server/config';

const OWN = 'aaaaaaaa-0000-4000-8000-000000000001';
const OTHER = 'aaaaaaaa-0000-4000-8000-000000000002';
let domains: Record<string, string | null> | null;
let helpCenterOn: boolean;
const resolved: string[] = [];

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from: () => {
      const q = {
        select: () => q, eq: () => q, limit: () => q,
        maybeSingle: async () => ({ data: domains, error: null }),
      };
      return q;
    },
  }),
}));
vi.mock('../../../server/services/widget/public.js', () => ({
  resolveWorkspaceIdFromOrigin: async (_c: unknown, origin: string) => { resolved.push(origin); return OWN; },
}));
vi.mock('../../../server/middleware/featureGating.js', () => ({
  checkModuleAccess: async (...args: unknown[]) => ({ allowed: args[3] === 'help_center' && helpCenterOn }),
}));

const { helpArticlePath, helpArticleAddress, helpCenterOrigin, __resetHelpCenterOrigin } =
  await import('../../../server/services/knowledge-base/publicAddress');
const CFG = {} as ServerConfig;

beforeEach(() => {
  __resetHelpCenterOrigin();
  resolved.length = 0;
  domains = { help_center_base_url: null, app_base_url: 'https://app.example.com/' };
  helpCenterOn = true;
});

describe('help article address', () => {
  it('names the language and the article page', () => {
    expect(helpArticlePath({ slug: 'reset', locale: 'fa' })).toBe('/help/fa/a/reset');
    expect(helpArticlePath({ slug: 'reset', locale: 'tr-TR' })).toBe('/help/tr/a/reset');
    expect(helpArticlePath({ slug: null, locale: 'fa' })).toBeNull();
    expect(helpArticlePath({ slug: 'reset', locale: null })).toBeNull();
  });

  it('is a link people can open, whatever letters the slug has', () => {
    expect(helpArticleAddress('https://help.example.com', { slug: 'بازیابی رمز', locale: 'fa' }))
      .toBe(`https://help.example.com/help/fa/a/${encodeURIComponent('بازیابی رمز')}`);
    expect(helpArticleAddress(null, { slug: 'reset', locale: 'fa' })).toBeNull();
  });

  it("uses the help center's own address, else the app's", async () => {
    expect(await helpCenterOrigin(CFG, OWN)).toBe('https://app.example.com');
    __resetHelpCenterOrigin();
    domains = { help_center_base_url: 'https://help.example.com/help', app_base_url: 'https://app.example.com' };
    expect(await helpCenterOrigin(CFG, OWN)).toBe('https://help.example.com');
    expect(resolved).toEqual(['https://app.example.com', 'https://help.example.com']);
  });

  it('gives no address where the host answers for another workspace', async () => {
    expect(await helpCenterOrigin(CFG, OTHER)).toBeNull();
  });

  it('gives no address while the workspace does not have the help center', async () => {
    helpCenterOn = false;
    expect(await helpCenterOrigin(CFG, OWN)).toBeNull();
  });
});
