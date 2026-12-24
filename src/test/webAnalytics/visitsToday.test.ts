/**
 * "Visits today" of the dashboard: the visits that began since midnight, in
 * the zone the analytics count their days in, whoever is still here; one read
 * a minute per workspace.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({ db: null as unknown as FakeServiceDb, edition: 'iran' as string | null, reads: 0 }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => { state.reads += 1; return fakeServiceClient(state.db); } }));
vi.mock('../../../server/services/platformRegion.js', () => ({ getPlatformEditionOrNull: async () => state.edition }));

const { getVisitsToday, __resetVisitsTodayForTests } = await import('../../../server/services/webAnalytics/visitsToday.js');
const config = {} as never;

const visit = (started_at: string, last_seen_at = started_at, workspace_id = 'ws-1') =>
  state.db.tables.visitor_sessions.push({ id: `${state.db.tables.visitor_sessions.length}`, workspace_id, started_at, last_seen_at });

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'] });
  // 14:00 in Tehran, whose day began at 20:30 UTC the day before.
  vi.setSystemTime(new Date('2026-12-24T10:30:00Z'));
  state.db = createFakeServiceDb();
  state.db.tables.visitor_sessions = [];
  state.edition = 'iran';
  state.reads = 0;
  __resetVisitsTodayForTests();
  visit('2026-12-23T20:29:59.000Z', '2026-12-24T09:00:00.000Z'); // began yesterday, still here today
  visit('2026-12-23T20:30:00.000Z');
  visit('2026-12-24T03:00:00.000Z', '2026-12-24T03:01:00.000Z'); // left hours ago
  visit('2026-12-24T10:00:00.000Z');
  visit('2026-12-24T10:00:00.000Z', undefined, 'ws-2');
});
afterEach(() => vi.useRealTimers());

it('counts the visits that began since midnight in the reports\' zone, this workspace\'s only', async () => {
  expect(await getVisitsToday(config, 'ws-1')).toBe(3);
  __resetVisitsTodayForTests();
  state.edition = 'international';
  expect(await getVisitsToday(config, 'ws-1')).toBe(2);
});

it('is read once a minute however many dashboards ask, and starts again at midnight', async () => {
  await Promise.all([getVisitsToday(config, 'ws-1'), getVisitsToday(config, 'ws-1')]);
  visit('2026-12-24T10:30:10.000Z');
  expect(await getVisitsToday(config, 'ws-1')).toBe(3);
  expect(state.reads).toBe(1);
  vi.setSystemTime(new Date('2026-12-24T10:31:01Z'));
  expect(await getVisitsToday(config, 'ws-1')).toBe(4);
  vi.setSystemTime(new Date('2026-12-24T20:30:00Z'));
  expect(await getVisitsToday(config, 'ws-1')).toBe(0);
});
