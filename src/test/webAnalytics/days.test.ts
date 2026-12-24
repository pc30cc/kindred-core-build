/**
 * The analytics' days (server/services/webAnalytics/days.ts): midnight to
 * midnight in the edition's zone (Tehran for the Iranian edition, UTC for the
 * International one), and every day of the range in the trend, the empty ones
 * at zero. Read through the reports that use them.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, edition: 'iran' as 'iran' | 'international' | null }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/platformRegion.js', () => ({ getPlatformEditionOrNull: async () => state.edition }));

const { getOverview, getSessionCount } = await import('../../../server/services/webAnalytics/reportService.js');
const { getTrackedEvents, computeFunnel } = await import('../../../server/services/webAnalytics/eventsService.js');
const { getOverview: getBotOverview } = await import('../../../server/services/botAnalytics/reportService.js');
const { defaultRange, rangeBounds, trendDays } = await import('../../../server/services/webAnalytics/days.js');

const config = {} as never;
const WS = 'ws-1';

function visit(id: string, at: string) {
  state.db.tables.visitor_sessions.push({ id, workspace_id: WS, referrer: null, started_at: at, last_seen_at: at });
  state.db.tables.visitor_page_views.push({ id: `pv-${id}`, workspace_id: WS, visitor_session_id: id, url: '/pricing', title: null, viewed_at: at });
}

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.visitor_sessions = [];
  state.db.tables.visitor_page_views = [];
  state.edition = 'iran';
});

describe('the Iranian edition counts Tehran days', () => {
  it('a visit at 01:00 in Tehran is on that day, not on the UTC day before', async () => {
    visit('late', '2026-12-10T20:29:59.000Z'); // 23:59:59 on the 10th
    visit('early', '2026-12-10T21:30:00.000Z'); // 01:00 on the 11th
    const out = await getOverview(config, WS, { startDate: '2026-12-10', endDate: '2026-12-11' });
    expect(out.trend).toEqual([
      { date: '2026-12-10', sessions: 1, pageviews: 1 },
      { date: '2026-12-11', sessions: 1, pageviews: 1 },
    ]);
  });

  it('a range begins and ends at midnight in Tehran', async () => {
    visit('before', '2026-12-10T20:29:59.000Z');
    visit('first', '2026-12-10T20:30:00.000Z');
    visit('second', '2026-12-10T23:00:00.000Z');
    visit('last', '2026-12-11T20:29:59.000Z');
    visit('after', '2026-12-11T20:30:00.000Z');
    const day = { startDate: '2026-12-11', endDate: '2026-12-11' };
    expect((await getOverview(config, WS, day)).trend).toEqual([{ date: '2026-12-11', sessions: 3, pageviews: 3 }]);
    expect(await getSessionCount(config, WS, day)).toBe(3);
  });

  it('events, funnels and bot visits use the same days', async () => {
    const event = (id: string, at: string) => ({ id, workspace_id: WS, visitor_session_id: id, event_name: 'signup', properties: {}, created_at: at });
    state.db.tables.web_analytics_events = [event('e1', '2026-12-10T21:30:00.000Z'), event('e2', '2026-12-10T22:30:00.000Z'), event('e3', '2026-12-11T21:30:00.000Z')];
    state.db.tables.web_analytics_funnels = [{ id: 'f1', workspace_id: WS, name: 'f', steps: [{ type: 'event', eventName: 'signup' }] }];
    const bot = (id: string, at: string) => ({ id, workspace_id: WS, bot_name: 'GPTBot', bot_category: 'ai_assistant', path: '/', visited_at: at });
    state.db.tables.bot_visits = [bot('b1', '2026-12-10T21:30:00.000Z'), bot('b2', '2026-12-10T22:30:00.000Z'), bot('b3', '2026-12-11T21:30:00.000Z')];
    const day = { startDate: '2026-12-11', endDate: '2026-12-11' };
    expect((await getTrackedEvents(config, WS, day)).rows).toMatchObject([{ eventName: 'signup', count: 2 }]);
    expect((await computeFunnel(config, WS, 'f1', day))?.results[0].sessions).toBe(2);
    expect((await getBotOverview(config, WS, day)).trend).toEqual([{ date: '2026-12-11', visits: 2 }]);
  });

  it('the range of a request that names none ends yesterday in Tehran', () => {
    const at = new Date('2026-12-23T21:30:00.000Z'); // 01:00 on the 24th in Tehran
    expect(defaultRange('Asia/Tehran', at)).toEqual({ startDate: '2026-11-26', endDate: '2026-12-23' });
    expect(defaultRange('UTC', at)).toEqual({ startDate: '2026-11-25', endDate: '2026-12-22' });
  });
});

describe('the International edition counts UTC days', () => {
  it.each(['international', null] as const)('edition %s', async (edition) => {
    state.edition = edition;
    visit('a', '2026-12-10T21:30:00.000Z');
    visit('b', '2026-12-10T23:59:59.999Z');
    visit('c', '2026-12-11T00:00:00.000Z');
    const out = await getOverview(config, WS, { startDate: '2026-12-10', endDate: '2026-12-10' });
    expect(out.trend).toEqual([{ date: '2026-12-10', sessions: 2, pageviews: 2 }]);
  });

  it('bounds the last day of the calendar too', () => {
    expect(rangeBounds({ startDate: '2026-12-31', endDate: '9999-12-31' }, 'UTC'))
      .toEqual({ startIso: '2026-12-31T00:00:00.000Z', endIso: '9999-12-31T23:59:59.999Z' });
  });
});

describe('every day of the range is in the trend', () => {
  it('days without visits are there at zero, from the first day of the range to its last', async () => {
    visit('a', '2026-12-02T12:00:00.000Z');
    visit('b', '2026-12-05T12:00:00.000Z');
    const out = await getOverview(config, WS, { startDate: '2026-12-01', endDate: '2026-12-06' });
    expect(out.trend.map((d) => [d.date, d.sessions, d.pageviews])).toEqual([
      ['2026-12-01', 0, 0], ['2026-12-02', 1, 1], ['2026-12-03', 0, 0], ['2026-12-04', 0, 0], ['2026-12-05', 1, 1], ['2026-12-06', 0, 0],
    ]);
  });

  it('so are the days without bots', async () => {
    state.db.tables.bot_visits = [{ id: 'b1', workspace_id: WS, bot_name: 'GPTBot', bot_category: 'ai_assistant', path: '/', visited_at: '2026-12-02T12:00:00.000Z' }];
    const out = await getBotOverview(config, WS, { startDate: '2026-12-01', endDate: '2026-12-03' });
    expect(out.trend).toEqual([{ date: '2026-12-01', visits: 0 }, { date: '2026-12-02', visits: 1 }, { date: '2026-12-03', visits: 0 }]);
  });

  it('a range without a single visit stays empty', async () => {
    expect((await getOverview(config, WS, { startDate: '2026-12-01', endDate: '2026-12-06' })).trend).toEqual([]);
  });

  const zero = () => ({ visits: 0 });
  const one = (day: string) => new Map([[day, { visits: 1 }]]);
  const now = new Date('2026-12-05T12:00:00.000Z');

  it('days to come, and days whose rows were not read, are not called empty', () => {
    const range = { startDate: '2026-12-01', endDate: '2026-12-31' };
    expect(trendDays(one('2026-12-03'), range, { timeZone: 'UTC', truncated: false, zero, now }).map((d) => d.date))
      .toEqual(['2026-12-01', '2026-12-02', '2026-12-03', '2026-12-04', '2026-12-05']);
    expect(trendDays(one('2026-12-03'), range, { timeZone: 'UTC', truncated: true, zero, now }).map((d) => d.date))
      .toEqual(['2026-12-03', '2026-12-04', '2026-12-05']);
  });

  it('a range of more than 400 days has only the days with visits', () => {
    const days = (startDate: string) => trendDays(one('2026-12-03'), { startDate, endDate: '2026-12-05' }, { timeZone: 'UTC', truncated: false, zero, now });
    expect(days('2025-11-01')).toHaveLength(400);
    expect(days('2025-10-31')).toHaveLength(1);
    expect(days('1970-01-01')).toHaveLength(1);
  });
});
