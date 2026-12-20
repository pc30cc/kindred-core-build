import { useEffect, type RefObject } from 'react';

/**
 * Keeps a list's chosen row in sight inside its Radix scroll area. When `key`
 * changes (and on mount) a row out of sight is brought to the middle of the
 * area, by scrolling the area itself, never the page. A row opened from a
 * link far down a long list (`?type=ai`, `?provider=apirone`) is then shown
 * highlighted, with its neighbours around it, instead of hidden below the
 * fold. A row taller than the area shows its top. A row already in sight, or
 * a list that is not displayed (the sidebar on a phone), is left as it is.
 */
export function useRevealInScrollArea(
  root: RefObject<HTMLElement | null>,
  selector: string,
  key: unknown,
): void {
  useEffect(() => {
    const viewport = root.current?.querySelector<HTMLElement>('[data-radix-scroll-area-viewport]');
    const row = viewport?.querySelector<HTMLElement>(selector);
    if (!viewport || !row) return;
    const box = viewport.getBoundingClientRect();
    const r = row.getBoundingClientRect();
    if (box.height === 0) return;
    if (r.top >= box.top && r.bottom <= box.bottom) return;
    viewport.scrollTop += r.height >= box.height
      ? r.top - box.top
      : (r.top + r.height / 2) - (box.top + box.height / 2);
  }, [root, selector, key]);
}
