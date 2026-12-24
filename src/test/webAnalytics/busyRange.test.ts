/**
 * A range with more than one report reads (20,000 rows): the report is of the
 * latest part of the range, the same part for its visits, page views and
 * events, and it says so.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/platformRegion.js', () => ({ getPlatformEditionOrNull: async () => 'international' }));
vi.mock('../../../server/services/seo/canonicalRepository.js', () => ({
  getCrawlPages: async () => [{ url: 'https://shop.test/p2', page: { http_status: 404 } }],
}));

const { getOverview, getPages, getPossible404s } = await import('../../../server/services/webAnalytics/reportService.js');
const { computeFunnel, getTrackedEvents } = await import('../../../server/services/webAnalytics/eventsService.js');
const { getOverview: getBotOverview } = await import('../../../server/services/botAnalytics/reportService.js');

const config = {} as never;
const WS = 'ws-1';
const RANGE = { startDate: '2026-12-01', endDate: '2026-12-10' };
const START = Date.UTC(2026, 11, 1);
const DAY_MS = 86_400_000;
const at = (ms: number) => new Date(START + ms).toISOString();
const id = (n: number) => String(n).padStart(8, '0');

beforeEach(() => {
  state.db = createFakeServiceDb();
  Object.assign(state.db.tables, { visitor_sessions: [], visitor_page_views: [], web_analytics_events: [], bot_visits: [] });
});

/** Visits evenly over the ten days, each of `pages` pages a second apart. */
function visits(count: number, pages: number) {
  for (let v = 0; v < count; v += 1) {
    const from = Math.floor((v * 10 * DAY_MS) / count);
    state.db.tables.visitor_sessions.push({ id: id(v), workspace_id: WS, visitor_id: `v${v}`, referrer: null, started_at: at(from), last_seen_at: at(from + 1000 * (pages - 1)) });
    for (let p = 0; p < pages; p += 1) {
      state.db.tables.visitor_page_views.push({ id: id(v * pages + p), workspace_id: WS, visitor_session_id: id(v), url: `/p${p}`, title: null, viewed_at: at(from + 1000 * p) });
    }
  }
}

describe('22,000 page views of 5,500 visits of 4 pages', () => {
  beforeEach(() => visits(5_500, 4));

  it('the overview is of the last 20,000 page views and their visits, with their true rates', async () => {
    const out = await getOverview(config, WS, RANGE);
    expect(out).toMatchObject({ truncated: true, pageviews: 20_000, sessions: 5_000, avgPagesPerSession: 4, bounceRate: 0 });
    // The latest days are whole.
    expect(out.trend.map((d) => d.date)).toEqual(Array.from({ length: 10 }, (_, i) => `2026-12-${String(i + 1).padStart(2, '0')}`));
    expect(out.trend.at(-1)).toEqual({ date: '2026-12-10', sessions: 550, pageviews: 2_200 });
    expect(out.trend[0].pageviews).toBeLessThan(2_200);
  });

  it('possible 404s and a funnel say that they are of a part', async () => {
    state.db.tables.seo_crawls = [{ id: 'c1', workspace_id: WS, status: 'completed', finished_at: at(0) }];
    expect(await getPossible404s(config, WS, RANGE)).toEqual({ available: true, truncated: true, rows: [{ path: '/p2', views: 5_000, httpStatus: 404 }] });
    state.db.tables.web_analytics_funnels = [{ id: 'f1', workspace_id: WS, name: 'f', steps: [{ type: 'pageview', matcher: 'exact', value: '/p0' }, { type: 'event', eventName: 'order' }] }];
    // An order in the first, unread hours and one in the last ones.
    state.db.tables.web_analytics_events = [0, 5_499].map((v) => ({
      id: `e${v}`, workspace_id: WS, visitor_session_id: id(v), event_name: 'order', properties: {}, created_at: at(Math.floor((v * 10 * DAY_MS) / 5_500) + 5_000),
    }));
    const out = await computeFunnel(config, WS, 'f1', RANGE);
    expect(out!.truncated).toBe(true);
    expect(out!.results.map((r) => r.sessions)).toEqual([5_000, 1]);
  });
});

it('the first pages of the range are the ones left out, not the last', async () => {
  visits(20_010, 1);
  state.db.tables.visitor_page_views[0].url = '/oldest';
  state.db.tables.visitor_page_views.at(-1)!.url = '/latest';
  const out = await getPages(config, WS, RANGE, 'top');
  expect(out.truncated).toBe(true);
  expect(out.rows.map((r) => r.path)).toEqual(['/p0', '/latest']);
});

it('an event counts against the visits of the part it was read from', async () => {
  // 100 visits, ten a day, and 21,000 events in the last five days.
  visits(100, 1);
  for (let e = 0; e < 21_000; e += 1) {
    const ms = 5 * DAY_MS + Math.floor((e * 5 * DAY_MS) / 21_000);
    state.db.tables.web_analytics_events.push({ id: id(e), workspace_id: WS, visitor_session_id: id(Math.floor(ms / (DAY_MS / 10))), event_name: 'scroll', properties: {}, created_at: at(ms), visitor_session: { started_at: at(ms) } });
  }
  const out = await getTrackedEvents(config, WS, RANGE);
  expect(out.truncated).toBe(true);
  expect(out.rows[0]).toMatchObject({ count: 20_000 });
  expect(out.rows[0].conversionRate).toBeGreaterThan(0.95);
});

it('a visit that began before the part read is on neither side of an event\'s rate', async () => {
  // Ten visits a day; the last 20,000 events begin on the sixth day, and the
  // visits of the day before are still sending them.
  visits(100, 1);
  for (let e = 0; e < 21_000; e += 1) {
    const ms = 5 * DAY_MS + Math.floor((e * 5 * DAY_MS) / 21_000);
    const visit = 40 + (e % 60);
    state.db.tables.web_analytics_events.push({ id: id(e), workspace_id: WS, visitor_session_id: id(visit), event_name: 'scroll', properties: {}, created_at: at(ms), visitor_session: { started_at: at((visit * DAY_MS) / 10) } });
  }
  expect((await getTrackedEvents(config, WS, RANGE)).rows[0]).toMatchObject({ uniqueSessions: 60, conversionRate: 1 });
});

it('nor is one that began before the range, or whose session is gone', async () => {
  visits(4, 1);
  const fired = (n: number, visitor_session_id: string | null, visitor_session: object | null) => ({
    id: id(n), workspace_id: WS, visitor_session_id, event_name: 'signup', properties: {}, created_at: at(1000 + n), visitor_session,
  });
  state.db.tables.web_analytics_events = [
    fired(1, 'the-night-before', { started_at: at(-60_000) }), fired(2, id(0), { started_at: at(0) }), fired(3, null, null),
  ];
  expect((await getTrackedEvents(config, WS, RANGE)).rows).toEqual([{ eventName: 'signup', count: 3, uniqueSessions: 2, conversionRate: 0.25 }]);
});

it('the bots of the latest days are the ones counted', async () => {
  for (let v = 0; v < 21_000; v += 1) {
    state.db.tables.bot_visits.push({ id: id(v), workspace_id: WS, bot_name: 'GPTBot', bot_category: 'ai_assistant', path: '/', visited_at: at(Math.floor((v * 10 * DAY_MS) / 21_000)) });
  }
  const out = await getBotOverview(config, WS, RANGE);
  expect(out).toMatchObject({ truncated: true, totalVisits: 20_000 });
  expect(out.trend.at(-1)).toEqual({ date: '2026-12-10', visits: 2_100 });
});
