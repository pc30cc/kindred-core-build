/**
 * The call center's "today" (GET /api/call-center/overview: today's calls,
 * missed today) is the workspace's day: from midnight in its own time zone
 * (its call hours', else the edition's), not from midnight UTC. The answer
 * rate and the handle time are of the same day's calls.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from '../callWidget/fakeDb';
import { startTestServer } from '../callWidget/callWidgetHttp';
import { startOfDayIn } from '../../../server/services/callCenter/callDay';

const edition = vi.hoisted(() => ({ value: 'iran' as string | null }));
/** `count: 'exact', head: true` answered from the rows the filters leave. */
const client = {
  from: (table: string) => {
    const q = fakeClient.from(table);
    const { then } = q;
    return Object.assign(q, {
      then: (ok: (r: unknown) => unknown, fail?: (e: unknown) => unknown) =>
        then((r) => ({ ...r, count: r.data.length })).then(ok, fail),
    });
  },
  rpc: (fn: string) => fakeClient.rpc(fn),
};
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/lib/workspaceAuth.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', isAdmin: false, role: 'owner' }),
}));
vi.mock('../../../server/services/platformRegion.js', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../../server/services/platformRegion.js')>()),
  getPlatformEditionOrNull: async () => edition.value,
}));

const WS = '22222222-2222-4222-8222-222222222222';
const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const server = startTestServer('/api/call-center', callCenterRouter, {});
afterAll(() => server.close());

const at = (iso: string) => new Date(iso);

describe('startOfDayIn', () => {
  it.each([
    ['UTC', '2026-12-22T21:00:00Z', '2026-12-22T00:00:00.000Z'],
    // 00:30 on the 23rd in Tehran.
    ['Asia/Tehran', '2026-12-22T21:00:00Z', '2026-12-22T20:30:00.000Z'],
    ['Asia/Tehran', '2026-12-22T20:29:59Z', '2026-12-21T20:30:00.000Z'],
    ['Asia/Tehran', '2026-12-22T20:30:00Z', '2026-12-22T20:30:00.000Z'],
    ['America/New_York', '2026-12-23T03:00:00Z', '2026-12-22T05:00:00.000Z'],
    // The 25-hour and the 23-hour day.
    ['Europe/Berlin', '2026-10-25T22:59:00Z', '2026-10-24T22:00:00.000Z'],
    ['Europe/Berlin', '2026-03-29T21:59:00Z', '2026-03-28T23:00:00.000Z'],
    // A day that starts at 01:00: midnight is skipped.
    ['Africa/Cairo', '2026-04-24T12:00:00Z', '2026-04-23T22:00:00.000Z'],
  ])('%s at %s starts at %s', (zone, now, start) => {
    expect(startOfDayIn(zone, at(now)).toISOString()).toBe(start);
  });
});

describe('the overview\'s "today"', () => {
  const NOW = '2026-12-22T21:00:00Z'; // 00:30 on the 23rd in Tehran, 00:00 in Istanbul.
  const call = (state: string, created_at: string) => ({ workspace_id: WS, entry_source: 'call_widget', state, created_at });

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ['Date'], now: at(NOW) });
    edition.value = 'iran';
    db.platform_call_center_settings = [{ singleton: true }];
    db.call_center_settings = [{ id: 'cc1', workspace_id: WS, business_hours: {} }];
    db.call_queue_entries = [];
    db.callback_requests = [];
    db.call_sessions = [
      call('ended', '2026-12-22T10:00:00Z'),
      call('missed', '2026-12-22T19:00:00Z'),
      call('missed', '2026-12-22T20:45:00Z'),
      call('ended', '2026-12-22T20:59:00Z'),
    ];
  });
  afterEach(() => { vi.useRealTimers(); });
  const overview = async () => {
    const r = await server.get<{ today_calls: number; missed_today: number }>(`/api/call-center/overview?workspaceId=${WS}`);
    expect(r.status).toBe(200);
    return [r.body.today_calls, r.body.missed_today];
  };

  it('Iran: from midnight in Tehran', async () => {
    expect(await overview()).toEqual([2, 1]);
  });

  it('the zone of the workspace\'s call hours comes first', async () => {
    db.call_center_settings[0].business_hours = { timezone: 'Europe/Istanbul', weekly: {} };
    expect(await overview()).toEqual([0, 0]);
  });

  it('international without a zone, or with one nobody knows: UTC', async () => {
    edition.value = 'international';
    expect(await overview()).toEqual([4, 2]);
    db.call_center_settings[0].business_hours = { timezone: 'Mars/Olympus', weekly: {} };
    expect(await overview()).toEqual([4, 2]);
  });

  it('the answer rate and the handle time are of today\'s calls, as they ended', async () => {
    const today = '2026-12-22T20:50:00Z';
    const ended = (duration_seconds: number, created_at = today) => ({ ...call('ended', created_at), connected_at: created_at, duration_seconds });
    db.call_sessions = [
      ended(200), ended(280),
      { ...call('active', today), connected_at: today, duration_seconds: null },
      call('missed', today),
      // Ended by the operator before the visitor was in it.
      { ...call('ended', today), connected_at: null, duration_seconds: 0 },
      // Nobody knows yet how these go.
      { ...call('pending', today), connected_at: null },
      { ...call('active', today), connected_at: null },
      // Yesterday's.
      ended(9_000, '2026-12-22T10:00:00Z'), call('missed', '2026-12-22T19:00:00Z'),
    ];
    const r = await server.get(`/api/call-center/overview?workspaceId=${WS}`);
    expect(r.body).toMatchObject({ today_calls: 7, answered_today: 3, answer_rate: 60, avg_handle_seconds: 240 });
  });

  it('no call has ended or been answered yet: no rate, rather than a made-up one', async () => {
    db.call_sessions = [{ ...call('pending', '2026-12-22T20:50:00Z'), connected_at: null }];
    const r = await server.get(`/api/call-center/overview?workspaceId=${WS}`);
    expect(r.body).toMatchObject({ today_calls: 1, answered_today: 0, answer_rate: null, avg_handle_seconds: null });
  });
});
