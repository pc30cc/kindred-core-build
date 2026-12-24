/**
 * One rule for "the same word" (shared/sameWord.ts): a tracked keyword, a
 * Brand Radar competitor and a topic's question are saved once, however they
 * are spelled. What was saved twice before stays.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient } from '../conversations/fakeServiceDb';
import { hasWord } from '../../../shared/sameWord';

let db = createFakeServiceDb();
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(db) }));
vi.mock('../../../server/services/seo/siteResolver.js', () => ({
  resolveWorkspaceSite: async (_config: unknown, _ws: string, id: string) => ({ id }), SiteResolutionError: class extends Error {},
}));
vi.mock('../../../server/services/seo/rankTrackingLimits.js', () => ({
  resolveRankTrackingLimits: async () => ({ limits: { seo_rank_tracking_max_keywords: 10 } }),
}));
const { upsertSettings, createTopic } = await import('../../../server/services/brandRadar/settingsService.js');
const { addTrackedKeyword } = await import('../../../server/services/seo/rankTrackingService.js');
const config = {} as never;

/** The same words with the letters of the Persian and of the Arabic keyboard. */
const PERSIAN = 'کفش ایرانی';
const ARABIC = 'كفش  ايراني';

beforeEach(() => {
  db = createFakeServiceDb();
  db.rpc = (fn, args) => ({ data: { keyword: { id: 'new', keyword: args.p_keyword }, topic: { id: 'new', prompt: args.p_prompt } }, error: null });
});

it.each([
  [PERSIAN, ARABIC, true], ['Red Shoes', ' red   shoes ', true], ['دیجی کالا', 'دیجی\u200cکالا', true], ['İstanbul', 'istanbul', true],
  ['red shoes', 'red shoe', false], ['ılık', 'ilik', false], ['café', 'cafe', false],
])('%s and %s', (a, b, same) => expect(hasWord([a], b)).toBe(same));

describe('a tracked keyword', () => {
  const add = (keyword: string, siteId = 'site', device: 'desktop' | 'mobile' = 'desktop') =>
    addTrackedKeyword(config, { workspaceId: 'ws', siteId, userId: 'u', keyword, device });

  it('is refused in another spelling, on the same website and device only', async () => {
    db.tables.seo_tracked_keywords = [{ id: 'k', workspace_id: 'ws', website_id: 'site', device: 'desktop', keyword: PERSIAN }];
    await expect(add(ARABIC)).rejects.toMatchObject({ reason: 'duplicate_keyword' });
    expect(db.rpcs).toEqual([]);
    await expect(add(ARABIC, 'site', 'mobile')).resolves.toMatchObject({ keyword: ARABIC });
    await expect(add(ARABIC, 'other')).resolves.toMatchObject({ keyword: ARABIC });
  });

  it('is not added while the saved ones cannot be read', async () => {
    db.failing.add('seo_tracked_keywords');
    await expect(add('new')).rejects.toThrow('tracked_keywords_read_failed');
    expect(db.rpcs).toEqual([]);
  });
});

it("a topic's question is saved once", async () => {
  db.tables.brand_radar_topics = [{ id: 't', workspace_id: 'ws', label: 'a', prompt: PERSIAN }];
  const save = (prompt: string) => createTopic(config, { workspaceId: 'ws', label: 'b', prompt, userId: 'u', maxTopics: 9 });
  await expect(save(ARABIC)).rejects.toMatchObject({ reason: 'duplicate_topic' });
  expect(db.rpcs).toEqual([]);
  await expect(save('another')).resolves.toMatchObject({ id: 'new' });
});

it('a competitor is refused in another spelling, unless both were saved before', async () => {
  const save = async (...competitorNames: string[]) =>
    (await upsertSettings(config, { workspaceId: 'ws', brandName: 'Shop', competitorNames, siteId: null, maxCompetitors: 9 })).competitorNames;
  await expect(save(PERSIAN, ARABIC)).rejects.toMatchObject({ reason: 'duplicate_competitor' });
  await expect(save('Rival', 'Rival', 'Other')).resolves.toEqual(['Rival', 'Other']);
  db.tables.brand_radar_settings = [{ id: 's', workspace_id: 'ws', brand_name: 'Shop', competitor_names: [PERSIAN, ARABIC] }];
  await expect(save(PERSIAN, ARABIC, 'Other')).resolves.toEqual([PERSIAN, ARABIC, 'Other']);
  db.tables.brand_radar_settings = [{ id: 's', workspace_id: 'ws', brand_name: 'Shop', competitor_names: [PERSIAN, ARABIC] }];
  await expect(save(PERSIAN, ARABIC, 'رقیب', 'رقيب')).rejects.toMatchObject({ reason: 'duplicate_competitor' });
});
