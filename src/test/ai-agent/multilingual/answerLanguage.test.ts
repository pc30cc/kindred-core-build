// @vitest-environment node
/** The language of an answer and when a model reads the message first (docs/visitor-widget/P2E.md §3). */
import { describe, expect, it } from 'vitest';
import { answerLanguageOf, understandingNeeded, type AnswerLanguageInput } from '../../../../shared/answerLanguage';
import { VISITOR_LANGUAGE_IDS } from '../../../../shared/visitorLanguages';
import { detectInputLanguageDetailed } from '../../../../server/services/ai-agent/language';

const TODAY = ['fa', 'en', 'tr'];
const of = (text: string, more: Partial<AnswerLanguageInput> = {}) => answerLanguageOf({
  answerLanguages: VISITOR_LANGUAGE_IDS, text, detected: detectInputLanguageDetailed(text, { allowedLocales: TODAY }), ...more,
});
const needed = (text: string, knowledgeLanguages = ['fa', 'en']) =>
  understandingNeeded({ text, detected: detectInputLanguageDetailed(text, { allowedLocales: TODAY }), knowledgeLanguages });

describe('the language of an answer', () => {
  it('what the letters prove beats a model that misread it', () => {
    expect(of('یہ پلان مہنگا ہے، کوئی رعایت ملے گی؟', { understood: { language: 'fa' } })).toEqual({ language: 'ur', source: 'certain' });
    expect(of('هزینه ارسال این محصول به شهر ما چقدر است و کی می‌رسد؟', { understood: { language: 'ar' } })).toEqual({ language: 'fa', source: 'certain' });
  });

  it('what the model read decides for the languages letters do not prove', () => {
    expect(of('Was kostet der Versand?', { understood: { language: 'de' }, uiLanguage: 'en', earlier: 'fr' })).toEqual({ language: 'de', source: 'understood' });
    expect(of('Quanto custa o frete?', { understood: { language: 'pt-PT' } })).toEqual({ language: 'pt-BR', source: 'understood' });
    expect(of('运费多少？', { understood: { language: 'zh-CN' } })).toEqual({ language: 'zh-Hans', source: 'understood' });
  });

  it('a language it does not answer in is left to today\'s rule, whatever the page is in', () => {
    expect(of('Vad kostar frakten?', { understood: { language: 'sv' }, uiLanguage: 'de' })).toBeNull();
    expect(of('運費多少錢？', { understood: { language: 'zh-hant' }, uiLanguage: 'zh-Hans' })).toBeNull();
    expect(of('Was kostet der Versand?', { understood: { language: 'de' }, answerLanguages: ['fa', 'en', 'tr', 'fr'], uiLanguage: 'fr' })).toBeNull();
  });

  it.each([
    ['оператор', 'uk', 'uk'], ['привет', 'uk', 'ru'], ['Дякую!', 'en', 'uk'], ['Сколько стоит?', 'en', 'ru'], ['Дякую, а ціна?', 'ru', 'uk'], ['Привет, это вы?', null, 'ru'],
    ['你好', 'en', 'zh-Hans'], ['すみません', null, 'ja'], ['안녕하세요', null, 'ko'], ['שלום', 'en', 'he'], ['नमस्ते', 'en', 'hi'],
    ['قیمت کیا ہے؟', 'fa', 'ur'], ['كم السعر؟', 'fa', 'ar'], ['قیمت چنده؟', 'ar', 'fa'], ['سلام', 'ar', 'ar'], ['سلام', 'fa', 'fa'],
    ['How much is it?', 'de', 'en'], ['Kargo ne kadar?', 'de', 'tr'],
    ['Was kostet der Versand nach Wien?', 'de', 'de'],
  ])('no model answered: «%s» on a page in %s is answered in %s', (text, uiLanguage, language) => {
    expect(of(text, { uiLanguage, understood: { language: null } })?.language).toBe(language);
  });

  it('nothing could name it: today\'s rule, not a guess', () => {
    expect(of('Was kostet der Versand nach Wien?', { uiLanguage: 'en' })).toBeNull();
    expect(of('Was kostet der Versand nach Wien?', { uiLanguage: 'ru' })).toBeNull();
    expect(of('оператор')).toBeNull();
    expect(of('運費', { uiLanguage: 'ja' })).toEqual({ language: 'ja', source: 'widget' });
    expect(of('12345')).toBeNull();
  });

  it('a message that says nothing goes on: earlier, then the channel, then the widget', () => {
    const all = { earlier: 'de', channel: 'it', uiLanguage: 'fr' };
    expect(of('ok', all)).toEqual({ language: 'de', source: 'earlier' });
    expect(of('ok', { ...all, earlier: 'sv' })).toEqual({ language: 'it', source: 'channel' });
    expect(of('#4711', { uiLanguage: 'fr' })).toEqual({ language: 'fr', source: 'widget' });
    expect(of('Was kostet der Versand?', { channel: 'it', understood: { language: 'de' } })?.language).toBe('de');
  });

  it('a pinned answer language wins over everything', () => {
    expect(of('Was kostet der Versand?', { pinned: 'fa', understood: { language: 'de' } })).toEqual({ language: 'fa', source: 'pinned' });
  });
});

describe('when a model reads the message first', () => {
  it.each([
    'Was kostet der Versand?', 'Quiero hablar con alguien', '运费', 'こんにちは', '안녕', 'مرحبا كم السعر', 'قیمت کیا ہے', 'سلام',
    'Hoeveel kost het?', 'Can ich hier bezahlen?',
  ])('«%s»', (text) => { expect(needed(text)).toBe(true); });

  it.each([
    'How much is shipping to Berlin?', 'هزینه ارسال به تهران چقدر است؟', 'قیمت چنده؟', '', '👍', 'ok', '12345', '#A-1024', 'https://example.com/der/preis', '+49 170 1234567',
  ])('not for «%s»', (text) => { expect(needed(text)).toBe(false); });

  it('a language the rules know still needs its search words when no article is written in it', () => {
    expect(needed('Kargo ücreti ne kadar?')).toBe(true);
    expect(needed('Kargo ücreti ne kadar?', ['tr'])).toBe(false);
    expect(needed('How much is shipping to Berlin?', ['fa'])).toBe(true);
  });
});
