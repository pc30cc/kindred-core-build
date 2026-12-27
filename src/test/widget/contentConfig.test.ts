// @vitest-environment node
/**
 * The workspace's own texts in the visitor's language on everything the chat
 * widget is given (docs/visitor-widget/P2D.md §5.2-§5.3), through the real
 * routes over the fake database: GET /config, POST /bootstrap, GET
 * /availability and the department list. A German visitor reads the published
 * German and no other language, draft or preview; with the plan key off, no
 * row, or migration 449d missing, every answer is byte for byte what it was.
 */
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createHash } from 'node:crypto';
import { contentLabelItemId } from '../../../shared/contentTranslation';
import { startTestServer } from '../callWidget/callWidgetHttp';
import { allowAllRpc, createFakeDb, SHOP_ORIGIN, USER_A, widgetScenarioTables, WS, type FakeDb, type Row } from './widgetConfigFakeDb';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
const client = () => ({
  from: (t: string) => holder.db.client.from(t),
  rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
});
vi.mock('@supabase/supabase-js', () => ({ createClient: () => client() }));
vi.mock('../../../server/supabase.js', () => ({ getServiceClient: () => client() }));
vi.mock('../../../server/services/widget/manifest.js', async (original) => ({
  ...(await original<object>()),
  visitorLanguageAssets: (id: string) => ({ runtime: `runtime-${id}.0a1b2c3d.js`, pack: `runtime-i18n-${id}.0a1b2c3d.js` }),
}));

process.env.SUPABASE_SERVICE_ROLE_KEY = process.env.SUPABASE_SERVICE_ROLE_KEY || 'test-service-role-key-content';
const config = { supabaseUrl: 'https://x.supabase.co', supabaseAnonKey: 'a', supabaseServiceRoleKey: 'SERVICE_KEY' };
const snapshots = await import('../../../server/services/widget/configSnapshot.js');
const { __resetContentTextsForTests } = await import('../../../server/services/contentTranslation/resolve.js');
const { visitorContentTexts } = await import('../../../server/services/widget/visitorContentTexts.js');
const { smartRuleOpening } = await import('../../../server/services/widget/smartOpening.js');
const { createSessionToken } = await import('../../../server/services/widget/security.js');
const { widgetRouter } = await import('../../../server/routes/widget.js');
const { widgetDepartmentsRouter } = await import('../../../server/routes/widgetDepartments.js');
const widget = startTestServer('/api/widget', widgetRouter, config, { origin: SHOP_ORIGIN });
const departments = startTestServer('/api/widget/departments', widgetDepartmentsRouter, config, { origin: SHOP_ORIGIN });
afterAll(() => { widget.close(); departments.close(); });

const sha = (text: string) => createHash('sha256').update(text, 'utf8').digest('hex');
const byLabel = (label: string) => contentLabelItemId(sha(label));
const SALES = 'aaaaaaaa-0000-4000-8000-000000000001';
const SUPPORT = 'aaaaaaaa-0000-4000-8000-000000000002';

/** Every text the workspace wrote says «original» in English, and which language it is in otherwise. */
const SETTINGS: Row = {
  locale: 'en', widget_language: 'auto',
  welcome_message: 'original welcome', reply_time_text: 'original reply time', placeholder_text: 'original placeholder',
  fab_label: 'original label', fab_icon: 'orb', offline_message: 'original legacy',
  offline_message_localized: { en: 'original offline', tr: 'türkçe offline' },
  availability_labels: { en: { online: 'original on', offline: 'original off' } },
  offline_mode: 'accept_messages', departments_enabled: true, smart_engagement_enabled: true,
  widget_template_id: 't2-intl',
  widget_template_options: {
    topics: [{ label: 'original order', icon: 'truck' }, { label: 'original demo', icon: 'clock', kind: 'link', fallback: 'original ask' }],
    askExamples: ['original question', 'original second'],
  },
  home_cards: [
    { id: 'c1', type: 'contact', title: { en: 'original card', tr: 'türkçe card' }, text: { en: 'original text' } },
    { id: 'c2', type: 'contact', title: { en: 'original second card' } },
  ],
};
const RULE = { default_locale: 'en', locales: { en: { title: 'original title', body: 'Hello {{workspace.name}} original', cta_label: 'original cta' }, tr: { title: 'türkçe title', body: 'türkçe body', cta_label: '' } } };

const row = (kind: string, item_id: string, field: string, source: string, text: string | null, extra: Row = {}): Row => ({
  id: `${kind}-${item_id}-${field}-${String(extra.language ?? 'de')}`, workspace_id: WS, kind, item_id, field, language: 'de',
  published_text: text, published_source_hash: text === null ? null : sha(source), draft_text: null, ...extra,
});
const GERMAN: Row[] = [
  row('widget_text', '', 'welcome', 'original welcome', 'deutsch willkommen'),
  row('widget_text', '', 'reply_time', 'original reply time', 'deutsch antwortzeit'),
  row('widget_text', '', 'placeholder', 'original placeholder', 'deutsch platzhalter'),
  row('widget_text', '', 'launcher_label', 'original label', 'deutsch knopf'),
  row('widget_text', '', 'offline', 'original offline', 'deutsch abwesend'),
  row('widget_text', '', 'label_online', 'original on', 'deutsch online'),
  row('widget_text', '', 'label_offline', 'original off', 'deutsch offline'),
  row('home_card', 'c1', 'title', 'original card', 'deutsch karte'),
  // Translated from an original that has changed since: served until the new one is published.
  row('home_card', 'c1', 'text', 'an older original', 'deutsch text'),
  row('home_card', 'c2', 'title', 'original second card', 'deutsch zweite karte'),
  row('topic', byLabel('original order'), 'label', 'original order', 'deutsch bestellung'),
  row('topic', byLabel('original demo'), 'label', 'original demo', 'deutsch vorführung'),
  row('topic', byLabel('original demo'), 'fallback', 'original ask', 'deutsch anfragen'),
  row('ask_example', byLabel('original question'), 'text', 'original question', 'deutsch frage'),
  row('ask_example', byLabel('original second'), 'text', 'original second', 'deutsch zweite'),
  row('smart_rule', 'rule-live', 'title', 'original title', 'deutsch titel'),
  row('smart_rule', 'rule-live', 'body', 'Hello {{workspace.name}} original', 'deutsch {{workspace.name}} <b>text</b>'),
  row('smart_rule', 'rule-live', 'cta', 'original cta', 'deutsch los'),
  row('ai_text', '', 'handoff_prechat', 'Leave your details', 'deutsch angaben'),
  row('department', SALES, 'name', 'original sales', 'deutsch verkauf'),
  // Nobody's text yet, in a language in preview, and another workspace's.
  row('department', SUPPORT, 'name', 'original support', null, { draft_text: 'ENTWURF' }),
  row('widget_text', '', 'welcome', 'original welcome', 'VORSCHAU', { language: 'fr' }),
  row('department', SALES, 'name', 'original sales', 'VORSCHAU', { language: 'fr' }),
  row('widget_text', '', 'welcome', 'original welcome', 'FREMD', { workspace_id: '00000000-0000-4000-8000-000000000009', id: 'x' }),
];

/** Two minutes on per test: the limiter counts a minute. */
let now = Date.parse('2026-10-17T10:00:00Z');
let denied: string[] = [];

function setUp(translations: Row[] | null, opts: { settings?: Row; failing?: boolean; rule?: unknown } = {}): void {
  const tables = widgetScenarioTables({ edition: 'international', ai: true, smart: true }) as Record<string, Row[]>;
  Object.assign(tables.widget_settings[0], SETTINGS, opts.settings);
  tables.widget_edition_settings = [{ edition: 'international', chat_templates: { items: { t2: { enabled: true }, 't2-intl': { enabled: true } } }, visitor_languages: { enabled: ['en', 'de', 'tr'], preview: ['fr'], fallback: 'en' } }];
  tables.widget_smart_rules = tables.widget_smart_rules.slice(0, 1).map((r) => ({ ...r, published_content_config: opts.rule ?? RULE, published_presentation_config: { mode: 'chat_message', action: 'open_chat' } }));
  tables.workspace_departments = [[SALES, 'original sales'], [SUPPORT, 'original support']].map(([id, name], i) => ({
    id, workspace_id: WS, name, enabled: true, chat_enabled: true, audio_enabled: false, video_enabled: false, sort_order: i, created_at: '2026-01-01T00:00:00Z',
  }));
  tables.workspace_department_members = [SALES, SUPPORT].map((department_id) => ({ department_id, user_id: USER_A }));
  if (translations) tables.workspace_content_translations = translations;
  holder.db = createFakeDb(tables, {
    failingTables: opts.failing ? new Set(['workspace_content_translations']) : undefined,
    rpc: (fn, args) => (fn === 'check_workspace_entitlement' && denied.includes(String(args?._feature))
      ? { data: { allowed: false, plan: 'pro', reason: 'feature_not_in_plan' }, error: null } : allowAllRpc(fn, args)),
  });
}
async function forget(): Promise<void> {
  snapshots.__resetWidgetConfigCachesForTests();
  __resetContentTextsForTests();
  (await import('../../../server/middleware/featureGating.js')).clearEntitlementCache();
  (await import('../../../server/services/platformRegion.js')).invalidatePlatformRegionCache();
  (await import('../../../server/services/ai-agent/platformSettings.js')).__resetPlatformAiAgentSettingsCache();
}

type Config = {
  locale: string; welcomeMessage: string; replyTimeText: string; placeholderText: string; offlineMessage: string; fab: { label: string };
  availability: { offline_message: string; labels: { online: string; offline: string } };
  homeCards: Array<{ id: string; title: string; text?: string }>;
  templateOptions: { topics: Array<{ label: string; url?: string }>; askExamples: string[] };
  smart: { rules: Array<{ id: string; content_config: { default_locale: string; locales: Record<string, { title: string; body: string; cta_label: string }> } }> };
  aiAgent: { handoffPrechatMessageLocalized: Record<string, string> };
};
const ask = async <T>(server: typeof widget, path: string) => {
  const res = await server.get<T>(path, { 'x-widget-token': createSessionToken(WS, SHOP_ORIGIN) });
  expect(res.status, res.text).toBe(200);
  return res;
};
const configIn = (language: string) => ask<Config>(widget, `/api/widget/config?workspaceId=${WS}&ui_language=${language}`);
const listIn = (locale: string) => ask<{ mode: string; visible_departments: Array<{ id: string; name: string }> }>(departments, `/api/widget/departments/visible?workspaceId=${WS}&channel=chat${locale}`);
const availabilityIn = (locale: string) => ask<{ offline_message: string; labels: { online: string; offline: string } }>(widget, `/api/widget/availability?workspaceId=${WS}${locale}`);
const bootstrapIn = async (language: string) => {
  const res = await widget.post<{ availability: unknown; config?: Config }>('/api/widget/bootstrap', { workspace_id: WS, session_key: 's-1', locale: language, ui_language: language, features: ['config'] }, { 'accept-language': language });
  expect(res.status, res.text).toBe(200);
  return res;
};

beforeEach(async () => {
  denied = [];
  vi.useFakeTimers({ toFake: ['Date'], now: (now += 120_000) });
  await forget();
});
afterEach(() => { vi.useRealTimers(); });

describe('a German visitor', () => {
  it('reads every text of the workspace in German', async () => {
    setUp(GERMAN);
    const { body } = await configIn('de');
    expect(body).toMatchObject({
      locale: 'de', welcomeMessage: 'deutsch willkommen', replyTimeText: 'deutsch antwortzeit', placeholderText: 'deutsch platzhalter',
      offlineMessage: 'deutsch abwesend', fab: { label: 'deutsch knopf' },
      availability: { offline_message: 'deutsch abwesend', labels: { online: 'deutsch online', offline: 'deutsch offline' } },
      aiAgent: { handoffPrechatMessageLocalized: { de: 'deutsch angaben' } },
    });
    expect(body.homeCards.map((c) => [c.id, c.title, c.text])).toEqual([['c1', 'deutsch karte', 'deutsch text'], ['c2', 'deutsch zweite karte', undefined]]);
    // The second has no page yet: its other label.
    expect(body.templateOptions.topics.map((t) => t.label)).toEqual(['deutsch bestellung', 'deutsch anfragen']);
    expect(body.templateOptions.askExamples).toEqual(['deutsch frage', 'deutsch zweite']);
    expect(body.smart.rules.map((r) => r.content_config)).toEqual([
      { default_locale: 'de', locales: { de: { title: 'deutsch titel', body: 'deutsch {{workspace.name}} text', cta_label: 'deutsch los' } } },
    ]);
  });

  it('a rule written in neither the workspace\'s language: its translation is held against the words of the rule\'s own language', async () => {
    const said = (off: string) => ({ title: off, body: '', cta_label: '' });
    const rule = { default_locale: 'tr', locales: { en: said('10% off today'), tr: said('Bugün %20 indirim') } };
    // Made from an older Turkish line that said 20 % too; the English one says something else.
    setUp([row('smart_rule', 'rule-live', 'title', 'Bu hafta %20 indirim', 'Heute 20 % Rabatt')], { settings: { locale: 'fr' }, rule });
    const { body } = await configIn('de');
    expect(body.smart.rules.map((r) => r.content_config.locales.de?.title)).toEqual(['Heute 20 % Rabatt']);
  });

  it('is given no other language, draft or preview, in any answer', async () => {
    setUp(GERMAN);
    const answers = [(await configIn('de')).text, (await availabilityIn('&locale=de')).text, (await bootstrapIn('de')).text];
    for (const text of answers) {
      expect(text).toContain('deutsch');
      expect(text).not.toMatch(/original|türkçe|VORSCHAU|ENTWURF|FREMD/);
    }
    const list = await listIn('&locale=de');
    // A department without a translation keeps its name.
    expect(list.body.visible_departments.map((d) => d.name)).toEqual(['deutsch verkauf', 'original support']);
    expect(list.text).not.toMatch(/VORSCHAU|ENTWURF/);
  });

  it('a language in preview, unknown or badly written is answered with the originals', async () => {
    setUp(null);
    const before = { list: (await listIn('')).text, availability: (await availabilityIn('&locale=fr')).text };
    await forget();
    setUp(GERMAN);
    for (const asked of ['', '&locale=fr', '&locale=xx', '&locale=de-AT', '&locale[]=de']) expect((await listIn(asked)).text, asked).toBe(before.list);
    expect((await availabilityIn('&locale=fr')).text).toBe(before.availability);
    expect((await configIn('fr')).text).not.toMatch(/deutsch|VORSCHAU/);
  });

  it('the thread opens with the very words the smart message showed', async () => {
    setUp(GERMAN);
    const snap = await snapshots.getWorkspaceWidgetSnapshot(config as never, WS);
    const opening = async (locale: string) => smartRuleOpening(snap, 'rule-live', locale, { workspaceName: 'Acme Store' }, await visitorContentTexts(config as never, WS, locale, snap.entitlements));
    expect((await opening('de'))!.text).toContain('deutsch Acme Store text');
    expect((await opening('de'))!.text).not.toContain('original');
    expect((await opening('fr'))!.text).toContain('Hello Acme Store original');
  });
});

describe('an original that changed since it was translated', () => {
  const PRICE = 'Free delivery from $50';
  const german = [row('widget_text', '', 'welcome', PRICE, 'Kostenlose Lieferung ab 50 $'), row('smart_rule', 'rule-live', 'body', PRICE, 'Kostenlose Lieferung ab 50 $')];
  const saying = (text: string) => ({ settings: { welcome_message: text }, rule: { default_locale: 'en', locales: { en: { title: '', body: text, cta_label: '' } } } });
  const read = async () => {
    const { body } = await configIn('de');
    return [body.welcomeMessage, Object.values(body.smart.rules[0].content_config.locales)[0].body];
  };

  it('in other words goes on in German; with another price in it German visitors read the original', async () => {
    setUp(german, saying('Delivery is free from $50 on'));
    expect(await read()).toEqual(['Kostenlose Lieferung ab 50 $', 'Kostenlose Lieferung ab 50 $']);
    await forget();
    setUp(german, saying('Free delivery from $75'));
    expect(await read()).toEqual(['Free delivery from $75', 'Free delivery from $75']);
  });

  it('is held against the words it was translated from, the ones in the workspace\'s own language, wherever they stand in the list', async () => {
    const maps = (closes: string) => ({
      settings: {
        offline_message: null, offline_message_localized: { tr: 'Saat 10:00\'da açılıyoruz', en: closes },
        availability_labels: { tr: { online: 'Buradayız', offline: '10:00' }, en: { online: 'Here', offline: closes } },
        home_cards: [{ id: 'c1', type: 'contact', title: { tr: 'Saat 10:00', en: closes } }],
      },
      rule: { default_locale: 'tr', locales: { tr: { title: '10:00', body: 'Saat 10:00', cta_label: '' }, en: { title: closes, body: closes, cta_label: '' } } },
    });
    const from = 'Back at 9:00';
    const text = 'Ab 9:00 Uhr wieder da';
    const rows = [['widget_text', '', 'offline'], ['widget_text', '', 'label_offline'], ['home_card', 'c1', 'title'], ['smart_rule', 'rule-live', 'title'], ['smart_rule', 'rule-live', 'body']]
      .map(([kind, item, field]) => row(kind, item, field, from, text));
    const all = async () => {
      const { body } = await configIn('de');
      const rule = body.smart.rules[0].content_config;
      return [body.offlineMessage, body.availability.labels.offline, body.homeCards[0].title, rule.locales.de?.title, rule.locales.de?.body];
    };
    setUp(rows, maps('We are back at 9:00'));
    expect(await all()).toEqual([text, text, text, text, text]);
    await forget();
    setUp(rows, maps('We are back at 8:00'));
    expect((await all()).filter((said) => said === text)).toEqual([]);
  });
});

describe('a widget fixed to one language', () => {
  it('gives every answer in it, though the automatic list the workspace had before leaves it out', async () => {
    setUp(GERMAN, { settings: { widget_language: 'de', widget_languages: ['en', 'tr'] } });
    expect((await configIn('en')).body).toMatchObject({ locale: 'de', welcomeMessage: 'deutsch willkommen' });
    expect((await availabilityIn('&locale=de')).body).toMatchObject({ availability: { offline_message: 'deutsch abwesend', labels: { online: 'deutsch online' } } });
    expect((await listIn('&locale=de')).body.visible_departments[0].name).toBe('deutsch verkauf');
    expect((await visitorContentTexts(config as never, WS, 'de', (await snapshots.getWorkspaceWidgetSnapshot(config as never, WS)).entitlements)).language).toBe('de');
  });

  it('while it follows the visitor, the list decides', async () => {
    setUp(GERMAN, { settings: { widget_language: 'auto', widget_languages: ['en', 'tr'] } });
    for (const { text } of [await configIn('de'), await availabilityIn('&locale=de'), await listIn('&locale=de')]) expect(text).not.toContain('deutsch');
  });
});

describe('what the owner wrote in the language itself wins', () => {
  it('for the maps of its own screens, field by field in a rule', async () => {
    setUp(GERMAN, {
      settings: { offline_message_localized: { en: 'original offline', de: 'eigene Nachricht' }, availability_labels: { en: { online: 'original on', offline: 'original off' }, de: { online: 'eigenes Online' } } },
      rule: { default_locale: 'en', locales: { ...RULE.locales, de: { title: 'eigener Titel', body: 'eigener Text', cta_label: '' } } },
    });
    const { body } = await configIn('de');
    expect(body.availability).toMatchObject({ offline_message: 'eigene Nachricht', labels: { online: 'eigenes Online', offline: 'deutsch offline' } });
    expect(body.smart.rules[0].content_config.locales).toEqual({ de: { title: 'eigener Titel', body: 'eigener Text', cta_label: 'deutsch los' } });
  });

  it('the exact language only: a Turkish visitor reads the owner\'s Turkish card, not the translation of the English one', async () => {
    setUp([...GERMAN, row('home_card', 'c1', 'title', 'original card', 'çeviri', { language: 'tr' }), row('home_card', 'c1', 'text', 'original text', 'çeviri metin', { language: 'tr' })]);
    expect((await configIn('tr')).body.homeCards[0]).toMatchObject({ title: 'türkçe card', text: 'çeviri metin' });
  });

  it('a topic whose translation reads as another topic does keeps its own label, so that a press opens the right one', async () => {
    setUp([...GERMAN.filter((r) => r.kind !== 'topic'),
      row('topic', byLabel('original order'), 'label', 'original order', 'deutsch gleich'),
      row('topic', byLabel('original demo'), 'label', 'original demo', 'deutsch gleich'),
    ], { settings: { widget_template_options: { topics: [{ label: 'original order', icon: 'truck' }, { label: 'original demo', icon: 'clock' }] } } });
    expect((await configIn('de')).body.templateOptions.topics.map((t) => t.label)).toEqual(['deutsch gleich', 'original demo']);
  });

  it('nothing appears where the original is empty or switched off', async () => {
    setUp(GERMAN, { settings: { welcome_message: null, reply_time_text: '', placeholder_text: null, fab_label: '', offline_message: null, offline_message_localized: {}, home_cards: [], availability_labels: {} } });
    const { text, body } = await configIn('de');
    expect(body.replyTimeText).toBe('');
    expect(body.fab.label).toBe('');
    for (const word of ['willkommen', 'antwortzeit', 'platzhalter', 'knopf', 'abwesend', 'karte', 'deutsch online']) expect(text, word).not.toContain(word);
  });
});

describe('off changes nothing', () => {
  const everything = async (language: string) => {
    const { body } = await bootstrapIn(language);
    return JSON.stringify([
      (await configIn(language)).text, body.availability, body.config ?? null, (await availabilityIn(`&locale=${language}`)).text, (await listIn(`&locale=${language}`)).text,
    ]);
  };
  it.each(['de', 'en', 'tr'])('%s: the plan without it, no row, a failed read and a missing table answer the same bytes', async (language) => {
    setUp([]);
    const empty = await everything(language);
    for (const [name, arrange] of [
      ['the plan without it', () => { denied = ['content_translation']; setUp(GERMAN); }],
      ['a failed read', () => { denied = []; setUp(GERMAN, { failing: true }); }],
      ['only other languages', () => setUp(GERMAN.filter((r) => r.language === 'fr'))],
    ] as const) {
      await forget();
      arrange();
      const warned = vi.spyOn(console, 'warn').mockImplementation(() => {});
      expect(await everything(language), name).toBe(empty);
      warned.mockRestore();
    }
    if (language !== 'de') { await forget(); setUp(GERMAN); expect(await everything(language), 'texts in German only').toBe(empty); }
  });

  it('costs one read per workspace and language while the cache is cold, and none with the plan off', async () => {
    setUp(GERMAN);
    const reads = () => holder.db.calls.log.filter((c) => c === 'from:workspace_content_translations').length;
    for (let i = 0; i < 3; i++) await configIn('de');
    await availabilityIn('&locale=de');
    await listIn('&locale=de');
    expect(reads()).toBe(1);
    await forget();
    denied = ['content_translation'];
    setUp(GERMAN);
    await configIn('de');
    await listIn('&locale=de');
    expect(reads()).toBe(0);
  });
});
