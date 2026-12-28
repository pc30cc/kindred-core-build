// @vitest-environment node
/**
 * `config.replyEstimate` (docs/visitor-widget/P1.md §5), through the real
 * config builder and service over the config tests' fake database: only while
 * the workspace asked for it, its plan has it and the owner wrote no reply
 * time; waited for once, and never long; kept for the hour, and the last
 * figures for a day; asked with the workspace's own hours and zone; and a
 * database that cannot answer changes nothing.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Request } from 'express';
import { allowAllRpc, createFakeDb, widgetScenarioTables, WS, type FakeDb } from './widgetConfigFakeDb';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => holder.db.client.from(t),
    rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
  }),
}));
process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-estimate';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshotMod = await import('../../../server/services/widget/configSnapshot.js');
const service = await import('../../../server/services/widget/replyEstimate.js');
const { publishCacheInvalidation } = await import('../../../server/lib/cacheBus.js');

const req = { query: {}, headers: {}, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } } as unknown as Request;
const NOW = new Date('2026-10-17T10:20:00Z');
const row = (over: object = {}) => ({ department_id: null, comparable: false, sample: 40, answered: 40, median_seconds: 540, ...over });

let asks: Record<string, unknown>[] = [];
let answer: () => { data: unknown; error: { message: string } | null } = () => ({ data: [row()], error: null });
let settings: Record<string, unknown>;

async function setup(over: Record<string, unknown> = {}, opts: { denied?: string; edition?: 'iran' | 'international' } = {}) {
  const tables = widgetScenarioTables({ edition: opts.edition ?? 'iran', ai: false, smart: false });
  settings = tables.widget_settings[0] as Record<string, unknown>;
  Object.assign(settings, { reply_time_estimate_enabled: true, reply_time_text: null }, over);
  holder.db = createFakeDb(tables, {
    rpc: (fn, args) => {
      if (fn === 'widget_reply_estimate') { asks.push(args as Record<string, unknown>); return answer(); }
      if (fn === 'check_workspace_entitlement' && args?._feature === opts.denied) {
        return { data: { allowed: false, plan: 'free', reason: 'feature_disabled' }, error: null };
      }
      return allowAllRpc(fn, args);
    },
  });
  asks = [];
  snapshotMod.__resetWidgetConfigCachesForTests();
  service.__resetReplyEstimateForTests();
  (await import('../../../server/middleware/featureGating.js')).clearEntitlementCache();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
}
async function body(now = NOW): Promise<Record<string, unknown>> {
  const out = await snapshotMod.resolveWidgetConfigBody(config, req, WS, { edition: 'iran', quotaFull: null, now });
  expect(out.status).toBe(200);
  return out.body as Record<string, unknown>;
}
/** Lets the background read land. */
const settle = async () => { for (let i = 0; i < 20; i += 1) await new Promise((r) => setTimeout(r, 0)); };

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  answer = () => ({ data: [row()], error: null });
});
afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); });

describe('config.replyEstimate', () => {
  it('the first page view has it already, right after replyTimeText; one read serves the hour', async () => {
    await setup();
    const known = await body();
    expect(known.replyEstimate).toEqual({ minutes: 10 });
    const keys = Object.keys(known);
    expect(keys.indexOf('replyEstimate')).toBe(keys.indexOf('replyTimeText') + 1);
    await body();
    await settle();
    expect(asks).toHaveLength(1);
  });

  it.each([
    ['off', { reply_time_estimate_enabled: false }, undefined],
    ['the owner’s own text', { reply_time_text: 'Within the day' }, undefined],
    ['the line hidden by the owner', { reply_time_text: '' }, undefined],
    ['a plan without the measured reply time', {}, 'widget_reply_estimate'],
  ])('%s: no key and nothing asked', async (_name, over, denied) => {
    await setup(over, { denied });
    await body();
    await settle();
    expect(await body()).not.toHaveProperty('replyEstimate');
    expect(asks).toEqual([]);
  });

  it('a slow first read holds the page back half a second at most, for everyone who comes meanwhile, and shows once it is in', async () => {
    await setup();
    let land: () => void = () => {};
    const slow = new Promise<void>((r) => { land = r; });
    answer = () => slow.then(() => ({ data: [row()], error: null })) as never;
    const began = performance.now();
    const views = await Promise.all([body(), body()]);
    const took = performance.now() - began;
    for (const view of views) expect(view).not.toHaveProperty('replyEstimate');
    expect(took).toBeGreaterThan(300);
    expect(took).toBeLessThan(1500);
    land();
    await settle();
    expect((await body()).replyEstimate).toEqual({ minutes: 10 });
    expect(asks).toHaveLength(1);
  });

  it('a quiet workspace: hours later the last figures are said at once while the new ones come; after a day they are too old', async () => {
    await setup();
    await body();
    let land: (v: unknown) => void = () => {};
    answer = () => new Promise((r) => { land = r; }) as never;
    const later = new Date(NOW.getTime() + 9 * 3_600_000);
    vi.setSystemTime(later);
    expect((await body(later)).replyEstimate).toEqual({ minutes: 10 });
    await settle();
    expect(asks).toHaveLength(2);
    land({ data: [row({ median_seconds: 1500 })], error: null });
    await settle();
    expect((await body(later)).replyEstimate).toEqual({ minutes: 30 });
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    answer = () => ({ data: null, error: { message: 'down' } });
    const nextDay = new Date(later.getTime() + 25 * 3_600_000);
    vi.setSystemTime(nextDay);
    expect(await body(nextDay)).not.toHaveProperty('replyEstimate');
  });

  it('too few conversations, slow ones or a database without the function: no key, no error, not asked at every view', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    for (const data of [[row({ sample: 19 })], [row({ median_seconds: 7200 })], []]) {
      await setup();
      answer = () => ({ data, error: null });
      await body();
      await settle();
      expect(await body()).not.toHaveProperty('replyEstimate');
    }
    await setup();
    answer = () => ({ data: null, error: { message: 'function widget_reply_estimate does not exist' } });
    await body();
    await settle();
    expect(await body()).not.toHaveProperty('replyEstimate');
    await settle();
    expect(asks).toHaveLength(1);
    // A minute later it is asked again.
    answer = () => ({ data: [row()], error: null });
    vi.setSystemTime(new Date(NOW.getTime() + 61_000));
    await body(new Date());
    await settle();
    expect((await body(new Date())).replyEstimate).toEqual({ minutes: 10 });
  });

  it('asks with the business hours’ zone and slots; without hours the edition’s own zone and no slots', async () => {
    await setup({ business_hours: { enabled: true, timezone: 'Europe/Istanbul', weekly: { sat: [{ from: '09:00', to: '11:00' }] } } });
    await body();
    await settle();
    expect(asks[0]).toEqual({ p_workspace_id: WS, p_timezone: 'Europe/Istanbul', p_now: NOW.toISOString(), p_open_hours: [153, 154] });
    await setup({ business_hours: null });
    await body();
    await settle();
    expect(asks[0]).toMatchObject({ p_timezone: 'Asia/Tehran', p_open_hours: null });
    await setup({ business_hours: null }, { edition: 'international' });
    await body();
    await settle();
    expect(asks[0]).toMatchObject({ p_timezone: 'UTC' });
  });

  it('the next hour keeps the last figures until its own are in; a settings save has them read again, the last ones said meanwhile', async () => {
    await setup();
    await body();
    await settle();
    answer = () => ({ data: [row({ median_seconds: 60 })], error: null });
    const next = new Date(NOW.getTime() + 45 * 60_000);
    vi.setSystemTime(next);
    expect((await body(next)).replyEstimate).toEqual({ minutes: 10 });
    await settle();
    expect((await body(next)).replyEstimate).toEqual({ minutes: 5 });
    publishCacheInvalidation([`widget:${WS}`]);
    answer = () => ({ data: [row({ median_seconds: 840 })], error: null });
    const before = asks.length;
    expect((await body(next)).replyEstimate).toEqual({ minutes: 5 });
    await settle();
    expect(asks).toHaveLength(before + 1);
    expect((await body(next)).replyEstimate).toEqual({ minutes: 15 });
  });

  it('a department with its own pace is named; the whole workspace’s stays', async () => {
    await setup();
    answer = () => ({ data: [row(), row({ department_id: 'd-sales', median_seconds: 100 }), row({ department_id: 'd-slow', median_seconds: 9000 })], error: null });
    await body();
    await settle();
    expect((await body()).replyEstimate).toEqual({ minutes: 10, departments: { 'd-sales': 5, 'd-slow': 0 } });
  });
});
