// @vitest-environment node
/**
 * The plan switches of the visitor-widget work
 * (shared/visitorWidgetPlanKeys.ts; docs/visitor-widget/PLAN_SWITCHES.md).
 * Each one is in the registry, off, in the group the plan editor draws as one
 * section, named in the three languages, on no plan; and the server holds it:
 * with the key the widget or the API has the capability, without it the
 * capability is absent and what turns it on is refused.
 *
 * A key added to the list without a line in ENFORCED does not compile, and a
 * registry key of the group that is not in the list fails here.
 *
 * The keys of the two mails to a visitor give nothing while the platform's
 * switch is off (shared/visitorEmail.ts), and no plan editor offers them:
 * that is held here, and with the switch on in visitorMailPlanKeys.test.ts.
 */
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync, readdirSync } from 'node:fs';
import express from 'express';
import request from 'supertest';
import en from '@/i18n/locales/en';
import fa from '@/i18n/locales/fa';
import tr from '@/i18n/locales/tr';
import { capabilityDescription, capabilityGroupLabel, capabilityLabel } from '@/lib/capability-i18n';
import { listCapabilities } from '../../../server/services/billing/capabilityRegistry';
import { templateHasWithoutKey, VISITOR_MAIL_PLAN_KEYS, VISITOR_WIDGET_PLAN_GROUP, VISITOR_WIDGET_PLAN_KEYS, type VisitorMailPlanKey, type VisitorWidgetPlanKey } from '../../../shared/visitorWidgetPlanKeys';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../../shared/visitorEmail';
import { CONTROL_COLUMNS, CONTROL_SWITCHES, type ControlPart, type PublicControls } from '../../../shared/widgetControls';
import { allowAllRpc, createFakeDb, SHOP_ORIGIN, USER_A, widgetScenarioTables, WS, type FakeDb, type Row } from '../widget/widgetConfigFakeDb';

const holder = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock('@supabase/supabase-js', () => ({
  createClient: () => ({
    from: (t: string) => holder.db.client.from(t),
    rpc: (f: string, a?: Record<string, unknown>) => holder.db.client.rpc(f, a),
  }),
}));
vi.mock('../../../server/lib/workspaceAuth.js', async (orig) => ({
  ...(await orig<object>()),
  authorizeWorkspaceAccess: async () => ({ userId: USER_A, role: 'owner', isAdmin: false }),
}));
// A pack language of this build, without building it.
vi.mock('../../../server/services/widget/manifest.js', async (orig) => ({
  ...(await orig<object>()),
  visitorLanguageAssets: (id: string) => ({ runtime: `runtime-${id}.0a1b2c3d.js`, pack: `runtime-i18n-${id}.0a1b2c3d.js` }),
}));
vi.mock('../../../server/services/phoneVerification/index.js', () => ({ assertPhoneVerificationSatisfied: async () => {} }));

process.env.SUPABASE_SERVICE_ROLE_KEY ||= 'test-service-role-key';
const CONFIG = { supabaseUrl: 'https://x.supabase.co', supabaseServiceRoleKey: 'k', corsOrigins: ['*'] } as never;
const snapshotMod = await import('../../../server/services/widget/configSnapshot.js');
const { clearEntitlementCache } = await import('../../../server/middleware/featureGating.js');
const { invalidatePlatformRegionCache } = await import('../../../server/services/platformRegion.js');
const { widgetSettingsRouter } = await import('../../../server/routes/widgetSettings.js');
const { widgetFormsRouter } = await import('../../../server/routes/widgetForms.js');
const { contentTranslationsRouter } = await import('../../../server/routes/contentTranslations.js');
const { translationRouter } = await import('../../../server/routes/ai-agent/translation.js');
const { answerLanguagesRouter } = await import('../../../server/routes/ai-agent/answerLanguages.js');
const { translationFeature } = await import('../../../server/services/translation/settings.js');
const { planAllowsMultilingualAnswers } = await import('../../../server/services/ai-agent/answerLanguages.js');
const { visitorMailLanguage } = await import('../../../server/services/visitorMailLanguage.js');
const { screenShareGate } = await import('../../../server/services/calls/screenShareGate.js');
const { invalidatePlatformCallCenterCache } = await import('../../../server/services/callCenter/settings.js');

const app = express();
app.use(express.json());
app.use((req, _res, next) => { Object.assign(req, { serverConfig: CONFIG }); next(); });
app.use('/api/widget-settings', widgetSettingsRouter);
app.use('/api/widget-forms', widgetFormsRouter);
app.use('/api/content-translations', contentTranslationsRouter);
app.use('/api/ai-agent', translationRouter, answerLanguagesRouter);

/** Whose platform it is: WebYar's or RESPOK's. */
const EDITIONS = ['iran', 'international'] as const;
const brand: { edition: (typeof EDITIONS)[number] } = { edition: 'international' };

/** Everything is set up, by the workspace and by the Super Admin; the plan has every key but `without`. */
function world(without: VisitorWidgetPlanKey | null, row: Row = {}, templateId = 'default') {
  const tables = widgetScenarioTables({ edition: brand.edition, ai: true, smart: false });
  Object.assign(tables.widget_settings[0], {
    widget_template_id: templateId,
    widget_template_options: {
      queuePlace: true,
      topics: [{ label: 'Orders', icon: 'box' }, { label: 'Visit', icon: 'clock', kind: 'link', booking: true }],
    },
    home_cards: [{ id: 'c1', type: 'contact', title: { en: 'Talk to us' } }],
    booking_url: 'https://book.example.com/visit',
    reply_time_estimate_enabled: true,
    widget_language: 'en',
    widget_languages: null,
    shop_cards_enabled: true,
    shop_cart_enabled: true,
    shop_coupons_enabled: true,
    ticket_mode: 'both',
    ...Object.fromEntries(CONTROL_COLUMNS.map((column) => [column, true])),
    rating_style: 'numbers',
    call_actions_enabled: true,
    call_screen_share_enabled: true,
  }, row);
  tables.platform_call_center_settings = [{ singleton: true, call_center_enabled: true, screen_share_enabled: true }];
  tables.widget_edition_settings = [{
    edition: brand.edition,
    chat_templates: { items: { default: { enabled: true }, intl: { enabled: true } } },
    visitor_languages: { enabled: ['en', 'fa', 'tr', 'de'], fallback: null },
    visitor_mail_languages: true,
    booking_url: null,
  }];
  tables.widget_forms = [{
    id: '11111111-1111-4111-8111-111111111111', workspace_id: WS, placement: 'offline', name: 'Order help', enabled: true, revision: 1, department_id: null,
    document: { title: 'Your order', intro: '', fields: [{ id: 'orderno1', type: 'short_text', label: 'Order number', state: 'required' }] },
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  }];
  tables.widget_flows = [{
    id: FLOW, workspace_id: WS, name: 'Returns', status: 'live', draft: { v: 1, start: '', steps: [] }, draft_version: 2, live_revision: 1,
    created_at: '2026-12-01T00:00:00Z', updated_at: '2026-12-01T00:00:00Z',
  }];
  tables.conversations = [{ id: CHAT, workspace_id: WS, status: 'open', contact_id: null, metadata: {} }];
  Object.assign(tables.ai_agent_settings[0], { multilingual_answers: false, answer_languages: null });
  tables.email_templates = [{ edition: brand.edition, slug: 'visitor_reply_notice', locale: 'de', workspace_id: null, is_active: true }];
  holder.db = createFakeDb(tables, {
    rpc: (fn, args) => (fn === 'check_workspace_entitlement' && unread.on
      ? { data: null, error: { message: 'no answer' } }
      : fn === 'check_workspace_entitlement' && args?._feature === without
      ? { data: { allowed: false, plan: 'pro', reason: 'feature_not_in_plan' }, error: null }
      : allowAllRpc(fn, args)),
  });
  snapshotMod.__resetWidgetConfigCachesForTests();
  clearEntitlementCache();
  invalidatePlatformRegionCache();
  invalidatePlatformCallCenterCache();
}

/** The plan's reads answer with an error. */
const unread = { on: false };

interface Body extends Row { templateOptions?: { topics?: unknown[]; queuePlace?: boolean }; shop?: { products: boolean; cart: boolean; coupons: boolean }; tickets?: { mode: string }; controls?: PublicControls; calls?: { actions: boolean; share: boolean } }
async function configOf(): Promise<Body> {
  const req = { query: {}, headers: { origin: SHOP_ORIGIN }, protocol: 'https', get: () => 'api.test', socket: { remoteAddress: '127.0.0.1' } };
  const out = await snapshotMod.resolveWidgetConfigBody(CONFIG, req as never, WS, { edition: brand.edition, quotaFull: null });
  expect(out.status).toBe(200);
  return out.body as Body;
}
const patch = (body: Row) => request(app).patch(`/api/widget-settings/${WS}`).send(body);

const FLOW = '33333333-3333-4333-8333-333333333333';
const CHAT = '22222222-2222-4222-8222-222222222222';

interface Enforced {
  /** The capability is there: what a visitor's /config, or the feature's own reading of the plan, says. */
  works: () => Promise<boolean>;
  /** What turns it on, and the row it starts from. */
  turnOn?: { from?: Row; ask: () => request.Test };
}

/** One part of what a visitor can do with their chat (shared/widgetControls.ts): its own switch, its own key. */
const control = (part: Exclude<ControlPart, 'reminder'>): Enforced => ({
  works: async () => (await configOf()).controls?.[part] === true,
  turnOn: { from: { [CONTROL_SWITCHES[part].column]: false }, ask: () => patch({ [CONTROL_SWITCHES[part].column]: true }) },
});

const ENFORCED: Record<Exclude<VisitorWidgetPlanKey, VisitorMailPlanKey>, Enforced> = {
  widget_home_cards: {
    works: async () => Array.isArray((await configOf()).homeCards),
    turnOn: { from: { home_cards: [] }, ask: () => patch({ home_cards: [{ id: 'c2', type: 'contact', title: { en: 'Hello' } }] }) },
  },
  widget_quick_topics: {
    works: async () => ((await configOf()).templateOptions?.topics ?? []).length > 0,
    turnOn: { from: { widget_template_options: {} }, ask: () => patch({ widget_template_options: { topics: [{ label: 'Orders', icon: 'box' }] } }) },
  },
  widget_booking_page: {
    works: async () => JSON.stringify(await configOf()).includes('book.example.com'),
    turnOn: { from: { booking_url: null }, ask: () => patch({ booking_url: 'https://book.example.com/other' }) },
  },
  widget_help_search: {
    works: async () => (await configOf()).helpSearch === true,
  },
  widget_reply_estimate: {
    works: async () => 'replyEstimate' in (await configOf()) || (await snapshotMod.getWorkspaceWidgetSnapshot(CONFIG, WS))?.settings?.reply_time_estimate_enabled === true,
    turnOn: { from: { reply_time_estimate_enabled: false }, ask: () => patch({ reply_time_estimate_enabled: true }) },
  },
  widget_queue_place: {
    works: async () => (await configOf()).templateOptions?.queuePlace === true,
    turnOn: { from: { widget_template_options: {} }, ask: () => patch({ widget_template_options: { queuePlace: true } }) },
  },
  advanced_forms: {
    works: async () => !!(await configOf()).forms,
    turnOn: { ask: () => request(app).post(`/api/widget-forms/${WS}`).send({ placement: 'chat', name: 'New', document: { title: 'A', intro: '', fields: [{ id: 'orderno1', type: 'short_text', label: 'Order', state: 'optional' }] } }) },
  },
  visitor_flows: {
    works: async () => !!(await configOf()).flows,
    // Every place that starts a flow holds the key too; the editor's own routes are widgetFlowsRoutes.test.ts'.
    turnOn: { from: { widget_template_options: {} }, ask: () => patch({ widget_template_options: { topics: [{ label: 'Returns', icon: 'box', kind: 'link', flowId: FLOW }] } }) },
  },
  // Each shop key has its own switch; the cart is a product card's button.
  widget_product_cards: {
    works: async () => (await configOf()).shop?.products === true,
    turnOn: { from: { shop_cards_enabled: false }, ask: () => patch({ shop_cards_enabled: true }) },
  },
  widget_cart: {
    works: async () => (await configOf()).shop?.cart === true,
    turnOn: { from: { shop_cart_enabled: false }, ask: () => patch({ shop_cart_enabled: true }) },
  },
  widget_coupons: {
    works: async () => (await configOf()).shop?.coupons === true,
    turnOn: { from: { shop_coupons_enabled: false }, ask: () => patch({ shop_coupons_enabled: true }) },
  },
  widget_tickets: {
    works: async () => (await configOf()).tickets?.mode === 'both',
    turnOn: { from: { ticket_mode: 'off' }, ask: () => patch({ ticket_mode: 'prefer' }) },
  },
  widget_visitor_languages: {
    works: async () => { holder.db.tables.widget_settings[0].widget_language = 'de'; return (await configOf()).locale === 'de'; },
    turnOn: { ask: () => patch({ widget_language: 'de' }) },
  },
  content_translation: {
    works: async () => (await request(app).get(`/api/content-translations/${WS}`)).body.allowed === true,
    turnOn: { ask: () => request(app).put(`/api/content-translations/${WS}/texts`).send({ kind: 'widget_text', item_id: '-', field: 'welcome', language: 'de', text: 'Hallo', source_hash: 'a'.repeat(64), revision: 0 }) },
  },
  ai_message_translation: {
    works: async () => (await translationFeature(CONFIG, WS)) === 'on',
    turnOn: { ask: () => request(app).put('/api/ai-agent/translation/settings').send({ workspace_id: WS, conversation_id: CHAT, enabled: true }) },
  },
  ai_multilingual_answers: {
    works: () => planAllowsMultilingualAnswers(CONFIG, WS),
    turnOn: { ask: () => request(app).put('/api/ai-agent/answer-languages').send({ workspaceId: WS, enabled: true }) },
  },
  // Calls: each with its own switch. What a visitor really gets, the call center and the call itself decide.
  widget_call_actions: {
    works: async () => (await configOf()).calls?.actions === true,
    turnOn: { from: { call_actions_enabled: false }, ask: () => patch({ call_actions_enabled: true }) },
  },
  call_screen_share: {
    // The config a page got, and the answer a call gets when a screen is to be shown.
    works: async () => {
      const [config, call] = [(await configOf()).calls?.share === true, (await screenShareGate(CONFIG, WS)) === null];
      expect(config).toBe(call);
      return call;
    },
    turnOn: { from: { call_screen_share_enabled: false }, ask: () => patch({ call_screen_share_enabled: true }) },
  },
  visitor_mail_languages: {
    works: async () => (await visitorMailLanguage(CONFIG, { workspaceId: WS, slug: 'visitor_reply_notice', candidates: ['de'] })) === 'de',
  },
  widget_chat_menu: control('menu'),
  widget_chat_window: control('window'),
  widget_end_chat: control('end'),
  widget_chat_export: control('export'),
  widget_rating_styles: {
    works: async () => (await configOf()).controls?.rating === 'numbers',
    turnOn: { from: { rating_style: 'auto' }, ask: () => patch({ rating_style: 'numbers' }) },
  },
};
const MAIL_KEYS: readonly string[] = VISITOR_MAIL_PLAN_KEYS;

beforeEach(() => { unread.on = false; brand.edition = 'international'; world(null); });
afterAll(() => { vi.restoreAllMocks(); });

describe('the plan switches of the visitor-widget work', () => {
  const group = listCapabilities().filter((cap) => cap.group === VISITOR_WIDGET_PLAN_GROUP);

  it('are the registry\'s group, in the plan editor\'s order', () => {
    const inOrder = [...group].sort((a, b) => a.sortOrder - b.sortOrder).map((cap) => cap.key);
    expect(inOrder).toEqual([...VISITOR_WIDGET_PLAN_KEYS]);
    expect(new Set((['en', 'fa', 'tr'] as const).map((l) => capabilityGroupLabel(VISITOR_WIDGET_PLAN_GROUP, l))).size).toBe(3);
  });

  it.each([...VISITOR_WIDGET_PLAN_KEYS])('%s: a switch, off, with a name and a line of words in every language', (key) => {
    const cap = group.find((c) => c.key === key)!;
    // The two mails to a visitor are offered on no plan while the platform sends none.
    const offered = !MAIL_KEYS.includes(key) || VISITOR_EMAIL_FEATURES_ENABLED;
    expect(cap).toMatchObject({ type: 'feature', defaultValue: false, planConfigurable: offered, userVisible: offered });
    for (const locale of ['en', 'fa', 'tr'] as const) {
      const words = capabilityDescription(key, locale, cap.description)!;
      expect(words, locale).toBeTruthy();
      expect(words, locale).not.toContain('\n');
      expect(({ en, fa, tr }[locale] as typeof en).billing.plans.feat[key as keyof typeof en.billing.plans.feat], locale).toBeTruthy();
    }
    expect(new Set((['en', 'fa', 'tr'] as const).map((l) => capabilityLabel(key, l))).size).toBe(3);
    expect(new Set((['en', 'fa', 'tr'] as const).map((l) => capabilityDescription(key, l, cap.description))).size).toBe(3);
  });

  it('no migration puts one on a plan', () => {
    for (const file of readdirSync('database/migrations')) {
      const sql = readFileSync(`database/migrations/${file}`, 'utf8').replace(/--.*$/gm, '');
      for (const key of VISITOR_WIDGET_PLAN_KEYS) expect(new RegExp(`["']${key}["']`).test(sql), `${file}: ${key}`).toBe(false);
    }
  });

  describe.each(Object.keys(ENFORCED) as Array<keyof typeof ENFORCED>)('%s is held by the server', (key) => {
    const { works, turnOn } = ENFORCED[key];
    it.each(EDITIONS)('there with the key, absent without it (%s)', async (edition) => {
      brand.edition = edition;
      world(null);
      expect(await works(), 'with it').toBe(true);
      world(key);
      expect(await works(), 'without it').toBe(false);
    });
    if (turnOn) it.each(EDITIONS)('turning it on is refused without the key, and nothing is written (%s)', async (edition) => {
      brand.edition = edition;
      world(null, turnOn.from);
      const allowed = await turnOn.ask();
      expect(allowed.status, JSON.stringify(allowed.body)).not.toBe(403);
      world(key, turnOn.from);
      const refused = await turnOn.ask();
      expect(refused.status, JSON.stringify(refused.body)).toBe(403);
      expect(refused.body.error).toMatch(/plan_upgrade_required|feature_not_available/);
    });
  });

  it.each([...VISITOR_MAIL_PLAN_KEYS])('%s gives nothing and is turned on by nobody while the platform sends visitors no mail', async (key) => {
    expect(VISITOR_EMAIL_FEATURES_ENABLED).toBe(false);
    const { column } = Object.values(CONTROL_SWITCHES).find((s) => s.planKey === key)!;
    expect(JSON.stringify((await configOf()).controls)).not.toMatch(/transcript|reminder/i);
    // What is stored may be sent back or turned off; nothing turns it on, plan or not.
    expect((await patch({ [column]: true })).status).toBe(200);
    expect((await patch({ [column]: false })).status).toBe(200);
    for (const without of [null, key]) {
      world(without, { [column]: false });
      const refused = await patch({ [column]: true });
      expect([refused.status, refused.body.error]).toEqual([403, 'visitor_email_disabled']);
    }
  });

  it('a stored setting outlives the plan\'s "off": re-sent as it is, it is kept, and turning it off is always allowed', async () => {
    const stored = { topics: [{ label: 'Orders', icon: 'box' }], queuePlace: true };
    for (const key of ['widget_quick_topics', 'widget_queue_place'] as const) {
      world(key, { widget_template_options: stored });
      expect((await patch({ widget_template_options: stored })).status, key).toBe(200);
      expect((await patch({ widget_template_options: {} })).status, key).toBe(200);
    }
    world('widget_visitor_languages', { widget_language: 'de', widget_languages: ['de', 'en'] });
    expect((await patch({ widget_language: 'de' })).status).toBe(200);
    expect((await patch({ widget_language: 'auto' })).status).toBe(200);
    world('widget_reply_estimate');
    expect((await patch({ reply_time_estimate_enabled: false })).status).toBe(200);
    world('widget_end_chat');
    expect([(await patch({ end_chat_enabled: true })).status, (await patch({ end_chat_enabled: false })).status]).toEqual([200, 200]);
    world('widget_rating_styles');
    expect((await patch({ rating_style: 'numbers' })).status).toBe(200);
    // Another look is a choice of the plan's; the template's own never is.
    expect((await patch({ rating_style: 'faces' })).body).toMatchObject({ error: 'plan_upgrade_required', denied: ['widget_rating_styles'] });
    expect((await patch({ rating_style: 'auto' })).status).toBe(200);
  });

  it('without quick topics, the plain topics of the templates that always had them stay editable', async () => {
    world('widget_quick_topics', { widget_template_options: {} }, 't1-intl');
    holder.db.tables.widget_edition_settings[0].chat_templates = { items: { 't1-intl': { enabled: true } } };
    expect((await patch({ widget_template_options: { topics: [{ label: 'Orders', icon: 'box' }] } })).status).toBe(200);
    const refused = await patch({ widget_template_options: { topics: [{ label: 'Ask', icon: 'help', kind: 'ai' }] } });
    expect(refused.body).toMatchObject({ error: 'plan_upgrade_required', denied: ['widget_quick_topics'] });
  });

  it('a topic of the Super Admin\'s defaults that acts is no reason to refuse a plain one that was edited', async () => {
    const inherited = [{ label: 'Orders', icon: 'box' }, { label: 'Plans', icon: 'card', kind: 'link', url: 'https://shop.example/plans' }];
    const save = (topics: Row[]) => patch({ widget_template_options: { topics } });
    world('widget_quick_topics', { widget_template_options: {} }, 't1-intl');
    holder.db.tables.widget_edition_settings[0].chat_templates = { items: { 't1-intl': { enabled: true, options: { topics: inherited } } } };
    expect((await save([{ label: 'My orders', icon: 'box' }, inherited[1]])).status).toBe(200);
    holder.db.tables.widget_settings[0].widget_template_options = {};
    // Changed, it is the workspace's own, and that is the plan's.
    expect((await save([inherited[0], { ...inherited[1], url: 'https://shop.example/other' }])).body).toMatchObject({ denied: ['widget_quick_topics'] });
  });

  it('what is stored may be sent back, and a list of it shortened; a new or a changed item is refused', async () => {
    const cards = ['c1', 'c2'].map((id) => ({ id, type: 'contact', title: { en: `Card ${id}` } }));
    world('widget_home_cards', { home_cards: cards });
    const save = async (home_cards: Row[]) => { const r = await patch({ home_cards }); return r.status === 200 ? 200 : r.body.denied; };
    expect(await save(cards)).toBe(200);
    expect(await save([{ ...cards[0], title: { en: 'Other' } }])).toEqual(['widget_home_cards']);
    expect(await save([...cards, { id: 'c3', type: 'contact', title: { en: 'New' } }])).toEqual(['widget_home_cards']);
    expect(await save([cards[1]])).toBe(200);
    expect(await save([])).toBe(200);

    // A card and a topic that start a guided flow are that switch's, whatever else is on.
    const starts = { ...cards[0], flow_id: FLOW };
    const topic = { label: 'Returns', icon: 'box', kind: 'link', flowId: FLOW };
    const topicSave = async (topics: Row[]) => { const r = await patch({ widget_template_options: { topics } }); return r.status === 200 ? 200 : r.body.denied; };
    world('visitor_flows', { home_cards: [starts], widget_template_options: { topics: [topic] } });
    expect([await save([starts]), await topicSave([topic])]).toEqual([200, 200]);
    expect(await save([starts, { ...cards[1], flow_id: FLOW }])).toEqual(['visitor_flows']);
    expect(await save([{ ...starts, flow_id: CHAT }])).toEqual(['visitor_flows']);
    expect(await topicSave([{ ...topic, flowId: CHAT }])).toEqual(['visitor_flows']);
    expect([await save([cards[0]]), await topicSave([{ label: 'Returns', icon: 'box' }])]).toEqual([200, 200]);

    world('widget_booking_page');
    expect((await patch({ booking_url: 'https://book.example.com/visit' })).status).toBe(200);
    expect((await patch({ booking_url: 'https://book.example.com/other' })).body.denied).toEqual(['widget_booking_page']);
    world('widget_reply_estimate');
    expect((await patch({ reply_time_estimate_enabled: true })).status).toBe(200);
    world('widget_visitor_languages', { widget_language: 'de', widget_languages: ['de', 'en'] });
    expect((await patch({ widget_languages: ['de', 'en'] })).status).toBe(200);
  });

  it('a plan that cannot be read opens nothing of it to visitors, and no save', async () => {
    // One that needs neither the chat nor the help center, which close with their own keys.
    const video = { home_cards: [{ id: 'v1', type: 'video', title: { en: 'Tour' }, video_url: 'https://video.example.com/tour.mp4' }] };
    world(null, video);
    const readable = await configOf();
    expect([Array.isArray(readable.homeCards), JSON.stringify(readable).includes('book.example.com')]).toEqual([true, true]);
    world(null, video);
    unread.on = true;
    const body = await configOf();
    expect(body).not.toHaveProperty('homeCards');
    expect(body).not.toHaveProperty('forms');
    expect(body).not.toHaveProperty('flows');
    expect(body).not.toHaveProperty('shop');
    expect(body).not.toHaveProperty('controls');
    expect(body).not.toHaveProperty('calls');
    expect(await screenShareGate(CONFIG, WS)).toBe('entitlements_unavailable');
    expect(body.helpSearch).not.toBe(true);
    expect(JSON.stringify(body)).not.toMatch(/book\.example\.com|queuePlace":true/);
    const save = await patch({ booking_url: 'https://book.example.com/other' });
    expect([save.status, save.body.error]).toEqual([503, 'entitlements_unavailable']);
  });

  it('what a template always did is not offered as something the plan withholds', () => {
    const without = (id: string) => VISITOR_WIDGET_PLAN_KEYS.filter((key) => templateHasWithoutKey(id, key));
    expect(['default', 'intl'].map(without)).toEqual([[], []]);
    expect(['t2', 't2-intl'].map(without)).toEqual([['widget_help_search'], ['widget_help_search']]);
    expect(['t1', 't1-intl'].map(without)).toEqual([['widget_help_search', 'widget_queue_place'], ['widget_help_search', 'widget_queue_place']]);
  });

  it('says where else a switch must be turned on, which template always has it, and which languages are the platform\'s', () => {
    const words = (key: string) => (['en', 'fa', 'tr'] as const).map((l) => capabilityDescription(key, l, group.find((c) => c.key === key)!.description)!);
    const names = { en, fa, tr };
    words('widget_queue_place').forEach((text, i) => {
      const own = names[(['en', 'fa', 'tr'] as const)[i]].widgetCatalog.names;
      for (const id of ['t1', 't1-intl'] as const) expect(text).toContain(own[id]);
    });
    (['en', 'fa', 'tr'] as const).forEach((l, i) => {
      const t = names[l] as typeof en;
      expect(words('widget_help_search')[i]).toContain(t.widgetCatalog.names.default);
      expect(words('ai_multilingual_answers')[i]).toContain(t.aiAgent.menu.behavior);
      expect(words('widget_booking_page')[i]).toContain(capabilityLabel('widget_quick_topics', l));
      expect(words('content_translation')[i]).toContain(capabilityLabel('widget_visitor_languages', l));
      for (const needed of ['commerce', 'commerce_catalog', 'ai_assistant']) expect(words('widget_product_cards')[i]).toContain(capabilityLabel(needed, l));
      expect(words('widget_cart')[i]).toContain(capabilityLabel('widget_product_cards', l));
      expect(words('widget_coupons')[i]).toContain(capabilityLabel('ai_assistant', l));
      expect(words('widget_chat_menu')[i]).toContain(t.widgetCatalog.names.default);
      expect(words('widget_chat_menu')[i]).toContain(capabilityLabel('widget_visitor_languages', l));
      expect(words('widget_rating_reminder')[i]).toContain(capabilityLabel('ai_assistant', l));
      expect(words('widget_call_actions')[i]).toContain(capabilityLabel('call_center', l));
      expect(words('call_screen_share')[i]).toContain(capabilityLabel('voice_video', l));
      expect(words('call_screen_share')[i]).toContain(t.callCenter.adminPage.featureToggles.screenShare);
      for (const key of ['widget_call_actions', 'call_screen_share']) expect(words(key)[i]).toContain(t.widgetPage.tabs.behavior);
    });
  });
});
