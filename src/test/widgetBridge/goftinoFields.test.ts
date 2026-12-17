import { describe, expect, it } from 'vitest';
import { goftinoFieldValue } from '../../../worker/widget-bridge/adapters';

const identity = { name: 'WebYar', email: 'hello@example.com', phone: '+989120000000' };

// Placeholders seen on live Goftino pre-chat forms (2026-12-17).
describe('Goftino pre-chat fields', () => {
  it.each([
    ['تلفن همراه', identity.phone],
    ['شماره همراه اصلی', identity.phone],
    ['شماره موبایل:', identity.phone],
    ['ثبت شماره موبایل', identity.phone],
    ['شماره تماس', identity.phone],
    ['mobile tel', identity.phone],
    ['نام و نام خانوادگی:', identity.name],
    ['ایمیل email', identity.email],
  ])('fills «%s»', (hint, value) => expect(goftinoFieldValue(hint.toLowerCase(), identity)).toBe(value));

  it.each(['شماره سفارش:', 'مقطع، رشته و گرایش', 'شرح درخواست', 'توضیحات:  (اختیاری)', 'انلاین نیستیم', 'کد ملی'])(
    'leaves «%s» alone', hint => expect(goftinoFieldValue(hint, identity)).toBeNull());

  it('asks for the identity when the value is missing', () => {
    expect(goftinoFieldValue('تلفن همراه', { ...identity, phone: '' })).toBe('');
  });
});
