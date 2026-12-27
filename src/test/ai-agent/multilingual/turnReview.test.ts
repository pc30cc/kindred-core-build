// @vitest-environment node
/* eslint-disable @typescript-eslint/no-explicit-any -- stored run metadata is read loosely. */
/**
 * What the review of P2E found in a whole turn (docs/visitor-widget/P2E.md §3,
 * §5): a person asked for in any words is reached, and only then; nobody is
 * promised one who was not called; the language a visitor asks for is the one
 * they get; and no message is read by a model for a turn that says nothing.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest';
import { CONVERSATION, NOW, WS, createTurnWorld, visitorSays, type KnowledgeArticle, type TurnWorld, type TurnWorldOptions } from './turnWorld';
import { control, corrects, reads, type Held } from './answerMocks';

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

// Before the modules are read: a rate gate starts at the clock it is born with, and never opens for an earlier one.
vi.useFakeTimers({ toFake: ['Date'], now: new Date(NOW) });
const { maybeRunAiAssistantAfterVisitorMessage } = await import('../../../../server/services/ai-agent/engine.js');
const { aiFixedLine } = await import('../../../../server/services/ai-agent/fixedLines.js');
const { __resetKnowledgeLanguagesForTests } = await import('../../../../server/services/ai-agent/knowledgeLanguages.js');
const { invalidateRuntimeConfig } = await import('../../../../server/services/ai-agent/runtimeConfig.js');

type Any = Record<string, any>;
const article = (locale: string, content: string): KnowledgeArticle => ({ id: `kb-${locale}`, slug: `s-${locale}`, locale, title: 'Shipping', similarity: 0.6, content });
const EN = article('en', 'Delivery to Austria takes 4 to 6 days and costs EUR 7.90.');
const FA = article('fa', 'ارسال سفارش به اتریش چهار تا شش روز طول می‌کشد و هزینهٔ آن برای هر سفارش جداگانه حساب می‌شود.');

beforeAll(() => {
  for (const k of ['log', 'warn', 'error'] as const) vi.spyOn(console, k).mockImplementation(() => {});
});

interface Turn extends TurnWorldOptions {
  /** What the model makes of the message; 'down' when it does not answer. */
  reading?: Any | 'down';
  answers?: string[];
  ui?: string;
  change?: (world: TurnWorld) => void;
  /** More of the engine's input. */
  input?: Any;
}
async function turn(says: string, { reading = 'down', answers = ['Antwort.'], ui = 'de', change, input: more, ...world }: Turn = {}) {
  const left = [...answers];
  __resetKnowledgeLanguagesForTests();
  invalidateRuntimeConfig();
  w.world = createTurnWorld({
    articles: [EN], ...world,
    settings: { multilingual_answers: true, handoff_on_low_confidence: false, ...world.settings },
    model: (r) => {
      if (reads(r)) {
        if (reading === 'down') throw new Error('down');
        return JSON.stringify({ search: {}, ...reading });
      }
      return left.length > 1 ? left.shift()! : left[0];
    },
  });
  const input = { ...visitorSays(w.world, says, more ? {} : { ui_language: ui }), ...more };
  change?.(w.world);
  const result = await maybeRunAiAssistantAfterVisitorMessage({} as never, input as never) as Any;
  const tables = w.world.db.tables as Record<string, Any[]>;
  return {
    result, meta: (tables.ai_agent_runs?.at(-1)?.metadata ?? {}) as Any,
    sent: tables.conversation_messages.filter((m) => m.sender_type === 'ai').map((m) => String(m.body)),
    asked: w.world.requests.filter(reads), corrections: w.world.requests.filter(corrects),
    answers: w.world.requests.filter((r) => !reads(r)), conversation: tables.conversations[0],
  };
}

describe('a person asked for', () => {
  it.each([
    ['Kann ich bei euch auch einen echten Ansprechpartner kriegen?', { language: 'de', english: 'Can I speak to an employee?' }],
    ['Je désire que quelqu’un de chez vous prenne le relais', { language: 'fr', english: 'I would like to be put in touch with an advisor.' }],
    ['Darf ich das mit einem von euch klären?', { language: 'de', english: 'May I sort this out with one of you?', wants_person: true }],
  ])('%s', async (says, reading) => {
    const t = await turn(says, { reading });
    expect(t.result.action).toBe('handoff');
    expect(t.conversation.metadata.ai_state).toBe('needs_human');
    expect(t.answers).toHaveLength(0);
  });

  it('the model\'s reading counts before the phrases: a question about the product is answered', async () => {
    const says = 'Kann ich in eurer Software mit einem Mitarbeiter chatten?';
    expect((await turn(says)).result.action).toBe('handoff');
    const t = await turn(says, { reading: { language: 'de', english: 'Can I chat with an employee of mine in your software?', wants_person: false } });
    expect(t.result.action).toBe('replied');
  });

  it('a plain request is handed over without a model reading it, in the visitor\'s language', async () => {
    const t = await turn('Ich möchte mit einem Menschen sprechen', { ui: 'en' });
    expect([t.result.action, t.asked.length, t.meta.locale]).toEqual(['handoff', 0, 'de']);
    // The owner has the AI try first: then the message has to be understood.
    const first = await turn('Ich möchte mit einem Menschen sprechen', { reading: { language: 'de', english: 'I want to talk to a human' }, settings: { handoff_policy: 'assist_first' } });
    expect([first.result.action, first.asked.length]).toEqual(['replied', 1]);
  });

  it('the assistant that tries first may still hand over when it proposes to, on that request only', async () => {
    const more = {
      settings: { handoff_policy: 'assist_first', handoff_keywords: ['zzz'], handoff_when_no_kb_match: false },
      tables: { ai_agent_tools: [{ id: 't', workspace_id: WS, name: 'handoff_to_operator', tool_type: 'internal', risk_level: 'low', enabled: true, config_json: {}, permissions_json: {} }] },
      answers: ['Gern.\n<ai_actions>{"actions":[{"name":"handoff_to_operator","arguments":{},"reason":"asked"}]}</ai_actions>'],
    };
    const asked = await turn('Kann ich einen Angestellten haben?', { ...more, reading: { language: 'de', english: 'Can I speak to an employee?' } });
    expect(asked.conversation.metadata.ai_state).toBe('needs_human');
    const other = await turn('Wie lange dauert der Versand?', { ...more, reading: { language: 'de', english: 'How long does shipping take?', wants_person: false } });
    expect(other.conversation.metadata.ai_state).not.toBe('needs_human');
  });
});

describe('the answer is checked in its own language', () => {
  it('the German "an" beside a number is no year', async () => {
    const t = await turn('Wie viele Dateien darf ich anhängen?', {
      reading: { language: 'de', english: 'How many files may I attach?' }, articles: [article('en', 'You can attach 1 file to a message.')],
      answers: ['Pro Nachricht hängen Sie bitte nur 1 an.'],
    });
    expect([t.sent, t.corrections.length]).toEqual([['Pro Nachricht hängen Sie bitte nur 1 an.'], 0]);
  });
});

describe('nobody was called', () => {
  const reading = { language: 'de', english: 'My lamp is broken.', wants_person: false };
  const says = 'Meine Lampe ist leider kaputt gegangen.';
  it('"I am connecting you" does not reach the visitor in their language either', async () => {
    const t = await turn(says, { reading, answers: ['Das tut mir leid. Ich verbinde Sie jetzt mit einem Kollegen.'] });
    expect(t.sent).toEqual(['Das tut mir leid.']);
    expect(t.conversation.metadata.ai_state).not.toBe('needs_human');
    expect((await turn(says, { reading, answers: ['Ich verbinde Sie jetzt mit einem Kollegen.'] })).sent).toEqual([aiFixedLine('actionNotDone', 'de')]);
  });
  it('a promise only the model names is written again once, and never sent', async () => {
    const promise = control('Gleich kümmert sich jemand persönlich um Sie, bleiben Sie kurz dran.', { reply_language: 'de', promises_person: true });
    const t = await turn(says, { reading, answers: [promise, 'Das tut mir leid. Was genau ist passiert?'] });
    expect(t.sent).toEqual(['Das tut mir leid. Was genau ist passiert?']);
    expect(t.corrections).toHaveLength(1);
    expect(t.meta.answer_check).toMatchObject({ promise: true, regenerated: true });
    expect((await turn(says, { reading, answers: [promise] })).sent).toEqual([aiFixedLine('noConfirmed', 'de')]);
  });
  it('an offer stays', async () => {
    const offer = control('Das tut mir leid. Soll ich Sie mit einem Kollegen verbinden?', { reply_language: 'de', promises_person: false });
    expect((await turn(says, { reading, answers: [offer] })).sent).toEqual(['Das tut mir leid. Soll ich Sie mit einem Kollegen verbinden?']);
  });
});

describe('the language a visitor asks for', () => {
  it('is the answer\'s, and stays so', async () => {
    const t = await turn('Please answer in German: how long does shipping take?', { ui: 'en' });
    expect([t.meta.locale, t.meta.language.language_decision_source, t.asked.length]).toEqual(['de', 'requested', 0]);
    expect(t.conversation.metadata.ai_reply_language).toBe('de');
    const next = await turn('And how much does it cost?', { ui: 'en', change: (world) => { world.db.tables.conversations[0].metadata = { ai_reply_language: 'de' }; } });
    expect(next.meta.locale).toBe('de');
  });
  it('as the model read it, too', async () => {
    const t = await turn('Könnten wir uns lieber in der Sprache von Molière unterhalten?', { reading: { language: 'de', english: 'Could we rather talk in French?', reply_in: 'fr' } });
    expect(t.meta.locale).toBe('fr');
  });
  it('not past the workspace\'s own rule, or into a language it does not answer in', async () => {
    const pinned = await turn('Please answer in German', { ui: 'en', settings: { instructions: { reply_language: 'workspace_default' } }, workspace: { default_locale: 'en' } });
    expect(pinned.meta.locale).toBe('en');
    const reading = { language: 'en', english: 'Please answer in Swedish', reply_in: 'sv' };
    expect((await turn('Please answer in Swedish', { ui: 'en', reading })).meta.locale).toBe('en');
  });
});

describe('when a model reads the message', () => {
  const reading = { language: 'de', english: 'How long does shipping take?', search: { en: 'shipping time' } };
  it('not when the visitor has written on, or a colleague has answered', async () => {
    for (const [sender, more] of [['contact', {}], ['agent', { sender_id: 'op-1' }]] as const) {
      const t = await turn('Wie lange dauert der Versand nach Österreich?', {
        reading, change: (world) => { world.db.tables.conversation_messages.push({ id: 'later', conversation_id: CONVERSATION, sender_type: sender, body: 'Hallo?', created_at: '2026-12-26T09:00:05.000Z', metadata: {}, ...more }); },
      });
      expect([sender, t.asked.length]).toEqual([sender, 0]);
      // Beside a colleague the AI may still suggest an answer only they see.
      if (sender === 'contact') expect(t.answers).toHaveLength(0);
    }
  });
  it('an English question over knowledge in another language gets its words', async () => {
    const t = await turn('How long does shipping to Austria take?', { ui: 'en', articles: [FA], reading: { language: 'en', english: 'How long does shipping to Austria take?', search: { fa: 'زمان ارسال اتریش' } } });
    expect(t.asked).toHaveLength(1);
    expect(t.meta.language.search_languages).toEqual(['fa']);
    expect((await turn('How long does shipping to Austria take?', { ui: 'en' })).asked).toHaveLength(0);
    // Nothing to search: nothing to translate for.
    expect((await turn('How long does shipping to Austria take?', { ui: 'en', articles: [] })).asked).toHaveLength(0);
  });
});

describe('WebYar, a shop whose own language is English, in a messenger', () => {
  // Telegram and Bale report the region's language for everybody there.
  const messenger = async (says: string, menuTap = false) => {
    w.edition = 'iran';
    try {
      return (await turn(says, { platformLocales: ['fa'], ui: undefined, reading: { language: null, english: null }, answers: ['Hello.'], input: { locale: 'fa', menuTap } })).meta.language?.response_language;
    } finally { delete w.edition; }
  };

  it('a message that names no language, and the bot\'s /start, are answered in the shop\'s own', async () => {
    expect(await messenger('12345')).toBe('en');
    expect(await messenger('/start', true)).toBe('en');
  });
  it('Persian words are answered in Persian', async () => {
    expect(await messenger('سلام، ارسال به اتریش چند روز طول می‌کشد و هزینه‌اش چقدر است؟')).toBe('fa');
  });
});
