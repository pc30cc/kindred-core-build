/**
 * A message box as tall as its words (src/hooks/useAutoGrow.ts). jsdom has no
 * layout, so a box here holds `perLine` letters a line, 20px each, and, like a
 * browser's, never says it needs less than the height it has.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { useRef } from 'react';
import { useAutoGrow } from '@/hooks/useAutoGrow';

let perLine = 10;
let width = 100;
/** The row's own height whenever the box is measured, as the thread above it would feel it. */
let rowHeld: string[] = [];
/** What is watched for a new size, and who is told of it. */
const watched = new Map<Element, () => void>();

beforeEach(() => {
  perLine = 10; width = 100; rowHeld = []; watched.clear();
  vi.stubGlobal('ResizeObserver', class {
    constructor(private cb: () => void) {}
    observe(el: Element) { watched.set(el, this.cb); }
    disconnect() { watched.forEach((cb, el) => { if (cb === this.cb) watched.delete(el); }); }
  });
  vi.spyOn(HTMLElement.prototype, 'clientWidth', 'get').mockImplementation(() => width);
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockReturnValue(48);
  vi.spyOn(HTMLElement.prototype, 'scrollHeight', 'get').mockImplementation(function (this: HTMLElement) {
    rowHeld.push(this.parentElement!.style.minHeight);
    const { value } = this as HTMLTextAreaElement;
    return Math.max(Math.ceil(value.length / perLine) || 1, parseInt(this.style.height, 10) / 20 || 0) * 20;
  });
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

function Host({ text, shown = true, id = 'a' }: { text: string; shown?: boolean; id?: string }) {
  const ref = useRef<HTMLTextAreaElement>(null);
  useAutoGrow(ref, text);
  return <div>{shown && <textarea key={id} ref={ref} value={text} readOnly rows={1} />}</div>;
}
const box = () => document.querySelector('textarea')!;

it('is as tall as its words, and small again once they are gone', () => {
  const { rerender } = render(<Host text="" />);
  expect(box().style.height).toBe('20px');
  rerender(<Host text={'x'.repeat(25)} />);
  expect(box().style.height).toBe('60px');
  rerender(<Host text="x" />);
  expect(box().style.height).toBe('20px');
});

it('its row keeps its height while the box is measured, and is left as it was', () => {
  render(<Host text={'x'.repeat(25)} />);
  expect(rowHeld).toEqual(['48px']);
  expect(box().parentElement!.style.minHeight).toBe('');
  expect(box().style.overflowY).toBe('');
});

it('fits a box that comes after its text, and the one that takes its place', () => {
  const { rerender } = render(<Host text={'x'.repeat(25)} shown={false} />);
  rerender(<Host text={'x'.repeat(25)} />);
  expect(box().style.height).toBe('60px');
  const first = box();
  rerender(<Host text={'x'.repeat(25)} id="b" />);
  expect(box()).not.toBe(first);
  expect(box().style.height).toBe('60px');
  expect([...watched.keys()]).toEqual([box()]);
});

it('takes more lines when it gets narrower, and measures nothing when only its height changed', () => {
  render(<Host text={'x'.repeat(25)} />);
  rowHeld = [];
  act(() => watched.get(box())!());
  expect(rowHeld).toEqual([]);
  perLine = 5; width = 50;
  act(() => watched.get(box())!());
  expect(box().style.height).toBe('100px');
});
