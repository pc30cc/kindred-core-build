/**
 * The setup checklist: a small card at the bottom corner of the panel (the
 * end side: left in Persian, right in English) for the workspace's owner and
 * admins, until they close it in that workspace. One item per section they
 * have (steps.ts checklistItems); each tick comes from the workspace's own
 * data (server/routes/onboarding.ts), never from a click here.
 *
 * It folds into a pill ("Setup · 2 of 4"), remembered per workspace on this
 * browser: it starts as the pill on a phone, and folds when one of its steps is
 * followed, so it never lies over the page it led to. It is never drawn over a conversation screen (the Inbox, email,
 * team chat, visitors: OnboardingExperience), where the corner is the
 * composer's, and it stands above the panel's own bars at the bottom (the
 * e-mail and phone verification notices, a page's save bar marked
 * `data-bottom-bar`), never over their buttons. When everything is done it
 * says so and can be closed for good. It stands over the page and under the
 * shell's own header and side menu (z-30), whose menus open over it.
 */
import { useEffect, useId, useState, type CSSProperties } from 'react';
import { useNavigate } from 'react-router-dom';
import { Check, ChevronDown, ListChecks, PartyPopper, PlayCircle, X } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { cn } from '@/lib/utils';
import type { ChecklistStep } from '../../../shared/onboarding';
import { readFolded, writeFolded } from './checklistFold';

const ITEM_PATH: Record<ChecklistStep, string> = {
  // Straight to the install code (WidgetPage reads `tab`).
  widget: '/widget?tab=install',
  channel: '/plugins',
  kb: '/knowledge-base',
  ai: '/ai-agent',
  team: '/team',
};

/** The panel's bars along the bottom of the window, whose buttons the checklist must not cover. */
const BOTTOM_BARS = '[data-shell="notice"], [data-bottom-bar]';
/** A bar this close to the bottom (or closer) is along it (a phone's bars sit above its bottom menu). */
const BOTTOM_REACH = 160;
const GAP_ABOVE_BARS = 12;
/** Under this width (the shell's phone layout) the open card covers most of the page. */
const NARROW = 768;

/** How far from the window's bottom the highest of those bars reaches (0: none shows). */
function barsHeight(): number {
  const h = window.innerHeight;
  let top = h;
  for (const el of Array.from(document.querySelectorAll<HTMLElement>(BOTTOM_BARS))) {
    const r = el.getBoundingClientRect();
    if (r.height > 0 && r.width > 0 && r.bottom >= h - BOTTOM_REACH && r.top < top) top = r.top;
  }
  return Math.max(0, Math.round(h - top));
}

/** The bars' height, followed while the checklist shows (they come and go with the page). */
function useBottomBars(): number {
  const [height, setHeight] = useState(0);
  useEffect(() => {
    const measure = () => setHeight(barsHeight());
    measure();
    const id = window.setInterval(measure, 1000);
    window.addEventListener('resize', measure);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('resize', measure);
    };
  }, []);
  return height;
}

function ProgressRing({ done, total, size = 40 }: { done: number; total: number; size?: number }) {
  const stroke = 4;
  const r = (size - stroke) / 2;
  const c = 2 * Math.PI * r;
  const part = total > 0 ? done / total : 0;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} aria-hidden className="-rotate-90 shrink-0">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" strokeWidth={stroke} className="stroke-muted" />
      <circle
        cx={size / 2}
        cy={size / 2}
        r={r}
        fill="none"
        strokeWidth={stroke}
        strokeLinecap="round"
        strokeDasharray={c}
        strokeDashoffset={c * (1 - part)}
        className="stroke-primary transition-[stroke-dashoffset] duration-700 ease-out motion-reduce:transition-none"
      />
    </svg>
  );
}

export function SetupChecklist({
  workspaceId,
  items,
  steps,
  wsPath,
  onClose,
  onReplay,
}: {
  workspaceId: string;
  items: readonly ChecklistStep[];
  steps: Record<ChecklistStep, boolean>;
  wsPath: (path: string) => string;
  onClose: () => void;
  onReplay: () => void;
}) {
  const { t, locale } = useTranslation();
  const navigate = useNavigate();
  const [folded, setFolded] = useState<boolean>(() => readFolded(workspaceId) ?? window.innerWidth < NARROW);
  const done = items.filter((i) => steps[i]).length;
  const total = items.length;
  const allDone = total > 0 && done === total;
  const firstOpen = items.find((i) => !steps[i]) ?? null;
  const [open, setOpen] = useState<ChecklistStep | null>(firstOpen);
  const panelId = useId();
  const num = (n: number) => new Intl.NumberFormat(locale).format(n);
  const bars = useBottomBars();
  // Above the bars when they show; else the corner (above a phone's bottom menu).
  const lift: CSSProperties | undefined = bars > 0 ? { bottom: bars + GAP_ABOVE_BARS } : undefined;

  // When the open item's tick arrives, the next one left opens instead.
  useEffect(() => {
    setOpen((current) => (current && steps[current] ? firstOpen : current));
  }, [firstOpen, steps]);

  // While the card is open the page keeps room under its end (index.css), so
  // what stands last there can be scrolled out from under it.
  useEffect(() => {
    if (folded) return undefined;
    document.documentElement.dataset.checklist = 'open';
    return () => { delete document.documentElement.dataset.checklist; };
  }, [folded]);

  const fold = (next: boolean) => {
    setFolded(next);
    writeFolded(workspaceId, next);
  };

  const position = 'fixed end-4 z-20 bottom-[calc(76px+env(safe-area-inset-bottom))] md:bottom-5';

  if (folded) {
    return (
      <button
        type="button"
        data-onboarding="checklist-pill"
        onClick={() => fold(false)}
        aria-expanded={false}
        aria-label={t('onboarding.checklist.open')}
        style={lift}
        className={cn(
          position,
          'ob-pop flex items-center gap-2.5 rounded-full border border-border bg-popover py-1.5 pe-4 ps-1.5 text-sm font-semibold text-foreground shadow-xl transition-colors hover:border-primary/40',
          'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        )}
      >
        <span className="relative flex items-center justify-center">
          <ProgressRing done={done} total={total} size={32} />
          {allDone ? (
            <Check className="absolute h-3.5 w-3.5 text-primary" strokeWidth={3} aria-hidden />
          ) : (
            <ListChecks className="absolute h-3.5 w-3.5 text-primary" aria-hidden />
          )}
        </span>
        {t('onboarding.checklist.pill', { done: num(done), total: num(total) })}
      </button>
    );
  }

  return (
    <section
      data-onboarding="checklist"
      aria-labelledby={`${panelId}-title`}
      style={lift}
      className={cn(position, 'ob-pop w-[340px] max-w-[calc(100vw-24px)] overflow-hidden rounded-2xl border border-border bg-popover text-popover-foreground shadow-2xl')}
    >
      <header className="flex items-center gap-3 border-b border-border/70 px-4 py-3">
        <span className="relative flex items-center justify-center">
          <ProgressRing done={done} total={total} />
          <span className="absolute text-[11px] font-bold tabular-nums text-foreground">
            {num(total > 0 ? Math.round((done / total) * 100) : 0)}%
          </span>
        </span>
        <div className="min-w-0 flex-1">
          <h2 id={`${panelId}-title`} className="truncate text-sm font-bold text-foreground">{t('onboarding.checklist.title')}</h2>
          <p className="text-xs text-muted-foreground">{t('onboarding.checklist.progress', { done: num(done), total: num(total) })}</p>
        </div>
        <button
          type="button"
          onClick={() => fold(true)}
          aria-label={t('onboarding.checklist.minimize')}
          title={t('onboarding.checklist.minimize')}
          className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <ChevronDown className="h-4 w-4" aria-hidden />
        </button>
        <button
          type="button"
          onClick={onClose}
          aria-label={t('onboarding.checklist.close')}
          title={t('onboarding.checklist.close')}
          className="rounded-lg p-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-4 w-4" aria-hidden />
        </button>
      </header>

      {allDone ? (
        <div className="flex flex-col items-center px-5 py-6 text-center">
          <span className="ob-check-in flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
            <PartyPopper className="h-6 w-6" aria-hidden />
          </span>
          <p className="mt-3 text-sm font-bold text-foreground">{t('onboarding.checklist.allDone.title')}</p>
          <p className="mt-1 text-xs leading-5 text-muted-foreground">{t('onboarding.checklist.allDone.body')}</p>
          <Button type="button" size="sm" className="mt-4 rounded-xl" onClick={onClose}>
            {t('onboarding.checklist.close')}
          </Button>
        </div>
      ) : (
        <ol
          className="max-h-[min(420px,calc(100dvh-220px))] overflow-y-auto py-1.5"
          style={bars > 0 ? { maxHeight: `min(420px, calc(100dvh - ${220 + bars}px))` } : undefined}
        >
          {items.map((item) => {
            const isDone = steps[item];
            const isOpen = open === item && !isDone;
            return (
              <li key={item} data-checklist-item={item} data-done={isDone ? '' : undefined}>
                <button
                  type="button"
                  onClick={() => setOpen(isOpen ? null : item)}
                  aria-expanded={isDone ? undefined : isOpen}
                  disabled={isDone}
                  className="flex w-full items-center gap-3 px-4 py-2.5 text-start transition-colors hover:bg-muted/50 focus-visible:bg-muted/60 focus-visible:outline-none disabled:cursor-default disabled:hover:bg-transparent"
                >
                  <span
                    className={cn(
                      'flex h-5 w-5 shrink-0 items-center justify-center rounded-full border-2 transition-colors',
                      isDone ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/35',
                    )}
                  >
                    {isDone && <Check className="ob-check-in h-3 w-3" strokeWidth={3.5} aria-hidden />}
                  </span>
                  <span className={cn('min-w-0 flex-1 text-sm font-semibold', isDone ? 'text-muted-foreground line-through decoration-muted-foreground/50' : 'text-foreground')}>
                    {t(`onboarding.checklist.items.${item}.title`)}
                  </span>
                  {isDone ? (
                    <span className="sr-only">{t('onboarding.checklist.done')}</span>
                  ) : (
                    <ChevronDown className={cn('h-4 w-4 shrink-0 text-muted-foreground transition-transform motion-reduce:transition-none', isOpen && 'rotate-180')} aria-hidden />
                  )}
                </button>
                {isOpen && (
                  <div className="ob-pop pb-3 pe-4 ps-12">
                    <p className="text-xs leading-5 text-muted-foreground">{t(`onboarding.checklist.items.${item}.body`)}</p>
                    <Button
                      type="button"
                      size="sm"
                      className="mt-2.5 h-8 rounded-lg"
                      onClick={() => {
                        fold(true);
                        navigate(wsPath(ITEM_PATH[item]));
                      }}
                      data-onboarding-action={`checklist-${item}`}
                    >
                      {t(`onboarding.checklist.items.${item}.cta`)}
                    </Button>
                  </div>
                )}
              </li>
            );
          })}
        </ol>
      )}

      <footer className="flex items-center gap-2 border-t border-border/70 px-4 py-2.5">
        <button
          type="button"
          onClick={onReplay}
          className="flex items-center gap-1.5 rounded-md text-xs font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <PlayCircle className="h-3.5 w-3.5" aria-hidden />
          {t('onboarding.checklist.replay')}
        </button>
        <span className="ms-auto text-[11px] text-muted-foreground">{t('onboarding.checklist.auto')}</span>
      </footer>
    </section>
  );
}
