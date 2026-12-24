/**
 * A message's web addresses are links: the place a customer sent, an
 * Instagram story, a product. What is shown names the host that opens.
 */
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { MessageText } from '@/components/inbox/MessageText';
import { messageParts } from '@/components/inbox/messageLinks';

const links = (text: string) => messageParts(text).flatMap((part) => (typeof part === 'string' ? [] : [part]));

describe('a message with an address in it', () => {
  it('keeps its words and its lines, and opens the address in a tab of its own', () => {
    const { container } = render(<MessageText text={'📍 Café Naderi\nhttps://www.google.com/maps?q=35.7,51.4\nSee you'} />);
    expect(container.textContent).toBe('📍 Café Naderi\nwww.google.com/maps?q=35.7,51.4\nSee you');
    const link = screen.getByRole('link');
    expect(link).toHaveAttribute('href', 'https://www.google.com/maps?q=35.7,51.4');
    expect(link).toHaveAttribute('target', '_blank');
    expect(link.getAttribute('rel')).toContain('noopener');
  });

  it('shows the host that opens, not the one the address pretends to be', () => {
    render(<MessageText text="https://webyar.ai@evil.example/login" />);
    const link = screen.getByRole('link', { name: 'evil.example/login' });
    expect(link).toHaveAttribute('href', 'https://webyar.ai@evil.example/login');
    expect(link).toHaveAttribute('title', 'evil.example/login');
  });

  it('cuts one that is too long to read, but not within its host or a character', () => {
    const shown = (text: string) => {
      const { container, unmount } = render(<MessageText text={text} />);
      const { textContent, title } = container.querySelector('a')!;
      unmount();
      return { textContent, title };
    };
    const picture = `cdn.example/${'a'.repeat(400)}`;
    expect(shown(`https://${picture}`)).toEqual({ textContent: `${picture.slice(0, 60)}…`, title: picture });
    const host = 'webyar.ai.secure-login.account-verification.billing-session.evil.example';
    expect(shown(`https://${host}/pay`).textContent).toBe(`${host}…`);
    expect(shown(`https://shop.example/${'%F0%9F%9B%8D'.repeat(60)}`).textContent).toBe(`shop.example/${'🛍'.repeat(47)}…`);
  });

  it('draws no blank line and turns no direction, whatever is coded into the address', () => {
    for (const unseen of ['%0A%0A%0A', '%0D', '%09', '%20', '%C2%A0', '%C2%85', '%E2%80%8B', '%E2%80%A8', '%E2%80%AE', '%E2%81%A6', '%EF%BB%BF', '%E3%85%A4', '%E2%A0%80']) {
      const address = `https://evil.example/${unseen}https://good.example/billing`;
      expect(links(address)).toEqual([{ href: address, label: `evil.example/${unseen}https://good.example/billing` }]);
    }
  });

  it('shows all of the address, the part after # too', () => {
    expect(links('https://a.example/x#part')[0].label).toBe('a.example/x#part');
    expect(links('https://a.example/x?a=1#/orders/2')[0].label).toBe('a.example/x?a=1#/orders/2');
  });

  it('leaves the marks of the sentence outside', () => {
    expect(links('Is it https://shop.example/a?').map((part) => part.href)).toEqual(['https://shop.example/a']);
    expect(links('این را ببینید (https://shop.example/b)، لطفاً').map((part) => part.href)).toEqual(['https://shop.example/b']);
    expect(links('https://en.wikipedia.org/wiki/Tea_(meal)').map((part) => part.href)).toEqual(['https://en.wikipedia.org/wiki/Tea_(meal)']);
    expect(messageParts('one https://a.example, two')).toEqual(['one ', { href: 'https://a.example', label: 'a.example' }, ', two']);
  });

  it('ends the address where the writer did, with no space after it', () => {
    const hrefs = (text: string) => links(text).map((part) => part.href);
    expect(hrefs('https://shop.example/x،لطفا')).toEqual(['https://shop.example/x']);
    expect(hrefs('https://shop.example/x؛ بعد')).toEqual(['https://shop.example/x']);
    for (const [open, close] of ['“”', '‘’', '«»', '``', '**', "''"]) {
      expect(messageParts(`see ${open}https://a.example/b${close}`), open).toEqual([`see ${open}`, { href: 'https://a.example/b', label: 'a.example/b' }, close]);
    }
    expect(hrefs('(https://en.wikipedia.org/wiki/Tea_(meal))')).toEqual(['https://en.wikipedia.org/wiki/Tea_(meal)']);
    expect(hrefs('[shop](https://a.example/b).')).toEqual(['https://a.example/b']);
    expect(hrefs('https://a.example/1,https://a.example/2|https://a.example/3')).toEqual(['https://a.example/1', 'https://a.example/2', 'https://a.example/3']);
    // An Instagram name may end with an underscore.
    expect(hrefs('https://www.instagram.com/some_shop_')).toEqual(['https://www.instagram.com/some_shop_']);
  });

  it('leaves an emoji or an unseen mark right behind the address out of it', () => {
    const behind = ['\u200f', '\u200e', '\u2069', '\u202c', '\u200c', '\u200b', '\ufeff', '🌹', '👇', '❤️', '👍🏽', '✅', '🇮🇷', '👩‍👧', '1️⃣'.slice(1), '🌹🌹.', '!👇'];
    for (const mark of behind) {
      for (const [href, label] of [['https://shop.example/p/12', 'shop.example/p/12'], ['https://shop.example', 'shop.example']]) {
        expect(messageParts(`${href}${mark}`), JSON.stringify(mark)).toEqual([{ href, label }, mark]);
      }
    }
    expect(messageParts('(https://a.example/b_(c)👇)')).toEqual(['(', { href: 'https://a.example/b_(c)', label: 'a.example/b_(c)' }, '👇)']);
  });

  it('ends the address at an emoji, or at a mark nobody sees, right behind it', () => {
    const hrefs = (text: string) => links(text).map((part) => part.href);
    const behind = [
      '\u200f', '\u200e', '\u2069', '\u202c', '\u200b', '\u2060', '\ufeff', '\u061c', '\u00ad', '\u200c', '\u200d',
      '\u{1f339}', '\u{1f447}', '\u2764\ufe0f', '\u{1f44d}\u{1f3fd}', '\u2705', '\u{1f468}\u200d\u{1f469}\u200d\u{1f467}', '\u{1f1ee}\u{1f1f7}',
      '\u{1f339}.', '.\u{1f339}', ')\u{1f339}', '\u{1f339}\u0645\u0645\u0646\u0648\u0646', '\u200f\u0645\u0645\u0646\u0648\u0646',
    ];
    for (const address of ['https://shop.example/p/12', 'https://shop.example']) {
      for (const mark of behind) {
        const text = `see ${address}${mark} thanks`;
        expect(hrefs(text), JSON.stringify(text)).toEqual([address]);
        expect(messageParts(text).map((part) => (typeof part === 'string' ? part : part.href)).join('')).toBe(text);
      }
    }
    // The half-space inside a word stays, and neither a digit nor # is an emoji.
    for (const address of ['https://shop.example/\u06a9\u062a\u0627\u0628\u200c\u0647\u0627', 'https://shop.example/a#1', 'https://shop.example/\u06f1\u06f2']) {
      expect(hrefs(address)).toEqual([address]);
    }
  });

  it('reads a text of any content in no time', () => {
    const texts = {
      'marks, a letter and brackets': `https://a.example/${'.'.repeat(2_000)}x${')'.repeat(2_000)}`,
      'more of them': `https://a.example/${'.'.repeat(4_950)}x${')'.repeat(4_950)}`,
      brackets: `https://a.example/${')'.repeat(20_000)}`,
      // Long enough to show a text that is gone through once per character.
      'far more marks and brackets': `https://a.example/${'.'.repeat(20_000)}x${')'.repeat(20_000)}`,
      'marks between letters': `https://a.example/${'(.x'.repeat(13_000)}`,
      'addresses in a row': 'https://a.example/1,'.repeat(2_000),
      'almost addresses': `https://a.example/${',https:/'.repeat(5_000)}`,
    };
    for (const [name, text] of Object.entries(texts)) {
      const from = performance.now();
      expect(messageParts(text).length).toBeGreaterThan(0);
      expect(performance.now() - from, name).toBeLessThan(300);
    }
  });

  it('reads a Persian address', () => {
    expect(links('https://shop.example/%D9%81%D8%B1%D8%B4/')[0].label).toBe('shop.example/فرش');
    expect(links('https://shop.example/%E0%A4%A')[0].label).toBe('shop.example/%E0%A4%A');
    // The half-space inside a word is part of how it is written.
    expect(links('https://shop.example/%DA%A9%D8%AA%D8%A7%D8%A8%E2%80%8C%D9%87%D8%A7')[0].label).toBe('shop.example/کتاب\u200cها');
  });

  it('nothing but a web address becomes a link', () => {
    for (const text of ['javascript:alert(1)', 'data:text/html,x', 'www.example.com', 'mail@example.com', 'https://', '<b>bold</b>']) {
      expect(messageParts(text), text).toEqual([text]);
    }
    expect(messageParts('')).toEqual([]);
  });
});
