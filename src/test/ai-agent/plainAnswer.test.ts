/**
 * A model's answer is stored as plain text: a Markdown link and a pair of
 * `**` are written out (an e-mail address or a phone number without its scheme), and nothing else changes (ai-agent/plainAnswer.ts).
 */
import { describe, expect, it } from 'vitest';
import { plainAnswer } from '../../../server/services/ai-agent/plainAnswer';

describe('plainAnswer', () => {
  it.each([
    ['See [our site](https://example.com/a) for **details**.', 'See our site: https://example.com/a for details.'],
    ['[https://example.com](https://example.com/)', 'https://example.com/'],
    ['[Example.com](https://example.com)', 'https://example.com'],
    ['**[قیمت‌ها](https://example.com/fa)**', 'قیمت‌ها: https://example.com/fa'],
    ['[**Fiyatlar**](https://example.com/tr "Fiyat")', 'Fiyatlar: https://example.com/tr'],
    ['[Wiki](https://example.com/A_(b))', 'Wiki: https://example.com/A_(b)'],
    ['[Write to us](mailto:info@example.com)', 'Write to us: info@example.com'],
    ['[info@example.com](mailto:info@example.com?subject=Hi)', 'info@example.com'],
    ['[زنگ بزنید](tel:+982112345678)', 'زنگ بزنید: +982112345678'],
    ['سلام، **ارسال رایگان** است و **دو روز** طول می‌کشد.', 'سلام، ارسال رایگان است و دو روز طول می‌کشد.'],
  ])('%s', (answer, plain) => expect(plainAnswer(answer)).toBe(plain));

  it.each([
    '- one\n- two\n1. three',
    '* one\n* two',
    'my_file_name and __init__ and _so_',
    'Run `a ** b` or `[x](https://example.com)`.',
    '```\nconst a = **b**; // [x](https://example.com)\n```',
    '2**3 and 4**5',
    'An open ** mark',
    'arr[0](x) and [see below] (later)',
    'https://example.com/a?b=c',
  ])('keeps %j as it is', (answer) => expect(plainAnswer(answer)).toBe(answer));
});
