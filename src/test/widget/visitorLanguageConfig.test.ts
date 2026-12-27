/**
 * GET /config once the Super Admin has set visitor languages up: which
 * language the body speaks, `config.language`, the pack language's runtime
 * and words, and that nothing of it is there otherwise
 * (server/services/widget/configSnapshot.ts, visitorLanguages.ts).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import type { Request } from 'express';
import { createFakeDb, allowAllRpc, widgetScenarioTables, WS, type FakeDb } from './widgetConfigFakeDb';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb, shipped: new Set<string>() }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => holder.db.client.from(t),
    rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
  }),
}));
vi.mock('../../../server/services/widget/manifest.js', async (original) => {
  const real = await original<typeof import('../../../server/services/widget/manifest')>();
  return {
    ...real,
    visitorLanguageAssets: (id: string) => ({
      runtime: holder.shipped.has(id) ? `runtime-${id.toLowerCase()}.0a1b2c3d.js` : null,
      pack: holder.shipped.has(id) ? `runtime-i18n-${id.toLowerCase()}.0a1b2c3d.js` : null,
    }),
  };
});
// The packs' files are the translators'; these are two small ones of the same shape.
vi.mock('node:fs', async (original) => {
  const real = await original<typeof import('node:fs')>();
  const pack = (id: string) => JSON.stringify({
    core: { operator: `${id} operator` },
    loader: { openChat: `${id} open` },
    server: { launcher: `${id} launcher`, welcome: `${id} welcome`, pill: '', availOnline: `${id} online`, availOffline: `${id} offline`, topicContact: `${id} contact` },
  });
  const own = (path: unknown) => /visitorPacks\/(de|pt-br)\.json$/.exec(String(path))?.[1];
  const existsSync = (path: never) => !!own(path) || real.existsSync(path);
  const readFileSync = (path: never, ...rest: never[]) => (own(path) ? pack(own(path)!) : real.readFileSync(path, ...rest));
  return { ...real, existsSync, readFileSync, default: { ...real, existsSync, readFileSync } };
});

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-visitor-language';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'SERVICE_KEY' } as never;
const snapshots = await import('../../../server/services/widget/configSnapshot.js');

type Body = Record<string, unknown> & {
  language?: { id: string; dir: string; intl: string; loader?: Record<string, string>; options?: Array<{ id: string }>; packUrl?: string; styleUrl?: string };
  modules: Record<string, string>; availability: { labels: { online: string; offline: string } };
  teamMembers: Array<{ name: string }>; poweredBy: { text: string } | null;
};

const request = (acceptLanguage?: string, choice?: string) => ({
  query: choice ? { ui_language: choice } : {},
  headers: acceptLanguage ? { 'accept-language': acceptLanguage } : {},
  protocol: 'https',
  get: () => 'api.test',
  socket: { remoteAddress: '127.0.0.1' },
}) as unknown as Request;

async function setUp(edition: 'iran' | 'international', languages: unknown, widget: Record<string, unknown> = {}) {
  const tables = widgetScenarioTables({ edition, ai: false, smart: false, locale: edition === 'iran' ? 'fa' : 'en' });
  Object.assign(tables.widget_settings[0], { widget_language: 'auto', welcome_message: null, launcher_text: null, ...widget });
  (tables as Record<string, unknown[]>).widget_edition_settings = [{ edition, chat_templates: {}, visitor_languages: languages }];
  (tables.profiles ?? []).forEach((p) => { (p as Record<string, unknown>).full_name = ''; });
  holder.db = createFakeDb(tables, { rpc: allowAllRpc });
  snapshots.__resetWidgetConfigCachesForTests();
  (await import('../../../server/middleware/featureGating.js')).clearEntitlementCache();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
  (await import('../../../server/services/ai-agent/platformSettings.js')).__resetPlatformAiAgentSettingsCache();
}
async function body(edition: 'iran' | 'international', acceptLanguage?: string, choice?: string): Promise<Body> {
  const out = await snapshots.resolveWidgetConfigBody(config, request(acceptLanguage, choice), WS, { edition, quotaFull: null });
  expect(out.status).toBe(200);
  return out.body as Body;
}

beforeEach(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date('2026-12-25T10:00:00Z') });
  holder.shipped = new Set(['en', 'fa', 'tr', 'de', 'pt-BR']);
});
afterEach(() => { vi.useRealTimers(); });

describe('nothing set up', () => {
  it.each([['iran', {}], ['international', {}], ['international', { enabled: [] }]] as const)('%s %j: no language key, no module, a pack language is not spoken', async (edition, languages) => {
    await setUp(edition, languages, { widget_languages: ['de'] });
    const out = await body(edition, 'de-DE,de;q=0.9', 'de');
    expect(out.locale).toBe(edition === 'iran' ? 'fa' : 'en');
    expect(out).not.toHaveProperty('language');
    expect(out.modules).not.toHaveProperty('lang');
  });

  it('the bootstrap\'s own availability reads as before for a German browser: the widget\'s English, not the pack\'s words nor the owner\'s English', async () => {
    const own = { en: { online: 'Owner is here', offline: 'Owner is away' } };
    for (const [languages, online] of [[{}, "We're online"], [{ enabled: ['en', 'de'] }, 'de online']] as const) {
      await setUp('international', languages, { availability_labels: own });
      const [snap, platform] = await Promise.all([snapshots.getWorkspaceWidgetSnapshot(config, WS), snapshots.getWidgetPlatformSnapshot(config)]);
      const hint = snapshots.bootstrapLocaleHint(request('de-DE'), 'de-DE', snap, platform, 'international');
      const said = await snapshots.bootstrapAvailability(config, WS, snap, hint, new Date(), null);
      expect(said.labels.online).toBe(online);
      expect(said.labels).not.toHaveProperty('own');
      expect(snapshots.bootstrapLocaleHint(request('en'), 'en-GB', snap, platform, 'international')).toBe(languages && 'enabled' in languages ? 'en' : 'en-GB');
    }
  });
});

describe('set up', () => {
  const list = { enabled: ['en', 'de', 'pt-BR', 'fa'], fallback: 'en' };

  it('a German browser reads German: the runtime, the words the server writes and the loader\'s', async () => {
    await setUp('international', list);
    const out = await body('international', 'de-AT,de;q=0.9,en;q=0.5');
    expect(out).toMatchObject({ locale: 'de', widgetLanguage: 'auto', welcomeMessage: 'de welcome', launcherText: 'de launcher' });
    expect(String(out.runtimeUrl)).toMatch(/\/widget\/runtime-de\.0a1b2c3d\.js$/);
    expect(out.availability.labels).toMatchObject({ online: 'de online', offline: 'de offline' });
    if (out.poweredBy) expect(out.poweredBy.text).toBe('');
    for (const member of out.teamMembers) expect(member.name).toBe('de operator');
    expect(out.language).toMatchObject({ id: 'de', dir: 'ltr', intl: 'de-DE', loader: { openChat: 'de open' } });
    expect(out.language!.options!.map((o) => o.id)).toEqual(list.enabled);
    expect(out.language!.packUrl).toMatch(/runtime-i18n-de\.0a1b2c3d\.js$/);
    expect(out.language!.styleUrl).toMatch(/runtime-lang\b.*\.css/);
    expect(out.modules.lang).toMatch(/runtime-lang\b.*\.js/);
    // Core's own part for it (runtime.js corePart).
    expect(Object.keys(out.modules).filter((name) => name.startsWith('part-'))).toEqual(['part-lang']);
  });

  it('the visitor\'s own pick wins over the browser; one not offered does not', async () => {
    await setUp('international', list);
    expect((await body('international', 'de', 'fa')).language).toMatchObject({ id: 'fa', dir: 'rtl' });
    expect((await body('international', 'de', 'pt-PT')).locale).toBe('pt-BR');
    expect((await body('international', 'de', 'ja')).locale).toBe('de');
    expect((await body('international', 'fa')).language).not.toHaveProperty('loader');
  });

  it('the boot\'s body carries the pick, and wins over a query', async () => {
    await setUp('international', list);
    const boot = Object.assign(request('en', 'fa'), { body: { ui_language: 'de' } });
    const out = await snapshots.resolveWidgetConfigBody(config, boot, WS, { edition: 'international', quotaFull: null });
    expect(out.body).toMatchObject({ locale: 'de', language: { id: 'de' } });
  });

  it('a text of the AI\'s or an e-mail keeps the region\'s languages: the visitor\'s when it is one, else the workspace\'s', async () => {
    await setUp('international', list, { widget_language: 'de' });
    const german = await snapshots.visitorTextLocale(config, WS, 'de', 'de-DE');
    expect(german).toBe('en');
    expect(await snapshots.visitorTextLocale(config, WS, 'pt-BR', 'tr-TR,tr;q=0.9')).toBe(await snapshots.visitorWidgetLocale(config, WS, 'tr-TR,tr;q=0.9'));
    await setUp('iran', { enabled: ['fa', 'de'], fallback: 'fa' });
    for (const asked of ['de', 'en', undefined]) expect(await snapshots.visitorTextLocale(config, WS, asked, 'de-DE'), String(asked)).toBe('fa');
  });

  it('a fixed language: spoken by every visitor, no selector, whatever was picked before', async () => {
    await setUp('international', list, { widget_language: 'pt-BR', widget_languages: ['de'] });
    const out = await body('international', 'de', 'de');
    expect(out).toMatchObject({ locale: 'pt-BR', widgetLanguage: 'pt-BR' });
    expect(out.language).not.toHaveProperty('options');
    expect(out.modules).not.toHaveProperty('lang');
  });

  it('the workspace\'s own list bounds what is offered; one language is no choice', async () => {
    await setUp('international', list, { widget_languages: ['de', 'en'] });
    expect((await body('international', 'fa')).language!.options!.map((o) => o.id)).toEqual(['en', 'de']);
    await setUp('international', list, { widget_languages: ['de'] });
    const one = await body('international', 'fa');
    expect(one.locale).toBe('de');
    expect(one.language).not.toHaveProperty('options');
  });

  it('a language this build does not ship is not offered, and its visitor reads the fallback', async () => {
    holder.shipped = new Set(['en', 'fa', 'tr']);
    await setUp('international', list);
    const out = await body('international', 'de');
    expect(out).toMatchObject({ locale: 'en', language: { id: 'en' } });
    expect(out.language!.options!.map((o) => o.id)).toEqual(['en', 'fa']);
  });

  it('the Iranian edition stays Persian until its list names another', async () => {
    await setUp('iran', { enabled: ['fa'], fallback: 'fa' });
    expect((await body('iran', 'de')).language).toEqual({ id: 'fa', dir: 'rtl', intl: 'fa-IR' });
    await setUp('iran', { enabled: ['fa', 'de'], fallback: 'fa' });
    expect((await body('iran', 'de')).locale).toBe('de');
    expect((await body('iran', 'en')).locale).toBe('fa');
  });

  it('the AI keeps the region\'s languages', async () => {
    await setUp('international', list, { widget_language: 'de' });
    expect(await snapshots.visitorWidgetLocale(config, WS, 'tr,en;q=0.5')).toBe('tr');
    await setUp('international', list);
    expect(await snapshots.visitorWidgetLocale(config, WS, 'de')).toBe('en');
  });

  it('an owner\'s own words stay theirs', async () => {
    await setUp('international', list, { welcome_message: 'Moin!', availability_labels: { de: { online: 'Da' } } });
    const out = await body('international', 'de');
    expect(out.welcomeMessage).toBe('Moin!');
    expect(out.availability.labels).toMatchObject({ online: 'Da', offline: 'de offline' });
  });
});

describe('a language in preview', () => {
  it('is as good as off for every visitor: not offered, not spoken, not asked for, and named nowhere', async () => {
    const answers: string[] = [];
    for (const languages of [{ enabled: ['en', 'fa'], fallback: 'en' }, { enabled: ['en', 'fa'], preview: ['de', 'pt-BR'], fallback: 'en' }]) {
      for (const widget of [{}, { widget_language: 'de' }, { widget_languages: ['de', 'en'] }]) {
        await setUp('international', languages, widget);
        for (const [browser, choice] of [['de-DE', undefined], ['de-DE', 'de'], ['en', 'pt-BR']] as const) {
          const out = await body('international', browser, choice);
          expect(out.locale, JSON.stringify([widget, browser, choice])).toBe('en');
          answers.push(JSON.stringify(out));
        }
        const boot = Object.assign(request('de'), { body: { ui_language: 'de' } });
        answers.push(JSON.stringify((await snapshots.resolveWidgetConfigBody(config, boot, WS, { edition: 'international', quotaFull: null })).body));
      }
    }
    // Byte for byte what a widget without the preview is told.
    const half = answers.length / 2;
    expect(answers.slice(half)).toEqual(answers.slice(0, half));
  });

  it('alone, it leaves the widget as if nothing were set up', async () => {
    for (const edition of ['iran', 'international'] as const) {
      await setUp(edition, {});
      const before = JSON.stringify(await body(edition, 'de', 'de'));
      await setUp(edition, { enabled: [], preview: ['de'], fallback: null });
      expect(JSON.stringify(await body(edition, 'de', 'de')), edition).toBe(before);
    }
  });
});

describe('before migration 461, or with an unreadable list', () => {
  it('the widget is as it was', async () => {
    await setUp('international', { enabled: ['de'] });
    const from = holder.db.client.from;
    for (const error of [
      { code: '42703', message: 'column widget_edition_settings.visitor_languages does not exist' },
      { code: '57014', message: 'canceling statement due to statement timeout' },
    ]) {
      snapshots.__resetWidgetConfigCachesForTests();
      holder.db.client.from = ((table: string) => {
        const query = from(table) as { select: (columns?: string) => unknown };
        if (table !== 'widget_edition_settings') return query;
        const select = query.select.bind(query);
        query.select = (columns?: string) => (/visitor_languages/.test(String(columns)) ? Promise.resolve({ data: null, error }) : select(columns));
        return query;
      }) as typeof from;
      const out = await body('international', 'de');
      expect(out.locale).toBe('en');
      expect(out).not.toHaveProperty('language');
    }
  });
});
