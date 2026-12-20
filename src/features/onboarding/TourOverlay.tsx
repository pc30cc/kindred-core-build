/**
 * The spotlight tour: the page dimmed, one element of the menu lit with a
 * soft pulse, and a card beside it with the step's words and Back / Next.
 *
 * Steps name their element by `data-tour` (both panel shells carry the same
 * values: AppSidebar/AppTopBar and the Art shell), several in order; the
 * first one on screen is lit: the item itself, else where it is folded away
 * ("More" in the Art shell's bar, "Menu" on a phone's bottom bar), with a
 * line under the body that says so. When none is on screen, the card stands
 * in the middle of the screen instead, so the step still reads. The light
 * follows the element through resizes and scrolls (an item out of view in a
 * scrolled menu is brought into view first); the card flips to whichever
 * side has room, in either direction.
 *
 * Keyboard: Esc closes the tour, the arrow keys move (mirrored right to
 * left), Enter goes on, Tab stays inside the card, wherever focus is (the
 * keys are caught on the window, first), but a key held down decides nothing
 * (its repeats are dropped), and keys aimed at a layer drawn above the tour
 * (a call's window) are that layer's. The panel's own shortcuts (Ctrl/⌘ with
 * a key) wait until the tour is over; the browser's still work, but its
 * Ctrl/⌘ K, which is the panel's search. The card takes focus once it stands
 * in its place, and focus returns where it was when it goes (unless it has
 * moved on). The page under it takes no click, even under another layer's
 * lock. While a call is up the tour steps aside (`hidden`: nothing drawn, no
 * key taken) and comes back at its step (OnboardingExperience). Every
 * motion stops under prefers-reduced-motion (onboarding.css).
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, CornerDownRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { holdPanelShortcuts } from './heldKeys';
import { MARGIN, findTourTarget, holeOf, placeCard, revealTourTarget, sameRect, type Rect } from './tourGeometry';

export interface SpotStep {
  key: string;
  anchors: readonly string[];
  title: string;
  body: string;
}

export interface TourLabels {
  next: string;
  back: string;
  skip: string;
  finish: string;
  stepOf: (current: number, total: number) => string;
  keys: string;
  /** A line under the body when the light falls on a fallback anchor (e.g. "More"). */
  hints?: Readonly<Record<string, string>>;
}

const CARD_W = 340;

/**
 * The lit element's rectangle, followed frame by frame while the step lasts,
 * and which of the step's anchors it is (`via`: a fallback such as "More"
 * when the item itself is folded away). `looked`: the first step has been
 * looked for (until then the card has no true place to stand).
 */
function useHole(anchors: readonly string[], stepKey: string): { hole: Rect | null; via: string | null; looked: boolean } {
  const [hole, setHole] = useState<Rect | null>(null);
  const [via, setVia] = useState<string | null>(null);
  const [looked, setLooked] = useState(false);
  const anchorList = anchors.join('|');
  useEffect(() => {
    const list = anchorList.split('|');
    // Bring it into view inside a scrolled menu (nothing moves when it shows).
    revealTourTarget(list);
    let frame = 0;
    // A step's first look is written whatever it finds, nothing included: a
    // step never keeps the light of the one before.
    let last: Rect | null | undefined;
    let lastVia: string | null | undefined;
    const tick = () => {
      const el = findTourTarget(list);
      const next = el ? holeOf(el) : null;
      if (last === undefined) setLooked(true);
      if (last === undefined || !sameRect(last, next)) {
        last = next;
        setHole(next);
      }
      const anchor = el?.dataset.tour ?? null;
      if (anchor !== lastVia) {
        lastVia = anchor;
        setVia(anchor);
      }
      frame = window.requestAnimationFrame(tick);
    };
    tick();
    return () => window.cancelAnimationFrame(frame);
  }, [anchorList, stepKey]);
  return { hole, via, looked };
}

function useViewport() {
  const [view, setView] = useState(() => ({ w: window.innerWidth, h: window.innerHeight }));
  useEffect(() => {
    const onResize = () => setView({ w: window.innerWidth, h: window.innerHeight });
    window.addEventListener('resize', onResize);
    return () => window.removeEventListener('resize', onResize);
  }, []);
  return view;
}

function focusables(root: HTMLElement | null): HTMLElement[] {
  if (!root) return [];
  return Array.from(root.querySelectorAll<HTMLElement>('button:not([disabled]), a[href], [tabindex]:not([tabindex="-1"])'));
}

/** The keys that decide something: held down, their repeats are dropped. */
const DECIDING_KEYS = new Set(['Escape', 'Enter', 'ArrowRight', 'ArrowLeft']);

export interface SpotlightCardProps {
  step: SpotStep;
  dir: 'rtl' | 'ltr';
  /** Above the title (e.g. "Step 2 of 7", or a badge). */
  eyebrow?: string;
  /** Under the body, before the buttons (e.g. the progress dots). */
  extra?: ReactNode;
  footer: ReactNode;
  onEscape: () => void;
  onArrow?: (direction: 'next' | 'back') => void;
  onEnter?: () => void;
  primaryRef: RefObject<HTMLButtonElement>;
  /** Read out once per step for screen readers (the step count). */
  announce?: string;
  /** A line under the body when the light falls on a fallback anchor, by anchor. */
  hints?: Readonly<Record<string, string>>;
}

/** The dimmed page, the light on the step's element and the card beside it. */
export function SpotlightCard({ step, dir, eyebrow, extra, footer, onEscape, onArrow, onEnter, primaryRef, announce, hints }: SpotlightCardProps) {
  const { hole, via, looked } = useHole(step.anchors, step.key);
  const hint = via && via !== step.anchors[0] ? hints?.[via] : undefined;
  const view = useViewport();
  const rootRef = useRef<HTMLDivElement>(null);
  const cardRef = useRef<HTMLDivElement>(null);
  const [size, setSize] = useState<{ w: number; h: number } | null>(null);
  const titleId = useId();
  const bodyId = useId();

  useLayoutEffect(() => {
    const el = cardRef.current;
    if (!el) return;
    const measure = () => setSize((prev) => {
      const next = { w: el.offsetWidth, h: el.offsetHeight };
      return prev && prev.w === next.w && prev.h === next.h ? prev : next;
    });
    measure();
    if (typeof ResizeObserver === 'undefined') return;
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Placed once measured and looked for: never first in the middle, then
  // beside its element.
  const placed = size && looked ? placeCard(hole, size, view) : null;
  const isPlaced = placed !== null;

  // Where focus was before the card: it goes back there when the card goes
  // (read before the card takes it), unless it has moved on since (into a
  // call's window the card stepped aside for).
  useLayoutEffect(() => {
    const before = document.activeElement instanceof HTMLElement ? document.activeElement : null;
    const root = rootRef.current;
    return () => {
      const now = document.activeElement;
      const stillOurs = !now || now === document.body || (!!root && root.contains(now));
      if (stillOurs && before && before !== document.body && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);
  // The step's main button takes focus once the card stands in its place (a
  // card still hidden while it is measured cannot take it), and again on
  // every step.
  useEffect(() => {
    if (isPlaced) primaryRef.current?.focus({ preventScroll: true });
  }, [step.key, primaryRef, isPlaced]);
  // Its first place is taken at once; only later moves glide (else it would
  // fly in from where it waited to be measured).
  const [glides, setGlides] = useState(false);
  useEffect(() => {
    if (!isPlaced || glides) return;
    const frame = window.requestAnimationFrame(() => setGlides(true));
    return () => window.cancelAnimationFrame(frame);
  }, [isPlaced, glides]);

  // The keys, caught on the window before anything else sees them.
  const keys = useRef({ onEscape, onArrow, onEnter, dir });
  keys.current = { onEscape, onArrow, onEnter, dir };
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const { onEscape: escape, onArrow: arrowKey, onEnter: enter, dir: direction } = keys.current;
      const card = cardRef.current;
      const inCard = !!card && e.target instanceof Node && card.contains(e.target);
      const stop = () => {
        e.preventDefault();
        e.stopPropagation();
      };
      // Not for the panel (its search would open under the card).
      if (holdPanelShortcuts(e)) return;
      // A key aimed at a layer drawn above the tour (a call's window, its
      // ringing card) is that layer's.
      const target = e.target instanceof Element ? e.target : null;
      const root = rootRef.current;
      if (target && target !== document.body && target !== document.documentElement && !(root && root.contains(target))) return;
      // Held down, a key decides nothing more (a held Esc or Enter from the
      // intro would otherwise run through the tour).
      if (e.repeat && DECIDING_KEYS.has(e.key)) {
        stop();
        return;
      }
      if (e.key === 'Escape') {
        stop();
        escape();
      } else if (arrowKey && (e.key === 'ArrowRight' || e.key === 'ArrowLeft') && !e.altKey && !e.ctrlKey && !e.metaKey) {
        stop();
        const forward = direction === 'rtl' ? e.key === 'ArrowLeft' : e.key === 'ArrowRight';
        arrowKey(forward ? 'next' : 'back');
      } else if (e.key === 'Enter') {
        // A button of the card answers Enter itself; anywhere else, Enter goes on.
        if (inCard && e.target instanceof HTMLElement && e.target.tagName === 'BUTTON') return;
        stop();
        enter?.();
      } else if (e.key === 'Tab') {
        const items = focusables(card);
        stop();
        if (items.length === 0) return;
        const i = inCard ? items.indexOf(document.activeElement as HTMLElement) : -1;
        const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i === -1 || i === items.length - 1 ? 0 : i + 1);
        items[next].focus();
      }
    };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, []);

  const arrow = placed?.arrow;
  return createPortal(
    <div ref={rootRef} dir={dir} data-onboarding="spotlight">
      {/* Catches every click on the page while the tour is open (even under a
          dialog's lock on the page, which would let clicks through). */}
      <div className="pointer-events-auto fixed inset-0 z-[90]" aria-hidden onMouseDown={(e) => e.preventDefault()} />
      {hole ? (
        <>
          <div
            aria-hidden
            className="ob-hole pointer-events-none fixed z-[90] rounded-[14px]"
            style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h, boxShadow: '0 0 0 200vmax rgba(10, 16, 28, 0.56)' }}
          />
          <div
            aria-hidden
            className="ob-hole ob-ring pointer-events-none fixed z-[91] rounded-[14px] ring-2 ring-primary"
            style={{ left: hole.x, top: hole.y, width: hole.w, height: hole.h }}
          />
        </>
      ) : (
        <div aria-hidden className="pointer-events-none fixed inset-0 z-[90] bg-[rgba(10,16,28,0.56)]" />
      )}
      <div
        ref={cardRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        aria-describedby={bodyId}
        tabIndex={-1}
        data-onboarding-step={step.key}
        data-glides={glides ? '' : undefined}
        className="ob-card pointer-events-auto fixed z-[92] rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl outline-none"
        style={{
          width: Math.min(CARD_W, view.w - 2 * MARGIN),
          left: placed ? placed.x : -9999,
          top: placed ? placed.y : -9999,
          visibility: placed ? 'visible' : 'hidden',
        }}
      >
        <div key={step.key} className="ob-pop p-5">
          {eyebrow && <p className="mb-1.5 text-xs font-semibold text-primary">{eyebrow}</p>}
          <h2 id={titleId} className="text-base font-bold leading-7 text-foreground">{step.title}</h2>
          <p id={bodyId} className="mt-1 text-sm leading-6 text-muted-foreground">{step.body}</p>
          {hint && (
            <p data-onboarding-hint className="mt-2 flex items-center gap-1.5 text-xs font-medium text-foreground/80">
              <CornerDownRight className="h-3.5 w-3.5 shrink-0 text-primary rtl:-scale-x-100" aria-hidden />
              {hint}
            </p>
          )}
          {extra}
          <div className="mt-4 flex flex-wrap items-center gap-2">{footer}</div>
        </div>
        {arrow && (
          <span
            aria-hidden
            className={cn(
              'pointer-events-none absolute h-3 w-3 rotate-45 border-border bg-popover',
              arrow.side === 'left' && '-left-[7px] border-b border-l',
              arrow.side === 'right' && '-right-[7px] border-r border-t',
              arrow.side === 'top' && '-top-[7px] border-l border-t',
              arrow.side === 'bottom' && '-bottom-[7px] border-b border-r',
            )}
            style={
              arrow.side === 'left' || arrow.side === 'right'
                ? { top: arrow.offset - 6 }
                : { left: arrow.offset - 6 }
            }
          />
        )}
        {announce && <span className="sr-only" aria-live="polite">{announce}</span>}
      </div>
    </div>,
    document.body,
  );
}

/** The tour itself: the steps in order with Back, Next and Skip. */
export function TourOverlay({
  steps,
  dir,
  labels,
  hidden = false,
  onFinish,
  onSkip,
  onStepChange,
}: {
  steps: SpotStep[];
  dir: 'rtl' | 'ltr';
  labels: TourLabels;
  /** Stepped aside (a call is up): nothing drawn and no key taken, the step kept. */
  hidden?: boolean;
  onFinish: () => void;
  onSkip: () => void;
  onStepChange?: (key: string) => void;
}) {
  const [index, setIndex] = useState(0);
  const primaryRef = useRef<HTMLButtonElement>(null);
  const total = steps.length;
  const step = steps[Math.min(index, total - 1)];
  const last = index >= total - 1;

  useEffect(() => {
    if (step) onStepChange?.(step.key);
  }, [step, onStepChange]);

  const next = useCallback(() => {
    if (last) onFinish();
    else setIndex((i) => Math.min(i + 1, total - 1));
  }, [last, onFinish, total]);
  const back = useCallback(() => setIndex((i) => Math.max(0, i - 1)), []);

  if (!step || hidden) return null;
  const Forward = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const stepOf = labels.stepOf(index + 1, total);
  return (
    <SpotlightCard
      step={step}
      dir={dir}
      eyebrow={stepOf}
      announce={stepOf}
      hints={labels.hints}
      primaryRef={primaryRef}
      onEscape={onSkip}
      onArrow={(d) => (d === 'next' ? next() : back())}
      onEnter={next}
      extra={
        <div className="mt-3 flex items-center gap-1.5" aria-hidden>
          {steps.map((s, i) => (
            <span
              key={s.key}
              className={cn(
                'h-1.5 rounded-full transition-all duration-300 motion-reduce:transition-none',
                i === index ? 'w-5 bg-primary' : i < index ? 'w-1.5 bg-primary/50' : 'w-1.5 bg-muted-foreground/25',
              )}
            />
          ))}
        </div>
      }
      footer={
        <>
          <button
            type="button"
            onClick={onSkip}
            className="me-auto rounded-md px-1 py-1 text-xs font-medium text-muted-foreground underline-offset-4 hover:text-foreground hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            title={labels.keys}
          >
            {labels.skip}
          </button>
          {index > 0 && (
            <Button type="button" variant="outline" size="sm" onClick={back} className="rounded-xl">
              {labels.back}
            </Button>
          )}
          <Button ref={primaryRef} type="button" size="sm" onClick={next} className="gap-1.5 rounded-xl">
            {last ? labels.finish : labels.next}
            {!last && <Forward className="h-4 w-4" aria-hidden />}
          </Button>
        </>
      }
    />
  );
}
