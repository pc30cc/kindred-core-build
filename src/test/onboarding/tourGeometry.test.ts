/**
 * Where the tour looks (src/features/onboarding/tourGeometry.ts;
 * docs/operations/ONBOARDING_GUIDE.md): the element a step lights (the first
 * of its anchors that shows), the lit rectangle, and how a menu item is
 * brought into view: only inside the nearest menu that scrolls, as little as
 * needed, never by moving the page or a box that clips without scrolling
 * (the person could not scroll it back).
 *
 * jsdom draws nothing, so each element gets its rectangle (and is made
 * opaque); a box that is not meant to clip says so (overflow: visible).
 */
import { afterEach, describe, expect, it, vi } from 'vitest';
import { findTourTarget, holeOf, revealTourTarget } from '@/features/onboarding/tourGeometry';

function at(el: HTMLElement, x: number, y: number, w: number, h: number): HTMLElement {
  el.style.opacity = '1';
  el.getBoundingClientRect = () =>
    ({ x, y, left: x, top: y, width: w, height: h, right: x + w, bottom: y + h, toJSON: () => ({}) }) as DOMRect;
  return el;
}

function node(parent: HTMLElement, style: Partial<CSSStyleDeclaration> = {}, tour?: string): HTMLElement {
  const el = document.createElement(tour ? 'a' : 'div');
  Object.assign(el.style, style);
  if (tour) el.dataset.tour = tour;
  parent.appendChild(el);
  return el;
}

/** A box with more inside than it shows (jsdom measures no content). */
function overflowing(el: HTMLElement, content: { w: number; h: number }, shown: { w: number; h: number }) {
  Object.defineProperty(el, 'scrollHeight', { configurable: true, value: content.h });
  Object.defineProperty(el, 'clientHeight', { configurable: true, value: shown.h });
  Object.defineProperty(el, 'scrollWidth', { configurable: true, value: content.w });
  Object.defineProperty(el, 'clientWidth', { configurable: true, value: shown.w });
}

afterEach(() => {
  document.body.replaceChildren();
  vi.restoreAllMocks();
});

describe('the element a step lights', () => {
  it("the first of the step's anchors that shows, in the step's order", () => {
    const rail = at(node(document.body, { overflow: 'visible' }), 0, 0, 240, 768);
    at(node(rail, {}, 'nav-more'), 16, 600, 200, 40);
    const inbox = at(node(rail, {}, 'nav-inbox'), 16, 120, 200, 40);
    expect(findTourTarget(['nav-inbox', 'nav-more'])).toBe(inbox);
    // Faded out, or too small to be seen: the next anchor.
    inbox.style.opacity = '0';
    expect(findTourTarget(['nav-inbox', 'nav-more'])?.dataset.tour).toBe('nav-more');
    inbox.style.opacity = '1';
    at(inbox, 16, 120, 2, 2);
    expect(findTourTarget(['nav-inbox', 'nav-more'])?.dataset.tour).toBe('nav-more');
  });

  it('an item scrolled out of its menu does not show: the step falls back', () => {
    const rail = at(node(document.body, { overflow: 'visible' }), 0, 0, 240, 768);
    const menu = at(node(rail, { overflowY: 'auto', overflowX: 'hidden' }), 0, 0, 240, 400);
    at(node(menu, {}, 'nav-team'), 16, 500, 200, 40);
    at(node(rail, {}, 'nav-more'), 16, 700, 200, 40);
    expect(findTourTarget(['nav-team', 'nav-more'])?.dataset.tour).toBe('nav-more');
    // Half of it in the menu is enough.
    at(menu.firstElementChild as HTMLElement, 16, 380, 200, 40);
    expect(findTourTarget(['nav-team', 'nav-more'])?.dataset.tour).toBe('nav-team');
  });

  it('the light is the part that shows, with room around it, inside the window', () => {
    const rail = at(node(document.body, { overflow: 'visible' }), 0, 0, 240, 768);
    const menu = at(node(rail, { overflowY: 'auto', overflowX: 'hidden' }), 0, 0, 240, 400);
    const team = at(node(menu, {}, 'nav-team'), 16, 380, 200, 40);
    // Cut by the menu at 400, then 6 around it, never past the window's edge.
    expect(holeOf(team)).toEqual({ x: 10, y: 374, w: 212, h: 32 });
    const account = at(node(rail, {}, 'account'), 0, 0, 40, 40);
    expect(holeOf(account)).toEqual({ x: 4, y: 4, w: 42, h: 42 });
  });
});

describe('bringing it into view', () => {
  function railWithMenu() {
    const aside = at(node(document.body, { overflow: 'hidden' }), 0, 0, 240, 768);
    overflowing(aside, { w: 240, h: 1200 }, { w: 240, h: 768 });
    const menu = at(node(aside, { overflowY: 'auto', overflowX: 'hidden' }), 0, 100, 240, 400);
    overflowing(menu, { w: 240, h: 900 }, { w: 240, h: 400 });
    return { aside, menu };
  }

  it('scrolls the nearest menu that scrolls, by as little as needed', () => {
    const { aside, menu } = railWithMenu();
    at(node(menu, {}, 'nav-team'), 16, 560, 200, 40);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    revealTourTarget(['nav-team', 'nav-more']);
    // Its bottom (600) to the menu's (500).
    expect(menu.scrollTop).toBe(100);
    expect(aside.scrollTop).toBe(0);
    expect(scrollTo).not.toHaveBeenCalled();
  });

  it("an item above the menu's top scrolls it back up", () => {
    const { menu } = railWithMenu();
    menu.scrollTop = 300;
    at(node(menu, {}, 'nav-inbox'), 16, 40, 200, 40);
    revealTourTarget(['nav-inbox']);
    expect(menu.scrollTop).toBe(240);
  });

  it('an item taller than the menu shows its top', () => {
    const { menu } = railWithMenu();
    at(node(menu, {}, 'nav-team'), 16, 450, 200, 500);
    revealTourTarget(['nav-team']);
    expect(menu.scrollTop).toBe(350);
  });

  it('never scrolls a box that only clips, nor the page', () => {
    const aside = at(node(document.body, { overflow: 'hidden' }), 0, 0, 240, 768);
    overflowing(aside, { w: 240, h: 1200 }, { w: 240, h: 768 });
    at(node(aside, {}, 'nav-team'), 16, 900, 200, 40);
    const scrollTo = vi.spyOn(window, 'scrollTo').mockImplementation(() => {});
    // jsdom has no scrollIntoView (which scrolls every box up to the page): lent for this test.
    const had = Object.getOwnPropertyDescriptor(Element.prototype, 'scrollIntoView');
    const scrollIntoView = vi.fn();
    Object.defineProperty(Element.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView });
    try {
      revealTourTarget(['nav-team']);
      expect(aside.scrollTop).toBe(0);
      expect(document.documentElement.scrollTop).toBe(0);
      expect(scrollTo).not.toHaveBeenCalled();
      expect(scrollIntoView).not.toHaveBeenCalled();
    } finally {
      if (had) Object.defineProperty(Element.prototype, 'scrollIntoView', had);
      else delete (Element.prototype as { scrollIntoView?: unknown }).scrollIntoView;
    }
  });

  it('an item already in view, or not drawn at all, moves nothing', () => {
    const { menu } = railWithMenu();
    const team = at(node(menu, {}, 'nav-team'), 16, 200, 200, 40);
    revealTourTarget(['nav-team']);
    expect(menu.scrollTop).toBe(0);
    team.style.display = 'none';
    at(team, 16, 900, 200, 40);
    revealTourTarget(['nav-team']);
    expect(menu.scrollTop).toBe(0);
  });
});
