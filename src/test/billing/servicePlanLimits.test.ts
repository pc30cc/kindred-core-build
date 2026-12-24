/**
 * Services that enforce plan limits themselves (SEO, Web/Bot Analytics,
 * Brand Radar, AI Agent data sources, AI KB Builder) resolve every registry
 * limit exactly as GET /api/plans/workspace/:id/effective shows it:
 * workspace override ?? plan ?? registry default. They used to fill a key the
 * plan JSON left out from their own per-plan-slug tables, so a Pro plan
 * without the key was shown the registry default and enforced another number.
 */
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, it, expect, vi, beforeEach } from 'vitest';

type Info = {
  plan: { slug: string; name: string };
  subscription: null;
  entitlements: Record<string, boolean>;
  limits: Record<string, number>;
  planLimits: Record<string, number>;
  limitOverrides: Record<string, { value: number; note: string | null }>;
};

let planInfo: Info | Error;

vi.mock('../../../server/middleware/featureGating.js', () => ({
  getWorkspacePlanInfo: vi.fn(async () => {
    if (planInfo instanceof Error) throw planInfo;
    return planInfo;
  }),
  getWorkspacePlanInfoDetailed: vi.fn(async () =>
    planInfo instanceof Error ? { ok: false, errorCode: 'plan_status_unavailable', retryable: true } : { ok: true, value: planInfo }),
  checkEntitlementFromDB: vi.fn(),
}));

const { getCapability } = await import('../../../server/services/billing/capabilityRegistry.js');
const { UNLIMITED_IS } = await import('../../../server/services/billing/servicePlanLimits.js');
const { resolveEffectiveEntitlements } = await import('../../../server/services/billing/effectiveEntitlements.js');
const seo = await import('../../../server/services/seo/limits.js');
const backlinks = await import('../../../server/services/seo/backlinksLimits.js');
const explorer = await import('../../../server/services/seo/explorerLimits.js');
const gsc = await import('../../../server/services/seo/gscLimits.js');
const keywords = await import('../../../server/services/seo/keywordsLimits.js');
const performance = await import('../../../server/services/seo/performanceLimits.js');
const rank = await import('../../../server/services/seo/rankTrackingLimits.js');
const webAnalytics = await import('../../../server/services/webAnalytics/limits.js');
const botAnalytics = await import('../../../server/services/botAnalytics/limits.js');
const brandRadar = await import('../../../server/services/brandRadar/limits.js');
const aiAgent = await import('../../../server/services/ai-agent/limits.js');
const aiKb = await import('../../../server/services/ai-kb/limits.js');

const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE' } as never;

function info(slug: string, planLimits: Record<string, number>, overrides: Record<string, number> = {}): Info {
  return {
    plan: { slug, name: slug },
    subscription: null,
    entitlements: {},
    limits: { ...planLimits, ...overrides },
    planLimits,
    limitOverrides: Object.fromEntries(Object.entries(overrides).map(([k, value]) => [k, { value, note: null }])),
  };
}

/** Each service resolver, and the registry keys it reports under the same name. */
const SERVICES: Array<{
  name: string;
  file: string;
  keys: readonly string[];
  resolve: () => Promise<{ limits: object; unlimited: string[]; planSlug: string | null }>;
}> = [
  { name: 'seo crawl', file: 'server/services/seo/limits.ts', keys: seo.SEO_CRAWL_PLAN_KEYS, resolve: () => seo.resolveSeoLimits(CONFIG, 'ws') },
  { name: 'seo backlinks', file: 'server/services/seo/backlinksLimits.ts', keys: backlinks.SEO_BACKLINKS_PLAN_KEYS, resolve: () => backlinks.resolveBacklinksLimits(CONFIG, 'ws') },
  { name: 'seo explorer', file: 'server/services/seo/explorerLimits.ts', keys: explorer.SEO_EXPLORER_PLAN_KEYS, resolve: () => explorer.resolveExplorerLimits(CONFIG, 'ws') },
  { name: 'seo gsc', file: 'server/services/seo/gscLimits.ts', keys: gsc.SEO_GSC_PLAN_KEYS, resolve: () => gsc.resolveGscLimits(CONFIG, 'ws') },
  { name: 'seo keywords', file: 'server/services/seo/keywordsLimits.ts', keys: keywords.SEO_KEYWORDS_PLAN_KEYS, resolve: () => keywords.resolveKeywordsLimits(CONFIG, 'ws') },
  { name: 'seo performance', file: 'server/services/seo/performanceLimits.ts', keys: performance.SEO_PERFORMANCE_PLAN_KEYS, resolve: () => performance.resolvePerformanceLimits(CONFIG, 'ws') },
  { name: 'seo rank tracking', file: 'server/services/seo/rankTrackingLimits.ts', keys: rank.SEO_RANK_TRACKING_PLAN_KEYS, resolve: () => rank.resolveRankTrackingLimits(CONFIG, 'ws') },
  { name: 'web analytics', file: 'server/services/webAnalytics/limits.ts', keys: webAnalytics.WEB_ANALYTICS_PLAN_KEYS, resolve: () => webAnalytics.resolveWebAnalyticsLimits(CONFIG, 'ws') },
  { name: 'bot analytics', file: 'server/services/botAnalytics/limits.ts', keys: botAnalytics.BOT_ANALYTICS_PLAN_KEYS, resolve: () => botAnalytics.resolveBotAnalyticsLimits(CONFIG, 'ws') },
  { name: 'brand radar', file: 'server/services/brandRadar/limits.ts', keys: brandRadar.BRAND_RADAR_PLAN_KEYS, resolve: () => brandRadar.resolveBrandRadarLimits(CONFIG, 'ws') },
];

const ALL_REGISTRY_KEYS = [
  ...SERVICES.flatMap((s) => s.keys),
  ...aiAgent.AI_AGENT_DATA_PLAN_KEYS,
  ...aiKb.AI_KB_BUILDER_PLAN_KEYS,
];

/** A plan that sets every key to a distinct value. */
function everyKeySet(): Record<string, number> {
  return Object.fromEntries(ALL_REGISTRY_KEYS.map((key, i) => [key, 1000 + i]));
}

beforeEach(() => {
  planInfo = info('pro', {});
});

describe('service limit keys', () => {
  it('are registry limits with a numeric default', () => {
    for (const key of ALL_REGISTRY_KEYS) {
      const cap = getCapability(key);
      expect(cap?.type, key).toBe('limit');
      expect(typeof cap?.defaultValue, key).toBe('number');
    }
  });

  it('have no per-plan fallback number left in the service source', () => {
    for (const service of [...SERVICES, { file: 'server/services/ai-agent/limits.ts', keys: aiAgent.AI_AGENT_DATA_PLAN_KEYS }]) {
      const src = readFileSync(resolve(process.cwd(), service.file), 'utf8');
      for (const key of service.keys) {
        expect(src, `${service.file}: ${key}`).not.toMatch(new RegExp(`\\b${key}\\s*:\\s*-?\\d`));
      }
    }
  });
});

describe.each(SERVICES)('$name limits', (service) => {
  const pick = (limits: object) => Object.fromEntries(service.keys.map((k) => [k, (limits as Record<string, number>)[k]]));
  const effective = (i: Info) =>
    Object.fromEntries(service.keys.map((k) => [k, resolveEffectiveEntitlements(i, [], []).limits[k].value]));

  it('a paid plan without the keys gets the registry defaults, as /effective shows', async () => {
    for (const slug of ['free', 'startup', 'pro', 'business', 'enterprise']) {
      planInfo = info(slug, {});
      const out = await service.resolve();
      expect(pick(out.limits)).toEqual(Object.fromEntries(service.keys.map((k) => [k, getCapability(k)!.defaultValue])));
      expect(pick(out.limits)).toEqual(effective(planInfo));
    }
  });

  it('keeps every value the plan sets', async () => {
    const planLimits = everyKeySet();
    planInfo = info('pro', planLimits);
    const out = await service.resolve();
    expect(pick(out.limits)).toEqual(Object.fromEntries(service.keys.map((k) => [k, planLimits[k]])));
  });

  it('lets a workspace override win over the plan, as /effective does', async () => {
    const [first] = service.keys;
    planInfo = info('pro', everyKeySet(), { [first]: 7 });
    const out = await service.resolve();
    expect((out.limits as Record<string, number>)[first]).toBe(7);
    expect(pick(out.limits)).toEqual(effective(planInfo));
  });

  it('serves -1 as the most the platform does, and says which limits are unlimited', async () => {
    planInfo = info('pro', Object.fromEntries(service.keys.map((k) => [k, -1])));
    const out = await service.resolve();
    expect([...out.unlimited].sort()).toEqual([...service.keys].sort());
    for (const key of service.keys) {
      const value = (out.limits as Record<string, number>)[key];
      if (key.endsWith('_frequency_hours') && key !== 'seo_rank_tracking_check_frequency_hours') {
        expect(value, key).toBeLessThanOrEqual(0); // no wait
      } else {
        expect(value, key).toBe(UNLIMITED_IS[key]);
        expect(value, key).toBeGreaterThan(0);
        expect(value, key).toBeLessThanOrEqual(2_147_483_647);
      }
    }
    // 0 is still "not on this plan".
    planInfo = info('pro', Object.fromEntries(service.keys.map((k) => [k, 0])));
    const off = await service.resolve();
    expect(off.unlimited).toEqual([]);
    expect((off.limits as Record<string, number>)[service.keys[0]]).toBe(0);
  });

  it('falls back to the registry defaults as the Free plan when the plan cannot be read', async () => {
    planInfo = new Error('free_plan_not_found');
    const out = await service.resolve();
    expect(out.planSlug).toBe('free');
    expect(pick(out.limits)).toEqual(Object.fromEntries(service.keys.map((k) => [k, getCapability(k)!.defaultValue])));
  });
});

describe('unlimited in the AI data sources, the knowledge builder and rank tracking', () => {
  it('data sources', async () => {
    planInfo = info('pro', Object.fromEntries(aiAgent.AI_AGENT_DATA_PLAN_KEYS.map((k) => [k, -1])));
    const out = await aiAgent.resolveAiAgentDataLimits(CONFIG, 'ws');
    expect(out.unlimited.sort()).toEqual(Object.keys(out.limits).sort());
    expect(Object.values(out.limits).every((v) => v > 0)).toBe(true);
  });

  it('knowledge builder, its older keys included', async () => {
    planInfo = info('pro', { ai_kb_max_pages: -1, ai_kb_max_depth: -1, ai_kb_jobs_per_month: -1, ai_kb_max_articles: -1 });
    const { limits, unlimited } = await aiKb.resolveAiKbLimits(CONFIG, 'ws');
    expect(unlimited).toEqual(['maxPages', 'maxDepth', 'jobsPerMonth']);
    expect(limits).toMatchObject({ maxPages: UNLIMITED_IS.ai_kb_max_pages, maxDepth: UNLIMITED_IS.ai_kb_max_depth, maxArticles: UNLIMITED_IS.ai_kb_max_articles });
    expect(5 < limits.jobsPerMonth).toBe(true);
  });

  it('a keyword is re-checked daily at most, whether the interval is -1 or 0', async () => {
    for (const hours of [-1, 0]) {
      planInfo = info('pro', { seo_rank_tracking_check_frequency_hours: hours });
      expect((await rank.resolveRankTrackingLimits(CONFIG, 'ws')).limits.seo_rank_tracking_check_frequency_hours).toBe(24);
    }
  });
});

describe('SEO crawl tuning knobs (not registry capabilities)', () => {
  it('keep their per-plan fallback, and a plan value still wins', async () => {
    expect(getCapability('seo_max_duration_seconds')).toBeUndefined();
    planInfo = info('pro', {});
    expect((await seo.resolveSeoLimits(CONFIG, 'ws')).limits.seo_max_duration_seconds).toBe(1800);
    planInfo = info('free', {});
    expect((await seo.resolveSeoLimits(CONFIG, 'ws')).limits.seo_max_duration_seconds).toBe(300);
    planInfo = info('pro', { seo_max_duration_seconds: 42 });
    expect((await seo.resolveSeoLimits(CONFIG, 'ws')).limits.seo_max_duration_seconds).toBe(42);
  });
});

/**
 * The public plans' slugs were renamed on 2026-11-30 (owner): 'pro' (Startup)
 * → 'startup', 'professional' (Pro) → 'pro', 'enterprise' (Business) →
 * 'business'. A plan that leaves the unregistered keys out keeps the fallback
 * it had before the rename; Pro gets Startup's (never below it), which is also
 * what 'pro' means on a self-host chain (seed 239: free, pro, enterprise).
 */
describe('per-plan fallbacks after the plan slugs rename', () => {
  it('SEO crawl tuning: startup and pro as the old pro, business as Business', async () => {
    const duration = async (slug: string) => {
      planInfo = info(slug, {});
      return (await seo.resolveSeoLimits(CONFIG, 'ws')).limits;
    };
    const oldPro = await duration('pro');
    expect(oldPro.seo_max_duration_seconds).toBe(1800);
    expect(await duration('startup')).toEqual(oldPro);
    expect((await duration('business')).seo_max_duration_seconds).toBe(3600);
    expect(await duration('business')).toEqual(await duration('enterprise'));
    expect((await duration('professional')).seo_max_duration_seconds).toBe(300);
  });

  it('AI KB Builder legacy keys: startup and pro as the old pro, business as the old enterprise', async () => {
    const legacy = async (slug: string) => {
      planInfo = info(slug, {});
      const { maxArticles, maxChars, monthlyCredits } = (await aiKb.resolveAiKbLimits(CONFIG, 'ws')).limits;
      return { maxArticles, maxChars, monthlyCredits };
    };
    expect(await legacy('pro')).toEqual({ maxArticles: 30, maxChars: 100_000, monthlyCredits: 200 });
    expect(await legacy('startup')).toEqual(await legacy('pro'));
    expect(await legacy('business')).toEqual({ maxArticles: 300, maxChars: 1_000_000, monthlyCredits: 5000 });
    expect(await legacy('business')).toEqual(await legacy('enterprise'));
  });

  it('knowledge embedding budget: startup and pro 500, business 10000', async () => {
    const { planEmbeddingBudgetFallback } = await import('../../../server/services/ai-agent/knowledgeIndex/sync.js');
    expect(planEmbeddingBudgetFallback('free')).toBe(50);
    expect(planEmbeddingBudgetFallback('startup')).toBe(500);
    expect(planEmbeddingBudgetFallback('pro')).toBe(500);
    expect(planEmbeddingBudgetFallback('business')).toBe(10000);
    expect(planEmbeddingBudgetFallback('Business')).toBe(10000);
    expect(planEmbeddingBudgetFallback('enterprise')).toBe(10000);
    expect(planEmbeddingBudgetFallback('unknown')).toBe(200);
  });
});

/**
 * The Human + AI plans (owner, 2026-12-02: startup-ai, pro-ai, business-ai)
 * read every per-slug fallback table under their base plan's slug
 * (planFallbackSlug), so they get exactly what startup, pro and business get.
 */
describe('per-plan fallbacks of the Human + AI plans', () => {
  const PAIRS = [['startup-ai', 'startup'], ['pro-ai', 'pro'], ['business-ai', 'business']] as const;

  it.each(PAIRS)('SEO crawl tuning: %s as %s', async (aiSlug, base) => {
    planInfo = info(base, {});
    const expected = (await seo.resolveSeoLimits(CONFIG, 'ws')).limits;
    planInfo = info(aiSlug, {});
    const out = await seo.resolveSeoLimits(CONFIG, 'ws');
    expect(out.limits).toEqual(expected);
    expect(out.planSlug).toBe(aiSlug);
  });

  it.each(PAIRS)('AI KB Builder legacy keys: %s as %s', async (aiSlug, base) => {
    planInfo = info(base, {});
    const expected = (await aiKb.resolveAiKbLimits(CONFIG, 'ws')).limits;
    planInfo = info(aiSlug, {});
    const out = await aiKb.resolveAiKbLimits(CONFIG, 'ws');
    expect(out.limits).toEqual(expected);
    expect(out.planSlug).toBe(aiSlug);
  });

  it.each(PAIRS)('knowledge embedding budget: %s as %s', async (aiSlug, base) => {
    const { planEmbeddingBudgetFallback } = await import('../../../server/services/ai-agent/knowledgeIndex/sync.js');
    expect(planEmbeddingBudgetFallback(aiSlug)).toBe(planEmbeddingBudgetFallback(base));
    expect(planEmbeddingBudgetFallback(aiSlug.toUpperCase())).toBe(planEmbeddingBudgetFallback(base));
  });

  it('pins the values the -ai plans now get (not the defaults)', async () => {
    const { planEmbeddingBudgetFallback } = await import('../../../server/services/ai-agent/knowledgeIndex/sync.js');
    expect(planEmbeddingBudgetFallback('startup-ai')).toBe(500);
    expect(planEmbeddingBudgetFallback('pro-ai')).toBe(500);
    expect(planEmbeddingBudgetFallback('business-ai')).toBe(10000);
    planInfo = info('business-ai', {});
    expect((await seo.resolveSeoLimits(CONFIG, 'ws')).limits.seo_max_duration_seconds).toBe(3600);
    expect((await aiKb.resolveAiKbLimits(CONFIG, 'ws')).limits.maxArticles).toBe(300);
    planInfo = info('pro-ai', {});
    expect((await seo.resolveSeoLimits(CONFIG, 'ws')).limits.seo_max_duration_seconds).toBe(1800);
    expect((await aiKb.resolveAiKbLimits(CONFIG, 'ws')).limits.maxArticles).toBe(30);
  });

  it('a value the -ai plan sets still wins over its base plan\'s fallback', async () => {
    planInfo = info('business-ai', { seo_max_duration_seconds: 42, ai_kb_max_articles: 5 });
    expect((await seo.resolveSeoLimits(CONFIG, 'ws')).limits.seo_max_duration_seconds).toBe(42);
    expect((await aiKb.resolveAiKbLimits(CONFIG, 'ws')).limits.maxArticles).toBe(5);
  });
});
