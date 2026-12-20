/**
 * Where the tour's light and card go (TourOverlay): the element a step points
 * at, the lit rectangle around it, and the card's place beside it with its
 * arrow. No React here.
 */
export interface Rect {
  x: number;
  y: number;
  w: number;
  h: number;
}

const PAD = 6;
const GAP = 16;
export const MARGIN = 12;

/** An element is on screen: drawn, not hidden, and at least partly inside the window. */
function onScreen(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  if (r.right <= 0 || r.bottom <= 0 || r.left >= window.innerWidth || r.top >= window.innerHeight) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
}

/** The first element on screen among the step's anchors, in order. */
export function findTourTarget(anchors: readonly string[]): HTMLElement | null {
  const marked = Array.from(document.querySelectorAll<HTMLElement>('[data-tour]'));
  for (const anchor of anchors) {
    for (const el of marked) if (el.dataset.tour === anchor && onScreen(el)) return el;
  }
  return null;
}

export function holeOf(el: HTMLElement): Rect {
  const r = el.getBoundingClientRect();
  const x = Math.max(4, r.left - PAD);
  const y = Math.max(4, r.top - PAD);
  const right = Math.min(window.innerWidth - 4, r.right + PAD);
  const bottom = Math.min(window.innerHeight - 4, r.bottom + PAD);
  return { x, y, w: Math.max(0, right - x), h: Math.max(0, bottom - y) };
}

const clamp = (v: number, lo: number, hi: number) => Math.min(Math.max(v, lo), Math.max(lo, hi));

type Side = 'left' | 'right' | 'top' | 'bottom';

/** Where the card goes and where its arrow points, for a hole (null: centred). */
export function placeCard(
  hole: Rect | null,
  card: { w: number; h: number },
  view: { w: number; h: number },
): { x: number; y: number; arrow: { side: Side; offset: number } | null } {
  const { w, h } = card;
  if (!hole) return { x: (view.w - w) / 2, y: Math.max(MARGIN, (view.h - h) / 2), arrow: null };
  const cx = hole.x + hole.w / 2;
  const cy = hole.y + hole.h / 2;
  const room = {
    left: hole.x - GAP - MARGIN,
    right: view.w - (hole.x + hole.w) - GAP - MARGIN,
    top: hole.y - GAP - MARGIN,
    bottom: view.h - (hole.y + hole.h) - GAP - MARGIN,
  };
  // A menu item in a side rail (not in the top bar): beside it, towards the
  // middle of the screen. Anything else: below it, else above it.
  const inRail = (cx < view.w * 0.3 || cx > view.w * 0.7) && hole.y > 64;
  const towardsMiddle: Side = cx > view.w / 2 ? 'left' : 'right';
  const away: Side = towardsMiddle === 'left' ? 'right' : 'left';
  const order: Side[] = inRail ? [towardsMiddle, away, 'bottom', 'top'] : ['bottom', 'top', towardsMiddle, away];
  const fits = (side: Side) => (side === 'left' || side === 'right' ? room[side] >= w : room[side] >= h);
  const side = order.find(fits);
  if (!side) return { x: (view.w - w) / 2, y: Math.max(MARGIN, (view.h - h) / 2), arrow: null };
  if (side === 'left' || side === 'right') {
    const x = side === 'left' ? hole.x - GAP - w : hole.x + hole.w + GAP;
    const y = clamp(cy - h / 2, MARGIN, view.h - h - MARGIN);
    // The card is on the target's left: its arrow is on its own right edge.
    return { x, y, arrow: { side: side === 'left' ? 'right' : 'left', offset: clamp(cy - y, 20, h - 20) } };
  }
  const y = side === 'bottom' ? hole.y + hole.h + GAP : hole.y - GAP - h;
  const x = clamp(cx - w / 2, MARGIN, view.w - w - MARGIN);
  return { x, y, arrow: { side: side === 'bottom' ? 'top' : 'bottom', offset: clamp(cx - x, 20, w - 20) } };
}

export function sameRect(a: Rect | null, b: Rect | null): boolean {
  if (!a || !b) return a === b;
  return Math.abs(a.x - b.x) < 0.5 && Math.abs(a.y - b.y) < 0.5 && Math.abs(a.w - b.w) < 0.5 && Math.abs(a.h - b.h) < 0.5;
}
