/**
 * POST /api/call-widget/calls/request while the plan, or what the workspace
 * used of it, cannot be read: an outage to try again (503), with no call made
 * and none of the plan's numbers in the visitor's answer.
 */
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from './fakeDb';
import { startTestServer } from './callWidgetHttp';

const ceilings = vi.hoisted(() => ({ concurrency: {} as Record<string, unknown>, minutes: {} as Record<string, unknown> }));

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
vi.mock('@supabase/supabase-js', () => ({ createClient: () => fakeClient }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => fakeClient }));
vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: async () => {} }));
vi.mock('../../../server/services/calls/entitlementComposer.js', () => ({
  loadEffectiveCallEntitlements: async () => ({ visitor_voice_enabled: true, visitor_video_enabled: true }),
}));
vi.mock('../../../server/services/calls/providerResolver.js', () => ({ resolveEffectiveCallProvider: async () => ({ id: 'livekit' }) }));
vi.mock('../../../server/services/calls/concurrencyLimit.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/calls/concurrencyLimit.js')>()),
  checkPlanConcurrencyCeiling: async () => ceilings.concurrency,
}));
vi.mock('../../../server/services/calls/monthlyMinutesLimit.js', async (original) => ({
  ...(await original<typeof import('../../../server/services/calls/monthlyMinutesLimit.js')>()),
  checkPlanMonthlyMinutesCeiling: async () => ceilings.minutes,
}));

const WS = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://shop.example';

db.platform_call_center_settings = [{
  singleton: true, call_center_enabled: true, voice_calls_enabled: true, video_calls_enabled: true, callback_requests_enabled: true,
  widget_default_locale: 'fa', widget_available_locales: ['fa', 'en'], disabled_message: {},
  max_concurrent_calls_per_workspace: 10, max_queue_size_per_workspace: 10,
}];
db.app_runtime_config = [{ key: 'default_storage_provider', value: { provider: 'local' } }];
db.platform_settings = [{ region_mode: 'iran' }];
db.call_center_settings = [{
  id: 'cc1', workspace_id: WS, enabled: true, public_key: 'cck_x', allowed_domains: ['shop.example'], widget_position: 'right',
  widget_theme: {}, display_name: 'Shop', voice_enabled: true, video_enabled: true, callback_enabled: true, recording_enabled: false,
  pre_call_form_enabled: false, pre_call_form_schema: [], offline_behavior: 'show_callback', departments_enabled: false,
  allow_visitor_department_choice: false, widget_custom_texts: {}, default_department_id: null,
}];

const { callWidgetRouter } = await import('../../../server/routes/callWidget.js');
const server = startTestServer('/api/call-widget', callWidgetRouter, { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' }, { origin: ORIGIN });
afterAll(() => server.close());

const allowed = { allowed: true, limit: 5, used: 0, plan: 'pro' };
const unread = { allowed: false, reason: 'usage_unavailable', limit: 5, plan: 'pro' };

let session = '';
beforeAll(async () => {
  session = (await server.get<{ session: string }>(`/api/call-widget/bootstrap?workspaceId=${WS}`)).body.session;
}, 30_000);
beforeEach(() => {
  Object.assign(ceilings, { concurrency: allowed, minutes: allowed });
  db.call_sessions = [];
});

describe('POST /calls/request with a ceiling that cannot be read', () => {
  it.each([
    ['concurrency', 'max_concurrent_calls'],
    ['minutes', 'max_call_minutes_per_month'],
  ] as const)('%s: 503, retryable, and no call', async (which, capability) => {
    ceilings[which] = unread;
    const res = await server.post<Record<string, unknown>>(
      '/api/call-widget/calls/request', { call_type: 'voice', page_url: `${ORIGIN}/`, page_title: 'Shop' }, { 'x-cc-session': session },
    );
    expect(res.status, res.text).toBe(503);
    expect(res.body).toEqual({ error: 'usage_unavailable', capability, retryable: true });
    expect(db.call_sessions).toHaveLength(0);
  });
});
