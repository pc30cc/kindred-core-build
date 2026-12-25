/**
 * A message in a translated conversation: the translation with where it came
 * from and the original a click away, a reply with what its writer wrote, and
 * a failure with the original and a retry. Text is only ever text, set in the
 * direction of its own language.
 *
 * @vitest-environment jsdom
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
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

afterEach(cleanup);

const inboundOf = (over: Partial<InboundTranslation> = {}): InboundTranslation =>
  ({ view: null, state: 'none', canTranslate: true, translate: vi.fn(), ...over });
type Message = Parameters<typeof shownText>[0];

function Bubble({ message, inbound }: { message: Message; inbound: InboundTranslation }) {
  const others = useOtherTexts();
  return (
    <>
      <TranslatedBubble message={message} inbound={inbound} other={others.has('m')} onToggle={() => others.toggle('m')}>
        {(text, written) => <p data-testid="text" {...written}><MessageText text={text} /></p>}
      </TranslatedBubble>
      <TranslateMessageButton inbound={inbound} />
      <output>{shownText(message, inbound, others.has('m')).text}</output>
    </>
  );
}
const text = () => screen.getByTestId('text');
const copied = () => document.querySelector('output')!.textContent;
const bubble = () => document.querySelector('[data-translation="bubble"]') as HTMLElement | null;

it('a message without a translation is drawn as it always was', () => {
  render(<Bubble message={{ body: 'سلام' }} inbound={inboundOf({ canTranslate: false })} />);
  expect(bubble()).toBeNull();
  expect(text().outerHTML).toBe('<p data-testid="text" dir="auto">سلام</p>');
  expect(screen.queryByRole('button')).toBeNull();
});

it('a visitor’s message: the translation, its language, and the original on a click', () => {
  const inbound = inboundOf({ state: 'ready', view: viewOf({ source_language: 'de', target_language: 'fa', text: 'سفارش من کجاست؟' }) });
  render(<Bubble message={{ body: 'Wo ist meine Bestellung?' }} inbound={inbound} />);
  expect(text().textContent).toBe('سفارش من کجاست؟');
  expect([text().dir, text().lang]).toEqual(['rtl', 'fa']);
  expect(screen.getByText('Translated from German')).toBeTruthy();

  fireEvent.click(screen.getByRole('button', { name: 'Show original' }));
  expect(text().textContent).toBe('Wo ist meine Bestellung?');
  expect([text().dir, text().lang]).toEqual(['ltr', 'de']);
  // Copy takes what is on screen.
  expect(copied()).toBe('Wo ist meine Bestellung?');
  fireEvent.click(screen.getByRole('button', { name: 'Show translation' }));
  expect(copied()).toBe('سفارش من کجاست؟');
});

it('a language no widget speaks is still named, and its direction read from its letters', () => {
  render(<Bubble message={{ body: 'Var är min beställning?' }} inbound={inboundOf({ state: 'ready', view: viewOf({ source_language: 'sv' }) })} />);
  expect(screen.getByText('Translated from Swedish')).toBeTruthy();
  fireEvent.click(screen.getByRole('button', { name: 'Show original' }));
  expect([text().dir, text().lang]).toEqual(['auto', 'sv']);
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
});

it('while it is translated, the original is there to read', () => {
  render(<Bubble message={{ body: 'Hallo' }} inbound={inboundOf({ state: 'pending' })} />);
  expect(text().textContent).toBe('Hallo');
  expect(bubble()!.getAttribute('aria-busy')).toBe('true');
});

describe('a failure', () => {
  it('keeps the original, says why, and tries again on a click', () => {
    const inbound = inboundOf({ state: 'failed', view: viewOf({ status: 'failed', text: null, error: 'ai_allowance_exhausted' }) });
    render(<Bubble message={{ body: 'Hallo' }} inbound={inbound} />);
    expect(text().textContent).toBe('Hallo');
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
