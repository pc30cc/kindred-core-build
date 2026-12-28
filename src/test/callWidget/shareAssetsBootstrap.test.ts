// @vitest-environment node
/**
 * GET /api/call-widget/bootstrap names the two files that show a screen in a
 * call (docs/visitor-widget/P7.md §5.2) only while the Super Admin, the plan
 * and the workspace all have it on; else the answer is what it was. On the
 * real router with an in-memory database (./fakeDb.ts).
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient, log, resetLog } from './fakeDb';
import { startTestServer } from './callWidgetHttp';
import { allowAllRpc } from '../widget/widgetConfigFakeDb';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
const plan = vi.hoisted(() => ({ gives: true as boolean | null }));
/** The rows of ./fakeDb.ts, with a plan that gives everything but what `plan` says of sharing. */
const client = {
  ...fakeClient,
  rpc: async (fn: string, args?: Record<string, unknown>) => {
    if (fn === 'check_workspace_entitlement' && args?._feature === 'call_screen_share') {
      if (plan.gives === null) return { data: null, error: { code: '57014', message: 'timeout' } };
      if (!plan.gives) return { data: { allowed: false, plan: 'free', reason: 'feature_disabled' }, error: null };
    }
    return allowAllRpc(fn, args);
  },
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: async () => {} }));

const WS = '22222222-2222-4222-8222-222222222222';
db.app_runtime_config = [
  { key: 'call_control_plane', value: { enabled: true, primary_provider: 'livekit' } },
  { key: 'call_livekit_config', value: { enabled: true, api_key: 'k', api_secret: 's', rtc_url: 'wss://lk.example', egress_enabled: false } },
  { key: 'default_storage_provider', value: { provider: 'local' } },
];
db.platform_settings = [{ region_mode: 'iran' }];
db.workspaces = [{ id: WS, name: 'Shop' }];
db.call_center_settings = [{
  id: 'cc1', workspace_id: WS, enabled: true, public_key: 'cck_x', allowed_domains: ['shop.example'], widget_position: 'right', widget_theme: {}, display_name: 'Shop',
  avatar_url: null, avatar_storage_path: null, voice_enabled: true, video_enabled: true, callback_enabled: true, recording_enabled: false, pre_call_form_enabled: false,
  pre_call_form_schema: [], offline_behavior: 'show_callback', departments_enabled: false, widget_custom_texts: {}, recording_consent_required: false,
  operator_video_visible_to_visitor: true, widget_template_id: null,
}];

const { callWidgetRouter } = await import('../../../server/routes/callWidget.js');
const { invalidateCallWidgetBootstrapCache } = await import('../../../server/services/callCenter/bootstrapCache.js');
const { invalidatePlatformCallCenterCache } = await import('../../../server/services/callCenter/settings.js');
const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
const server = startTestServer('/api/call-widget', callWidgetRouter, { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' }, { origin: 'https://shop.example' });
afterAll(() => { server.close(); });

type Body = { status: string; assets: Record<string, string | null> } & Record<string, unknown>;
async function bootstrap(query = '') {
  invalidateCallWidgetBootstrapCache();
  invalidatePlatformCallCenterCache();
  __resetWidgetConfigCachesForTests();
  clearEntitlementCache();
  resetLog();
  const res = await server.get<Body>(`/api/call-widget/bootstrap?workspaceId=${WS}${query}`);
  expect(res.status, res.text).toBe(200);
  expect(res.body.status).toBe('ok');
  return { assets: res.body.assets, ops: [...log], text: res.text };
}

beforeEach(() => {
  plan.gives = true;
  db.platform_call_center_settings = [{
    singleton: true, call_center_enabled: true, voice_calls_enabled: true, video_calls_enabled: true, callback_requests_enabled: true, call_recording_enabled: false,
    screen_share_enabled: true, departments_enabled: false, ringback_enabled: false, ringback_mode: 'off', ringback_queue_audio_paths: {},
    widget_default_locale: 'fa', widget_available_locales: ['fa', 'en'], disabled_message: {},
  }];
  db.widget_settings = [{ id: 'w1', workspace_id: WS, call_screen_share_enabled: true }];
});

describe('the files that show a screen', () => {
  it('are named while all three switches are on, on the loader\'s own asset host', async () => {
    const { assets } = await bootstrap();
    expect(assets.share_script_url).toMatch(/^\/widget\/runtime-share\.([0-9a-f]+\.)?js$/);
    expect(assets.share_style_url).toMatch(/^\/widget\/runtime-share\.([0-9a-f]+\.)?css$/);
    const hosted = (await bootstrap('&asset_base=https://cdn.example')).assets;
    expect(hosted.share_script_url).toBe(`https://cdn.example${assets.share_script_url}`);
    expect(hosted.share_style_url).toBe(`https://cdn.example${assets.share_style_url}`);
    // The panel's own files are where they were.
    expect(assets.presentation_panel_script_url).toBe('/call-widget/presentation-default-panel.js');
  });

  it('are not there with any one of them off, before migration 466, or while the plan cannot be read', async () => {
    const names = async () => (await bootstrap()).text;
    db.platform_call_center_settings[0].screen_share_enabled = false;
    expect(await names()).not.toContain('share');
    db.platform_call_center_settings[0].screen_share_enabled = true;
    db.widget_settings[0].call_screen_share_enabled = false;
    expect(await names()).not.toContain('share');
    delete db.widget_settings[0].call_screen_share_enabled;
    expect(await names()).not.toContain('share');
    db.widget_settings[0].call_screen_share_enabled = true;
    plan.gives = false;
    expect(await names()).not.toContain('share');
    plan.gives = null;
    expect(await names()).not.toContain('share');
    plan.gives = true;
    expect(await names()).toContain('share_script_url');
  });

  it('cost no query while the Super Admin has sharing off', async () => {
    db.platform_call_center_settings[0].screen_share_enabled = false;
    const { ops } = await bootstrap();
    expect(ops.filter((op) => op.includes('widget_settings'))).toEqual([]);
  });
});
