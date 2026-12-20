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

interface Box {
  left: number;
  top: number;
  right: number;
  bottom: number;
}

/** Shows less than this of itself (or all of itself, when smaller): not on screen. */
const MIN_SHOWN = 20;

/** Drawn at all: a size, and not hidden. */
function drawn(el: HTMLElement): boolean {
  const r = el.getBoundingClientRect();
  if (r.width < 4 || r.height < 4) return false;
  const style = window.getComputedStyle(el);
  return style.visibility !== 'hidden' && style.display !== 'none' && Number(style.opacity) !== 0;
}

/**
 * The part of an element that shows: inside the window and inside every box
 * that clips it (a menu that scrolls: an item scrolled out of it, or a menu
 * squeezed to nothing on a short window, shows nothing).
 */
function shownBox(el: HTMLElement): Box {
  const r = el.getBoundingClientRect();
  let box: Box = { left: r.left, top: r.top, right: r.right, bottom: r.bottom };
  const clip = (b: Box) => {
    box = { left: Math.max(box.left, b.left), top: Math.max(box.top, b.top), right: Math.min(box.right, b.right), bottom: Math.min(box.bottom, b.bottom) };
  };
  clip({ left: 0, top: 0, right: window.innerWidth, bottom: window.innerHeight });
  for (let p = el.parentElement; p && p !== document.body && p !== document.documentElement; p = p.parentElement) {
    const style = window.getComputedStyle(p);
    if (style.overflowX !== 'visible' || style.overflowY !== 'visible') clip(p.getBoundingClientRect());
  }
  return box;
}

/** An element is on screen: drawn, not hidden, and enough of it shows (in the window, and in a menu that scrolls). */
function onScreen(el: HTMLElement): boolean {
  if (!drawn(el)) return false;
  const r = el.getBoundingClientRect();
  const box = shownBox(el);
  return box.right - box.left >= Math.min(r.width, MIN_SHOWN) && box.bottom - box.top >= Math.min(r.height, MIN_SHOWN);
}

function firstMarked(anchors: readonly string[], accept: (el: HTMLElement) => boolean): HTMLElement | null {
  const marked = Array.from(document.querySelectorAll<HTMLElement>('[data-tour]'));
  for (const anchor of anchors) {
    for (const el of marked) if (el.dataset.tour === anchor && accept(el)) return el;
  }
  return null;
}

/** The first element on screen among the step's anchors, in order. */
export function findTourTarget(anchors: readonly string[]): HTMLElement | null {
  return firstMarked(anchors, onScreen);
}

const SCROLLS = /^(auto|scroll|overlay)$/;

/**
 * Before a step is lit: its first element that is drawn, scrolled into view
 * inside its menu (an item scrolled out of a long menu shows again; one in a
 * menu with no room to show it stays out, and the step falls back). Only the
 * nearest box that scrolls moves, as little as needed: never a box that
 * clips without scrolling (the person could not scroll it back), never the
 * page.
 */
export function revealTourTarget(anchors: readonly string[]): void {
  const el = firstMarked(anchors, drawn);
  if (!el) return;
  for (let box = el.parentElement; box && box !== document.body && box !== document.documentElement; box = box.parentElement) {
    const style = window.getComputedStyle(box);
    const scrollsY = SCROLLS.test(style.overflowY) && box.scrollHeight > box.clientHeight;
    const scrollsX = SCROLLS.test(style.overflowX) && box.scrollWidth > box.clientWidth;
    if (!scrollsY && !scrollsX) continue;
    const outer = box.getBoundingClientRect();
    const r = el.getBoundingClientRect();
    if (scrollsY) {
      if (r.top < outer.top) box.scrollTop -= outer.top - r.top;
      else if (r.bottom > outer.bottom) box.scrollTop += Math.min(r.bottom - outer.bottom, r.top - outer.top);
    }
    if (scrollsX) {
      if (r.left < outer.left) box.scrollLeft -= outer.left - r.left;
      else if (r.right > outer.right) box.scrollLeft += Math.min(r.right - outer.right, r.left - outer.left);
    }
    return;
  }
}

/** The lit rectangle: the part of the element that shows, with a little room around it. */
export function holeOf(el: HTMLElement): Rect {
  const box = shownBox(el);
  const x = Math.max(4, box.left - PAD);
  const y = Math.max(4, box.top - PAD);
  const right = Math.min(window.innerWidth - 4, box.right + PAD);
  const bottom = Math.min(window.innerHeight - 4, box.bottom + PAD);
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
