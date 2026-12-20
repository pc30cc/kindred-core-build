/**
 * The spotlight tour: the page dimmed, one element of the menu lit with a
 * soft pulse, and a card beside it with the step's words and Back / Next.
 *
 * Steps name their element by `data-tour` (both panel shells carry the same
 * values: AppSidebar/AppTopBar and the Art shell), several in order; the
 * first one on screen is lit. When none is (a phone, a folded "More" menu,
 * a collapsed rail), the card stands in the middle of the screen instead, so
 * the step still reads. The light follows the element through resizes and
 * scrolls; the card flips to whichever side has room, in either direction.
 *
 * Keyboard: Esc closes the tour, the arrow keys move (mirrored right to
 * left), Enter goes on, Tab stays inside the card. Focus returns where it
 * was when the tour ends. Every motion stops under prefers-reduced-motion
 * (onboarding.css).
 */
import {
  useCallback,
  useEffect,
  useId,
  useLayoutEffect,
  useRef,
  useState,
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { ArrowLeft, ArrowRight, CornerDownRight } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import { MARGIN, findTourTarget, holeOf, placeCard, sameRect, type Rect } from './tourGeometry';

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
 * when the item itself is folded away).
 */
function useHole(anchors: readonly string[], stepKey: string): { hole: Rect | null; via: string | null } {
  const [hole, setHole] = useState<Rect | null>(null);
  const [via, setVia] = useState<string | null>(null);
  const anchorList = anchors.join('|');
  useEffect(() => {
    const list = anchorList.split('|');
    const first = findTourTarget(list);
    // Bring it into view inside a scrolled menu (nothing moves when it shows).
    first?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
    let frame = 0;
    let last: Rect | null = null;
    let lastVia: string | null | undefined;
    const tick = () => {
      const el = findTourTarget(list);
      const next = el ? holeOf(el) : null;
      if (!sameRect(last, next)) {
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
  return { hole, via };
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
  const { hole, via } = useHole(step.anchors, step.key);
  const hint = via && via !== step.anchors[0] ? hints?.[via] : undefined;
  const view = useViewport();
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

  // Focus the step's main button; give focus back when the card goes.
  useEffect(() => {
    primaryRef.current?.focus({ preventScroll: true });
  }, [step.key, primaryRef]);
  useEffect(() => {
    const before = document.activeElement as HTMLElement | null;
    return () => {
      if (before && document.contains(before)) before.focus({ preventScroll: true });
    };
  }, []);

  const placed = size ? placeCard(hole, size, view) : null;

  const onKeyDown = (e: ReactKeyboardEvent<HTMLDivElement>) => {
    if (e.key === 'Escape') {
      e.preventDefault();
      e.stopPropagation();
      onEscape();
      return;
    }
    if (onArrow && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
      e.preventDefault();
      const forward = dir === 'rtl' ? e.key === 'ArrowLeft' : e.key === 'ArrowRight';
      onArrow(forward ? 'next' : 'back');
      return;
    }
    if (onEnter && e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON') {
      e.preventDefault();
      onEnter();
      return;
    }
    if (e.key === 'Tab') {
      const items = focusables(cardRef.current);
      if (items.length === 0) return;
      const i = items.indexOf(document.activeElement as HTMLElement);
      const next = e.shiftKey ? (i <= 0 ? items.length - 1 : i - 1) : (i === items.length - 1 ? 0 : i + 1);
      e.preventDefault();
      items[next].focus();
    }
  };

  const arrow = placed?.arrow;
  return createPortal(
    <div dir={dir} data-onboarding="spotlight" onKeyDown={onKeyDown}>
      {/* Catches every click on the page while the tour is open. */}
      <div className="fixed inset-0 z-[90]" aria-hidden onMouseDown={(e) => e.preventDefault()} />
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
        data-onboarding-step={step.key}
        className="ob-card fixed z-[92] rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl"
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
  onFinish,
  onSkip,
  onStepChange,
}: {
  steps: SpotStep[];
  dir: 'rtl' | 'ltr';
  labels: TourLabels;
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

  if (!step) return null;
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
