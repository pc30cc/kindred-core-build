/**
 * What never enters the learning list (server/services/ai-agent/learning/
 * safety.ts): a card number or a key, in the operator's answer or in the
 * visitor's question, whatever digits it is written in. A question that only
 * names such a thing ("how do I reset my password?") is a question like any
 * other.
 */
import { describe, expect, it } from 'vitest';
import { isAnswerLearnable, isQuestionLearnable } from '../../../server/services/ai-agent/learning/safety';

const digits = (text: string, zero: number) => text.replace(/\d/g, (d) => String.fromCharCode(zero + Number(d)));
const CARD = '6037 9911 2233 4455';
const CARDS: Array<[string, string]> = [
  ['Latin', CARD],
  ['Persian', digits(CARD, 0x06f0)],
  ['Arabic', digits(CARD, 0x0660)],
  ['Persian, in one run', digits(CARD.replace(/ /g, ''), 0x06f0)],
  ['Persian, with half-spaces', digits(CARD.replace(/ /g, '\u200c'), 0x06f0)],
  ['Persian, with dashes', digits(CARD.replace(/ /g, '-'), 0x06f0)],
];

describe('a card number', () => {
  it.each(CARDS)('in %s digits is learned neither as an answer nor as a question', (_name, card) => {
    expect(isAnswerLearnable(`لطفاً مبلغ را به کارت ${card} واریز کنید`)).toEqual({ ok: false, reason: 'sensitive_token' });
    expect(isAnswerLearnable(`شماره کارت${card} به نام فروشگاه است`)).toEqual({ ok: false, reason: 'sensitive_token' });
    expect(isQuestionLearnable(`از کارت ${card} دو بار کم شده، چرا؟`)).toEqual({ ok: false, reason: 'sensitive_token' });
  });

  it('is not every number', () => {
    expect(isAnswerLearnable('شماره پشتیبانی ما ۰۲۱۱۲۳۴۵۶۷۸ است و هر روز پاسخ می‌دهیم')).toEqual({ ok: true });
    expect(isQuestionLearnable('سفارش ۱۲۳۴۵۶۷۸ کی می‌رسد؟')).toEqual({ ok: true });
  });
});

describe('a key', () => {
  it.each([
    'My api_key=a1B2c3D4e5F6g7H8i9J0k1L2 does not work, why?',
    `Why is ${'a1B2c3D4'.repeat(4)} refused?`,
  ])('in a question is not learned: %s', (question) => {
    expect(isQuestionLearnable(question)).toEqual({ ok: false, reason: 'sensitive_token' });
  });

  it.each(['How do I reset my password?', 'Where do I find the API key?', 'رمز عبور را چطور عوض کنم؟'])('named only is: %s', (question) => {
    expect(isQuestionLearnable(question)).toEqual({ ok: true });
  });
});
