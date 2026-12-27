// @vitest-environment node
/**
 * The AI outside a visitor's turn while it answers in every language
 * (docs/visitor-widget/P2E.md §7): "Say now", the operator's draft, the
 * Playground and the test cases. Each reads the message once, writes in the
 * right person's language, checks the facts, and is one billing run; with the
 * feature off none of it happens.
 */
import express from 'express';
import request from 'supertest';
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { NOW, createTurnWorld, type KnowledgeArticle, type FakeModel } from './turnWorld';
import { corrects, modelThat, reads, type Held } from './answerMocks';

const w = vi.hoisted(() => ({ world: null, plan: true, published: [] }) as never) as Held;
vi.mock('../../../../server/supabase.js', () => ({ getServiceClient: () => w.world.client }));
vi.mock('../../../../server/services/ai/index.js', async () => (await import('./answerMocks')).ai(w));
vi.mock('../../../../server/services/ai-agent/embeddings/index.js', async (o) => (await import('./answerMocks')).embeddings(w, o as never));
vi.mock('../../../../server/services/ai-billing/runContext.js', async (o) => (await import('./answerMocks')).billing(w, o as never));
vi.mock('../../../../server/services/ai-agent/settings.js', async (o) => (await import('./answerMocks')).settings(w, o as never));
vi.mock('../../../../server/services/platformRegion.js', async (o) => (await import('./answerMocks')).region(w, o as never));
vi.mock('../../../../server/middleware/featureGating.js', async (o) => (await import('./answerMocks')).plan(w, o as never));
vi.mock('../../../../server/services/widget/configSnapshot.js', async (o) => (await import('./answerMocks')).published(w, o as never));
vi.mock('../../../../server/services/ai-agent/platformGuards.js', () => ({ isAutoAnswerAllowedForWorkspace: async () => ({ allowed: true }) }));
vi.mock('../../../../server/services/realtime/publish.js', async (o) => ({ ...(await o<object>()), publishOperatorEvent: async () => ({ ok: true }), publishConversationEvent: async () => ({ ok: true }) }));
vi.mock('../../../../server/routes/ai-agent/shared.js', async (o) => ({
  ...(await o<object>()), authorizeMember: async () => ({ userId: 'op-1', role: 'admin', isAdmin: false }), isOwnerOrAdmin: () => true, requireWorkspace: () => true,
}));

const { operatorAssistRouter } = await import('../../../../server/routes/ai-agent/operatorAssist.js');
const { operatorSayNow } = await import('../../../../server/services/ai-agent/sayNow.js');
const { runPlayground } = await import('../../../../server/services/ai-agent/playground.js');
const { runDryRunTest } = await import('../../../../server/services/ai-agent/testHarness.js');
const { runDryRun } = await import('../../../../server/services/ai-agent/overview.js');
const { invalidateRuntimeConfig } = await import('../../../../server/services/ai-agent/runtimeConfig.js');
const { sourceHash } = await import('../../../../server/services/contentTranslation/hash.js');
const { __resetContentTextsForTests } = await import('../../../../server/services/contentTranslation/resolve.js');
const { __resetKnowledgeLanguagesForTests } = await import('../../../../server/services/ai-agent/knowledgeLanguages.js');

// The operator's route takes real ids only.
const WS = '11111111-1111-4111-8111-111111111111';
const CONVERSATION = '22222222-2222-4222-8222-222222222222';
const CONFIG = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as never;
const app = express();
app.use((req, _res, next) => { Object.assign(req, { serverConfig: CONFIG }); next(); });
app.use(express.json());
app.use('/api/ai-agent', operatorAssistRouter);

const SHIPPING: KnowledgeArticle = {
  id: 'kb-ship', slug: 'shipping', locale: 'en', title: 'Shipping and delivery times', similarity: 0.8,
  content: 'Delivery to Austria takes 4 to 6 days and costs EUR 7.90.',
};
const ASKED = 'Was kostet der Versand nach Österreich und wie lange dauert er?';
const READ = { language: 'de', english: 'What does shipping to Austria cost and how long does it take?', search: { en: 'shipping cost Austria' } };
const TRUE = 'Der Versand nach Österreich kostet EUR 7.90 und dauert 4 bis 6 Tage.';
const WRONG = 'Der Versand nach Österreich dauert in der Regel 4 bis 6 Tage. Er kostet EUR 12.50.';

beforeAll(() => {
  vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});
beforeEach(() => { __resetKnowledgeLanguagesForTests(); w.plan = true; w.published = []; delete w.edition; });

function world(model: FakeModel, options: { settings?: Record<string, unknown>; says?: string; tables?: Record<string, Record<string, unknown>[]> } = {}) {
  w.world = createTurnWorld({
    articles: [SHIPPING], model, history: [{ from: 'visitor', body: options.says ?? ASKED, ui_language: 'de' }],
    settings: { multilingual_answers: true, handoff_on_low_confidence: false, ...options.settings }, tables: options.tables,
  });
  const { tables: rows } = w.world.db;
  for (const name of Object.keys(rows)) rows[name] = JSON.parse(JSON.stringify(rows[name]).replaceAll('"ws-1"', `"${WS}"`).replaceAll('"conv-1"', `"${CONVERSATION}"`));
  w.world.settings.workspace_id = WS;
  Object.assign(w.world.db.tables.conversations[0], { metadata: { ai_state: 'ai_managed', managed_by_ai: true } });
}
const count = () => ({
  read: w.world.requests.filter(reads).length,
  corrected: w.world.requests.filter(corrects).length,
  all: w.world.requests.length,
  runs: w.world.trace.filter((t) => t.run === 'begin').length,
  closed: w.world.trace.filter((t) => t.run === 'settle' || t.run === 'fail').length,
});
const answerPrompt = () => w.world.requests.find((r) => !reads(r) && !corrects(r))!.systemPrompt ?? '';

describe('Say now', () => {
  const say = (body: string) => operatorSayNow(CONFIG, { workspaceId: WS, conversationId: CONVERSATION, operatorId: 'op-1', body });
  const sent = () => w.world.db.tables.conversation_messages.filter((m) => m.sender_type === 'ai').map((m) => m.body);

  it('an operator\'s Persian words reach a German visitor in German, the price as dictated', async () => {
    world(modelThat(READ, TRUE));
    await say('هزینه ارسال EUR 7.90 است و ۴ تا ۶ روز طول می‌کشد');
    expect(sent()).toEqual([TRUE]);
    expect(answerPrompt()).toContain('German (Deutsch)');
    expect(count()).toMatchObject({ runs: 1, closed: 1 });
  });

  it('a price nobody dictated is never sent: the operator is told instead', async () => {
    world(modelThat(READ, 'Der Versand kostet EUR 12.50.', 'Der Versand kostet EUR 13.00.'));
    expect(await say('هزینه ارسال EUR 7.90 است')).toMatchObject({ ok: false, reason: 'llm_failed', detail: 'answer_not_confirmed' });
    expect(sent()).toEqual([]);
    expect(count().corrected).toBe(1);
  });

  it('off: one call, in today\'s language', async () => {
    world(modelThat(READ, 'It costs EUR 12.50.'), { settings: { multilingual_answers: false } });
    await say('it costs EUR 7.90');
    expect(sent()).toEqual(['It costs EUR 12.50.']);
    expect(count().all).toBe(1);
    expect(answerPrompt()).not.toContain('Deutsch');
  });
});

describe('WebYar, a workspace whose own language is English', () => {
  const say = async (visitor: string, multilingual_answers = true, instructions: Record<string, unknown> = {}) => {
    world(modelThat(READ, 'EUR 7.90'), { says: visitor, settings: { multilingual_answers, instructions } });
    w.edition = 'iran';
    w.world.platformLocales = ['fa'];
    delete (w.world.db.tables.conversation_messages[0].metadata as Record<string, unknown>).ui_language;
    await operatorSayNow(CONFIG, { workspaceId: WS, conversationId: CONVERSATION, operatorId: 'op-1', body: 'EUR 7.90' });
    return /OUTPUT LANGUAGE: .*?\((\w+)\)\./.exec(answerPrompt())?.[1];
  };

  it('every visitor language on: what the visitor wrote first, the workspace\'s own when they wrote nothing that says one', async () => {
    expect(await say(ASKED)).toBe('de');
    expect(await say('12345')).toBe('en');
  });

  it('off: the workspace\'s own, whatever they write in', async () => {
    expect(await say(ASKED, false)).toBe('en');
  });

  it('set to answer always in its own: Say now, the draft and the Playground write English to a German visitor, as the AI\'s turn does', async () => {
    const always = { reply_language: 'workspace_default' };
    expect(await say(ASKED, true, always)).toBe('en');
    await request(app).post('/api/ai-agent/operator/suggest-reply').send({ workspaceId: WS, conversationId: CONVERSATION, locale: 'fa' }).expect(200);
    expect(answerPrompt()).not.toContain('German (Deutsch)');
    await runPlayground(CONFIG, { workspaceId: WS, question: ASKED });
    expect(answerPrompt()).not.toContain('German (Deutsch)');
  });
});

describe('the operator\'s draft', () => {
  const draft = async (body: Record<string, unknown> = {}) => (await request(app).post('/api/ai-agent/operator/suggest-reply')
    .send({ workspaceId: WS, conversationId: CONVERSATION, locale: 'tr', ...body }).expect(200)).body as Record<string, unknown>;
  const translated = { conversation_translation_settings: [{ conversation_id: CONVERSATION, workspace_id: WS, enabled: true, visitor_language: 'de' }] };

  it('goes to the visitor as it is: written in theirs, whatever the panel speaks', async () => {
    world(modelThat(READ, TRUE));
    expect(JSON.stringify(await draft())).toContain('EUR 7.90');
    expect(answerPrompt()).toContain('German (Deutsch)');
    expect(count()).toMatchObject({ read: 1, runs: 1, closed: 1 });
  });

  it('with the translation of messages on it is written in the operator\'s reading language, which the send translates', async () => {
    world(modelThat(READ, 'Kargo EUR 7.90 tutar.'), { tables: { ...translated, profiles: [{ id: 'op-1', chat_reading_language: 'tr' }] } });
    await draft();
    expect(answerPrompt()).toContain('Response language: tr (Turkish).');
    expect(answerPrompt()).toContain('The visitor wrote in German (Deutsch). Understand their meaning, but reply only in Turkish.');
  });

  it('translation on but not in the plan: the visitor\'s language again', async () => {
    w.plan = { without: ['ai_message_translation'] };
    world(modelThat(READ, TRUE), { tables: { ...translated, profiles: [{ id: 'op-1', chat_reading_language: 'tr' }] } });
    await draft();
    expect(answerPrompt()).toContain('German (Deutsch)');
  });

  it('a price it made up is written again, then left out, and the operator is told', async () => {
    world(modelThat(READ, WRONG, WRONG));
    const body = await draft();
    expect(JSON.stringify(body)).not.toContain('12.50');
    expect(body).toMatchObject({ answer_check: { regenerated: true, dropped: true, missing: ['money'] } });
    expect(JSON.stringify(body)).toContain('unconfirmed_facts_removed');
    expect(count()).toMatchObject({ corrected: 1, runs: 1 });
  });
});

describe('the Playground', () => {
  const play = (question: string, locale?: string) => runPlayground(CONFIG, { workspaceId: WS, question, locale });

  it('answers as the visitor would be answered, and shows what was understood', async () => {
    world(modelThat(READ, TRUE));
    const result = await play(ASKED, 'en');
    expect(result).toMatchObject({ action: 'answer', answer: TRUE, understanding: { language: 'de', source: 'model' } });
    expect(answerPrompt()).toContain('German (Deutsch)');
    expect(count()).toEqual({ read: 1, corrected: 0, all: 2, runs: 1, closed: 1 });
  });

  it('asked for a person in German with the reading failing: a hand-over, and no answer is written', async () => {
    world(modelThat('fails', TRUE));
    expect(await play('Ich möchte mit einem Menschen sprechen.')).toMatchObject({ action: 'handoff' });
    expect(count().all).toBe(1);
  });

  it('off: today\'s single call', async () => {
    world(modelThat(READ, 'It costs EUR 7.90.'), { settings: { multilingual_answers: false } });
    const result = await play('What does shipping to Austria cost?', 'en');
    expect(result).toMatchObject({ action: 'answer', answer: 'It costs EUR 7.90.' });
    expect(result).not.toHaveProperty('understanding');
    expect(count().read).toBe(0);
  });
});

describe('the dry run of the automations', () => {
  it('a Persian message with a German translation is sent to a German visitor, as in the live chat; without one it is not', async () => {
    const PERSIAN = 'سلام! شمارهٔ سفارشتان را بنویسید.';
    const german = {
      workspace_id: WS, kind: 'ai_trigger', item_id: 'trg-1', field: 'message', language: 'de',
      published_text: 'Hallo! Nennen Sie uns Ihre Bestellnummer.', published_source_hash: sourceHash(PERSIAN),
    };
    const run = async (translations: Record<string, unknown>[]) => {
      world(modelThat(READ, TRUE), { tables: {
        ai_agent_message_triggers: [{
          id: 'trg-1', workspace_id: WS, name: 'Order help', event_type: 'visitor_first_message', conditions_json: {},
          action_type: 'send_message', action_json: { message: PERSIAN }, delay_seconds: 0, enabled: true,
        }],
        workspace_content_translations: translations,
      } });
      invalidateRuntimeConfig(WS);
      __resetContentTextsForTests();
      return (await runDryRun(CONFIG, { workspaceId: WS, message: ASKED, visitorLocale: 'de' })).messageTriggers;
    };
    expect(await run([german])).toMatchObject({ executed: [{ id: 'trg-1' }], skipped: [] });
    expect(await run([])).toMatchObject({ executed: [], skipped: [{ id: 'trg-1', reason: 'language_mismatch' }] });
    invalidateRuntimeConfig(WS);
    __resetContentTextsForTests();
  });
});

describe('a test case', () => {
  const run = (message: string, locale?: string) => runDryRunTest(CONFIG, { workspaceId: WS, message, locale });

  it('is held to the language it names, with its facts checked', async () => {
    world(modelThat(READ, WRONG, TRUE));
    const result = await run(ASKED, 'fr');
    expect(answerPrompt()).toContain('French (Français)');
    expect(result).toMatchObject({ status: 'replied', output_text: TRUE, answer_check: { regenerated: true, missing: ['money'] }, understanding: { language: 'de' } });
    expect(count()).toMatchObject({ read: 1, corrected: 1, runs: 1, closed: 1 });
  });

  it('asked for a person in a language only its phrases are known in: a hand-over', async () => {
    world(modelThat('fails', TRUE));
    expect(await run('Хочу поговорить с человеком', 'ru')).toMatchObject({ status: 'handoff' });
  });
});
