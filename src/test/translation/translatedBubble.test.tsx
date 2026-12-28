/**
 * A message in a translated conversation: the operator's language with the
 * other text under it (or a click away, for who wants one at a time), where it
 * came from, a reply with what its writer wrote, and a failure with the
 * original and a retry. Text is only ever text, set in the direction of its
 * own language.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render, screen } from '@testing-library/react';
import { outboundView, say, viewOf } from './fakeTranslationServer';
import type { InboundTranslation } from '@/hooks/useInboundTranslations';

vi.mock('@/i18n', async () => {
  const { say: t } = await import('./fakeTranslationServer');
  return { useTranslation: () => ({ t, dir: 'rtl', locale: 'en' }) };
});
const { TranslatedBubble, TranslateMessageButton } = await import('@/components/inbox/translation/TranslatedBubble');
const { shownText, useOtherTexts } = await import('@/components/inbox/translation/bubbleText');
const { MessageText } = await import('@/components/inbox/MessageText');

beforeEach(() => localStorage.clear());
afterEach(cleanup);

const inboundOf = (over: Partial<InboundTranslation> = {}): InboundTranslation =>
  ({ view: null, state: 'none', canTranslate: true, translate: vi.fn(), ...over });
type Message = Parameters<typeof shownText>[0];

function Bubble({ message, inbound }: { message: Message; inbound: InboundTranslation }) {
  const others = useOtherTexts();
  return (
    <>
      <TranslatedBubble message={message} inbound={inbound} both={others.both} other={others.has('m')} onToggle={() => others.toggle('m')}>
        {(text, written, below) => <p data-testid={below ? 'below' : 'text'} {...written}><MessageText text={text} /></p>}
      </TranslatedBubble>
      <TranslateMessageButton inbound={inbound} />
      <output>{shownText(message, inbound, others.has('m'), others.both).text}</output>
    </>
  );
}
const text = () => screen.getByTestId('text');
const below = () => screen.queryByTestId('below');
const copied = () => document.querySelector('output')!.textContent;
const bubble = () => document.querySelector('[data-translation="bubble"]') as HTMLElement | null;

it('a message without a translation is drawn as it always was', () => {
  render(<Bubble message={{ body: 'سلام' }} inbound={inboundOf({ canTranslate: false })} />);
  expect(bubble()).toBeNull();
  expect(text().outerHTML).toBe('<p data-testid="text" dir="auto">سلام</p>');
  expect(screen.queryByRole('button')).toBeNull();
});

describe('both texts, as everybody has it until they choose', () => {
  it('a visitor’s message: its translation, and under it what they wrote, each in its own direction', () => {
    const inbound = inboundOf({ state: 'ready', view: viewOf({ source_language: 'de', target_language: 'fa', text: 'سفارش من کجاست؟' }) });
    render(<Bubble message={{ body: 'Wo ist meine Bestellung?' }} inbound={inbound} />);
    expect([text().textContent, text().dir, text().lang]).toEqual(['سفارش من کجاست؟', 'rtl', 'fa']);
    expect([below()!.textContent, below()!.dir, below()!.lang]).toEqual(['Wo ist meine Bestellung?', 'ltr', 'de']);
    // Read in this order: the translation, what it is, the original.
    expect(bubble()!.textContent).toBe('سفارش من کجاست؟Translated from GermanWo ist meine Bestellung?');
    // Nothing to press for the other one, and Copy takes the one that is read.
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
    expect(copied()).toBe('سفارش من کجاست؟');
  });

  it('a reply: what its writer wrote, and under it what the visitor reads', () => {
    const message = { body: 'Ihre Bestellung ist da.', translation: outboundView('Siparişiniz geldi.', { corrected: true }) };
    render(<Bubble message={message} inbound={inboundOf({ canTranslate: false })} />);
    expect([text().textContent, text().lang]).toEqual(['Siparişiniz geldi.', 'tr']);
    expect([below()!.textContent, below()!.lang]).toEqual(['Ihre Bestellung ist da.', 'de']);
    expect(screen.getByText('Sent in German')).toBeTruthy();
    expect(screen.getByText(/corrected/)).toBeTruthy();
    expect(screen.queryByRole('button', { name: /^Show/ })).toBeNull();
    expect(copied()).toBe('Siparişiniz geldi.');
  });

  it('the other text is smaller and quieter than the one that is read', () => {
    render(<Bubble message={{ body: 'Hallo' }} inbound={inboundOf({ state: 'ready', view: viewOf() })} />);
    const around = below()!.closest('[data-translation-below]')!;
    expect(around.className).toMatch(/text-\[12\.5px\]/);
    expect(around.className).toMatch(/text-muted-foreground/);
    expect(text().closest('[data-translation-below]')).toBeNull();
  });

  it('the quote both of them begin with is said once', () => {
    const quote = '> Anna: Wo ist meine Bestellung?\n\n';
    render(<Bubble message={{ body: `${quote}Unterwegs.`, translation: outboundView(`${quote}Yolda.`) }} inbound={inboundOf({ canTranslate: false })} />);
    expect(text().textContent).toBe(`${quote}Yolda.`);
    expect(below()!.textContent).toBe('Unterwegs.');
  });

  it('a quote that was translated with its message is in both', () => {
    const inbound = inboundOf({ state: 'ready', view: viewOf({ text: '> Shop: Yolda.\n\nTeşekkürler' }) });
    render(<Bubble message={{ body: '> Shop: Unterwegs.\n\nDanke' }} inbound={inbound} />);
    expect(below()!.textContent).toBe('> Shop: Unterwegs.\n\nDanke');
  });

  it('two texts that say the same are one', () => {
    render(<Bubble message={{ body: 'OK' }} inbound={inboundOf({ state: 'ready', view: viewOf({ text: 'OK ' }) })} />);
    expect(below()).toBeNull();
    expect(screen.getByText('Translated from German')).toBeTruthy();
  });

  it('a language no widget speaks is still named, and its direction read from its letters', () => {
    render(<Bubble message={{ body: 'Var är min beställning?' }} inbound={inboundOf({ state: 'ready', view: viewOf({ source_language: 'sv' }) })} />);
    expect(screen.getByText('Translated from Swedish')).toBeTruthy();
    expect([below()!.dir, below()!.lang]).toEqual(['auto', 'sv']);
  });
});

describe('one text at a time, for who chose it', () => {
  beforeEach(() => localStorage.setItem('inbox.translatedTexts.anon', 'one'));

  it('a visitor’s message: the translation, its language, and the original on a click', () => {
    const inbound = inboundOf({ state: 'ready', view: viewOf({ source_language: 'de', target_language: 'fa', text: 'سفارش من کجاست؟' }) });
    render(<Bubble message={{ body: 'Wo ist meine Bestellung?' }} inbound={inbound} />);
    expect(text().textContent).toBe('سفارش من کجاست؟');
    expect([text().dir, text().lang]).toEqual(['rtl', 'fa']);
    expect(screen.getByText('Translated from German')).toBeTruthy();
    expect(below()).toBeNull();

    fireEvent.click(screen.getByRole('button', { name: 'Show original' }));
    expect(text().textContent).toBe('Wo ist meine Bestellung?');
    expect([text().dir, text().lang]).toEqual(['ltr', 'de']);
    // Copy takes what is on screen.
    expect(copied()).toBe('Wo ist meine Bestellung?');
    fireEvent.click(screen.getByRole('button', { name: 'Show translation' }));
    expect(copied()).toBe('سفارش من کجاست؟');
    expect(below()).toBeNull();
  });

  it('a reply: what the visitor reads, what its writer wrote on a click, and that it was corrected', () => {
    const message = { body: 'Ihre Bestellung ist da.', translation: outboundView('Siparişiniz geldi.', { corrected: true }) };
    render(<Bubble message={message} inbound={inboundOf({ canTranslate: false })} />);
    expect(text().textContent).toBe('Ihre Bestellung ist da.');
    expect(screen.getByText('Sent in German')).toBeTruthy();
    expect(screen.getByText(/corrected/)).toBeTruthy();
    fireEvent.click(screen.getByRole('button', { name: 'Show what was written' }));
    expect(text().textContent).toBe('Siparişiniz geldi.');
    expect(text().lang).toBe('tr');
    expect(below()).toBeNull();
  });
});

it('while it is translated, the original is there to read, once', () => {
  render(<Bubble message={{ body: 'Hallo' }} inbound={inboundOf({ state: 'pending' })} />);
  expect(text().textContent).toBe('Hallo');
  expect(below()).toBeNull();
  expect(bubble()!.getAttribute('aria-busy')).toBe('true');
});

describe('a failure', () => {
  it('keeps the original, says why, and tries again on a click', () => {
    const inbound = inboundOf({ state: 'failed', view: viewOf({ status: 'failed', text: null, error: 'ai_allowance_exhausted' }) });
    render(<Bubble message={{ body: 'Hallo' }} inbound={inbound} />);
    expect(text().textContent).toBe('Hallo');
    expect(below()).toBeNull();
    expect(bubble()!.textContent).toContain(say('messageTranslation.errors.ai_allowance_exhausted'));
    fireEvent.click(screen.getByRole('button', { name: 'Try again' }));
    expect(inbound.translate).toHaveBeenCalledTimes(1);
  });
});

it('one already in the reader’s language has no badge, only "Translate anyway" in its menu', () => {
  const inbound = inboundOf({ state: 'skipped', view: viewOf({ status: 'skipped', text: null, skip_reason: 'same_language' }) });
  render(<Bubble message={{ body: 'Merhaba, siparişim nerede?' }} inbound={inbound} />);
  expect(bubble()).toBeNull();
  fireEvent.click(screen.getByRole('button', { name: 'Translate anyway' }));
  expect(inbound.translate).toHaveBeenCalledTimes(1);
});

it('one with nothing to translate offers nothing', () => {
  render(<Bubble message={{ body: '👍' }} inbound={inboundOf({ state: 'skipped', view: viewOf({ status: 'skipped', text: null, skip_reason: 'nothing_to_translate' }) })} />);
  expect(screen.queryByRole('button')).toBeNull();
});

it('a translation is text: its markup is shown, and only a web address becomes a link', () => {
  const inbound = inboundOf({ state: 'ready', view: viewOf({ text: '<img src=x onerror=alert(1)> https://shop.test/a' }) });
  render(<Bubble message={{ body: 'x' }} inbound={inbound} />);
  expect(document.querySelector('img')).toBeNull();
  expect(text().textContent).toContain('<img src=x onerror=alert(1)>');
  expect(text().querySelector('a')!.getAttribute('href')).toBe('https://shop.test/a');
});
