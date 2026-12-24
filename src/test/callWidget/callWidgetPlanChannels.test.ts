/**
 * The channels of the call widget follow the plan (services/callCenter/
 * planChannels.ts): the bootstrap offers a channel only where the request
 * behind it would be accepted, and only a plan that was read says no.
 * The real router and composer, on the in-memory database (./fakeDb.ts).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from './fakeDb';
import { startTestServer } from './callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

/** The plan as the database's functions answer it; null: they cannot be reached. */
const plan = vi.hoisted(() => ({ keys: {} as Record<string, boolean> | null }));
const client = {
  ...fakeClient,
  rpc: async (fn: string, args: Record<string, unknown> = {}) => {
    const key = fn === 'check_module_access' ? args._module_key : fn === 'check_channel_access' ? args._channel_key : fn === 'check_workspace_entitlement' ? args._feature : null;
    if (key === null) return { data: null, error: null };
    if (!plan.keys) return { data: null, error: { message: 'connection refused' } };
    return { data: { allowed: plan.keys[String(key)] === true, plan: 'basic', source: 'plan' }, error: null };
  },
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: async () => {} }));

const WS = '22222222-2222-4222-8222-222222222222';
const ALL = { call_center: true, voice_video: true, voice: true, video: true, call_queue: true, call_callbacks: true, call_recording: true };
const HOURS = { enabled: true, timezone: 'UTC', weekly: Object.fromEntries(['mon', 'tue', 'wed', 'thu', 'fri', 'sat', 'sun'].map((d) => [d, [{ from: '00:00', to: '23:59' }]])) };

db.platform_call_center_settings = [{ singleton: true, call_center_enabled: true, voice_calls_enabled: true, video_calls_enabled: true, callback_requests_enabled: true, call_recording_enabled: false, departments_enabled: false, ringback_enabled: false, ringback_mode: 'off', ringback_queue_audio_paths: {}, widget_default_locale: 'fa', widget_available_locales: ['fa', 'en'], disabled_message: {} }];
db.app_runtime_config = [
  { key: 'call_control_plane', value: { enabled: true, primary_provider: 'livekit', voice_calls_enabled_global: true, video_calls_enabled_global: true, call_queue_enabled_global: true, visitor_initiated_audio_enabled_global: true, visitor_initiated_video_enabled_global: true } },
  { key: 'call_livekit_config', value: { enabled: true, api_key: 'k', api_secret: 's', rtc_url: 'wss://lk.example', egress_enabled: false } },
  { key: 'default_storage_provider', value: { provider: 'local' } },
];
db.platform_settings = [{ region_mode: 'iran' }];
db.call_center_settings = [{
  id: 'cc1', workspace_id: WS, enabled: true, public_key: 'cck_x', allowed_domains: ['shop.example'], widget_position: 'right', widget_theme: {},
  display_name: 'Shop', voice_enabled: true, video_enabled: true, callback_enabled: true, recording_enabled: false, pre_call_form_enabled: false,
  pre_call_form_schema: [], offline_behavior: 'show_callback', departments_enabled: false, widget_custom_texts: {}, business_hours: HOURS,
  launcher_style: 'round_label', callback_slots_enabled: true, callback_slot_minutes: 30, callback_days_ahead: 2, callback_slot_capacity: null,
}];

const { callWidgetRouter } = await import('../../../server/routes/callWidget.js');
const { invalidateCallWidgetBootstrapCache } = await import('../../../server/services/callCenter/bootstrapCache.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
const { loadWorkspaceCallChannels } = await import('../../../server/services/callCenter/planChannels.js');
const config = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };
const server = startTestServer('/api/call-widget', callWidgetRouter, config, { origin: 'https://shop.example' });
afterAll(() => { server.close(); });

type Body = { status: string; capabilities: Record<string, unknown>; callback_policy: { enabled: boolean; slots?: unknown[] } };
async function offered(keys: Record<string, boolean> | null) {
  plan.keys = keys;
  clearEntitlementCache();
  invalidateCallWidgetBootstrapCache();
  const { body } = await server.get<Body>(`/api/call-widget/bootstrap?workspaceId=${WS}`);
  expect(body.status).toBe('ok');
  const { voice, video, callback } = body.capabilities;
  return { voice, video, callback, policy: body.callback_policy.enabled, slots: !!body.callback_policy.slots?.length };
}

beforeEach(() => { db.call_center_settings[0].video_enabled = true; });

describe('the bootstrap offers what a request would be accepted for', () => {
  it('everything the plan includes, and nothing it does not', async () => {
    expect(await offered(ALL)).toEqual({ voice: true, video: true, callback: true, policy: true, slots: true });
    expect(await offered({ ...ALL, video: false })).toEqual({ voice: true, video: false, callback: true, policy: true, slots: true });
    expect(await offered({ ...ALL, call_callbacks: false })).toEqual({ voice: true, video: true, callback: false, policy: false, slots: false });
    expect(await offered({})).toEqual({ voice: false, video: false, callback: false, policy: false, slots: false });
  });

  it('a channel the workspace switched off stays off, whatever the plan includes', async () => {
    db.call_center_settings[0].video_enabled = false;
    expect(await offered(ALL)).toMatchObject({ voice: true, video: false, callback: true });
  });

  it('a plan that could not be read is no denial: the switches alone decide', async () => {
    expect(await offered(null)).toEqual({ voice: true, video: true, callback: true, policy: true, slots: true });
    db.call_center_settings[0].video_enabled = false;
    expect(await offered(null)).toMatchObject({ voice: true, video: false, callback: true });
  });
});

describe('loadWorkspaceCallChannels', () => {
  const read = async (keys: Record<string, boolean> | null) => {
    plan.keys = keys;
    clearEntitlementCache();
    return loadWorkspaceCallChannels(config as never, WS);
  };

  it('names the plan\'s channels apart from what is switched on, and null when it cannot tell', async () => {
    expect((await read(ALL))?.plan).toEqual({ voice: true, video: true, callback: true });
    // A channel needs its module.
    expect((await read({ ...ALL, voice_video: false }))?.plan).toEqual({ voice: false, video: false, callback: true });
    expect((await read({ ...ALL, call_center: false }))?.plan).toEqual({ voice: true, video: true, callback: false });
    expect(await read(null)).toBeNull();
  });
});
