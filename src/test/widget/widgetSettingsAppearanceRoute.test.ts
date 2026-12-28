/**
 * Widget → Appearance on the server (server/routes/widgetSettings.ts):
 *
 *   - PATCH stores a colour only as #RRGGBB, upper-case, or null ("Brand
 *     colour"); the seeded #3B82F6 is stored as null, the colour the widget
 *     reads it as (W-10); "red", "#12" and the like are refused with 400
 *     naming the field (W-14);
 *   - the widget's language is 'auto' or one language; the legacy logo link
 *     can only be cleared (W-16);
 *   - a visitor language only while the platform offers it (400 naming it),
 *     never `locale`; what is stored already never blocks a save, and en, fa
 *     and tr are saved as before while no list is set up;
 *   - a launcher image is refused (403) without the launcher style's
 *     capability, as the icon is (W-13);
 *   - GET /:workspaceId/welcome says what visitors read while the welcome is
 *     empty and whether the AI agent greets instead (W-07).
 */
import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import http from 'node:http';
import { readFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import express from 'express';
import { VISITOR_WIDGET_PLAN } from './visitorWidgetPlan';

const WS_ID = '66666666-6666-4666-8666-666666666666';
type Row = Record<string, unknown>;
const state = vi.hoisted(() => ({
  settingsRow: {} as Record<string, unknown>,
  features: {} as Record<string, boolean>,
  platformWelcome: null as string | null,
  aiGreets: false,
  aiAnswers: false,
  uploads: 0,
  /** widget_edition_settings.visitor_languages; null: the column is not there (before migration 461). */
  languages: {} as Record<string, unknown> | null,
  edition: 'international' as 'iran' | 'international' | null,
  shipped: new Set<string>(),
}));

vi.mock('../../../server/supabase.js', () => ({
  getServiceClient: () => ({
    from(table: string) {
      const b: Record<string, unknown> = {
        select: () => b,
        eq: () => b,
        update: (patch: Row) => { if (table === 'widget_settings') Object.assign(state.settingsRow, patch); return b; },
        single: async () => ({ data: table === 'widget_settings' ? { ...state.settingsRow } : null, error: null }),
        maybeSingle: async () => (table === 'widget_edition_settings'
          ? (state.languages
            ? { data: { visitor_languages: state.languages, updated_at: null }, error: null }
            : { data: null, error: { code: '42703', message: 'column widget_edition_settings.visitor_languages does not exist' } })
          : { data: table === 'widget_settings' ? { ...state.settingsRow } : null, error: null }),
        then: (ok: (v: unknown) => unknown) => Promise.resolve({ data: [], error: null }).then(ok),
      };
      return b;
    },
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', () => ({
  authorizeWorkspaceAccess: async () => ({ userId: 'owner-1' }),
  requirePlatformAdmin: async () => null,
}));
vi.mock('../../../server/services/platformRegion.js', async (orig) => {
  const real = await orig<typeof import('../../../server/services/platformRegion.js')>();
  return { ...real, getPlatformEdition: async () => { if (!state.edition) throw new real.EditionUnavailableError(); return state.edition; } };
});
vi.mock('../../../server/services/widget/manifest.js', async (orig) => ({
  ...(await orig<object>()),
  visitorLanguageAssets: (id: string) => (state.shipped.has(id) ? { runtime: 'runtime.js', pack: 'pack.js' } : { runtime: null, pack: null }),
}));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({ assertPhoneVerificationSatisfied: async () => {} }));
vi.mock('../../../server/services/phoneVerification/types.js', () => ({ PhoneVerificationError: class extends Error {} }));
vi.mock('../../../server/services/widget/public.js', () => ({ invalidateWorkspaceOriginCache: () => {} }));
vi.mock('../../../server/lib/cacheBus.js', async (orig) => ({ ...(await orig<object>()), publishCacheInvalidation: () => {} }));
vi.mock('../../../server/services/storage/index.js', () => ({
  uploadForOwner: async () => { state.uploads += 1; return { ok: true, key: 'k' }; },
  deleteForOwner: async () => ({ ok: true }),
}));
vi.mock('../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<object>()),
  resolveWidgetEntitlements: async () => ({ features: state.features, maxDomains: 10 }),
  resolveWidgetCapability: async (_c: unknown, _ws: string, key: string) => state.features[key] === true,
}));
vi.mock('../../../server/services/widget/configSnapshot.js', async (orig) => ({
  ...(await orig<object>()),
  getWidgetPlatformSnapshot: async () => ({ widget: { default_welcome_message: state.platformWelcome } }),
  getWorkspaceWidgetSnapshot: async () => ({ aiAgent: { suppressGreeting: state.aiGreets, visitorFacing: state.aiAnswers } }),
}));

const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');
const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: { supabaseUrl: 'x', supabaseAnonKey: 'y', supabaseServiceRoleKey: 'z' } });
  next();
});
app.use(express.json({ limit: '5mb' }));
app.use('/api/widget-settings', widgetSettingsRouter);
const server = http.createServer(app).listen(0);
afterAll(() => { server.close(); });

type Answer = { status: number; body: Record<string, unknown> & { issues?: Array<{ path: string; message: string }>; denied?: string[] } };
function call(method: 'GET' | 'PATCH' | 'POST', path: string, body?: unknown): Promise<Answer> {
  return new Promise((resolveReq, reject) => {
    const payload = body === undefined ? '' : JSON.stringify(body);
    const rq = http.request({
      host: '127.0.0.1', port: (server.address() as AddressInfo).port, path: `/api/widget-settings/${WS_ID}${path}`, method,
      headers: { 'Content-Type': 'application/json', 'Content-Length': String(Buffer.byteLength(payload)) },
    }, (res) => {
      let d = '';
      res.on('data', (c) => (d += c));
      res.on('end', () => { try { resolveReq({ status: res.statusCode || 0, body: d ? JSON.parse(d) : {} }); } catch (e) { reject(e); } });
    });
    rq.on('error', reject);
    if (payload) rq.write(payload);
    rq.end();
  });
}

beforeEach(() => {
  state.settingsRow = { id: 'row-1', workspace_id: WS_ID, primary_color: '#112233', widget_language: 'auto', logo_url: 'https://cdn.example/l.png' };
  state.features = { ...VISITOR_WIDGET_PLAN };
  state.platformWelcome = null;
  state.aiGreets = false;
  state.aiAnswers = false;
  state.uploads = 0;
  state.languages = {};
  state.edition = 'international';
  state.shipped = new Set(['de', 'pt-BR', 'zh-Hans', 'ar']);
});

describe('PATCH primary_color', () => {
  it('a colour is stored #RRGGBB, upper-case; null is "Brand colour"', async () => {
    expect((await call('PATCH', '', { primary_color: '#0ea5e9' })).status).toBe(200);
    expect(state.settingsRow.primary_color).toBe('#0EA5E9');
    expect((await call('PATCH', '', { primary_color: ' #10B981 ' })).status).toBe(200);
    expect(state.settingsRow.primary_color).toBe('#10B981');
    expect((await call('PATCH', '', { primary_color: null })).status).toBe(200);
    expect(state.settingsRow.primary_color).toBeNull();
  });

  it('the seeded #3B82F6 is stored as null, what the widget reads it as', async () => {
    for (const seed of ['#3B82F6', '#3b82f6']) {
      state.settingsRow.primary_color = '#112233';
      expect((await call('PATCH', '', { primary_color: seed })).status).toBe(200);
      expect(state.settingsRow.primary_color, seed).toBeNull();
    }
  });

  it('anything else is refused, naming the field, and nothing is stored', async () => {
    for (const bad of ['red', '#12', '#12345', '#1234567', '12AB3C', 'red;background:url(x)', '']) {
      const res = await call('PATCH', '', { primary_color: bad });
      expect(res.status, bad).toBe(400);
      expect(res.body.issues?.[0]?.path, bad).toBe('primary_color');
    }
    expect(state.settingsRow.primary_color).toBe('#112233');
  });
});

describe('PATCH widget_language and logo_url', () => {
  it('the language: auto or one language', async () => {
    expect((await call('PATCH', '', { widget_language: 'fa' })).status).toBe(200);
    expect(state.settingsRow.widget_language).toBe('fa');
    expect((await call('PATCH', '', { widget_language: 'auto', locale: 'en' })).status).toBe(200);
    expect(state.settingsRow.widget_language).toBe('auto');
    expect((await call('PATCH', '', { widget_language: 'english' })).status).toBe(400);
  });

  it('a language with a region or a script is stored as the registry spells it; the ones offered likewise', async () => {
    state.languages = { enabled: ['en', 'pt-BR', 'zh-Hans', 'de'], fallback: 'en' };
    expect((await call('PATCH', '', { widget_language: 'pt-br' })).status).toBe(200);
    expect(state.settingsRow.widget_language).toBe('pt-BR');
    expect((await call('PATCH', '', { widget_languages: ['zh-hans', 'de', 'DE'] })).status).toBe(200);
    expect(state.settingsRow.widget_languages).toEqual(['zh-Hans', 'de']);
    expect((await call('PATCH', '', { widget_languages: null })).status).toBe(200);
    expect(state.settingsRow.widget_languages).toBeNull();
    for (const bad of [['xx'], [], 'de', [5]]) expect((await call('PATCH', '', { widget_languages: bad })).status, JSON.stringify(bad)).toBe(400);
    expect(state.settingsRow.widget_languages).toBeNull();
  });

  it('with no list set up a language pack is refused by name, and en, fa and tr are saved even while the edition is unknown', async () => {
    const refused = await call('PATCH', '', { widget_language: 'de', primary_color: '#445566' });
    expect(refused).toMatchObject({ status: 400, body: { error: 'visitor_language_not_offered', id: 'de' } });
    expect(state.settingsRow).toMatchObject({ widget_language: 'auto', primary_color: '#112233' });
    expect((await call('PATCH', '', { widget_languages: ['en', 'ar'] })).body).toEqual({ error: 'visitor_language_not_offered', id: 'ar' });
    state.edition = null;
    expect((await call('PATCH', '', { widget_language: 'tr', locale: 'tr' })).status).toBe(200);
    expect((await call('PATCH', '', { widget_language: 'de' })).status).toBe(503);
    expect(state.settingsRow.widget_language).toBe('tr');
  });

  it('with a list, a language outside it is refused, a built-in one too, and so is one this build has no files for', async () => {
    state.languages = { enabled: ['fa', 'de', 'ja'], fallback: 'fa' };
    for (const id of ['en', 'ar', 'ja']) expect((await call('PATCH', '', { widget_language: id })).body, id).toEqual({ error: 'visitor_language_not_offered', id });
    expect((await call('PATCH', '', { widget_languages: ['de', 'tr'] })).body.id).toBe('tr');
    expect((await call('PATCH', '', { widget_language: 'de' })).status).toBe(200);
    expect(state.settingsRow.widget_language).toBe('de');
  });

  it('what is stored already never blocks a save, after the platform took it back too', async () => {
    Object.assign(state.settingsRow, { widget_language: 'de', widget_languages: ['de', 'ar'] });
    state.languages = { enabled: ['en'], fallback: null };
    expect((await call('PATCH', '', { widget_language: 'de', widget_languages: ['ar'], primary_color: '#445566' })).status).toBe(200);
    expect(state.settingsRow).toMatchObject({ widget_languages: ['ar'], primary_color: '#445566' });
    // Stored in the other field is not stored here.
    expect((await call('PATCH', '', { widget_language: 'ar' })).body).toEqual({ error: 'visitor_language_not_offered', id: 'ar' });
  });

  it('before migration 461 a language pack is a 409, and `locale` never takes one', async () => {
    state.languages = null;
    expect(await call('PATCH', '', { widget_language: 'de' })).toMatchObject({ status: 409, body: { error: 'visitor_languages_migration_required' } });
    expect((await call('PATCH', '', { widget_language: 'fa' })).status).toBe(200);
    state.languages = { enabled: ['de'], fallback: null };
    for (const locale of ['de', 'pt-BR', 'zh-CN']) {
      const res = await call('PATCH', '', { locale });
      expect(res.status, locale).toBe(400);
      expect(res.body.issues?.[0].path).toBe('locale');
    }
  });

  it('GET says what the workspace may choose from, in the platform\'s order, and null when that cannot be read', async () => {
    expect((await call('GET', '')).body.visitor_languages).toEqual({ on: false, offered: [], fallback: null });
    state.languages = { enabled: ['ar', 'en', 'ja'], fallback: 'en' };
    expect((await call('GET', '')).body.visitor_languages).toEqual({
      on: true, fallback: 'en',
      offered: [{ id: 'ar', name: 'العربية', english: 'Arabic', dir: 'rtl' }, { id: 'en', name: 'English', english: 'English', dir: 'ltr' }],
    });
    state.edition = null;
    const unreadable = await call('GET', '');
    expect(unreadable.status).toBe(200);
    expect(unreadable.body.visitor_languages).toBeNull();
  });

  it('the legacy logo link can only be cleared', async () => {
    expect((await call('PATCH', '', { logo_url: 'https://evil.example/x.png' })).status).toBe(400);
    expect(state.settingsRow.logo_url).toBe('https://cdn.example/l.png');
    expect((await call('PATCH', '', { logo_url: null })).status).toBe(200);
    expect(state.settingsRow.logo_url).toBeNull();
  });
});

describe('POST /:workspaceId/fab-image', () => {
  const png = { contentType: 'image/png', data: Buffer.from([0x89, 0x50, 0x4e, 0x47]).toString('base64'), fileName: 'fab.png' };

  it('without the launcher style\'s capability: 403, nothing uploaded', async () => {
    state.features = { widget_launcher_icon: false };
    const res = await call('POST', '/fab-image', png);
    expect(res.status).toBe(403);
    expect(res.body).toMatchObject({ error: 'plan_upgrade_required', denied: ['widget_launcher_icon'] });
    expect(state.uploads).toBe(0);
  });
});

describe('GET /:workspaceId/welcome', () => {
  it('a visitor language says its own welcome; one this build has no files for reads English', async () => {
    const pack = JSON.parse(readFileSync('shared/visitorPacks/de.json', 'utf8')) as { server: { welcome: string } };
    expect((await call('GET', '/welcome?locale=de')).body.default_text).toBe(pack.server.welcome);
    expect((await call('GET', '/welcome?locale=ja')).body.default_text).toBe((await call('GET', '/welcome?locale=en')).body.default_text);
  });

  it('the platform\'s default when it wrote one; else the built-in one in the language asked', async () => {
    state.platformWelcome = 'به فروشگاه ما خوش آمدید';
    expect((await call('GET', '/welcome?locale=fa')).body).toEqual({ default_text: 'به فروشگاه ما خوش آمدید', ai_greeting: false, ai_answers: false });
    state.platformWelcome = 'Hello! How can we help you?';
    expect((await call('GET', '/welcome?locale=tr')).body.default_text).toBe('Merhaba! Size nasıl yardımcı olabiliriz?');
    state.platformWelcome = null;
    expect((await call('GET', '/welcome?locale=xx')).body.default_text).toBe('Hello! How can we help you?');
  });

  it('says when the AI agent greets first', async () => {
    state.aiGreets = true;
    expect((await call('GET', '/welcome?locale=en')).body.ai_greeting).toBe(true);
  });

  it('says when the AI agent answers visitors, greeting or not (a topic that names it keeps its label)', async () => {
    state.aiAnswers = true;
    expect((await call('GET', '/welcome?locale=en')).body).toMatchObject({ ai_greeting: false, ai_answers: true });
  });
});
