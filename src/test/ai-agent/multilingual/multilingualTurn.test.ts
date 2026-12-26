// @vitest-environment node
/**
 * A visitor's turn in a language beyond English, Persian and Turkish
 * (docs/visitor-widget/P2E.md §3 to §6), whole: read once, searched in the
 * languages the knowledge is in, answered in the visitor's own with the exact
 * facts, and handed to the team whenever they ask for a person, the reading
 * call failing or not.
 */
import { beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import { CONVERSATION, NOW, WS, createTurnWorld, visitorSays, type KnowledgeArticle, type TurnWorldOptions } from './turnWorld';
import { modelThat, reads, type Held } from './answerMocks';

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
vi.mock('../../../../server/services/realtime/publish.js', () => ({ publishOperatorEvent: async () => {} }));
vi.mock('../../../../server/services/ai-agent/coalescing.js', async (o) => ({
  ...(await o<object>()), coalesceVisitorBurst: async () => ({ proceed: true, waitedMs: 0, supersededByMessageId: null }),
}));
// The world's workspace id is a short one; the published texts are keyed by a UUID.
vi.mock('../../../../server/lib/workspaceId.js', async (o) => ({ ...(await o<object>()), canonicalWorkspaceId: (id: unknown) => id as string }));
// The team is there: "connecting you" is true.
vi.mock('../../../../server/services/channels/telegram/runtime.js', async (o) => ({ ...(await o<object>()), isWorkspaceUnreachable: async () => false }));
vi.mock('../../../../server/services/chatRouting.js', async (o) => ({ ...(await o<object>()), anyChatOperatorPresent: async () => true, routeConversationToOperator: async () => ({ outcome: 'queued' }) }));

// Before the modules are read: a rate gate starts at the clock it is born with, and never opens for an earlier one.
vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../../server/services/ai-agent/engine.js');
const { aiFixedLine } = await import('../../../../server/services/ai-agent/fixedLines.js');
const { __resetKnowledgeLanguagesForTests } = await import('../../../../server/services/ai-agent/knowledgeLanguages.js');
const { __resetContentTextsForTests } = await import('../../../../server/services/contentTranslation/resolve.js');
const { sourceHash } = await import('../../../../server/services/contentTranslation/hash.js');

const SHIPPING: KnowledgeArticle = {
  id: 'kb-ship', slug: 'shipping', locale: 'en', title: 'Shipping and delivery times', similarity: 0.8,
  content: 'Delivery to Austria takes 4 to 6 days and costs EUR 7.90. See https://northwind.example/shipping for every country.',
};

/** One plain request for a person per visitor language. */
const PERSON: Record<string, string> = {
  en: 'I want to talk to a person', fa: 'می‌خواهم با اپراتور صحبت کنم', tr: 'Temsilciyle görüşmek istiyorum',
  ar: 'أريد التحدث مع موظف', de: 'Ich möchte mit einem Menschen sprechen.', es: 'Quiero hablar con una persona',
  fr: 'Je voudrais parler à un conseiller.', he: 'אני רוצה לדבר עם נציג', hi: 'मुझे किसी इंसान से बात करनी है',
  id: 'Saya ingin berbicara dengan orang', it: 'Vorrei parlare con un operatore', ja: '担当者と話したいです', ko: '상담원과 이야기하고 싶어요',
  nl: 'Kan ik met een medewerker spreken?', pl: 'Chcę porozmawiać z człowiekiem', 'pt-BR': 'Quero falar com um atendente',
  ru: 'Хочу поговорить с человеком', uk: 'Хочу поговорити з людиною', ur: 'مجھے کسی انسان سے بات کرنی ہے', 'zh-Hans': '我想联系人工客服',
};

beforeAll(() => {
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});
beforeEach(() => { __resetKnowledgeLanguagesForTests(); __resetContentTextsForTests(); w.plan = true; w.published = []; });

async function turn(says: string, options: TurnWorldOptions & { ui?: string } = {}) {
  w.world = createTurnWorld({
    articles: [SHIPPING], ...options,
    settings: { multilingual_answers: true, handoff_on_low_confidence: false, ...options.settings },
  });
  const result = await maybeRunAiAssistantAfterVisitorMessage({} as never, visitorSays(w.world, says, { ui_language: options.ui }) as never);
  const tables = w.world.db.tables;
  return {
    result,
    sent: tables.conversation_messages.filter((m) => m.sender_type === 'ai').map((m) => String(m.body)),
    readings: w.world.requests.filter(reads),
    answers: w.world.requests.filter((r) => !reads(r)),
    state: (tables.conversations.find((c) => c.id === CONVERSATION)!.metadata as Record<string, unknown>).ai_state,
    begun: w.world.trace.filter((t) => t.run === 'begin').length,
  };
}

describe('an answer in the visitor\'s language', () => {
  const ASKED = 'Was kostet der Versand nach Österreich? Meine Bestellung ist WX-48213.';
  const READ = { language: 'de', english: 'What does shipping to Austria cost? My order is WX-48213.', search: { en: 'shipping cost Austria' } };
  const TRUE = 'Der Versand nach Österreich kostet EUR 7.90: https://northwind.example/shipping. Ihre Bestellung WX-48213 habe ich notiert.';

  it('German asked, English article: one reading, one answer, the exact price, link and order number, one run', async () => {
    const t = await turn(ASKED, { model: modelThat(READ, TRUE), ui: 'de' });
    expect(t.sent).toEqual([TRUE]);
    expect(t.readings).toHaveLength(1);
    expect(t.answers).toHaveLength(1);
    expect(t.begun).toBe(1);
    const asked = `${t.answers[0].systemPrompt}\n${t.answers[0].prompt}\n${JSON.stringify(t.answers[0].messages ?? '')}`;
    expect(asked).toContain('German (Deutsch)');
    expect(asked).toContain('EUR 7.90');
    // The visitor's own words reach the model, not the English of them.
    expect(asked).toContain('WX-48213');
    expect(asked).toContain('Was kostet der Versand');
  });

  it('the reading failed: still answered in German, from what the widget speaks', async () => {
    const t = await turn(ASKED, { model: modelThat('fails', TRUE), ui: 'de' });
    expect(t.sent).toEqual([TRUE]);
    expect(t.answers[0].systemPrompt).toContain('German (Deutsch)');
  });

  it('English, which the rules read and the knowledge is in, costs no reading', async () => {
    const t = await turn('What does shipping to Austria cost?', { model: modelThat(READ, 'It costs EUR 7.90.') });
    expect(t.readings).toHaveLength(0);
    expect(t.sent).toEqual(['It costs EUR 7.90.']);
  });

  it('a person holds the chat: no reading is made and the visitor is told nothing', async () => {
    w.world = createTurnWorld({ articles: [SHIPPING], model: modelThat(READ, TRUE), settings: { multilingual_answers: true } });
    Object.assign(w.world.db.tables.conversations[0], { assigned_to: 'op-1', metadata: { ai_state: 'human_active', human_takeover_at: NOW } });
    await maybeRunAiAssistantAfterVisitorMessage({} as never, visitorSays(w.world, ASKED) as never);
    expect(w.world.requests.filter(reads)).toEqual([]);
    expect(w.world.db.tables.conversation_messages.filter((m) => m.sender_type === 'ai')).toEqual([]);
  });

  it('the plan took it away: today\'s turn, with no reading', async () => {
    w.plan = false;
    const t = await turn(ASKED, { model: modelThat(READ, 'We ship to Austria for EUR 7.90.'), ui: 'de' });
    expect(t.readings).toHaveLength(0);
    for (const a of t.answers) expect(a.systemPrompt).not.toContain('Deutsch');
  });
});

describe('asking for a person', () => {
  it.each(Object.entries(PERSON))('%s, the reading call failing: the team gets the chat and the visitor their own language', async (language, says) => {
    const t = await turn(says, { model: modelThat('fails', 'I can help you with that.'), ui: language });
    expect(t.result).toMatchObject({ action: 'handoff' });
    expect(t.state).toBe('needs_human');
    expect(t.sent).toEqual([aiFixedLine('handoff', language)]);
    expect(t.answers).toEqual([]);
  });

  it('in words only the reading knows', async () => {
    const t = await turn('Gibt es bei euch auch jemanden aus Fleisch und Blut?', {
      model: modelThat({ language: 'de', english: 'I want to talk to a real person', search: {} }, 'Nein.'), ui: 'de',
    });
    expect(t.result).toMatchObject({ action: 'handoff' });
    expect(t.sent).toEqual([aiFixedLine('handoff', 'de')]);
  });

  it('the owner\'s own German line, then its published translation, then the built-in line; never their English', async () => {
    const model = modelThat('fails', 'x');
    const own = await turn(PERSON.de, { model, ui: 'de', settings: { handoff_message_localized: { en: 'Fetching a colleague.', de: 'Ich hole einen Kollegen.' } } });
    expect(own.sent).toEqual(['Ich hole einen Kollegen.']);

    const published = (language: string) => ({
      workspace_content_translations: [{
        workspace_id: WS, kind: 'ai_text', item_id: '', field: 'handoff', language,
        published_text: 'Eine Kollegin ist gleich da.', published_source_hash: sourceHash('Fetching a colleague.'),
      }],
    });
    const settings = { handoff_message_localized: { en: 'Fetching a colleague.' } };
    __resetContentTextsForTests();
    expect((await turn(PERSON.de, { model, ui: 'de', settings, tables: published('de') })).sent).toEqual(['Eine Kollegin ist gleich da.']);
    __resetContentTextsForTests();
    expect((await turn(PERSON.de, { model, ui: 'de', settings, tables: published('fr') })).sent).toEqual([aiFixedLine('handoff', 'de')]);
  });

  it('a translation published for Turkish or Persian is said too, with the feature on or off', async () => {
    const row = (field: string, language: string, of: string, text: string) => ({
      workspace_content_translations: [{ workspace_id: WS, kind: 'ai_text', item_id: '', field, language, published_text: text, published_source_hash: sourceHash(of) }],
    });
    const model = modelThat('fails', 'x');
    for (const multilingual_answers of [true, false]) {
      __resetContentTextsForTests();
      const handoff = await turn(PERSON.tr, { model, ui: 'tr', settings: { multilingual_answers, handoff_message_localized: { en: 'Fetching a colleague.' } }, tables: row('handoff', 'tr', 'Fetching a colleague.', 'Bir arkadaşımı çağırıyorum.') });
      expect(handoff.sent).toEqual(['Bir arkadaşımı çağırıyorum.']);
      // Their own Turkish stays first.
      __resetContentTextsForTests();
      const own = await turn(PERSON.tr, { model, ui: 'tr', settings: { multilingual_answers, handoff_message_localized: { en: 'Fetching a colleague.', tr: 'Hemen geliyoruz.' } }, tables: row('handoff', 'tr', 'Fetching a colleague.', 'Bir arkadaşımı çağırıyorum.') });
      expect(own.sent).toEqual(['Hemen geliyoruz.']);
      for (const [language, says, line] of [['fa', 'هزینهٔ ارسال چقدر است؟', 'همین حالا می‌پرسم.'], ['tr', 'Kargo ücreti ne kadar?', 'Hemen soruyorum.']]) {
        __resetContentTextsForTests(); __resetKnowledgeLanguagesForTests();
        const fallback = await turn(says, { model: modelThat('fails', ''), ui: language, articles: [], settings: { multilingual_answers, handoff_when_no_kb_match: true, fallback_message: 'Let me ask the team.' }, tables: row('fallback', language, 'Let me ask the team.', line) });
        expect([language, fallback.sent]).toEqual([language, [line]]);
      }
    }
  });
});
