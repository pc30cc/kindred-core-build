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
    expect(links('https://webyar.ai@evil.example/login')).toEqual([
      { href: 'https://webyar.ai@evil.example/login', label: 'evil.example/login' },
    ]);
  });

  it('leaves the marks of the sentence outside', () => {
    expect(links('Is it https://shop.example/a?').map((part) => part.href)).toEqual(['https://shop.example/a']);
    expect(links('این را ببینید (https://shop.example/b)، لطفاً').map((part) => part.href)).toEqual(['https://shop.example/b']);
    expect(links('https://en.wikipedia.org/wiki/Tea_(meal)').map((part) => part.href)).toEqual(['https://en.wikipedia.org/wiki/Tea_(meal)']);
    expect(messageParts('one https://a.example, two')).toEqual(['one ', { href: 'https://a.example', label: 'a.example' }, ', two']);
  });

  it('reads a Persian address, and cuts one that is too long to read', () => {
    expect(links('https://shop.example/%D9%81%D8%B1%D8%B4/')[0].label).toBe('shop.example/فرش');
    expect(links(`https://cdn.example/${'a'.repeat(400)}`)[0].label).toHaveLength(61);
    expect(links('https://shop.example/%E0%A4%A')[0].label).toBe('shop.example/%E0%A4%A');
  });

  it('nothing but a web address becomes a link', () => {
    for (const text of ['javascript:alert(1)', 'data:text/html,x', 'www.example.com', 'mail@example.com', 'https://', '<b>bold</b>']) {
      expect(messageParts(text), text).toEqual([text]);
    }
    expect(messageParts('')).toEqual([]);
  });
});
