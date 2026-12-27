// @vitest-environment node
/**
 * A number is the same number whatever keyboard typed it: Persian, Arabic,
 * Hindi (Devanagari), or Japanese and Chinese in full width, with the signs a
 * Japanese keyboard writes between the digits (shared/asciiDigits.ts). Every
 * place on the server that read the Persian and the Arabic ones reads the
 * others too. The widget's own places: src/test/widget/keyboardDigits.test.ts.
 */
import { describe, expect, it } from 'vitest';
import { asciiDigits, asciiNumber } from '../../../shared/asciiDigits';
import { isContactPhone } from '../../../shared/contactRow';
import { formDigits, readFormAnswers } from '../../../shared/widgetForms';
import { asksForDiscount, namesACode } from '../../../server/services/ai-agent/commerce-tools/couponIntent';
import { detectCommerceIntent } from '../../../server/services/ai-agent/commerce-tools/intent';
import { repairCommerceLinks } from '../../../server/services/ai-agent/commerce-tools/answerLinks';
import { cardsInText } from '../../../server/services/ai-agent/commerce-tools/shopCards';
import { detectWhmcsIntent } from '../../../server/services/ai-agent/commerce-tools/whmcsIntent';
import { detectSourceConflicts } from '../../../server/services/ai-agent/conflictDetection';
import { normalizeForIntent } from '../../../server/services/ai-agent/humanRequest';
import { isAnswerLearnable } from '../../../server/services/ai-agent/learning/safety';
import { isReferentialFollowUp } from '../../../server/services/ai-agent/queryBuilder';
import { callLogSearchFilter } from '../../../server/services/callCenter/callLog';
import { storedPhone } from '../../../server/services/contactIdentifiers';
import { kbFold, kbFoldPattern } from '../../../server/services/knowledge-base/widgetSuggest';
import { kbSearchTerms } from '../../../server/services/knowledge-base/foldedSearch';
import { normalizeInternationalPhone, normalizePhoneToE164, toAsciiDigits } from '../../../server/services/phoneVerification/phone';
import { scrubPii } from '../../../server/services/privacy/scrub';

/** The same text in the digits of each keyboard. */
const ZEROS: Record<string, number> = { Persian: 0x06f0, Arabic: 0x0660, Devanagari: 0x0966, 'full-width': 0xff10 };
const KEYBOARDS = Object.keys(ZEROS);
const on = (keyboard: string, text: string) => text.replace(/\d/g, (d) => String.fromCharCode(ZEROS[keyboard] + Number(d)));

describe('the rule', () => {
  it.each(KEYBOARDS)('%s digits, one character for one, and nothing else', (keyboard) => {
    expect(asciiDigits(on(keyboard, '0123456789'))).toBe('0123456789');
    expect(asciiDigits(`a${on(keyboard, '1')} «٫» ー`)).toBe('a1 «٫» ー');
  });

  it('a number\'s signs as a Japanese keyboard writes them', () => {
    expect(asciiNumber('＋８１（３）１２３４－５６７８')).toBe('+81(3)1234-5678');
    expect(asciiNumber('03ー1234−5678')).toBe('03-1234-5678');
    // In a sentence the long vowel is a letter: only a number's own field takes it for a dash.
    expect(asciiDigits('ケーキ２個')).toBe('ケーキ2個');
  });
});

describe('every place on the server that reads a number', () => {
  it.each(KEYBOARDS)('%s: a phone', (keyboard) => {
    expect(toAsciiDigits(on(keyboard, '0912 345 6789'))).toBe('0912 345 6789');
    expect(normalizePhoneToE164(on(keyboard, '09123456789'), 'IR')).toEqual({ ok: true, e164: '+989123456789', country: 'IR' });
    expect(normalizeInternationalPhone(on(keyboard, '+44 7700 900123'))).toEqual({ ok: true, e164: '+447700900123', country: 'GB' });
    expect(storedPhone(on(keyboard, '+44 7700 900123'), 'international')).toBe('+447700900123');
    expect(isContactPhone(on(keyboard, '+44 7700 900123'))).toBe(true);
    expect(isContactPhone(on(keyboard, '123'))).toBe(false);
    expect(callLogSearchFilter(on(keyboard, '0912'))).toContain('visitor_phone.ilike."%0912%"');
  });

  it('a phone as a Japanese keyboard writes it, signs and all', () => {
    expect(normalizeInternationalPhone('＋８１－９０－１２３４－５６７８')).toEqual({ ok: true, e164: '+819012345678', country: 'ZZ' });
    expect(storedPhone('０３（１２３４）５６７８', 'international')).toBe('0312345678');
    expect(isContactPhone('０３－１２３４－５６７８')).toBe(true);
    expect(scrubPii('電話は０３－１２３４－５６７８です。').text).toBe('電話は[phone-redacted]です。');
  });

  it.each(KEYBOARDS)('%s: an answer in a form', (keyboard) => {
    const field = (id: string, type: 'phone' | 'date') => ({ id, type, label: 'Q', required: true });
    expect(formDigits(on(keyboard, '1405'))).toBe('1405');
    const read = readFormAnswers(
      { fields: [field('p', 'phone')] } as never, { p: on(keyboard, '+44 7700 900123') }, { today: '2026-12-27', hasEmail: false, hasPhone: false } as never,
    );
    expect(read).toMatchObject({ ok: true, answers: [{ value: '+447700900123' }] });
  });

  it.each(KEYBOARDS)('%s: what must not be kept', (keyboard) => {
    expect(scrubPii(`call ${on(keyboard, '+44 7700 900123')} now`)).toMatchObject({ text: 'call [phone-redacted] now', phoneMatches: 1 });
    expect(scrubPii(on(keyboard, 'room 12-3')).changed).toBe(false);
    expect(isAnswerLearnable(`please pay to the card ${on(keyboard, '6037 9975 1234 5678')} today`)).toEqual({ ok: false, reason: 'sensitive_token' });
  });

  it.each(KEYBOARDS)('%s: what the AI reads', (keyboard) => {
    expect(detectCommerceIntent(on(keyboard, 'where is my order 10452?'))).toEqual(detectCommerceIntent('where is my order 10452?'));
    expect(JSON.stringify(detectCommerceIntent(on(keyboard, 'headphones under $500')))).toContain('"maxPrice":{"amountMinor":"500"');
    expect(detectWhmcsIntent(on(keyboard, 'show me invoice 1042'))).toEqual(detectWhmcsIntent('show me invoice 1042'));
    expect(asksForDiscount(on(keyboard, 'is there anything 20% off?'))).toBe(true);
    expect(namesACode(on(keyboard, 'the code is 4821'), '')).toBe(true);
    expect(isReferentialFollowUp(on(keyboard, '30 days?'))).toBe(true);
    expect(normalizeForIntent(on(keyboard, 'line 24'))).toBe('line 24');
    expect(detectSourceConflicts([
      { id: 'a', title: 'Refund policy', content: on(keyboard, 'You can ask for a refund within 14 days.') },
      { id: 'b', title: 'Refund policy', content: 'You can ask for a refund within 30 days.' },
    ], 'How long do I have for a refund?')).toEqual(detectSourceConflicts([
      { id: 'a', title: 'Refund policy', content: 'You can ask for a refund within 14 days.' },
      { id: 'b', title: 'Refund policy', content: 'You can ask for a refund within 30 days.' },
    ], 'How long do I have for a refund?'));
    // A product's name and its address in the answer, with the digits of either side.
    const phone = { id: '1', name: 'Nova Phone 12 Pro', url: 'https://shop.test/product/nova-phone-12' };
    expect(cardsInText(on(keyboard, 'I suggest the Nova Phone 12 Pro.'), [phone])).toEqual([phone]);
    expect(repairCommerceLinks(`See [it](https://shop.test/product/${on(keyboard, 'nova-phone-12')}).`, [phone.url])).toContain(phone.url);
  });

  it.each(KEYBOARDS)('%s: what is searched', (keyboard) => {
    expect(kbFold(on(keyboard, 'سال 2026'))).toBe('سال 2026');
    for (const other of KEYBOARDS) expect(new RegExp(kbFoldPattern(on(keyboard, '215'))!, 'i').test(on(other, 'call 215'))).toBe(true);
    // The database's own fold knows the Persian and the Arabic ones; it is asked for the others.
    const known = keyboard === 'Persian' || keyboard === 'Arabic';
    expect(kbSearchTerms([on(keyboard, '2026')])).toEqual([known ? on(keyboard, '2026') : '2026', '２０２６', '२०२६']);
    expect(kbSearchTerms(['کفش', on(keyboard, '30 days')])).toEqual(['کفش', known ? on(keyboard, '30 days') : '30 days', '３０ days', '३० days']);
  });
});
