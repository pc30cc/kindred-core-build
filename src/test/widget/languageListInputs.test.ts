/**
 * Every setting that is a list of languages, through its own route
 * (docs/visitor-widget/P2C.md §9): what is stored is always known ids, each
 * once, in the order sent; anything else is refused and what was stored
 * stays. Two of these lists used to keep any text of ten characters, which
 * their readers then dropped: a list of unknown languages turned every one on.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { db, fakeClient, type Row } from '../callWidget/fakeDb';
import { VISITOR_LANGUAGE_IDS } from '../../../shared/visitorLanguages';
import { PANEL_LOCALES } from '../../../shared/panelLanguages';
import { VISITOR_WIDGET_PLAN } from './visitorWidgetPlan';

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key';

/** An upsert on the edition's row, as ON CONFLICT DO UPDATE: the columns of the statement only. */
const client = {
  ...fakeClient,
  rpc: async (fn: string) => (fn === 'get_workspace_role' ? { data: 'owner', error: null } : fakeClient.rpc(fn)),
  from: (table: string) => {
    const query = fakeClient.from(table);
    if (table !== 'widget_edition_settings') return query;
    return Object.assign(query, {
      upsert: (row: Row) => {
        const own = (db[table] ||= []).find((r) => r.edition === row.edition);
        if (own) Object.assign(own, structuredClone(row)); else db[table].push(structuredClone(row));
        return fakeClient.from(table).eq('edition', row.edition);
      },
    });
  },
};
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client }));
vi.mock('../../../server/services/platformRegion.js', async (orig) => ({
  ...(await orig<object>()),
  getPlatformEditionOrNull: async () => 'international',
  getPlatformEdition: async () => 'international',
}));
vi.mock('../../../server/services/widget/manifest.js', async (orig) => ({
  ...(await orig<object>()),
  visitorLanguageAssets: () => ({ runtime: 'r.js', pack: 'p.js' }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<object>()),
  authorizeWorkspaceAccess: async () => ({ userId: 'u1', isAdmin: true, role: 'owner' }),
  requirePlatformAdmin: async () => 'u1',
}));
vi.mock('../../../server/middleware/adminBypass.js', async (orig) => ({ ...(await orig<object>()), isGlobalAdmin: async () => true }));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({ assertPhoneVerificationSatisfied: async () => {} }));
vi.mock('../../../server/services/widget/entitlements.js', async (orig) => ({
  ...(await orig<object>()),
  resolveWidgetEntitlements: async () => ({ features: VISITOR_WIDGET_PLAN, maxDomains: 10 }),
  resolveWidgetCapability: async (_c: unknown, _ws: string, key: string) => VISITOR_WIDGET_PLAN[key] === true,
}));

const { adminVisitorLanguagesRouter } = await import('../../../server/routes/adminVisitorLanguages.js');
const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');
const { callCenterRouter } = await import('../../../server/routes/callCenter.js');
const { adminManagementRouter } = await import('../../../server/routes/adminManagement.js');
const { assistantRouter } = await import('../../../server/routes/ai-agent/assistant.js');

const app = express();
app.use((req, _res, next) => {
  Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'k' }, authUser: { id: 'u1' } });
  next();
});
app.use(express.json());
app.use('/visitor-languages', adminVisitorLanguagesRouter);
app.use('/widget-settings', widgetSettingsRouter);
app.use('/call-center', callCenterRouter);
app.use('/management', adminManagementRouter);
app.use('/ai-agent', assistantRouter);
const server = app.listen(0);
afterAll(() => { server.close(); });

const WS = '22222222-2222-4222-8222-222222222222';
const ALL = [...VISITOR_LANGUAGE_IDS];
const PANEL = [...PANEL_LOCALES];

interface ListInput {
  name: string;
  send(list: unknown): request.Test;
  stored(): unknown;
  /** Every language it takes. */
  known: string[];
}
const INPUTS: ListInput[] = [
  {
    name: 'visitor languages: published',
    send: (enabled) => request(server).put('/visitor-languages').send({ enabled, fallback: null }),
    stored: () => (db.widget_edition_settings[0].visitor_languages as Row).enabled,
    known: ALL,
  },
  {
    name: 'visitor languages: preview',
    send: (preview) => request(server).put('/visitor-languages').send({ enabled: [], preview, fallback: null }),
    stored: () => (db.widget_edition_settings[0].visitor_languages as Row).preview,
    known: ALL,
  },
  {
    name: 'a workspace\'s widget languages',
    send: (widget_languages) => request(server).patch(`/widget-settings/${WS}`).send({ widget_languages }),
    stored: () => db.widget_settings[0].widget_languages,
    known: ALL,
  },
  {
    name: 'the call widget\'s languages, platform',
    send: (widget_available_locales) => request(server).put('/call-center/admin/platform').send({ widget_available_locales }),
    stored: () => db.platform_call_center_settings[0].widget_available_locales,
    known: ALL,
  },
  {
    name: 'the call widget\'s languages, workspace',
    send: (widget_enabled_locales) => request(server).put(`/call-center/settings?workspaceId=${WS}`).send({ widget_enabled_locales }),
    stored: () => db.call_center_settings[0].widget_enabled_locales,
    known: ALL,
  },
  {
    name: 'the panel\'s active languages',
    send: (active_locales) => request(server).put('/management/platform-settings').send({ active_locales }),
    stored: () => db.platform_settings[0].active_locales,
    known: PANEL,
  },
  {
    name: 'the AI\'s languages',
    send: (allowed_locales) => request(server).put('/ai-agent/settings').send({ workspaceId: WS, allowed_locales }),
    stored: () => db.ai_agent_settings[0].allowed_locales,
    known: PANEL,
  },
];

beforeEach(() => {
  for (const table of Object.keys(db)) delete db[table];
  // Every pack offered already, so that only the list's own reading is tested.
  db.widget_edition_settings = [{ edition: 'international', chat_templates: {}, visitor_languages: { enabled: ALL, preview: [], fallback: null } }];
  db.widget_settings = [{ workspace_id: WS, widget_language: 'auto', widget_languages: ['en'] }];
  db.platform_call_center_settings = [{ singleton: true, call_center_enabled: true, widget_default_locale: 'en', widget_available_locales: ALL }];
  db.call_center_settings = [{ id: 'cc1', workspace_id: WS, enabled: true, allowed_domains: [], widget_default_locale: null, widget_enabled_locales: ['en'] }];
  db.platform_settings = [{ id: 'ps1', region_mode: 'multi', active_locales: ['en'], default_locale: 'en' }];
  db.ai_agent_settings = [{ id: 'ai1', workspace_id: WS, enabled: false, mode: 'off', metadata: {}, instructions: {}, allowed_locales: ['en'] }];
});

describe.each(INPUTS)('$name', ({ send, stored, known }) => {
  it('stores what it knows by its exact id, once, in the order sent', async () => {
    const [first, last] = [known[0], known[known.length - 1]];
    const res = await send([last.toUpperCase(), ` ${first} `, last, first]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(stored()).toEqual([last, first]);
  });

  it('takes every language there is, one of them named twice', async () => {
    const res = await send([...known, known[1]]);
    expect(res.status, JSON.stringify(res.body)).toBe(200);
    expect(stored()).toEqual(known);
  });

  it.each([
    ['an unknown language', ['xx']],
    ['an unknown one among known ones', ['en', 'klingon']],
    ['markup', ['<b>']],
    ['a blank', ['en', '  ']],
    ['an invisible direction mark', ['\u202Een']],
    ['a name of an object', ['__proto__']],
    ['a number', ['en', 5]],
    ['a nested list', [['en']]],
    ['a text', 'en'],
    ['an object', { 0: 'en' }],
    ['far too many', Array.from({ length: 61 }, () => 'en')],
  ])('refuses %s and stores nothing', async (_what, list) => {
    const before = structuredClone(stored());
    const res = await send(list);
    expect(res.status, JSON.stringify(res.body)).toBe(400);
    expect(stored()).toEqual(before);
  });
});

it('the panel\'s default language is one of the panel\'s too', async () => {
  for (const bad of ['zz', 'de', '<b>', '']) {
    expect((await request(server).put('/management/platform-settings').send({ default_locale: bad })).status, bad).toBe(400);
  }
  expect(db.platform_settings[0].default_locale).toBe('en');
  expect((await request(server).put('/management/platform-settings').send({ default_locale: 'FA' })).status).toBe(200);
  expect(db.platform_settings[0].default_locale).toBe('fa');
});

it('a language in preview is chosen by no workspace, for its widget or its calls', async () => {
  db.widget_edition_settings[0].visitor_languages = { enabled: ['en', 'fr'], preview: ['de'], fallback: null };
  db.platform_call_center_settings[0].widget_available_locales = ['en', 'de', 'fr'];
  const { __resetWidgetConfigCachesForTests } = await import('../../../server/services/widget/configSnapshot.js');
  __resetWidgetConfigCachesForTests();
  for (const res of [
    await request(server).patch(`/widget-settings/${WS}`).send({ widget_languages: ['de', 'en'] }),
    await request(server).patch(`/widget-settings/${WS}`).send({ widget_language: 'de' }),
    await request(server).put(`/call-center/settings?workspaceId=${WS}`).send({ widget_enabled_locales: ['de'] }),
  ]) expect(res).toMatchObject({ status: 400, body: { error: 'visitor_language_not_offered', id: 'de' } });
  expect((await request(server).patch(`/widget-settings/${WS}`).send({ widget_languages: ['fr', 'en'] })).status).toBe(200);
});
