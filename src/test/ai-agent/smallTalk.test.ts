/**
 * Which messages the assistant does not look up (smallTalk.ts): plain small
 * talk, in the three languages a visitor writes. Anything else is searched,
 * so a word of a question must never pass for small talk.
 */
import { describe, expect, it } from 'vitest';
import { asksNothing, isPlainSmallTalk } from '../../../server/services/ai-agent/smallTalk.js';

describe('plain small talk', () => {
  it.each([
    'hi', 'Hello there!', 'HEY', 'hellooo', 'Good morning', 'hi, how are you?', 'Thanks a lot!', 'thank you so much', 'ok thanks', 'Okay.',
    'yes please', 'No, thanks', "that's all, bye", 'You’re welcome', 'great 👍',
    'سلام', 'سلام خوبی؟', 'سلام، وقت بخیر', 'صبحتون بخیر', 'سلاممم', 'خسته نباشید', 'خسته‌نباشید', 'خیلی ممنون از راهنماییتون', 'مرسی', 'باشه ممنون',
    'بله', 'نه مرسی', 'خداحافظ', 'خدا حافظ', 'آره', 'خیلی خوبه', 'متشكرم',
    'Merhaba', 'MERHABA', 'İyi günler', 'iyi aksamlar', 'Teşekkürler', 'çok teşekkür ederim', 'sağ olun', 'Hoşça kalın', 'tamam', 'Evet', 'HAYIR', 'çok güzel',
    '👍', '?', '!!', '',
  ])('%s', (text) => { expect(isPlainSmallTalk(text)).toBe(true); });
});

describe('small talk that leaves nothing open', () => {
  it.each(['Hello there!', 'ok thanks', 'No, thanks', 'سلام خوبی؟', 'باشه ممنون', 'نه مرسی', 'Teşekkürler', 'tamam', '👍'])('%s', (text) => { expect(asksNothing(text)).toBe(true); });
  it.each(['yes please', 'Sure!', 'بله', 'آره، ممنون', 'EVET', 'Merhaba, kargo ne kadar?'])('not "%s"', (text) => { expect(asksNothing(text)).toBe(false); });
});

describe('a message with something to look up', () => {
  it.each([
    'hi, do you ship to Canada?', 'Is there a warranty?', 'opening hours', 'Have a good price for me?', 'refund', 'no parking?', 'how are you open on Fridays',
    'Good for running?', 'What can you do?', '42', '25 years old',
    'سلام، ساعت کاری؟', 'گارانتی دارید؟', 'آدرس', 'وقت مشاوره دارید؟', 'خوب نیست، خرابه', 'اسمت چیه؟', 'سلام قیمت', 'نه، ارسال نشد', 'شب بخیر، فردا باز هستید؟',
    'Merhaba, kargo ne kadar?', 'Garanti var mı?', 'stok yok mu', 'iyi bir telefon', 'iade', 'hayır gelmedi',
  ])('%s', (text) => { expect(isPlainSmallTalk(text)).toBe(false); });

  it('is told at once, however long it is', () => {
    const started = performance.now();
    expect(isPlainSmallTalk(`${'ok thanks no yes '.repeat(400)}x`)).toBe(false);
    expect(isPlainSmallTalk(`${'خوب '.repeat(19)}ق`)).toBe(false);
    expect(performance.now() - started).toBeLessThan(500);
  });
});
