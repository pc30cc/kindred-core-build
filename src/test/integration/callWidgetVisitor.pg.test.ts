// @vitest-environment node
/**
 * The call widget's visitor routes on a real database, through the real
 * router and data layer (postgres-only), on a database built by the whole
 * chain:
 *
 *   - one visitor waits once per channel: a request sent again because its
 *     answer never arrived resumes the call it already made, and a place in
 *     the line left behind by a call that is over never keeps a new call out
 *     of it.
 *   - a browser that keeps no cookie is one visitor through the credential the
 *     bootstrap answers with, counted once and held to the same limits;
 *   - callback requests are limited per address and hour, an IPv6 one by its
 *     network;
 *   - the bootstrap offers the channels a request would be accepted for: the
 *     plan's as well as the switches';
 *   - the platform's monthly ceilings (Super Admin → Call Center) hold,
 *     whatever the plan allows;
 *   - a department switched off in Team & Departments receives no call and no
 *     callback, chosen or as the default, and its fallback takes its place;
 *   - a rating is answered as saved only once it is.
 *
 * Driven by TEST_DATABASE_URL; skipped without it.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { randomUUID } from 'node:crypto';
import { createFullChainDatabase, type FullChainDatabase } from './fullChainDatabase';
import { startTestServer, type TestServer } from '../callWidget/callWidgetHttp';

const DSN = process.env.TEST_DATABASE_URL;
const suite = DSN ? describe : describe.skip;

vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: async () => {} }));
vi.mock('../../../server/services/push/index.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/services/push/index.js')>()),
  notifyCallbackRequest: async () => {},
}));

type Row = Record<string, unknown>;
type Dict = Record<string, unknown>;

suite('the call widget\'s visitor routes on a real database', { timeout: 30_000 }, () => {
  const ORIGIN = 'https://shop.example';
  const owner = randomUUID();
  const ws = randomUUID();
  let chain: FullChainDatabase;
  let site: TestServer;
  let limiter: typeof import('../../../server/services/calls/callRequestLimiter.js');
  let gating: typeof import('../../../server/middleware/featureGating.js');
  let config: ReturnType<typeof import('../../../server/config.js')['loadConfig']>;
  const q = async (sql: string, params: unknown[] = []): Promise<Row[]> => (await chain.db.query(sql, params)).rows as Row[];

  const page = async (headers: Record<string, string> = {}) => (await site.get<Dict>(`/api/call-widget/bootstrap?workspaceId=${ws}`, headers)).body;
  const request = (session: string, body: Dict = {}, headers: Record<string, string> = {}) =>
    site.post<Dict>('/api/call-widget/calls/request', { call_type: 'voice', ...body }, { 'x-cc-session': session, ...headers });
  const calls = () => q('SELECT id::text, state::text, call_type::text FROM public.call_sessions WHERE workspace_id = $1 ORDER BY created_at', [ws]);
  /** What the workspace's plan includes (it has no subscription: the free plan). */
  const plan = async (channels: Dict = {}) => {
    await q(`UPDATE public.billing_plans SET entitlements = entitlements || $1::jsonb WHERE slug = 'free'`, [JSON.stringify({
      call_center: true, voice_video: true, voice: true, video: true, call_queue: true, call_callbacks: true, call_recording: false, ...channels,
    })]);
    gating.clearEntitlementCache();
  };
  /** The Super Admin's call center settings (cached for a moment by the server). */
  const platform = async (values: Record<string, number | boolean>) => {
    await q(`UPDATE public.platform_call_center_settings SET ${Object.entries(values).map(([k, v]) => `${k} = ${v}`).join(', ')}`);
    (await import('../../../server/services/callCenter/settings.js')).invalidatePlatformCallCenterCache();
  };
  /** Callback requests as this file sends them, with no limit but the one a test sets. */
  const OPEN_CALLBACKS = {
    callback_min_seconds_between_requests: 0, callback_max_per_ip_per_hour: 0, callback_require_contact: false,
    callback_min_message_length: 0, callback_min_form_seconds: 0,
  };
  const line = () => q('SELECT call_session_id::text, state::text FROM public.call_queue_entries WHERE workspace_id = $1 ORDER BY created_at', [ws]);

  beforeAll(async () => {
    chain = await createFullChainDatabase(DSN!, `callwidget_${Date.now()}`);
    await q(`INSERT INTO public.profiles (id, email, full_name) VALUES ($1, 'owner@test.local', 'Owner')`, [owner]);
    await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Shop', $2, $3)`, [ws, `ws-${ws.slice(0, 8)}`, owner]);
    await q(`UPDATE public.platform_call_center_settings SET call_center_enabled = true`);
    await q(`INSERT INTO public.call_center_settings (workspace_id, enabled, public_key, allowed_domains) VALUES ($1, true, 'cck_test', '{shop.example}')`, [ws]);
    await q(`INSERT INTO public.app_runtime_config (key, value) VALUES ('call_livekit_config', $1::jsonb)
             ON CONFLICT (key) DO UPDATE SET value = EXCLUDED.value`,
    [JSON.stringify({ enabled: true, api_key: 'k', api_secret: 's', rtc_url: 'wss://lk.invalid', ws_url: 'wss://lk.invalid' })]);
    await q(`UPDATE public.app_runtime_config SET value = value || $1::jsonb WHERE key = 'call_control_plane'`, [JSON.stringify({
      enabled: true, voice_calls_enabled_global: true, video_calls_enabled_global: true, call_queue_enabled_global: true,
      visitor_initiated_audio_enabled_global: true, visitor_initiated_video_enabled_global: true,
    })]);

    Object.assign(process.env, {
      DATABASE_URL: chain.url,
      PLATFORM_SIGNING_SECRET: 'signing-secret-for-this-test-only-0123456789',
      SUPABASE_URL: 'https://legacy-project.supabase.co',
      SUPABASE_ANON_KEY: 'legacy-anon-key-value',
      SUPABASE_SERVICE_ROLE_KEY: 'legacy-service-role-key-value-at-least-32',
      CORS_ORIGINS: 'http://127.0.0.1',
    });
    delete process.env.DATABASE_MODE;
    config = (await import('../../../server/config.js')).loadConfig();
    limiter = await import('../../../server/services/calls/callRequestLimiter.js');
    gating = await import('../../../server/middleware/featureGating.js');
    const { callWidgetRouter } = await import('../../../server/routes/callWidget.js');
    site = startTestServer('/api/call-widget', callWidgetRouter, config as unknown as Dict, { origin: ORIGIN });
  }, 600_000);

  afterAll(async () => {
    site?.close();
    const { closeDataLayer } = await import('../../../server/db/index.js');
    await closeDataLayer();
    await chain?.drop();
  });

  beforeEach(async () => {
    site.clearCookies();
    limiter.resetCallRequestLimiter();
    (await import('../../../server/services/widget/security.js')).__resetWidgetRateLimitsForTests();
    await plan();
    await q('DELETE FROM public.call_queue_entries');
    await q('DELETE FROM public.call_sessions');
  });

  describe('one visitor waits once per channel', () => {
    it('a request whose answer never arrived: asking again resumes the call it made', async () => {
      const session = String((await page()).session);
      const first = await request(session);
      expect(first.status, first.text).toBe(200);
      expect(first.body.status).toBe('queued');

      // Neither the call's cookie nor its session reached the browser.
      site.dropCookie('dvccall');
      limiter.resetCallRequestLimiter();
      const second = await request(session);
      expect(second.status, second.text).toBe(200);
      expect(second.body).toMatchObject({ status: 'resumed', call_id: first.body.call_id, call_state: 'pending', queue_position: 1 });
      expect(await calls()).toEqual([{ id: first.body.call_id, state: 'pending', call_type: 'audio' }]);
      expect(await line()).toEqual([{ call_session_id: first.body.call_id, state: 'queued' }]);

      // A page refreshed after its call's cookie was lost resumes it too.
      site.dropCookie('dvccall');
      site.dropCookie('dvccp');
      expect((await page()).active_call).toMatchObject({ call_id: first.body.call_id, state: 'pending' });
    });

    it('two requests at once: one call in the line, both visitors\' answers name it', async () => {
      const session = String((await page()).session);
      const first = await request(session);
      // The second process looked before the first one's call was there.
      await q(`UPDATE public.call_sessions SET metadata = metadata - 'visitor_id' WHERE id = $1`, [first.body.call_id]);
      site.dropCookie('dvccall');
      limiter.resetCallRequestLimiter();
      const second = await request(session);
      expect(second.status, second.text).toBe(200);
      expect(second.body).toMatchObject({ status: 'resumed', call_id: first.body.call_id });
      expect((await calls()).map((c) => c.state)).toEqual(['pending', 'cancelled']);
      expect(await line()).toEqual([{ call_session_id: first.body.call_id, state: 'queued' }]);
    });

    it('a place left behind by a call that is over goes to the new call', async () => {
      const session = String((await page()).session);
      const first = await request(session);
      await q(`UPDATE public.call_sessions SET state = 'missed', ended_at = now() WHERE id = $1`, [first.body.call_id]);
      site.dropCookie('dvccall');
      limiter.resetCallRequestLimiter();
      const second = await request(session);
      expect(second.status, second.text).toBe(200);
      expect(second.body.status).toBe('queued');
      expect(second.body.call_id).not.toBe(first.body.call_id);
      expect(await line()).toEqual([
        { call_session_id: first.body.call_id, state: 'cancelled' },
        { call_session_id: second.body.call_id, state: 'queued' },
      ]);
    });

    it('its page asking for the call\'s status is noted, and a call no page asks about any more is missed', async () => {
      const made = await request(String((await page()).session));
      const id = String(made.body.call_id);
      const seen = async () => (await q('SELECT visitor_seen_at FROM public.call_queue_entries WHERE call_session_id = $1', [id]))[0].visitor_seen_at;
      expect(await seen()).toBeNull();
      const status = await site.get<Dict>(`/api/call-widget/calls/${id}/status`, { 'x-cc-session': String(made.body.session) });
      expect(status.body).toMatchObject({ call: { state: 'pending' }, position: 1 });
      await vi.waitFor(async () => expect(await seen()).not.toBeNull());

      const { missLeftCalls } = await import('../../../server/services/calls/queue.js');
      expect(await missLeftCalls(config as never)).toBe(0);
      await q(`UPDATE public.call_queue_entries SET visitor_seen_at = now() - interval '151 seconds', last_routing_at = now() - interval '151 seconds'`);
      expect(await missLeftCalls(config as never)).toBe(1);
      expect((await calls()).map((c) => c.state)).toEqual(['missed']);
      expect((await line()).map((e) => e.state)).toEqual(['missed']);
    });

    it('a call that gets no place in the line is closed and refused, never left waiting', async () => {
      const session = String((await page()).session);
      await q(`ALTER TABLE public.call_queue_entries ADD CONSTRAINT no_more CHECK (channel <> 'video')`);
      try {
        const r = await request(session, { call_type: 'video' });
        expect(r.status, r.text).toBe(500);
        expect(r.body.error).toBe('call_create_failed');
        expect(await calls()).toEqual([{ id: expect.any(String), state: 'cancelled', call_type: 'video' }]);
      } finally {
        await q('ALTER TABLE public.call_queue_entries DROP CONSTRAINT no_more');
      }
    });
  });

  describe('a browser that keeps no cookie', () => {
    /** What such a browser sends: no cookie, and the credential the last answer gave. */
    const noCookies = () => { site.clearCookies(); limiter.resetCallRequestLimiter(); };
    const visitors = () => q('SELECT id::text, visitor_id::text FROM public.visitor_sessions WHERE workspace_id = $1 ORDER BY started_at', [ws]);
    const counted = async () => Number((await q('SELECT COALESCE(sum(visitors_count), 0) AS n FROM public.workspace_usage_counters WHERE workspace_id = $1', [ws]))[0].n);
    beforeEach(async () => { await q('DELETE FROM public.callback_requests'); await q('DELETE FROM public.visitor_sessions WHERE workspace_id = $1', [ws]); });

    it('is the same visitor on every page, counted once, and in its call', async () => {
      const before = await counted();
      noCookies();
      const first = await page();
      expect(first.visitor_cookie).toBe(false);
      const as = { 'x-widget-visitor': String(first.visitor_credential) };
      for (let i = 0; i < 3; i++) {
        noCookies();
        const next = await page(as);
        expect((next.visitor as Dict).id).toBe((first.visitor as Dict).id);
      }
      noCookies();
      const call = await request(String(first.session), {}, as);
      expect(call.status, call.text).toBe(200);
      const [row] = await visitors();
      expect(await visitors()).toEqual([{ id: row.id, visitor_id: (first.visitor as Dict).id }]);
      expect(await counted()).toBe(before + 1);
      expect(await q('SELECT visitor_session_id::text FROM public.call_sessions WHERE id = $1', [call.body.call_id])).toEqual([{ visitor_session_id: row.id }]);

      // The next page finds the call in progress.
      noCookies();
      expect((await page(as)).active_call).toMatchObject({ call_id: call.body.call_id });
    });

    it('waits between two callback requests like any other visitor', async () => {
      await platform({ ...OPEN_CALLBACKS, callback_min_seconds_between_requests: 60 });
      noCookies();
      const { session, visitor_credential } = await page();
      const ask = () => site.post<Dict>('/api/call-widget/callbacks/request', { name: 'Sara', phone: '+989120000000', channel: 'audio' }, { 'x-cc-session': String(session), 'x-widget-visitor': String(visitor_credential) });
      noCookies();
      const first = await ask();
      expect(first.status, first.text).toBe(200);
      noCookies();
      const second = await ask();
      expect(second.status, second.text).toBe(429);
      expect(second.body).toMatchObject({ error: 'cooldown_active' });
    });

    it('a credential of another workspace, or a changed one, is nobody', async () => {
      noCookies();
      const { visitor, visitor_credential: mine } = await page();
      const { issueVisitorCredential } = await import('../../../server/services/widget/visitorIdentity.js');
      const now = Math.floor(Date.now() / 1000);
      const elsewhere = issueVisitorCredential({ v: String((visitor as Dict).id), w: randomUUID(), iat: now, exp: now + 1000 });
      for (const credential of [elsewhere, `x${mine}`]) {
        noCookies();
        const other = await page({ 'x-widget-visitor': credential });
        expect((other.visitor as Dict).id).not.toBe((visitor as Dict).id);
      }
    });

    it('a browser that keeps the cookie is told so, and gets no credential to keep', async () => {
      const first = await page();
      const second = await page();
      expect(second).toMatchObject({ visitor_cookie: true, visitor_credential: '' });
      expect((second.visitor as Dict).id).toBe((first.visitor as Dict).id);
    });

    it('a page of another site may send it: the preflight names the header', async () => {
      const allowed = await site.preflight('/api/call-widget/bootstrap');
      expect(allowed).toContain('x-widget-visitor');
    });
  });

  describe('callback requests of one address in an hour', () => {
    const ask = async (ips: string[]) => {
      const out: number[] = [];
      for (const ip of ips) {
        site.clearCookies(); // each a new visitor
        const { session } = await page();
        out.push((await site.post<Dict>('/api/call-widget/callbacks/request', { name: 'Sara', phone: '+989120000000' }, { 'x-cc-session': String(session), 'x-forwarded-for': ip })).status);
      }
      return out;
    };
    beforeEach(async () => {
      await q('DELETE FROM public.callback_requests');
      await platform({ ...OPEN_CALLBACKS, callback_max_per_ip_per_hour: 2 });
    });

    it('an IPv4 address counts by itself', async () => {
      expect(await ask(['185.1.2.3', '185.1.2.3', '185.1.2.4', '185.1.2.3'])).toEqual([200, 200, 200, 429]);
    });

    it('an IPv6 connection counts by its network, whichever of its addresses it uses', async () => {
      expect(await ask(['2a01:1:2:3::1', '2a01:1:2:3::2', '2a01:1:2:3:aaaa::3', '2a01:1:9:3::1'])).toEqual([200, 200, 429, 200]);
    });
  });

  describe('the platform\'s monthly ceilings', () => {
    it('call minutes: a workspace that used them up this month makes no new call, under any plan', async () => {
      await q(`INSERT INTO public.workspace_usage_counters (workspace_id, period, call_minutes_used) VALUES ($1, to_char(now() AT TIME ZONE 'UTC', 'YYYY-MM'), 60)
               ON CONFLICT (workspace_id, period) DO UPDATE SET call_minutes_used = 60`, [ws]);
      const { session } = await page();
      try {
        await platform({ max_monthly_call_minutes_per_workspace: 60 });
        const refused = await request(String(session));
        expect(refused.status, refused.text).toBe(429);
        expect(refused.body).toEqual({ error: 'limit_reached', kind: 'minutes' });
        expect(await calls()).toEqual([]);
        // A refusal is no call: the visitor's own limit does not count it.
        await platform({ max_monthly_call_minutes_per_workspace: 61 });
        expect((await request(String(session))).status).toBe(200);
      } finally {
        await platform({ max_monthly_call_minutes_per_workspace: 100000 });
        await q('UPDATE public.workspace_usage_counters SET call_minutes_used = 0 WHERE workspace_id = $1', [ws]);
      }
    });

    it('callback requests: counted in the workspace and the month', async () => {
      await q('DELETE FROM public.callback_requests');
      await platform(OPEN_CALLBACKS);
      const other = randomUUID();
      await q(`INSERT INTO public.workspaces (id, name, slug, owner_id) VALUES ($1, 'Other', $2, $3)`, [other, `ws-${other.slice(0, 8)}`, owner]);
      // Last month's, and another workspace's: neither counts.
      await q(`INSERT INTO public.callback_requests (workspace_id, channel, created_at) VALUES ($1, 'audio', date_trunc('month', now() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC' - interval '1 minute'), ($2, 'audio', now())`, [ws, other]);
      const { session } = await page();
      const ask = () => site.post<Dict>('/api/call-widget/callbacks/request', { name: 'Sara', phone: '+989120000000' }, { 'x-cc-session': String(session) });
      try {
        await platform({ max_callback_requests_per_month: 1 });
        const first = await ask();
        expect(first.status, first.text).toBe(200);
        const second = await ask();
        expect(second.status, second.text).toBe(429);
        expect(second.body).toEqual({ error: 'limit_reached', kind: 'callbacks' });
      } finally {
        await platform({ max_callback_requests_per_month: 10000 });
      }
    });
  });

  describe('a department switched off in Team & Departments', () => {
    const dept = randomUUID();
    const backup = randomUUID();
    const enabled = async (on: boolean) => { await q('UPDATE public.workspace_departments SET enabled = $2 WHERE id = $1', [dept, on]); };
    const departmentOf = async (callId: unknown) => (await q('SELECT department_id::text AS d FROM public.call_sessions WHERE id = $1', [callId]))[0].d;
    const callback = async (body: Dict = {}) => site.post<Dict>('/api/call-widget/callbacks/request', { name: 'Sara', phone: '+989120000000', ...body }, { 'x-cc-session': String((await page()).session) });
    const callbackDepartments = async () => (await q(`SELECT metadata->>'department_id' AS d FROM public.callback_requests ORDER BY created_at`)).map((r) => r.d);

    beforeAll(async () => {
      for (const [id, name] of [[dept, 'Sales'], [backup, 'Support']]) {
        await q(`INSERT INTO public.workspace_departments (id, workspace_id, name, cc_voice_enabled, cc_video_enabled, cc_callback_enabled) VALUES ($1, $2, $3, true, true, true)`, [id, ws, name]);
      }
      await q('UPDATE public.workspace_departments SET cc_fallback_department_id = $2 WHERE id = $1', [dept, backup]);
      await q('UPDATE public.call_center_settings SET default_department_id = $2 WHERE workspace_id = $1', [ws, dept]);
    });
    afterAll(async () => {
      await q('UPDATE public.call_center_settings SET default_department_id = NULL WHERE workspace_id = $1', [ws]);
      await q('DELETE FROM public.workspace_departments WHERE workspace_id = $1', [ws]);
    });
    beforeEach(async () => {
      await q('DELETE FROM public.callback_requests');
      await platform(OPEN_CALLBACKS);
    });

    it('as the default: it takes calls and callbacks while it is on, none once it is off', async () => {
      await enabled(true);
      const taken = await request(String((await page()).session));
      expect(taken.status, taken.text).toBe(200);
      expect(await departmentOf(taken.body.call_id)).toBe(dept);
      expect((await callback()).status).toBe(200);
      await enabled(false);
      site.clearCookies();
      limiter.resetCallRequestLimiter();
      const call = await request(String((await page()).session));
      expect(call.status, call.text).toBe(200);
      expect(await departmentOf(call.body.call_id)).toBeNull();
      expect((await callback()).status).toBe(200);
      expect(await callbackDepartments()).toEqual([dept, null]);
    });

    it('chosen by a page opened before: refused like a channel the department does not take', async () => {
      await enabled(false);
      const { session } = await page();
      const call = await request(String(session), { department_id: dept });
      expect(call.status, call.text).toBe(400);
      expect(call.body).toEqual({ error: 'department_channel_disabled' });
      const asked = await callback({ department_id: dept });
      expect(asked.status, asked.text).toBe(400);
      expect(asked.body).toEqual({ error: 'department_channel_disabled' });
      expect(await calls()).toEqual([]);
      expect(await callbackDepartments()).toEqual([]);
      // One the workspace does not have is not found, as before.
      expect((await request(String(session), { department_id: randomUUID() })).status).toBe(404);
    });

    it('routing sends its calls to its fallback, and the console no longer offers it for a transfer', async () => {
      await enabled(true);
      const call = (await request(String((await page()).session), { department_id: dept })).body.call_id as string;
      await enabled(false);
      const config = (await import('../../../server/config.js')).loadConfig();
      const { routeIncomingCall } = await import('../../../server/services/callCenter/routing.js');
      await routeIncomingCall(config, { workspaceId: ws, callSessionId: call, departmentId: dept, callType: 'audio', ring: false });
      expect(await departmentOf(call)).toBe(backup);
      const { listDepartments } = await import('../../../server/services/callCenter/departments.js');
      expect((await listDepartments(config, ws)).map((d) => [d!.id, d!.enabled]).sort()).toEqual([[dept, false], [backup, true]].sort());
    });
  });

  describe('a rating', () => {
    it('is answered as saved only once it is', async () => {
      const call = (await request(String((await page()).session))).body;
      await q('UPDATE public.call_sessions SET connected_at = now() WHERE id = $1', [call.call_id]);
      const rate = (rating: number) => site.post<Dict>(`/api/call-widget/calls/${call.call_id}/rate`, { rating }, { 'x-cc-session': String(call.session) });
      const saved = async () => (await q('SELECT rating FROM public.call_ratings WHERE call_session_id = $1', [call.call_id])).map((r) => r.rating);
      await q('ALTER TABLE public.call_ratings ADD CONSTRAINT no_more CHECK (rating > 5) NOT VALID');
      try {
        const refused = await rate(4);
        expect(refused.status, refused.text).toBe(500);
        expect(refused.body).toEqual({ error: 'rating_failed' });
        expect(await saved()).toEqual([]);
      } finally {
        await q('ALTER TABLE public.call_ratings DROP CONSTRAINT no_more');
      }
      const again = await rate(4);
      expect(again.status, again.text).toBe(200);
      expect(again.body).toEqual({ ok: true });
      expect(await saved()).toEqual([4]);
    });
  });

  // Last: its second test takes a function away, which the data layer remembers for a while.
  describe('the bootstrap offers what a request would be accepted for', () => {
    const offered = async () => {
      const { invalidateCallWidgetBootstrapCache } = await import('../../../server/services/callCenter/bootstrapCache.js');
      invalidateCallWidgetBootstrapCache();
      const body = await page();
      const caps = body.capabilities as Dict;
      return { voice: caps.voice, video: caps.video, callback: caps.callback, policy: (body.callback_policy as Dict).enabled, session: String(body.session) };
    };

    it('each channel the plan does not include is not offered, and one it includes is', async () => {
      expect(await offered()).toMatchObject({ voice: true, video: true, callback: true, policy: true });
      await plan({ video: false });
      const noVideo = await offered();
      expect(noVideo).toMatchObject({ voice: true, video: false, callback: true, policy: true });
      expect((await request(noVideo.session, { call_type: 'video' })).body).toMatchObject({ error: 'plan_forbidden', capability: 'video' });
      await plan({ call_callbacks: false });
      expect(await offered()).toMatchObject({ voice: true, video: true, callback: false, policy: false });
      await plan({ voice_video: false });
      expect(await offered()).toMatchObject({ voice: false, video: false, callback: true, policy: true });
      await plan({ call_center: false, voice_video: false });
      expect(await offered()).toMatchObject({ voice: false, video: false, callback: false, policy: false });
    });

    it('a plan that cannot be read is not a plan without calls', async () => {
      await plan({ video: false });
      await q('ALTER FUNCTION public.check_workspace_entitlement(uuid, text) RENAME TO check_workspace_entitlement_away');
      try {
        gating.clearEntitlementCache();
        expect(await offered()).toMatchObject({ voice: true, video: true, callback: true, policy: true });
      } finally {
        await q('ALTER FUNCTION public.check_workspace_entitlement_away(uuid, text) RENAME TO check_workspace_entitlement');
      }
    });
  });
});
