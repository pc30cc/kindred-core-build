// @vitest-environment node
/**
 * PATCH /api/availability, what a save stores:
 *
 *   - an operator without a row is shown a zone (their language's in the
 *     Iranian edition, the browser's elsewhere) and seven days 09:00-18:00;
 *     the save that starts the schedule stores exactly that, never the
 *     columns' defaults, so the schedule runs on the hours the page showed;
 *   - a status choice stores no zone: it keeps following the language until
 *     the operator picks one or starts the schedule (migration 323);
 *   - an interval of a day that is on ends after it starts (400
 *     interval_end_before_start), as in the workspace's chat hours.
 *
 * The REAL route and resolver over an in-memory data layer whose inserts are
 * filled with the table's defaults, before and after migration 323.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { randomUUID } from 'node:crypto';
import { createFakeServiceDb, fakeServiceClient, type FakeServiceDb } from '../conversations/fakeServiceDb';

const state = vi.hoisted(() => ({
  db: null as unknown as FakeServiceDb,
  user: '',
  edition: 'iran' as 'iran' | 'international' | null,
}));

vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeServiceClient(state.db) }));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => state.edition,
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  requireUser: async () => state.user,
}));
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/cacheBus.js')>()),
  publishCacheInvalidation: () => undefined,
}));

const { availabilityRouter } = await import('../../../server/routes/availability.js');
const { computeCustomerAvailability } = await import('../../../server/services/widget/customerAvailability.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: {} }); next(); });
app.use('/api/availability', availabilityRouter);

const day = (from: string, to: string) => ({ enabled: true, intervals: [{ from, to }] });
const WEEK = Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, day('09:00', '18:00')]));
/** The columns' defaults before migration 323. */
const BEFORE_323 = { timezone: 'UTC', weekly_schedule: { ...WEEK, sat: { enabled: true, intervals: [] }, sun: { enabled: false, intervals: [] } } };
const AFTER_323 = { timezone: null, weekly_schedule: WEEK };

function useColumnDefaults(defaults: Record<string, unknown>) {
  state.db.beforeInsert = (table, row) => {
    if (table !== 'user_availability_prefs') return;
    for (const [column, value] of Object.entries(defaults)) if (!(column in row)) row[column] = value;
  };
}
const stored = () => state.db.tables.user_availability_prefs[0];
const get = (query = '') => request(app).get(`/api/availability${query}`);
const patch = (body: Record<string, unknown>, query = '') => request(app).patch(`/api/availability${query}`).send(body);
const availableAt = (iso: string) => computeCustomerAvailability(stored() as never, new Date(iso)).availability;

beforeEach(() => {
  state.db = createFakeServiceDb();
  state.db.tables.user_availability_prefs = [];
  state.user = randomUUID();
  state.edition = 'iran';
  useColumnDefaults(AFTER_323);
});

describe('the first save stores what the page showed', () => {
  for (const [name, defaults] of [['before', BEFORE_323], ['after', AFTER_323]] as const) {
    it(`starting the schedule: Tehran and all seven days for a Persian operator (${name} migration 323)`, async () => {
      useColumnDefaults(defaults);
      const shown = (await get('?locale=fa&tz=Asia/Tehran')).body.prefs;
      const saved = await patch({ schedule_enabled: true }, '?locale=fa&tz=Asia/Tehran');
      expect(saved.status).toBe(200);
      expect(saved.body.prefs).toEqual({ ...shown, schedule_enabled: true });
      expect(stored()).toMatchObject({ timezone: 'Asia/Tehran', weekly_schedule: WEEK, schedule_enabled: true });
      // Saturday 11:00 and Monday 10:00 in Tehran are inside it; Monday 19:00 is not.
      expect(availableAt('2026-12-19T07:30:00Z')).toBe('available');
      expect(availableAt('2026-12-21T06:30:00Z')).toBe('available');
      expect(availableAt('2026-12-21T15:30:00Z')).toBe('unavailable');
    });
  }

  it('elsewhere the browser\'s zone; a client that names none gets the edition\'s', async () => {
    state.edition = 'international';
    await patch({ schedule_enabled: true }, '?locale=en&tz=Europe/Berlin');
    expect(stored().timezone).toBe('Europe/Berlin');
    state.db.tables.user_availability_prefs = [];
    await patch({ schedule_enabled: true });
    expect(stored().timezone).toBe('UTC');
    state.db.tables.user_availability_prefs = [];
    state.edition = 'iran';
    await patch({ schedule_enabled: true });
    expect(stored().timezone).toBe('Asia/Tehran');
  });

  it('a status choice stores no zone, and the schedule started later stores the one shown then', async () => {
    const status = await patch({ force_offline: false, available_when_using_app: true, manual_away: false });
    expect(status.status).toBe(200);
    expect(stored().timezone).toBeNull();
    expect((await get('?locale=tr')).body.prefs).toMatchObject({ timezone: 'Europe/Istanbul', weekly_schedule: WEEK });
    await patch({ schedule_enabled: true }, '?locale=tr');
    expect(stored().timezone).toBe('Europe/Istanbul');
  });

  it('a schedule that is on without a zone gets the one shown at the next change', async () => {
    state.db.tables.user_availability_prefs = [{ id: randomUUID(), user_id: state.user, workspace_id: null, ...AFTER_323, schedule_enabled: true }];
    await patch({ force_offline: false }, '?locale=fa');
    expect(stored()).toMatchObject({ timezone: 'Asia/Tehran', schedule_enabled: true });
  });

  it('a zone the operator picked is kept', async () => {
    await patch({ timezone: 'Asia/Dubai' }, '?locale=fa');
    await patch({ schedule_enabled: true }, '?locale=fa');
    await patch({ weekly_schedule: { fri: { enabled: false, intervals: [] } } }, '?locale=fa');
    expect(stored()).toMatchObject({ timezone: 'Asia/Dubai', weekly_schedule: { ...WEEK, fri: { enabled: false, intervals: [] } } });
  });

  it('nothing is written when the stored row cannot be read', async () => {
    state.db.failing.add('user_availability_prefs');
    expect((await patch({ schedule_enabled: true }, '?locale=fa')).status).toBe(500);
    expect(state.db.inserts).toEqual([]);
  });
});

describe('an interval that does not end after it starts', () => {
  it.each([
    ['overnight', '18:00', '02:00'],
    ['empty', '09:00', '09:00'],
    ['one-digit hour', '10:00', '9:30'],
  ])('is refused while the day is on: %s', async (_name, from, to) => {
    const res = await patch({ weekly_schedule: { mon: day(from, to) } });
    expect(res.status).toBe(400);
    expect(res.body.details.weekly_schedule).toEqual(['interval_end_before_start']);
    expect(state.db.inserts).toEqual([]);
  });

  it('never keeps a day from being turned off', async () => {
    const res = await patch({ weekly_schedule: { mon: { ...day('18:00', '02:00'), enabled: false } } });
    expect(res.status).toBe(200);
    expect(res.body.prefs.weekly_schedule.mon.enabled).toBe(false);
  });

  it('the split that covers a night is accepted', async () => {
    const res = await patch({ weekly_schedule: { mon: day('18:00', '23:59'), tue: day('00:00', '02:00') } });
    expect(res.status).toBe(200);
  });
});
