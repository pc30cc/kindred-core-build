/**
 * The workspace's own texts on the call widget in the visitor's language
 * (docs/visitor-widget/P2D.md §5.4): GET /bootstrap?locale= and GET /content,
 * on the real router over ./fakeDb.ts. Without a published text of a language
 * the widget speaks, the bootstrap says byte for byte what it said before.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { contentLabelItemId, contentOptionField } from '../../../shared/contentTranslation';
import { db, fakeClient, log, resetLog, type Row } from './fakeDb';
import { startTestServer } from './callWidgetHttp';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';
// `packs`: the plan's visitor languages (`widget_visitor_languages`), beside its translated content.
const state = vi.hoisted(() => ({ allowed: true, packs: true, broken: false }));
const ENTITLED: Record<string, () => boolean> = { content_translation: () => state.allowed, widget_visitor_languages: () => state.packs };
const client = {
  from: (table: string) => {
    if (state.broken && table === 'workspace_content_translations') {
      const failed: object = new Proxy({}, { get: (_t, key) => (key === 'then' ? (done: (r: unknown) => unknown) => Promise.resolve({ data: null, error: { code: 'PGRST205', message: "Could not find the table 'public.workspace_content_translations' in the schema cache" } }).then(done) : () => failed) });
      return failed;
    }
    return fakeClient.from(table);
  },
  rpc: async (fn: string, args?: { _feature?: string }) => {
    const entitled = fn === 'check_workspace_entitlement' ? ENTITLED[args?._feature ?? ''] : undefined;
    if (!entitled) return fakeClient.rpc(fn);
    return { data: entitled() ? { allowed: true, plan: 'pro' } : { allowed: false, plan: 'pro', reason: 'feature_not_in_plan' }, error: null };
  },
};
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/geo/index.js', () => ({ enrichVisitorSessionGeo: async () => {} }));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<object>()), getPlatformEditionOrNull: async () => 'international', getPlatformEdition: async () => 'international',
}));
vi.mock('../../../server/services/widget/manifest.js', async (orig) => ({
  ...(await orig<object>()), visitorLanguageAssets: () => ({ runtime: 'r.js', pack: 'p.js' }),
}));

const WS = '22222222-2222-4222-8222-222222222222';
const SALES = 'aaaaaaaa-0000-4000-8000-000000000001';
const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
db.app_runtime_config = [
  { key: 'call_control_plane', value: { enabled: true, primary_provider: 'livekit' } },
  { key: 'call_livekit_config', value: { enabled: true, api_key: 'k', api_secret: 's', rtc_url: 'wss://lk.example', egress_enabled: false } },
  { key: 'default_storage_provider', value: { provider: 'local' } },
];
db.widget_platform_settings = [{ powered_by_enabled: false }];
db.platform_branding_localized = [];

const config = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };
const { callWidgetRouter } = await import('../../../server/routes/callWidget.js');
const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
const { invalidateCallWidgetBootstrapCache } = await import('../../../server/services/callCenter/bootstrapCache.js');
const { publishCacheInvalidation } = await import('../../../server/lib/cacheBus.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
const server = startTestServer('/api/call-widget', callWidgetRouter, config, { origin: 'https://shop.example' });
const elsewhere = startTestServer('/api/call-widget', callWidgetRouter, config, { origin: 'https://other.example' });
afterAll(() => { server.close(); elsewhere.close(); });

const row = (kind: string, item_id: string, field: string, source: string, text: string | null, extra: Row = {}): Row => ({
  id: `${kind}|${item_id}|${field}|${String(extra.language ?? 'de')}`, workspace_id: WS, kind, item_id, field, language: 'de', published_text: text, published_source_hash: sha(source), ...extra,
});
const CONSENT = 'original consent';
const GERMAN = (): Row[] => [
  row('call_name', '', 'display_name', 'original shop', 'deutsch laden'),
  row('department', SALES, 'name', 'original sales', 'deutsch verkauf'),
  row('call_form', 'topic', 'label', 'original topic', 'deutsch thema'),
  row('call_form', 'topic', contentOptionField(sha('original one')), 'original one', 'deutsch eins'),
  row('call_form', 'note', 'placeholder', 'original hint', 'deutsch hinweis'),
  row('call_text', '', 'talk_now', 'original talk', 'deutsch sprechen'),
  row('call_text', '', 'consent_required', CONSENT, 'deutsch einwilligung'),
  row('call_text', '', 'leave_message', 'original leave', 'ENTWURF', { published_text: null }),
  row('call_name', '', 'display_name', 'original shop', 'VORSCHAU', { language: 'fr' }),
  // Of the chat widget only: no call text, no reason to say more.
  row('topic', contentLabelItemId(sha('x')), 'label', 'x', 'arabisch', { language: 'ar' }),
];

type Content = {
  display_name: string; departments: Record<'voice' | 'video' | 'callback', Array<{ id: string; name: string }>>;
  form: Array<{ id: string; label: string; placeholder?: string; options?: Array<{ value: string; label: string }> }>;
  custom_texts: Record<string, Record<string, string>>;
};
type Boot = { content_languages?: string[]; departments: Content['departments']; config: { display_name: string; pre_call_form_schema: Content['form']; custom_texts: Content['custom_texts'] } };

function fresh() {
  __resetWidgetConfigCachesForTests();
  invalidateCallWidgetBootstrapCache();
  clearEntitlementCache();
  publishCacheInvalidation(['platform']);
}
/** The bootstrap without what differs per visitor. */
const steady = (text: string) => text
  .replace(/"visitor":\{.*?\},"/, '"').replace(/"(session|visitor_credential|visitor_cookie)":"[^"]*"/g, '"$1":""');
async function boot(locale?: string, key = `workspaceId=${WS}`) {
  const res = await server.get<Boot>(`/api/call-widget/bootstrap?${key}${locale === undefined ? '' : `&locale=${locale}`}`);
  expect(res.status, res.text).toBe(200);
  return res;
}
const content = (query: string, from = server) => from.get<Content & { locale: string; error?: string }>(`/api/call-widget/content?${query}`);

beforeEach(() => {
  state.allowed = true;
  state.packs = true;
  state.broken = false;
  db.platform_call_center_settings = [{
    singleton: true, call_center_enabled: true, voice_calls_enabled: true, video_calls_enabled: true, callback_requests_enabled: true,
    call_recording_enabled: true, departments_enabled: true, ringback_enabled: false, ringback_mode: 'off', ringback_queue_audio_paths: {},
    widget_default_locale: 'en', widget_available_locales: ['en', 'de', 'ar', 'tr'], disabled_message: {},
  }];
  db.call_center_settings = [{
    id: 'cc1', workspace_id: WS, enabled: true, public_key: 'cck_x', allowed_domains: ['shop.example'], widget_position: 'right', widget_theme: {},
    display_name: 'original shop', voice_enabled: true, video_enabled: true, callback_enabled: true, recording_enabled: true, recording_consent_required: true,
    pre_call_form_enabled: true, pre_call_form_schema: [
      { id: 'topic', type: 'select', label: 'original topic', required: true, options: ['original one', 'original two'].map((value) => ({ value, label: value })) },
      { id: 'note', type: 'text', label: 'original note', placeholder: 'original hint', required: false },
    ],
    offline_behavior: 'show_callback', departments_enabled: true, allow_visitor_department_choice: true, business_hours: {},
    widget_custom_texts: { tr: { talk_now: 'türkçe talk' }, en: { talk_now: 'original talk', consent_required: CONSENT, leave_message: 'original leave' } },
    widget_default_locale: null, widget_enabled_locales: null,
  }];
  db.workspaces = [{ id: WS, name: 'original workspace' }];
  db.widget_settings = [{ workspace_id: WS, locale: 'en', enabled: true }];
  db.widget_edition_settings = [{ edition: 'international', chat_templates: {}, visitor_languages: { enabled: ['en', 'de', 'ar', 'tr'], preview: ['fr'], fallback: 'en' } }];
  db.workspace_departments = [{ id: SALES, workspace_id: WS, name: 'original sales', enabled: true, cc_voice_enabled: true, cc_video_enabled: true, cc_callback_enabled: true, sort_order: 1 }];
  db.workspace_department_members = [{ department_id: SALES, user_id: 'u1' }];
  db.workspace_members = [{ workspace_id: WS, user_id: 'u1', role: 'agent', created_at: '2026-01-01T00:00:00Z' }];
  db.workspace_content_translations = [];
  fresh();
});

describe('GET /bootstrap', () => {
  it('in German: the owner\'s texts in German, the values that are submitted untouched, and which languages have some', async () => {
    db.workspace_content_translations = GERMAN();
    fresh();
    const { body, text } = await boot('de');
    expect(body.content_languages).toEqual(['de']);
    expect(body.config.display_name).toBe('deutsch laden');
    for (const channel of ['voice', 'video', 'callback'] as const) expect(body.departments[channel].map((d) => [d.id, d.name]), channel).toEqual([[SALES, 'deutsch verkauf']]);
    expect(body.config.pre_call_form_schema.map((f) => [f.id, f.label, f.placeholder])).toEqual([['topic', 'deutsch thema', undefined], ['note', 'original note', 'deutsch hinweis']]);
    expect(body.config.pre_call_form_schema[0].options).toEqual([{ value: 'original one', label: 'deutsch eins' }, { value: 'original two', label: 'original two' }]);
    expect(body.config.custom_texts.de).toEqual({ talk_now: 'deutsch sprechen', consent_required: 'deutsch einwilligung' });
    expect(text).not.toMatch(/ENTWURF|VORSCHAU|arabisch/);
  });

  it('the cached part holds no language: German, then nobody\'s, then German', async () => {
    db.workspace_content_translations = GERMAN();
    fresh();
    const name = async (locale?: string) => (await boot(locale)).body.config.display_name;
    expect([await name('de'), await name(), await name('tr'), await name('fr'), await name('xx'), await name('de')])
      .toEqual(['deutsch laden', 'original shop', 'original shop', 'original shop', 'original shop', 'deutsch laden']);
  });

  it('nobody has picked yet: the widget\'s own language', async () => {
    db.workspace_content_translations = GERMAN();
    db.call_center_settings[0].widget_default_locale = 'de';
    fresh();
    expect((await boot('')).body.config.display_name).toBe('deutsch laden');
    // An offered language without translations is the visitor's: not the default's German.
    expect((await boot('tr')).body.config.display_name).toBe('original shop');
  });

  it('the consent sentence never outlives its original; the owner\'s own German wins', async () => {
    db.workspace_content_translations = GERMAN();
    const texts = db.call_center_settings[0].widget_custom_texts as Record<string, Record<string, string>>;
    texts.en.consent_required = 'another original consent';
    texts.de = { talk_now: 'eigenes sprechen' };
    fresh();
    expect((await boot('de')).body.config.custom_texts.de).toEqual({ talk_now: 'eigenes sprechen' });
  });

  it('says what it said before, byte for byte: no row, the plan without it, only a preview or a language not offered, the table missing', async () => {
    const before = steady((await boot()).text);
    expect(before).not.toContain('content_languages');
    const cases: Array<[string, () => void]> = [
      ['the plan without it', () => { state.allowed = false; db.workspace_content_translations = GERMAN(); }],
      ['the table missing', () => { state.allowed = true; state.broken = true; }],
      ['a preview only', () => { state.broken = false; db.workspace_content_translations = GERMAN().filter((r) => r.language !== 'de'); }],
      ['a draft only', () => { db.workspace_content_translations = GERMAN().filter((r) => r.published_text === null); }],
    ];
    for (const [name, arrange] of cases) {
      arrange();
      fresh();
      for (const locale of [undefined, '', 'de', 'fr']) expect(steady((await boot(locale)).text), `${name}, ${locale}`).toBe(before);
    }
  });

  it('on a plan without visitor languages: the originals, and German is not offered', async () => {
    db.workspace_content_translations = GERMAN();
    state.packs = false;
    fresh();
    const { body, text } = await boot('de');
    expect(body.config.display_name).toBe('original shop');
    expect(text).not.toMatch(/deutsch|content_languages|"de"/);
    expect((await content(`workspaceId=${WS}&locale=de`)).status).toBe(400);
  });

  it('reads the translations with the cached part, never per page view', async () => {
    db.workspace_content_translations = GERMAN();
    fresh();
    resetLog();
    await boot('de');
    const reads = () => log.filter((l) => l === 'select workspace_content_translations').length;
    // Which languages there are, and the German ones.
    expect(reads()).toBe(2);
    await boot('de');
    await boot('en');
    await boot('');
    expect(reads()).toBe(2);
  });
});

describe('GET /content', () => {
  it('the whole of what the workspace wrote, in the language asked for; the originals in one without translations', async () => {
    db.workspace_content_translations = GERMAN();
    fresh();
    for (const locale of ['de', 'en', 'tr']) {
      const { status, body, text } = await content(`workspaceId=${WS}&locale=${locale}`);
      expect(status, text).toBe(200);
      const same = (await boot(locale)).body;
      expect(body, locale).toEqual({ locale, display_name: same.config.display_name, departments: same.departments, form: same.config.pre_call_form_schema, custom_texts: same.config.custom_texts });
    }
    expect((await content('publicKey=cck_x&locale=de')).body.display_name).toBe('deutsch laden');
  });

  it('refuses a language the widget does not speak, an unknown workspace and another site, and knows no visitor', async () => {
    db.workspace_content_translations = GERMAN();
    fresh();
    for (const locale of ['fr', 'xx', '', 'de-AT']) {
      const res = await content(`workspaceId=${WS}&locale=${locale}`);
      expect([res.status, res.body.error], locale).toEqual([400, 'invalid_language']);
    }
    expect((await content(`workspaceId=${WS}`)).status).toBe(400);
    expect((await content('workspaceId=nope&locale=de')).status).toBe(404);
    expect((await content('workspaceId=33333333-3333-4333-8333-333333333333&locale=de')).body.display_name).toBeUndefined();
    expect((await content(`workspaceId=${WS}&locale=de`, elsewhere)).status).toBe(403);
    resetLog();
    expect((await content(`workspaceId=${WS}&locale=de`)).status).toBe(200);
    expect(log.filter((l) => /visitor|contact/.test(l))).toEqual([]);
  });
});
