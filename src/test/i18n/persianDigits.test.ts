import { afterEach, describe, expect, it } from 'vitest';
import { isolateLtr } from '@/lib/bidi';
import { installPersianDigits, toPersianDigits, uninstallPersianDigits } from '@/lib/persian-digits';

/** A turn of the event loop: the observer has seen the last change. */
const seen = () => new Promise((resolve) => setTimeout(resolve, 0));

describe('the Persian digits of the panel', () => {
  afterEach(() => { uninstallPersianDigits(); document.body.innerHTML = ''; });

  it('shows Persian digits while they are on and gives each text its own digits back after', async () => {
    document.body.innerHTML = '<p id="old">AI 2</p><p id="mixed">۳ of 5</p><code id="code">v1</code><p id="none">Inbox</p>';
    const text = (id: string) => document.getElementById(id)?.textContent;
    installPersianDigits();
    expect([text('old'), text('mixed'), text('code')]).toEqual(['AI ۲', '۳ of ۵', 'v1']);
    document.body.insertAdjacentHTML('beforeend', '<p id="new">Spam 1</p>');
    await seen();
    expect(text('new')).toBe('Spam ۱');

    // The panel is in another language now: React writes only the texts that changed for it.
    uninstallPersianDigits();
    expect(['old', 'mixed', 'code', 'none', 'new'].map(text)).toEqual(['AI 2', '۳ of 5', 'v1', 'Inbox', 'Spam 1']);
  });

  it('leaves a text written since as it is, and works when it is turned on again', async () => {
    document.body.innerHTML = '<p id="a">7 new</p>';
    const node = document.getElementById('a')!.firstChild as Text;
    installPersianDigits();
    expect(node.nodeValue).toBe('۷ new');
    node.nodeValue = '9 new';
    await seen();
    expect(node.nodeValue).toBe('۹ new');
    uninstallPersianDigits();
    expect(node.nodeValue).toBe('9 new');
    installPersianDigits();
    expect(node.nodeValue).toBe('۹ new');
  });
});

describe('what people copy out of a text', () => {
  it.each([
    'seat3@example.com', 'first.last+7@mail2.example.co', '85.186.7.206', '85.186.7.206:8080', '10.0.0.0/24',
    '2001:db8::7334', '2001:0db8:85a3:0000:0000:8a2e:0370:7334', 'ws_f8ff74d4',
    '3f2b8c1e-9a47-4d21-8f00-12ab34cd56ef', 'https://shop24.example/a/7?x=2', 'shop24.ir', 'help.shop24.ir/faq/3',
    '\u2068V-1024\u2069', 'wss://rt.example.com:7880', 'gpt-6-luna', 'GPT-5.4-nano', 'text_embedding_3.5', 'llama3.1:8b',
    'AES-256-GCM', 'S3', 'v1.9.2', 'INV-2026-0012', '7c3f2ab', 'P95',
  ])('keeps its Latin digits: %s', (literal) => {
    expect(toPersianDigits(literal)).toBe(literal);
    expect(toPersianDigits(`از ${literal} در 12 دقیقه`)).toBe(`از ${literal} در ۱۲ دقیقه`);
    expect(toPersianDigits(`(${literal}) 5`)).toMatch(/ ۵$/);
  });

  it.each([
    ['12:30:45', '۱۲:۳۰:۴۵'], ['09:05', '۰۹:۰۵'], ['12.5', '۱۲.۵'], ['1.9.2', '۱.۹.۲'], ['1,250,000', '۱,۲۵۰,۰۰۰'],
    ['2026-12-24', '۲۰۲۶-۱۲-۲۴'], ['3.5GB', '۳.۵GB'], ['+98 912', '+۹۸ ۹۱۲'],
    ['گام 2.تنظیم', 'گام ۲.تنظیم'], ['12-15', '۱۲-۱۵'], ['Inbox (3)', 'Inbox (۳)'], ['@42', '@۴۲'],
    ['250ms', '۲۵۰ms'], ['7d', '۷d'], ['2h30m', '۲h۳۰m'], ['1.2M', '۱.۲M'], ['3D', '۳D'], ['12:30PM', '۱۲:۳۰PM'], ['US$1,250', 'US$۱,۲۵۰'],
  ])('and everything else is Persian: %s', (text, shown) => {
    expect(toPersianDigits(text)).toBe(shown);
  });

  it('a date and an amount kept in their order show Persian digits all the same', () => {
    expect(toPersianDigits(`عضویت ${isolateLtr('1405-10-03')}`)).toBe('عضویت \u2066۱۴۰۵-۱۰-۰۳\u2069');
    expect(toPersianDigits(isolateLtr('1.5 MB'))).toBe('\u2066۱.۵ MB\u2069');
  });

  it('reads a long text in one pass', () => {
    const name = 'a1'.repeat(50_000);
    const long = `${name}. ${'1.'.repeat(20_000)}`;
    const started = performance.now();
    expect(toPersianDigits(long)).toBe(`${name}. ${'۱.'.repeat(20_000)}`);
    expect(performance.now() - started).toBeLessThan(3_000);
  });
});
