/**
 * A voice note whose file does not say how long it is (Chrome's recordings):
 * the player finds the length once, starts from the beginning, and can be
 * followed and moved in like any other.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { cleanup, fireEvent, render } from '@testing-library/react';

vi.mock('@/i18n', () => ({ useTranslation: () => ({ t: (k: string) => k, dir: 'ltr', locale: 'en' }) }));
const { MessageAttachmentView } = await import('@/components/inbox/MessageAttachmentView');

let audio: HTMLAudioElement;
let container: HTMLElement;
/** What the media element knows, and every place it was sent to. */
let duration: number;
let position: number;
let sentTo: number[];

beforeEach(() => {
  duration = Infinity;
  position = 0;
  sentTo = [];
  const att = { id: 'att-1', file_name: 'voice-1.webm', mime_type: 'audio/webm', size_bytes: 4096, kind: 'audio' as const };
  ({ container } = render(<MessageAttachmentView att={att} t={(k: string) => k} isAgent={false} />));
  audio = container.querySelector('audio')!;
  Object.defineProperty(audio, 'duration', { configurable: true, get: () => duration });
  Object.defineProperty(audio, 'currentTime', { configurable: true, get: () => position, set: (v: number) => { sentTo.push(v); position = Math.min(v, 42); } });
});
afterEach(() => cleanup());

const slider = () => container.querySelector('[role="slider"]') as HTMLElement;

it('finds the length by going to the end once, and is back at the start', () => {
  fireEvent.loadedMetadata(audio);
  expect(sentTo).toHaveLength(1);
  // On the way there the clock stands still.
  fireEvent.timeUpdate(audio);
  expect(container.textContent).toContain('0:00');
  duration = 42;
  fireEvent.durationChange(audio);
  fireEvent.seeked(audio);
  expect(sentTo).toHaveLength(2);
  expect(sentTo[1]).toBe(0);
  expect(container.textContent).toContain('0:00 / 0:42');

  position = 21;
  fireEvent.timeUpdate(audio);
  expect(container.textContent).toContain('0:21 / 0:42');
  expect((slider().children[1] as HTMLElement).style.width).toBe('50%');

  slider().getBoundingClientRect = () => ({ left: 0, width: 100 }) as DOMRect;
  fireEvent(slider(), new MouseEvent('pointerdown', { bubbles: true, clientX: 25 }));
  expect(sentTo.at(-1)).toBe(10.5);
});

it('a player that never learns the length still plays from the start', () => {
  fireEvent.loadedMetadata(audio);
  fireEvent.seeked(audio);
  expect(sentTo.at(-1)).toBe(0);
  position = 3;
  fireEvent.timeUpdate(audio);
  expect(container.textContent).toContain('0:03');
  expect(container.textContent).not.toContain('/');
});

it('a file that says its length is left where it is', () => {
  duration = 7;
  fireEvent.loadedMetadata(audio);
  expect(sentTo).toEqual([]);
  expect(container.textContent).toContain('0:00 / 0:07');
});
