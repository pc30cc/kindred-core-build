/**
 * Super Admin → Providers: the side list of types and the vendor list scroll
 * on short screens. A row opened from a link far down the list
 * (`?type=ai`, `?provider=apirone`) is brought to the middle of the list by
 * scrolling the list's own scroll area, never the page
 * (src/hooks/useRevealInScrollArea.ts).
 */
import { describe, expect, it } from 'vitest';
import { render } from '@testing-library/react';
import { useRef } from 'react';
import { useRevealInScrollArea } from '@/hooks/useRevealInScrollArea';

type Box = { top: number; height: number };

/** Gives an element a fixed on-screen box (jsdom lays nothing out). */
function place(el: HTMLElement, box: Box) {
  el.getBoundingClientRect = () =>
    ({ top: box.top, bottom: box.top + box.height, height: box.height, left: 0, right: 200, width: 200, x: 0, y: box.top, toJSON: () => ({}) }) as DOMRect;
}

function List({ selected, viewport, row, from }: { selected: string; viewport: Box; row: Box; from: number }) {
  const root = useRef<HTMLDivElement>(null);
  useRevealInScrollArea(root, '[aria-selected="true"]', selected);
  return (
    <div ref={root}>
      <div
        data-radix-scroll-area-viewport=""
        ref={(el) => { if (el) { place(el, viewport); el.scrollTop = from; } }}
      >
        <button type="button" role="tab" aria-selected="true" ref={(el) => { if (el) place(el, row); }}>{selected}</button>
      </div>
    </div>
  );
}

/** Where the list is scrolled after the hook ran, from `from`. */
function scrollTopAfter(viewport: Box, row: Box, from = 300): number {
  const { container } = render(<List selected="apirone" viewport={viewport} row={row} from={from} />);
  return (container.querySelector('[data-radix-scroll-area-viewport]') as HTMLElement).scrollTop;
}

describe('a long list keeps its chosen row in sight', () => {
  it('a row below the fold is brought to the middle of the list', () => {
    // The box is 100..516 (middle 308); the row sits at 943..983 (middle 963).
    expect(scrollTopAfter({ top: 100, height: 416 }, { top: 943, height: 40 })).toBe(300 + (963 - 308));
  });

  it('a row above the box is brought to the middle too', () => {
    // The row sits at 20..60 (middle 40).
    expect(scrollTopAfter({ top: 100, height: 416 }, { top: 20, height: 40 })).toBe(300 - (308 - 40));
  });

  it('a row already in sight leaves the list where it is', () => {
    expect(scrollTopAfter({ top: 100, height: 416 }, { top: 200, height: 40 })).toBe(300);
    // At the box's very edges it is still in sight.
    expect(scrollTopAfter({ top: 100, height: 416 }, { top: 100, height: 40 })).toBe(300);
    expect(scrollTopAfter({ top: 100, height: 416 }, { top: 476, height: 40 })).toBe(300);
  });

  it('a row taller than the box shows its top', () => {
    expect(scrollTopAfter({ top: 100, height: 50 }, { top: 300, height: 120 })).toBe(300 + 200);
  });

  it('a list that is not displayed (the side list on a phone) is left alone', () => {
    expect(scrollTopAfter({ top: 0, height: 0 }, { top: 0, height: 0 })).toBe(300);
  });
});
