/**
 * The panel has two kinds of toasts in one corner. On a phone they start below
 * the header of what is open (the lowest one on screen), on a wide window at
 * their usual place; and while the first kind shows something, the second
 * starts under it.
 *
 * @vitest-environment jsdom
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { act, cleanup, render } from '@testing-library/react';
import { ToastsBelow } from '@/components/ui/toast-place';
import { Toaster } from '@/components/ui/toaster';
import { toast } from '@/hooks/use-toast';

let phone = true;
let observers: { run: () => void; seen: Element[] }[] = [];
const height = (el: Element) => (el.childElementCount ? 96 : 32);

beforeEach(() => {
  phone = true;
  observers = [];
  vi.stubGlobal('ResizeObserver', class {
    seen: Element[] = [];
    constructor(readonly run: () => void) { observers.push(this); }
    observe(el: Element) { this.seen.push(el); }
    unobserve() { /* not used */ }
    disconnect() { observers = observers.filter((o) => o !== this); }
  });
  window.matchMedia = ((query: string) => ({ matches: query.includes('max-width: 767px') && phone, media: query, addEventListener: () => undefined, removeEventListener: () => undefined })) as unknown as typeof window.matchMedia;
  // A header's end lies where its test says; one that is hidden has no width.
  vi.spyOn(HTMLElement.prototype, 'getBoundingClientRect').mockImplementation(function (this: HTMLElement) {
    const at = this.parentElement?.dataset;
    return { width: at?.hidden ? 0 : 390, bottom: Number(at?.bottom ?? 0) } as DOMRect;
  });
  vi.spyOn(HTMLElement.prototype, 'offsetHeight', 'get').mockImplementation(function (this: HTMLElement) { return height(this); });
});
afterEach(() => { cleanup(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

const css = (name: string) => document.documentElement.style.getPropertyValue(name);
const header = (bottom: number, hidden = false) => <div key={bottom} data-bottom={bottom} data-hidden={hidden || undefined}><ToastsBelow /></div>;

it('on a phone: below the lowest header on screen, and back when it goes', () => {
  const { rerender, unmount } = render(<>{header(100)}{header(164)}</>);
  expect(css('--toast-top')).toBe('164px');
  rerender(<>{header(100)}</>);
  expect(css('--toast-top')).toBe('100px');
  // Hidden behind the open thread it does not count.
  rerender(<>{header(100)}{header(190, true)}</>);
  expect(css('--toast-top')).toBe('100px');
  unmount();
  expect(css('--toast-top')).toBe('');
});

it('on a wide window they keep their place', () => {
  phone = false;
  render(header(164));
  expect(css('--toast-top')).toBe('');
});

it('the first kind makes room for the second only while it shows something', () => {
  render(<Toaster />);
  const viewport = document.querySelector('[data-slot="toast-viewport"]') as HTMLElement;
  const measured = () => act(() => { observers.filter((o) => o.seen.includes(viewport)).forEach((o) => o.run()); });
  measured();
  expect(css('--toast-room')).toBe('');
  let shown!: ReturnType<typeof toast>;
  act(() => { shown = toast({ title: 'x' }); });
  measured();
  expect(css('--toast-room')).toBe('96px');
  act(() => { shown.dismiss(); });
  measured();
  expect(css('--toast-room')).toBe('');
});
