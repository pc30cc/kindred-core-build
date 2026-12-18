import { describe, expect, it } from 'vitest';
import { GOFTINO_FORM_GREETING, goftinoFieldValue, goftinoMessageField } from '../../../worker/widget-bridge/adapters';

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
    // A start form that asks for the first message (3030pc.ir, 2026-12-18).
    ['پیام خود را اینجا بنویسید ...', GOFTINO_FORM_GREETING],
    ['سوال شما', GOFTINO_FORM_GREETING],
  ])('fills «%s»', (hint, value) => expect(goftinoFieldValue(hint.toLowerCase(), identity)).toBe(value));

  it.each(['شماره سفارش:', 'مقطع، رشته و گرایش', 'شرح درخواست', 'توضیحات:  (اختیاری)', 'انلاین نیستیم', 'کد ملی'])(
    'leaves «%s» alone', hint => expect(goftinoFieldValue(hint, identity)).toBeNull());

  it('asks for the identity when the value is missing', () => {
    expect(goftinoFieldValue('تلفن همراه', { ...identity, phone: '' })).toBe('');
  });

  // Offline contact forms: the field that carries the campaign's message.
  it.each(['توضیح در مورد درخواست', 'سوالت رو بپرس ...', 'مشکل یا سووال خود را مطرح کنید'])('takes the message in «%s»', hint => expect(goftinoMessageField(hint)).toBe(true));
  it.each(['نام و نام خانوادگی', 'شماره تماس', 'اسمتو به ما نمیگی؟'])('takes no message in «%s»', hint => expect(goftinoMessageField(hint)).toBe(false));
});
