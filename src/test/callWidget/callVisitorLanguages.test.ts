/**
 * The call widget's visitor languages (shared/visitorLanguages.ts,
 * docs/visitor-widget/P2A.md §8): a language pack is saved and spoken only
 * while the Super Admin's visitor languages name it, this build has its files
 * and, for a workspace, the platform's call settings list it. Without one the
 * bootstrap says what it said before (no `i18n.languages`), and one taken
 * back is no longer spoken, though it stays stored and blocks no save.
 *
 * The real routes over ./fakeDb.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { db, fakeClient } from './fakeDb';
import { startTestServer } from './callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
const state = vi.hoisted(() => ({ edition: 'international' as 'iran' | 'international' | null, shipped: new Set<string>(), planned: true }));
vi.mock('@supabase/supabase-js', () => ({ createClient: () => fakeClient }));
vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({ ...fakeClient, rpc: async (fn: string) => (fn === 'get_workspace_role' ? { data: 'owner', error: null } : fakeClient.rpc(fn)) }),
}));
vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: async () => {} }));
vi.mock('../../../server/services/platformRegion.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/platformRegion.js')>();
  return {
    ...real,
    getPlatformEditionOrNull: async () => state.edition,
    getPlatformEdition: async () => { if (!state.edition) throw new real.EditionUnavailableError(); return state.edition; },
  };
});
vi.mock('../../../server/services/widget/manifest.js', async (orig) => ({
  ...(await orig<object>()),
  visitorLanguageAssets: (id: string) => (state.shipped.has(id) ? { runtime: 'r.js', pack: 'p.js' } : { runtime: null, pack: null }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<typeof import('../../../server/lib/workspaceAuth.js')>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', isAdmin: true, role: 'owner' }),
  requirePlatformAdmin: async () => ({ userId: 'u1' }),
}));
vi.mock('../../../server/middleware/adminBypass.js', () => ({ isGlobalAdmin: async () => true }));
// The plan has everything; the visitor languages while `planned`.
vi.mock('../../../server/middleware/featureGating.js', async (orig) => {
  const real = await orig<typeof import('../../../server/middleware/featureGating.js')>();
  return {
    ...real,
    checkEntitlementFromDB: async (...args: Parameters<typeof real.checkEntitlementFromDB>) =>
      (args[3] === 'widget_visitor_languages' && !state.planned ? { allowed: false, plan: 'pro', reason: 'feature_not_in_plan' } : real.checkEntitlementFromDB(...args)),
  };
});

const WS = '22222222-2222-4222-8222-222222222222';
const ORIGIN = 'https://shop.example';
db.app_runtime_config = [
  { key: 'call_control_plane', value: { enabled: true, primary_provider: 'livekit' } },
  { key: 'call_livekit_config', value: { enabled: true, api_key: 'k', api_secret: 's', rtc_url: 'wss://lk.example', egress_enabled: false } },
  { key: 'default_storage_provider', value: { provider: 'local' } },
];
db.widget_platform_settings = [{ powered_by_enabled: false }];
db.platform_branding_localized = [];

const config = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };
const { callWidgetRouter } = await import('../../../server/routes/callWidget.js');
const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
const { invalidateCallWidgetBootstrapCache } = await import('../../../server/services/callCenter/bootstrapCache.js');
const { publishCacheInvalidation } = await import('../../../server/lib/cacheBus.js');
const widget = startTestServer('/api/call-widget', callWidgetRouter, config, { origin: ORIGIN });
const panel = startTestServer('/api/call-center', callCenterRouter, config, { authUserId: 'u1' });
afterAll(() => { widget.close(); panel.close(); });

type I18n = { default_locale: string; available_locales: string[]; languages?: Array<{ id: string; name: string; short: string; dir: string; intl: string }> };
function fresh() {
  __resetWidgetConfigCachesForTests();
  invalidateCallWidgetBootstrapCache();
  publishCacheInvalidation(['platform']);
}
async function i18n(): Promise<I18n> {
  fresh();
  const res = await widget.get<{ status: string; config: { i18n: I18n }; i18n?: I18n }>(`/api/call-widget/bootstrap?workspaceId=${WS}`);
  expect(res.status, res.text).toBe(200);
  return (res.body.config.i18n ?? res.body.i18n)!;
}
const offer = (enabled: string[]) => { db.widget_edition_settings = [{ edition: 'international', chat_templates: {}, visitor_languages: { enabled, fallback: null } }]; fresh(); };
const saveWorkspace = (body: object) => { fresh(); return panel.put<Record<string, unknown>>(`/api/call-center/settings?workspaceId=${WS}`, body); };
const savePlatform = (body: object) => { fresh(); return panel.put<Record<string, unknown>>('/api/call-center/admin/platform', body); };

beforeEach(() => {
  state.edition = 'international';
  state.planned = true;
  state.shipped = new Set(['de', 'ar']);
  db.platform_call_center_settings = [{
    singleton: true, call_center_enabled: true, voice_calls_enabled: true, video_calls_enabled: true, callback_requests_enabled: true,
    call_recording_enabled: false, departments_enabled: false, ringback_enabled: false, ringback_mode: 'off', ringback_queue_audio_paths: {},
    widget_default_locale: 'en', widget_available_locales: ['en', 'de', 'ar'], disabled_message: {},
  }];
  db.call_center_settings = [{
    id: 'cc1', workspace_id: WS, enabled: true, public_key: 'cck_x', allowed_domains: ['shop.example'], widget_position: 'right', widget_theme: {},
    display_name: 'Shop', voice_enabled: true, video_enabled: true, callback_enabled: true, recording_enabled: false, pre_call_form_enabled: false,
    pre_call_form_schema: [], offline_behavior: 'show_callback', departments_enabled: false, widget_custom_texts: {}, business_hours: {},
    widget_default_locale: null, widget_enabled_locales: null,
  }];
  offer(['en', 'de', 'ar']);
});

describe('bootstrap', () => {
  it('names the languages it speaks, their direction and number format, once a pack is among them', async () => {
    const out = await i18n();
    expect(out.available_locales).toEqual(['en', 'de', 'ar']);
    expect(out.languages?.map((l) => [l.id, l.name, l.dir])).toEqual([['en', 'English', 'ltr'], ['de', 'Deutsch', 'ltr'], ['ar', 'العربية', 'rtl']]);
    for (const language of out.languages!) expect(language.short && language.intl, language.id).toBeTruthy();
  });

  it('says what it said before while no pack is listed or offered', async () => {
    db.platform_call_center_settings[0].widget_available_locales = ['en', 'tr'];
    expect(await i18n()).toEqual({ default_locale: 'en', available_locales: ['en', 'tr'] });
    db.platform_call_center_settings[0].widget_available_locales = ['en', 'de'];
    offer([]);
    expect(await i18n()).toEqual({ default_locale: 'en', available_locales: ['en'] });
  });

  it('a workspace fixed to a pack speaks it; taken back or not built, it speaks the platform\'s own', async () => {
    Object.assign(db.call_center_settings[0], { widget_default_locale: 'de', widget_enabled_locales: ['de'] });
    expect(await i18n()).toMatchObject({ default_locale: 'de', available_locales: ['de'] });
    state.shipped = new Set(['ar']);
    const after = await i18n();
    expect(after.available_locales).not.toContain('de');
    expect(after.default_locale).toBe('en');
    state.shipped = new Set(['de', 'ar']);
    offer(['en', 'ar']);
    expect((await i18n()).available_locales).not.toContain('de');
  });
});

describe('a language in preview', () => {
  it('is spoken by no call widget and offered in neither list', async () => {
    db.widget_edition_settings = [{ edition: 'international', chat_templates: {}, visitor_languages: { enabled: ['en', 'ar'], preview: ['de'], fallback: null } }];
    Object.assign(db.call_center_settings[0], { widget_default_locale: 'de', widget_enabled_locales: ['de', 'en'] });
    const out = await i18n();
    expect(out).toMatchObject({ default_locale: 'en', available_locales: ['en'] });
    expect(JSON.stringify(out)).not.toContain('de"');
    for (const path of ['/api/call-center/admin/platform', `/api/call-center/settings?workspaceId=${WS}`]) {
      expect((await panel.get<{ pack_languages: Array<{ id: string }> }>(path)).body.pack_languages.map((l) => l.id), path).toEqual(['ar']);
    }
    db.call_center_settings[0].widget_enabled_locales = ['en'];
    db.call_center_settings[0].widget_default_locale = null;
    expect(await saveWorkspace({ widget_enabled_locales: ['de'] })).toMatchObject({ status: 400, body: { error: 'visitor_language_not_offered', id: 'de' } });
    db.platform_call_center_settings[0].widget_available_locales = ['en'];
    expect(await savePlatform({ widget_available_locales: ['en', 'de'] })).toMatchObject({ status: 400, body: { error: 'visitor_language_not_offered', id: 'de' } });
  });
});

describe('a workspace\'s save', () => {
  it('takes a pack the platform lists, in any letter case, and refuses the others by name', async () => {
    const ok = await saveWorkspace({ widget_default_locale: 'DE', widget_enabled_locales: ['en', 'de'] });
    expect(ok.status, ok.text).toBe(200);
    expect(db.call_center_settings[0]).toMatchObject({ widget_default_locale: 'de', widget_enabled_locales: ['en', 'de'] });
    // Offered by the platform's visitor languages, but not in its call settings.
    db.platform_call_center_settings[0].widget_available_locales = ['en', 'de'];
    expect(await saveWorkspace({ widget_enabled_locales: ['ar'] })).toMatchObject({ status: 400, body: { error: 'visitor_language_not_offered', id: 'ar' } });
    expect((await saveWorkspace({ widget_enabled_locales: ['klingon'] })).status).toBe(400);
    expect(db.call_center_settings[0].widget_enabled_locales).toEqual(['en', 'de']);
  });

  it('a stored one taken back never blocks a save; an unknown edition refuses a new pack only', async () => {
    Object.assign(db.call_center_settings[0], { widget_default_locale: 'de', widget_enabled_locales: ['de', 'en'] });
    offer(['en']);
    expect((await saveWorkspace({ widget_default_locale: 'de', widget_enabled_locales: ['de'], display_name: 'New' })).status).toBe(200);
    state.edition = null;
    expect((await saveWorkspace({ widget_default_locale: 'tr' })).status).toBe(200);
    expect((await saveWorkspace({ widget_default_locale: 'ar' })).status).toBe(503);
    expect(db.call_center_settings[0].widget_default_locale).toBe('tr');
  });
});

describe('a plan with everything but the visitor languages', () => {
  const read = async () => { fresh(); return (await panel.get<Record<string, unknown>>(`/api/call-center/settings?workspaceId=${WS}`)).body; };
  const refused = { status: 403, body: { error: 'plan_upgrade_required', denied: ['widget_visitor_languages'] } };

  it('is offered no pack and says why, and takes no new one', async () => {
    expect(await read()).toMatchObject({ pack_languages: [{ id: 'de' }, { id: 'ar' }], pack_languages_locked: false });
    state.planned = false;
    expect(await read()).toMatchObject({ pack_languages: [], pack_languages_locked: true });
    for (const body of [{ widget_enabled_locales: ['en', 'de'] }, { widget_default_locale: 'de' }]) expect(await saveWorkspace(body)).toMatchObject(refused);
    expect(db.call_center_settings[0]).toMatchObject({ widget_default_locale: null, widget_enabled_locales: null });
  });

  it('keeps a stored one: sent back it is taken, another beside it is refused, and it can be taken out', async () => {
    state.planned = false;
    Object.assign(db.call_center_settings[0], { widget_default_locale: 'de', widget_enabled_locales: ['de', 'en'] });
    expect((await saveWorkspace({ widget_default_locale: 'de', widget_enabled_locales: ['de', 'en'], display_name: 'New' })).status).toBe(200);
    expect(await saveWorkspace({ widget_enabled_locales: ['de', 'en', 'ar'] })).toMatchObject(refused);
    expect(db.call_center_settings[0]).toMatchObject({ widget_default_locale: 'de', widget_enabled_locales: ['de', 'en'] });
    expect((await saveWorkspace({ widget_default_locale: 'en', widget_enabled_locales: ['en'] })).status).toBe(200);
    expect(db.call_center_settings[0]).toMatchObject({ widget_default_locale: 'en', widget_enabled_locales: ['en'] });
  });
});

describe('the Super Admin\'s call settings', () => {
  it('list only the offered packs, and both reads name them', async () => {
    offer(['en', 'de']);
    db.platform_call_center_settings[0].widget_available_locales = ['en'];
    expect(await savePlatform({ widget_available_locales: ['en', 'ar'] })).toMatchObject({ status: 400, body: { error: 'visitor_language_not_offered', id: 'ar' } });
    const saved = await savePlatform({ widget_available_locales: ['en', 'de'], widget_default_locale: 'de' });
    expect(saved.status, saved.text).toBe(200);
    expect(db.platform_call_center_settings[0]).toMatchObject({ widget_available_locales: ['en', 'de'], widget_default_locale: 'de' });
    for (const path of ['/api/call-center/admin/platform', `/api/call-center/settings?workspaceId=${WS}`]) {
      const res = await panel.get<{ pack_languages: Array<{ id: string }> }>(path);
      expect(res.status, path).toBe(200);
      expect(res.body.pack_languages, path).toEqual([expect.objectContaining({ id: 'de', name: 'Deutsch', english: 'German', dir: 'ltr' })]);
    }
  });
});
