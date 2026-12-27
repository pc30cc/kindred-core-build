// @vitest-environment node
/**
 * The AI's greeting and its suggested questions in a visitor language
 * (docs/visitor-widget/P2E.md §7), through the real widget routes: what the
 * open chat shows is what the first message stores, in the owner's own words
 * for that language, else the built-in line, and today's language while the
 * feature is off.
 */
import { randomUUID } from 'node:crypto';
import express from 'express';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { createTurnWorld } from './turnWorld';
import type { Held } from './answerMocks';

const w = vi.hoisted(() => ({ world: null, plan: true, published: [] }) as never) as Held;
vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => w.world.client }));
vi.mock('../../../../server/services/ai/index.js', async () => (await import('./answerMocks')).ai(w));
vi.mock('../../../../server/services/ai-agent/embeddings/index.js', async (o) => (await import('./answerMocks')).embeddings(w, o as never));
vi.mock('../../../../server/services/ai-billing/runContext.js', async (o) => (await import('./answerMocks')).billing(w, o as never));
vi.mock('../../../../server/services/ai-agent/settings.js', async (o) => (await import('./answerMocks')).settings(w, o as never));
vi.mock('../../../../server/services/platformRegion.js', async (o) => (await import('./answerMocks')).region(w, o as never));
vi.mock('../../../../server/middleware/featureGating.js', async (o) => (await import('./answerMocks')).plan(w, o as never));
vi.mock('../../../../server/services/widget/configSnapshot.js', async (o) => {
  const mocked = await (await import('./answerMocks')).published(w, o as never);
  return { ...mocked, visitorLanguagePolicyOf: mocked.editionVisitorLanguagePolicy }; // the workspace's plan has every language
});
vi.mock('../../../../server/services/widget/manifest.js', async (o) => ({ ...(await o<object>()), visitorLanguageAssets: () => ({ runtime: 'r.js', pack: 'p.js' }) }));
vi.mock('../../../../server/services/ai-agent/platformGuards.js', () => ({ isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }) }));
vi.mock('../../../../server/services/realtime/publish.js', async (o) => ({ ...(await o<object>()), publishOperatorEvent: async () => ({ ok: true }), publishConversationEvent: async () => ({ ok: true }) }));
const WS = '11111111-1111-4111-8111-111111111111';
type Next = () => void;
const asked = vi.hoisted(() => [] as Array<Record<string, unknown>>);
vi.mock('../../../../server/services/widget/visitorIdentity.js', async (o) => ({ ...(await o<object>()), readVisitorCookie: () => ({ v: '33333333-3333-4333-8333-333333333333' }) }));
vi.mock('../../../../server/services/widget/security.js', async (o) => ({
  ...(await o<object>()),
  enforceWidgetToken: (req: Record<string, unknown>, _res: unknown, next: Next) => { req._widgetWorkspaceId = '11111111-1111-4111-8111-111111111111'; req.visitorId = '33333333-3333-4333-8333-333333333333'; next(); },
  enforceOrigin: (_req: unknown, _res: unknown, next: Next) => next(),
  widgetRateLimit: () => (_req: unknown, _res: unknown, next: Next) => next(),
}));
vi.mock('../../../../server/services/widget/planGate.js', async (o) => ({ ...(await o<object>()), widgetPlanDenied: async () => new Set() }));
vi.mock('../../../../server/services/billing/conversationLimit.js', async (o) => ({
  ...(await o<object>()), enforceMaxConversationsLimit: async () => true, checkMaxConversationsAllowance: async () => ({ allowed: true }),
}));
vi.mock('../../../../server/services/ai-agent/visitorAiSnapshot.js', () => ({
  resolveVisitorAiSnapshot: async () => ({ visitorFacing: true, providerReady: true, introCapable: true, reason: 'ok' }),
}));
vi.mock('../../../../server/services/ai-agent/engine.js', () => ({
  maybeRunAiAssistantAfterVisitorMessage: async (_c: unknown, input: Record<string, unknown>) => { asked.push(input); return { ran: false, action: 'skipped', reason: 'test', runId: 'r' }; },
}));

const { widgetRouter } = await import('../../../../server/routes/widget.js');
const { aiFixedLine } = await import('../../../../server/services/ai-agent/fixedLines.js');
const { __resetContentTextsForTests } = await import('../../../../server/services/contentTranslation/resolve.js');
const { sourceHash } = await import('../../../../server/services/contentTranslation/hash.js');
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: { supabaseUrl: 'https://x.test', supabaseServiceRoleKey: 'k' } }); next(); });
app.use(express.json());
app.use('/api/widget', widgetRouter);

beforeAll(() => { for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {}); });
beforeEach(() => { __resetContentTextsForTests(); asked.length = 0; w.plan = true; w.published = []; });

function world(settings: Record<string, unknown> = {}, tables: Record<string, Array<Record<string, unknown>>> = {}) {
  w.world = createTurnWorld({
    settings: { workspace_id: WS, multilingual_answers: true, agent_name: 'Lumi', ...settings },
    tables: {
      workspaces: [{ id: WS, name: 'Northwind', default_locale: 'tr' }],
      widget_settings: [{ workspace_id: WS, enabled: true, chat_enabled: true, locale: 'tr', widget_language: 'auto' }],
      conversations: [],
      ...tables,
      ai_agent_qna: [
        { id: 'q-tr', workspace_id: WS, enabled: true, locale: 'tr', question: 'Kargo ne zaman gelir?', created_at: '2026-01-01' },
        { id: 'q-de', workspace_id: WS, enabled: true, locale: 'de', question: 'Wann kommt mein Paket?', created_at: '2026-01-02' },
      ],
    },
  });
  w.world.db.rpc = (fn: string, args: Record<string, unknown>) => {
    if (fn !== 'ensure_active_conversation') return { data: null, error: null };
    const id = randomUUID();
    w.world.db.tables.conversations.push({ id, workspace_id: WS, status: 'open', channel: 'widget', metadata: args.p_metadata, contact_id: args.p_contact_id, visitor_session_id: null });
    return { data: [{ id, created: true, matched_by: null }], error: null };
  };
}

/** What the open chat shows, then what the first message leaves in the thread. */
async function greeting(locale: string) {
  const shown = await request(app).post('/api/widget/ai-agent/intro').send({ workspace_id: WS, locale, preview: true }).expect(200);
  const sent = await request(app).post('/api/widget/message').send({
    workspace_id: WS, message: 'Hallo', client_message_id: `local_1_${randomUUID().slice(0, 8)}`, ai_intro: { locale }, ui_language: locale,
  });
  expect(sent.status, sent.text).toBe(200);
  const stored = w.world.db.tables.conversation_messages.filter((m) => m.sender_type === 'ai').map((m) => m.body);
  return { shown: shown.body, stored };
}
const bodyOf = (shown: Record<string, unknown>) => (shown.message as { body?: string } | undefined)?.body ?? shown.body ?? shown.intro_message;

describe('the greeting', () => {
  it.each(['de', 'pt-BR', 'zh-Hans', 'ar'])('%s: the built-in greeting of that language, shown and stored the same', async (id) => {
    world();
    const { shown, stored } = await greeting(id);
    const line = aiFixedLine('introNamed', id).split('{name}').join('Lumi');
    expect(bodyOf(shown)).toBe(line);
    expect(stored).toEqual([line]);
  });

  it('the owner\'s own words for that language come first; their Turkish is never shown to a German visitor', async () => {
    world({ intro_message_localized: { tr: 'Merhaba, ben Lumi.', de: 'Hallo, ich bin Lumi.' } });
    const own = await greeting('de');
    expect(bodyOf(own.shown)).toBe('Hallo, ich bin Lumi.');
    expect(own.stored).toEqual(['Hallo, ich bin Lumi.']);
    world({ intro_message_localized: { tr: 'Merhaba, ben Lumi.' } });
    expect((await greeting('fr')).stored).toEqual([aiFixedLine('introNamed', 'fr').split('{name}').join('Lumi')]);
    world({ intro_message_localized: { tr: 'Merhaba, ben Lumi.' } });
    expect((await greeting('tr')).stored).toEqual(['Merhaba, ben Lumi.']);
  });

  it.each([true, false])('the translation the owner published is the greeting in Turkish too (answers in every language: %s)', async (multilingual_answers) => {
    world({ multilingual_answers, intro_message_localized: { en: 'Hi, I am Lumi.' } }, {
      workspace_content_translations: [{ workspace_id: WS, kind: 'ai_text', item_id: '', field: 'intro', language: 'tr', published_text: 'Selam, ben Lumi.', published_source_hash: sourceHash('Hi, I am Lumi.') }],
    });
    const { shown, stored } = await greeting('tr');
    expect(bodyOf(shown)).toBe('Selam, ben Lumi.');
    expect(stored).toEqual(['Selam, ben Lumi.']);
  });

  it.each([
    ['the switch is off', () => world({ multilingual_answers: false })],
    ['the plan lacks it', () => { world(); w.plan = false; }],
    ['the language is not Published', () => { world(); w.published = ['en', 'tr', 'fr']; }],
    ['the owner did not choose it', () => world({ answer_languages: ['fr'] })],
  ])('%s: today\'s greeting, in the workspace\'s language', async (_name, setUp) => {
    setUp();
    const { shown, stored } = await greeting('de');
    const line = aiFixedLine('introNamed', 'tr').split('{name}').join('Lumi');
    expect(bodyOf(shown)).toBe(line);
    expect(stored).toEqual([line]);
  });
});

describe('the suggested questions', () => {
  const chips = async (locale: string) => ((await request(app).get(`/api/widget/ai-agent/qna-suggestions?workspace_id=${WS}&locale=${locale}`).expect(200)).body.questions as Array<{ id: string }>).map((q) => q.id);

  it('are the visitor\'s own language\'s, else the workspace\'s', async () => {
    world();
    expect(await chips('de')).toEqual(['q-de']);
    expect(await chips('fr')).toEqual(['q-tr']);
    world({ multilingual_answers: false });
    expect(await chips('de')).toEqual(['q-tr']);
  });

  it.each([true, false])('are read in the visitor\'s language once their translation is published (answers in every language: %s)', async (multilingual_answers) => {
    const words = async (locale: string) => ((await request(app).get(`/api/widget/ai-agent/qna-suggestions?workspace_id=${WS}&locale=${locale}`).expect(200)).body.questions as Array<{ question: string }>).map((q) => q.question);
    const french = { workspace_id: WS, kind: 'ai_question', item_id: 'q-tr', field: 'question', language: 'fr', published_text: 'Quand arrive mon colis ?', published_source_hash: sourceHash('Kargo ne zaman gelir?') };
    world({ multilingual_answers }, { workspace_content_translations: [french] });
    expect(await words('fr')).toEqual(['Quand arrive mon colis ?']);
    // Spanish has none: the owner's words.
    expect(await words('es')).toEqual(['Kargo ne zaman gelir?']);
    // Nor has a language the widget no longer offers, or a plan without translations.
    w.published = ['en', 'tr'];
    __resetContentTextsForTests();
    expect(await words('fr')).toEqual(['Kargo ne zaman gelir?']);
    w.published = [];
    w.plan = { without: ['content_translation'] };
    __resetContentTextsForTests();
    expect(await words('fr')).toEqual(['Kargo ne zaman gelir?']);
  });
});

describe('the first message', () => {
  it('tells the AI what language the widget speaks', async () => {
    world({ ai_intro_enabled: false });
    await request(app).post('/api/widget/message').send({ workspace_id: WS, message: 'Hallo', client_message_id: 'local_1_hello', ui_language: 'de' }).expect(200);
    await vi.waitFor(() => expect(asked).toHaveLength(1));
    expect(asked[0]).toMatchObject({ uiLanguage: 'de', question: 'Hallo' });
  });
});
