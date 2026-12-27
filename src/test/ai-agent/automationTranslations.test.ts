// @vitest-environment node
/**
 * What a message trigger or a workflow step says to a visitor
 * (docs/visitor-widget/P2D.md §6): the owner's own words in their language,
 * else the published translation, else what the owner wrote. A text in a
 * script the visitor's language does not use is not sent.
 */
import { describe, expect, it, vi } from 'vitest';
import { contentTextsOf } from '../../../server/services/contentTranslation/resolve.js';
import { labelItemId, sourceHash } from '../../../server/services/contentTranslation/hash.js';
import { evaluateMessageTriggers, triggerOriginal } from '../../../server/services/ai-agent/runtime/triggerRuntime.js';
import { normalizeWorkflowSteps, stepsToStore, stepsWithIds, workflowTexts } from '../../../server/services/ai-agent/runtime/workflowSteps.js';
import { makeConversationState, makeSettings } from './helpers/engineFixtures.js';

vi.spyOn(console, 'log').mockImplementation(() => {});

const HELLO = 'Hello! Tell us your order number and we will look it up.';
const HALLO = 'Hallo! Nennen Sie uns Ihre Bestellnummer, wir sehen nach.';
const PERSIAN = 'سلام! شمارهٔ سفارشتان را بنویسید تا پیگیری کنیم.';
const ARABIC = 'مرحبا! اكتب لنا رقم الطلب وسنتحقق منه.';

const published = (language: string, original: string, text: string) => contentTextsOf(language, [
  { kind: 'ai_trigger', item_id: 'trg-1', field: 'message', published_text: text, published_source_hash: sourceHash(original) },
]);

/** What the trigger sends a visitor, or why it sends nothing. */
function says(action: Record<string, unknown>, responseLanguage: string, extra: Record<string, unknown> = {}) {
  const trigger = { id: 'trg-1', name: 'Order help', event_type: 'visitor_first_message', conditions_json: {}, action_type: 'send_message', action_json: action, delay_seconds: 0, enabled: true };
  const result = evaluateMessageTriggers({
    workspaceId: 'ws-1', conversationId: 'conv-1', visitorMessageId: 'm-1', visitorText: 'hi', inputLanguage: responseLanguage, responseLanguage,
    topTopic: null, detectedTopics: [], settings: makeSettings(), runtimeConfig: { messageTriggers: [trigger] } as never,
    conversationState: makeConversationState(), now: 0, ...extra,
  }, 'visitor_first_message');
  return result.executed[0]?.payload?.body ?? result.skipped[0]?.skippedReason;
}

describe('a trigger\'s message, in the visitor\'s language', () => {
  it('the published translation is what a German visitor reads', () => {
    expect(says({ message: HELLO }, 'de', { texts: published('de', HELLO, HALLO) })).toBe(HALLO);
    expect(says({ message: PERSIAN }, 'de', { texts: published('de', PERSIAN, HALLO) })).toBe(HALLO);
  });

  it('without one they read what the owner wrote, where its script is one they read', () => {
    for (const language of ['de', 'ru', 'ja', 'ar']) expect(says({ message: HELLO }, language)).toBe(HELLO);
    expect(says({ message: 'سلام Hello! Tell us your order number.' }, 'de')).toBe('سلام Hello! Tell us your order number.');
    // Arabic is not Persian: an Arabic visitor reads the Arabic text.
    expect(says({ message: ARABIC }, 'ar', { languageRead: true })).toBe(ARABIC);
    expect(says({ message: 'مرحبا، کیف نساعدک؟' }, 'ar')).toBe('مرحبا، کیف نساعدک؟');
    expect(says({ message: 'براہ کرم اپنا آرڈر نمبر لکھیں، ہم دیکھ لیں گے۔' }, 'ur')).toBe('براہ کرم اپنا آرڈر نمبر لکھیں، ہم دیکھ لیں گے۔');
  });

  it.each([
    ['Persian to a German', PERSIAN, 'de'], ['Persian to a Russian', PERSIAN, 'ru'], ['Persian to a Japanese', PERSIAN, 'ja'], ['Arabic to a German', ARABIC, 'de'],
    ['Persian to an Arab', PERSIAN, 'ar'], ['a short Persian one to an Arab', 'سلام، چطور کمک کنیم؟', 'ar'], ['Arabic to a reader of Urdu', ARABIC, 'ur'],
    ['Russian to a German', 'Здравствуйте! Напишите номер заказа.', 'de'], ['Japanese to a Korean', 'こんにちは。ご注文番号をお知らせください', 'ko'],
  ])('%s is held back, so that the AI answers', (_, wrote, language) => {
    expect(says({ message: wrote }, language)).toBe('language_mismatch');
  });

  it('the owner\'s own words in their language come before a translation', () => {
    const map = { translations: { en: HELLO, de: 'Hallo vom Inhaber!' } };
    expect(says(map, 'de', { texts: published('de', HELLO, HALLO) })).toBe('Hallo vom Inhaber!');
    // Words in another language do not: the translation is nearer.
    expect(says({ translations: { en: HELLO, fa: PERSIAN } }, 'de', { texts: published('de', HELLO, HALLO) })).toBe(HALLO);
    // The widget reads `pt` for `pt-BR`; so does this.
    expect(says({ translations: { en: HELLO, pt: 'Olá!' } }, 'pt-BR', { texts: published('pt-BR', HELLO, 'Oi!') })).toBe('Olá!');
  });

  it('English, Persian and Turkish keep their rule: another script is not sent, unless a translation is there', () => {
    expect(says({ message: HELLO }, 'fa')).toBe('language_mismatch');
    expect(says({ message: PERSIAN }, 'en')).toBe('language_mismatch');
    expect(says({ message: PERSIAN }, 'tr')).toBe('language_mismatch');
    expect(says({ message: HELLO }, 'en')).toBe(HELLO);
    expect(says({ message: HELLO }, 'tr')).toBe(HELLO);
    expect(says({ message: PERSIAN }, 'fa')).toBe(PERSIAN);
    expect(says({ message: HELLO }, 'fa', { texts: published('fa', HELLO, PERSIAN) })).toBe(PERSIAN);
    expect(says({ message: PERSIAN }, 'tr', { texts: published('tr', PERSIAN, 'Merhaba!') })).toBe('Merhaba!');
    expect(says({}, 'de')).toBe('empty_message');
  });

  it('an Arabic text is not taken for Persian once the visitor\'s own language is read; until then it is, as before', () => {
    expect(says({ message: ARABIC }, 'fa', { languageRead: true })).toBe('language_mismatch');
    expect(says({ message: 'براہ کرم اپنا آرڈر نمبر لکھیں، ہم دیکھ لیں گے۔' }, 'fa', { languageRead: true })).toBe('language_mismatch');
    expect(says({ message: ARABIC }, 'fa')).toBe(ARABIC);
  });

  it.each([
    PERSIAN,
    'البته! الان بررسی می‌شود و تأیید سفارش را می‌فرستیم.',
    'سلام، لطفا شماره سفارش را بنويسيد.',
    'سلام',
    'الان در خدمت شما هستیم',
    'هزینهٔ ارسال ۵۰ هزار تومان است',
  ])('a Persian text is Persian, with Arabic signs in it too: %s', (text) => {
    expect(says({ message: text }, 'fa', { languageRead: true })).toBe(text);
  });

  it('the translation is made from the words every other visitor gets', () => {
    expect(triggerOriginal({ message: HELLO, translations: { fa: PERSIAN } })).toEqual({ source: HELLO, own: { fa: PERSIAN } });
    expect(triggerOriginal({ translations: { fa: PERSIAN, en: HELLO } })).toEqual({ source: HELLO, sourceLanguage: 'en', own: { fa: PERSIAN } });
    expect(triggerOriginal({ message: '  ' })).toBeNull();
    expect(triggerOriginal(null)).toBeNull();
  });
});

describe('a workflow\'s texts keep their translations', () => {
  const say = (message: string, extra: Record<string, unknown> = {}) => ({ type: 'action', action: { type: 'send_message', message }, ...extra });
  const steps = [say(HELLO), { type: 'action', action: { type: 'handoff' } }, { type: 'action', action: { type: 'ask_question', message: 'Which plan?' } }];
  const named = (list: unknown[]) => workflowTexts(list).map((t) => [t.stepIndex, t.field, t.original.source]);

  it('each message and question has one name; a step without words has none', () => {
    expect(named(steps)).toEqual([[0, `s.${labelItemId(HELLO)}`, HELLO], [2, `s.${labelItemId('Which plan?')}`, 'Which plan?']]);
    expect(workflowTexts(null)).toEqual([]);
    expect(workflowTexts([say('   ')])).toEqual([]);
  });

  it('saving puts the name in the step, so another order or other words are the same text', () => {
    const [hello, handoff, question] = stepsToStore(steps) as Array<Record<string, unknown>>;
    expect(handoff).not.toHaveProperty('id');
    const edited = [question, handoff, { ...hello, action: { type: 'send_message', message: 'Hi there!' } }];
    expect(named(edited).map(([, field]) => field)).toEqual([`s.${labelItemId('Which plan?')}`, `s.${labelItemId(HELLO)}`]);
    expect(stepsToStore(edited)).toEqual(edited);
    // What runs is what ran: an id is no part of what a step does.
    expect(normalizeWorkflowSteps(stepsToStore(steps)).map(({ actionType, payload }) => [actionType, payload.message])).toEqual(
      normalizeWorkflowSteps(steps).map(({ actionType, payload }) => [actionType, payload.message]),
    );
  });

  it('the panel gets for a stored step the name its translations have already', () => {
    expect(named(stepsWithIds(steps))).toEqual(named(steps));
  });

  it('two steps with the same words, or the same id, are two texts', () => {
    const twice = [say('Hi'), say('Hi')];
    const names = named(twice).map(([, field]) => field);
    expect(new Set(names).size).toBe(2);
    expect(named(stepsWithIds(twice)).map(([, field]) => field)).toEqual(names);
    const copied = [say('One', { id: 'a' }), say('Two', { id: 'a' }), say('Three', { id: 'not an id!' })];
    expect(named(copied).map(([, field]) => field)).toEqual(['s.a', `s.${labelItemId('Two')}`, `s.${labelItemId('Three')}`]);
  });
});
