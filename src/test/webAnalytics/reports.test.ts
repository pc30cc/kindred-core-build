/**
 * The Web Analytics reports over what the widget's tracking wrote
 * (server/services/webAnalytics/reportService.ts). The database is the shared
 * in-memory fake.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';
import type { SiteStructureNode } from '../../../server/services/webAnalytics/reportService';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/platformRegion.js', () => ({ getPlatformEditionOrNull: async () => 'international' }));

const { getBrowsersSystems, getGeography, getOverview, getSiteStructure, getTrafficSources } = await import('../../../server/services/webAnalytics/reportService.js');

const config = {} as never;
const WS = 'ws-1';
const DAY = { startDate: '2026-12-10', endDate: '2026-12-10' };

let n = 0;
function view(url: string, session = 's1') {
  n += 1;
  state.db.tables.visitor_page_views.push({
    id: String(n).padStart(6, '0'), workspace_id: WS, visitor_session_id: session, url, title: null, viewed_at: '2026-12-10T12:00:00.000Z',
  });
}

beforeEach(() => {
  n = 0;
  state.db = createFakeServiceDb();
  state.db.tables.visitor_sessions = [];
  state.db.tables.visitor_page_views = [];
});

function nodesOf(root: SiteStructureNode): SiteStructureNode[] {
  return root.children.flatMap((c) => [c, ...nodesOf(c)]);
}

it('unique visitors are people, not their visits', async () => {
  const session = (id: string, visitor: string, at: string) => ({ id, workspace_id: WS, visitor_id: visitor, referrer: null, started_at: at, last_seen_at: at });
  state.db.tables.visitor_sessions = [
    session('s1', 'v1', '2026-12-10T08:00:00.000Z'), session('s2', 'v1', '2026-12-10T12:00:00.000Z'),
    session('s3', 'v1', '2026-12-10T18:00:00.000Z'), session('s4', 'v2', '2026-12-10T19:00:00.000Z'),
  ];
  expect(await getOverview(config, WS, DAY)).toMatchObject({ sessions: 4, uniqueVisitors: 2 });
});

it('a visit that goes on from the site itself is direct, not a referral of its own domain', async () => {
  const at = '2026-12-10T08:00:00.000Z';
  const from = (id: string, referrer: string | null) => ({ id, workspace_id: WS, visitor_id: id, referrer, utm_source: null, utm_medium: null, started_at: at, last_seen_at: at });
  state.db.tables.visitor_sessions = [
    from('s1', 'https://www.shop.test/cart'), from('s2', 'https://blog.shop.test/'), from('s3', 'https://outlet.test/'), from('s4', null),
    from('s5', 'https://workshop.test/'), from('s6', 'https://unproven.test/'),
  ];
  state.db.tables.workspace_domains = [
    { workspace_id: WS, normalized_domain: 'shop.test', verified: true },
    { workspace_id: WS, normalized_domain: 'unproven.test', verified: false },
    { workspace_id: 'ws-2', normalized_domain: 'workshop.test', verified: true },
  ];
  state.db.tables.widget_settings = [{ workspace_id: WS, allowed_domains: ['*.outlet.test'] }];
  const counts = (rows: Array<{ key: string; sessions: number }>) => rows.map((r) => [r.key, r.sessions]);
  expect(counts((await getTrafficSources(config, WS, DAY, 'channel')).rows)).toEqual([['direct', 4], ['referral', 2]]);
  expect(counts((await getTrafficSources(config, WS, DAY, 'source')).rows)).toEqual([['(direct)', 4], ['workshop.test', 1], ['unproven.test', 1]]);
  expect(counts((await getOverview(config, WS, DAY)).topChannels)).toEqual([['direct', 4], ['referral', 2]]);
});

describe('the site structure', () => {
  it('is the tree of the pages, each level most viewed first', async () => {
    ['/', '/about/', '/blog/a', '/blog/a?x=1', '/blog/b', '/blog'].forEach((url) => view(url));
    const { root, truncated } = await getSiteStructure(config, WS, DAY);
    expect(truncated).toBe(false);
    expect(root).toEqual({
      segment: '/', path: '/', views: 6,
      children: [
        { segment: 'blog', path: '/blog', views: 4, children: [
          { segment: 'a', path: '/blog/a', views: 2, children: [] },
          { segment: 'b', path: '/blog/b', views: 1, children: [] },
        ] },
        { segment: 'about', path: '/about', views: 1, children: [] },
      ],
    });
  });

  it('has 12 levels: a deeper page counts on its twelfth', async () => {
    const levels = (count: number) => Array.from({ length: count }, (_, i) => `/l${i + 1}`).join('');
    view(levels(12));
    expect((await getSiteStructure(config, WS, DAY)).truncated).toBe(false);
    view(levels(13));
    view(levels(1000));
    const { root, truncated } = await getSiteStructure(config, WS, DAY);
    const nodes = nodesOf(root);
    expect(nodes).toHaveLength(12);
    expect(nodes[11]).toEqual({ segment: 'l12', path: levels(12), views: 3, children: [] });
    expect(truncated).toBe(true);
  });

  it('has 5,000 pages, the most viewed ones: the views of the others count on the level above', async () => {
    for (let i = 0; i < 5_100; i += 1) view(`/p/${i}`);
    view('/shop/cart');
    view('/shop/cart');
    const { root, truncated } = await getSiteStructure(config, WS, DAY);
    expect(nodesOf(root)).toHaveLength(5_000);
    expect(root.views).toBe(5_102);
    expect(root.children.map((c) => [c.path, c.views])).toEqual([['/p', 5_100], ['/shop', 2]]);
    expect(root.children[1].children).toEqual([{ segment: 'cart', path: '/shop/cart', views: 2, children: [] }]);
    expect(truncated).toBe(true);
  });
});

it('a device is one row however it was written', async () => {
  const at = '2026-12-10T08:00:00.000Z';
  const on = (id: string, device: string | null) => ({ id, workspace_id: WS, visitor_id: id, device, started_at: at, last_seen_at: at });
  state.db.tables.visitor_sessions = [on('s1', 'Mobile'), on('s2', 'mobile'), on('s3', 'desktop'), on('s4', null)];
  const { rows } = await getBrowsersSystems(config, WS, DAY, 'device');
  expect(rows.map((r) => [r.key, r.sessions])).toEqual([['mobile', 2], ['desktop', 1], ['(unknown)', 1]]);
});

it('a country row carries its code, beside the name it always had', async () => {
  const at = '2026-12-10T08:00:00.000Z';
  const from = (id: string, name: string | null, code: string | null) => ({ id, workspace_id: WS, visitor_id: id, geo_country_name: name, geo_country_code: code, country: null, started_at: at, last_seen_at: at });
  state.db.tables.visitor_sessions = [from('s1', 'United States', null), from('s2', 'United States', 'us'), from('s3', null, null)];
  const { rows } = await getGeography(config, WS, DAY, 'country');
  expect(rows).toEqual([
    { key: 'United States', label: 'United States', code: 'US', sessions: 2, pageviews: 0 },
    { key: '(unknown)', label: '(unknown)', sessions: 1, pageviews: 0 },
  ]);
});
