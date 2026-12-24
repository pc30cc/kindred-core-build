// @vitest-environment node
/**
 * The AI nudge's limits (at most per visit, the gap, stop after closing, the
 * paid evaluations) are counted per VISIT, whatever pages it loads: two page
 * loads, and two tabs, of one signed visitor are counted under one key, read
 * from the visit the server keeps (`visitor_sessions`), which ends once the
 * visitor was away for 30 minutes. Never from anything the browser says.
 * Through the real bootstrap and POST /nudge/evaluate, over an in-memory
 * database; the evaluation itself is replaced by a recorder of its key.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import cookieParser from 'cookie-parser';
import request from 'supertest';
import { createFakeDb, allowAllRpc, widgetScenarioTables, WS, SHOP_ORIGIN, type FakeDb, type Row } from './widgetConfigFakeDb';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-nudge-visit';
const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb, failing: new Set<string>(), keys: [] as string[] }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => holder.db.client.from(t),
    rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
  }),
}));
vi.mock('../../../server/services/email/index.js', () => ({ sendEmail: vi.fn() }));
vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: vi.fn() }));
vi.mock('../../../server/services/widget/aiNudge/evaluate.js', () => ({
  evaluateAiProactiveNudge: async (_config: unknown, input: { trustedSessionKey: string }) => {
    holder.keys.push(input.trustedSessionKey);
    return { decision: 'suppress' };
  },
}));

const { widgetRouter } = await import('../../../server/routes/widget.js');
const { jsonBodyParser } = await import('../../../server/middleware/bodyParsers.js');
const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');

const app = express();
app.use((req, _res, next) => {
  (req as unknown as { serverConfig: unknown }).serverConfig = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };
  next();
});
app.use(jsonBodyParser());
app.use(cookieParser());
app.use('/api/widget', widgetRouter);

const NOW = new Date('2026-10-14T10:00:00Z');
const minutesAgo = (m: number) => new Date(NOW.getTime() - m * 60_000).toISOString();
let sessions: Row[];
beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: NOW });
  const tables = widgetScenarioTables({ edition: 'iran', ai: true, smart: true });
  sessions = tables.visitor_sessions = [];
  holder.failing.clear();
  holder.keys.length = 0;
  holder.db = createFakeDb(tables, { rpc: allowAllRpc, failingTables: holder.failing });
  __resetWidgetConfigCachesForTests();
});
afterEach(() => { vi.useRealTimers(); });

interface Browser { cookie?: string; credential?: string }
/** A page load: its own token, the browser's cookie sent and kept. */
async function pageLoad(browser: Browser): Promise<{ token: string; visitorId: string; credential: string; cookie: string }> {
  const r = request(app).post('/api/widget/bootstrap').set('Host', 'api.test').set('Origin', SHOP_ORIGIN);
  if (browser.cookie) r.set('Cookie', browser.cookie);
  const res = await r.send({ workspace_id: WS, ...(browser.credential ? { visitor_credential: browser.credential } : {}) });
  expect(res.status).toBe(200);
  const set = ([] as string[]).concat(res.headers['set-cookie'] || []).find((c) => c.startsWith('dvsid='));
  return { token: res.body.session_token, visitorId: res.body.visitor_id, credential: res.body.visitor_credential, cookie: set!.split(';')[0] };
}
/** The key the page's request is counted under; undefined when nothing was evaluated. */
async function keyOf(page: { token: string }, browser: Browser, said: Record<string, unknown> = {}): Promise<string | undefined> {
  holder.keys.length = 0;
  const r = request(app).post('/api/widget/nudge/evaluate').set('Host', 'api.test').set('Origin', SHOP_ORIGIN).set('X-Widget-Token', page.token);
  if (browser.cookie) r.set('Cookie', browser.cookie);
  if (browser.credential) r.set('X-Widget-Visitor', browser.credential);
  const res = await r.send({ workspace_id: WS, current: { path: '/chat/' }, signals: {}, interaction: {}, ...said });
  expect(res.body).toEqual({ decision: 'suppress' });
  return holder.keys[0];
}
const visit = (id: string, visitorId: string, begun: number, seen: number): Row =>
  ({ id, workspace_id: WS, visitor_id: visitorId, started_at: minutesAgo(begun), last_seen_at: minutesAgo(seen) });

describe('whose limits an AI nudge is counted under', () => {
  it('every page of a visit, and every tab: one key, whatever the page says of itself', async () => {
    const first = await pageLoad({});
    const browser = { cookie: first.cookie };
    sessions.push(visit('v-1', first.visitorId, 12, 1));
    const second = await pageLoad(browser);
    expect(second.token).not.toBe(first.token);
    const key = await keyOf(first, browser);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(await keyOf(second, browser)).toBe(key);
    expect(await keyOf(second, browser, { session_id: 'another', visitor_id: 'another' })).toBe(key);
  });

  it('back after 30 minutes away: another visit, its own limits', async () => {
    const page = await pageLoad({});
    const browser = { cookie: page.cookie };
    sessions.push(visit('v-1', page.visitorId, 90, 45));
    const before = await keyOf(page, browser);
    sessions.push(visit('v-2', page.visitorId, 0, 0));
    const after = await keyOf(page, browser);
    expect(after).toBeTruthy();
    expect(after).not.toBe(before);
  });

  it('two pages opened at once made a row each: one visit, whichever was seen last', async () => {
    const page = await pageLoad({});
    const browser = { cookie: page.cookie };
    const a = visit('v-a', page.visitorId, 20, 3);
    const b = visit('v-b', page.visitorId, 19, 1);
    sessions.push(a, b);
    const key = await keyOf(page, browser);
    a.last_seen_at = minutesAgo(0);
    expect(await keyOf(page, browser)).toBe(key);
  });

  it('nothing of the visitor is tracked: the visitor, on every page', async () => {
    const page = await pageLoad({});
    const browser = { cookie: page.cookie };
    const key = await keyOf(page, browser);
    expect(key).toBeTruthy();
    expect(await keyOf(await pageLoad(browser), browser)).toBe(key);
  });

  it('a browser that refuses the cookie but keeps the signed credential is the same visitor', async () => {
    const page = await pageLoad({});
    const browser = { credential: page.credential };
    sessions.push(visit('v-1', page.visitorId, 12, 1));
    expect(await keyOf(page, browser)).toBe(await keyOf(await pageLoad(browser), browser));
  });

  it('a browser that keeps nothing: the page, as its token names it', async () => {
    const one = await pageLoad({});
    const two = await pageLoad({});
    const key = await keyOf(one, {});
    expect(await keyOf(one, {})).toBe(key);
    expect(await keyOf(two, {})).not.toBe(key);
  });

  it('two visitors never share one, and an unreadable visit evaluates nothing', async () => {
    const one = await pageLoad({});
    const two = await pageLoad({});
    sessions.push(visit('v-1', one.visitorId, 5, 1), visit('v-2', two.visitorId, 5, 1));
    expect(await keyOf(one, { cookie: one.cookie })).not.toBe(await keyOf(two, { cookie: two.cookie }));
    holder.failing.add('visitor_sessions');
    expect(await keyOf(one, { cookie: one.cookie })).toBeUndefined();
  });
});
