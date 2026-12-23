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
 *   - the bootstrap offers the channels a request would be accepted for: the
 *     plan's as well as the switches'.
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

suite('the call widget\'s visitor routes on a real database', () => {
  const ORIGIN = 'https://shop.example';
  const owner = randomUUID();
  const ws = randomUUID();
  let chain: FullChainDatabase;
  let site: TestServer;
  let limiter: typeof import('../../../server/services/calls/callRequestLimiter.js');
  let gating: typeof import('../../../server/middleware/featureGating.js');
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
    const config = (await import('../../../server/config.js')).loadConfig();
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
