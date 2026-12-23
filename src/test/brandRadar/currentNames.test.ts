/**
 * Brand Radar's figures are the CURRENT names': after the brand or a
 * competitor is renamed, the answers already stored are read again for the
 * new names, and a rank check counts only for the name it was made with
 * (server/services/brandRadar).
 *
 * The database is the shared in-memory fake; Search Console and the
 * rank-tracking provider are stubbed.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/seo/gsc/index.js', () => ({ listProperties: async () => [], querySearchAnalytics: async () => ({ rows: [] }) }));
vi.mock('../../../server/services/seo/rankTracking/index.js', () => ({
  getRankTrackingProviderInfo: async () => ({ configured: true, enabled: true }),
  checkKeywordRank: async () => { throw new Error('not called'); },
}));
vi.mock('../../../server/services/ai/index.js', () => ({ executeAICompletion: async () => { throw new Error('not called'); } }));

const { getOverview, getCompetitors } = await import('../../../server/services/brandRadar/reportService.js');
const { getLatestAiChecksByTopic } = await import('../../../server/services/brandRadar/aiVisibilityService.js');
const { getLatestWebChecks } = await import('../../../server/services/brandRadar/webVisibilityService.js');

const config = {} as never;
const WS = 'ws-1';
const RANGE = { startDate: '2026-12-01', endDate: '2026-12-20' };

/** The checks ran while the brand was "Acme" and the competitors "Globex" and "Initech". */
function seed() {
  const ai = (topic: string, response: string, brand: boolean) => ({
    id: `ai-${topic}`, workspace_id: WS, topic_id: topic, topic_label: topic, prompt: '?', provider: 'p', model: 'm',
    response_text: response, brand_mentioned: brand, brand_mention_position: brand ? 1 : null,
    competitors_mentioned: ['Globex'], created_at: '2026-12-10T00:00:00.000Z',
  });
  const web = (term: string, position: number, own = false) => ({
    id: `web-${term}`, workspace_id: WS, term, is_own_brand: own, device: 'desktop', position, ranking_url: null,
    created_at: '2026-12-10T00:00:00.000Z',
  });
  state.db.tables.brand_radar_ai_checks = [
    ai('t1', 'Acme and Globex are good.', true),
    ai('t2', 'Try Acme, Globex or Umbrella.', true),
  ];
  state.db.tables.brand_radar_web_checks = [web('Acme', 3, true), web('Globex', 7), web('Initech', 9)];
}

const settings = (brandName: string, competitorNames: string[]) =>
  ({ id: 's', workspaceId: WS, brandName, competitorNames, siteId: null, createdAt: '', updatedAt: '' });

beforeEach(() => {
  state.db = createFakeServiceDb();
  seed();
});

describe('after the brand is renamed', () => {
  const renamed = settings('Umbrella', ['Globex']);

  it('the overview has the new name\'s mention rate, and no rank until the new name is checked', async () => {
    const out = await getOverview(config, { workspaceId: WS, settings: renamed, topicCount: 2, ...RANGE });
    expect(out.brandName).toBe('Umbrella');
    expect(out.aiVisibility).toMatchObject({ totalChecks: 2, mentionRate: 50 });
    expect(out.webVisibility).toEqual({ available: true, ownPosition: null, checkedAt: null });
  });

  it('the comparison counts the brand from the answers, as it counts the competitors', async () => {
    const { rows } = await getCompetitors(config, { workspaceId: WS, settings: renamed, ...RANGE });
    expect(rows.map((r) => [r.name, r.aiMentionRate])).toEqual([['Umbrella', 50], ['Globex', 100]]);
  });

  it('each stored answer is marked for the current names', async () => {
    const rows = await getLatestAiChecksByTopic(config, WS, renamed);
    expect(rows.map((r) => [r.topicId, r.brandMentioned, r.brandMentionPosition, r.competitorsMentioned])).toEqual([
      ['t1', false, null, ['Globex']],
      ['t2', true, 2, ['Globex']],
    ]);
  });
});

it('the rank list holds the tracked names only, the brand marked by the current name', async () => {
  const rows = await getLatestWebChecks(config, WS, settings('globex', ['ACME']));
  expect(rows.map((r) => [r.term, r.isOwnBrand, r.position])).toEqual([['Acme', false, 3], ['Globex', true, 7]]);
  expect(await getLatestWebChecks(config, WS, null)).toEqual([]);
});

it('with the names the checks were made with, the figures are theirs', async () => {
  const out = await getOverview(config, { workspaceId: WS, settings: settings('Acme', ['Globex', 'Initech']), topicCount: 2, ...RANGE });
  expect(out.aiVisibility.mentionRate).toBe(100);
  expect(out.webVisibility.ownPosition).toBe(3);
});
