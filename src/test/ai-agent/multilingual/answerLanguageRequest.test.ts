// @vitest-environment node
/** A visitor who asks to be answered in another language (docs/visitor-widget/P2E.md §3), read without a model. */
import { describe, expect, it } from 'vitest';
import { requestedAnswerLanguage } from '../../../../shared/answerLanguageRequest';

describe('the language asked for', () => {
  it.each([
    ['Please answer in German', 'de'], ['Can you reply to me in French?', 'fr'], ['Answer me in Turkish please.', 'tr'], ['Do you speak Spanish?', 'es'], ['In English please', 'en'],
    ['How much is shipping? Please reply in Arabic.', 'ar'], ['Could you write in simplified Chinese?', 'zh-Hans'], ['Could you write in Chinese?', 'zh-Hans'],
    ['لطفاً به آلمانی جواب بده', 'de'], ['میشه انگلیسی صحبت کنیم؟', 'en'], ['به ترکی پاسخ بدهید', 'tr'], ['Almanca cevap verir misiniz?', 'de'], ['Lütfen İngilizce yazın', 'en'],
    ['Bitte antworten Sie auf Englisch', 'en'], ['Répondez en anglais s’il vous plaît', 'en'], ['Responde en inglés por favor', 'en'], ['Ответьте на английском, пожалуйста', 'en'], ['Proszę odpowiedzieć po niemiecku', 'de'],
    ['请用英文回答', 'en'], ['日本語で答えてください', 'ja'], ['영어로 답변해 주세요', 'en'], ['auf Deutsch bitte', 'de'], ['Not in English, please answer in Italian', 'it'],
  ])('%s', (text, language) => { expect(requestedAnswerLanguage(text)).toBe(language); });

  it.each([
    'Does your bot answer in German?', 'Can my customers write in Arabic?', 'Is there a guide in French?', 'What is "delivery" in German?', 'Do you ship to Germany?', 'I speak German and English at work and need a lamp',
    'ربات شما به انگلیسی جواب می‌دهد؟', 'راهنمای آلمانی دارید؟', 'Almanca kılavuz var mı?', 'Do you have German wine?', 'ok', '', 'German', 'Haben Sie französischen Käse?',
  ])('no request: %s', (text) => { expect(requestedAnswerLanguage(text)).toBeNull(); });
});
