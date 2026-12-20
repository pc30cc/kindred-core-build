/**
 * The welcome card: the brand's greeting and, for the workspace's owner and
 * admins, "what would you like to do?" with the goals the plan offers (the
 * tour adds the messengers' and the call center's steps when picked). A
 * member gets the greeting and the tour only.
 *
 * "Start the tour" starts the tour (the guide saves the goals, quietly, and
 * again with how the tour ends); "Later", X or Esc put it off: a first
 * sign-in's run is then saved as skipped, a replay changes nothing (the
 * guide stays in the account menu). While the brand intro still fades over
 * it (`live` false) it takes no key and no focus: a second Esc or Enter
 * meant for the intro never decides for the person.
 */
import { useEffect, useRef, useState } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { ArrowLeft, ArrowRight, Check, Clock, MessagesSquare, PhoneCall, Send, Sparkles, X, type LucideIcon } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { BrandLogo } from '@/components/brand/BrandLogo';
import { cn } from '@/lib/utils';
import type { OnboardingGoal } from '../../../shared/onboarding';
import { dropHeldKeys } from './heldKeys';

const GOAL_ICON: Record<OnboardingGoal, LucideIcon> = {
  chat: MessagesSquare,
  ai: Sparkles,
  calls: PhoneCall,
  channels: Send,
};

export function WelcomeDialog({
  offered,
  initial,
  firstName,
  onStart,
  onLater,
  onPick,
  live = true,
}: {
  /** False while the intro still covers it: drawn, but no key or focus yet. */
  live?: boolean;
  /** The goals as picked, on every change (kept by the guide while the card steps aside for a call). */
  onPick?: (goals: OnboardingGoal[]) => void;
  /** The goals offered (empty for a member: no question asked). */
  offered: readonly OnboardingGoal[];
  initial: readonly OnboardingGoal[];
  firstName: string;
  onStart: (goals: OnboardingGoal[]) => void;
  onLater: (goals: OnboardingGoal[]) => void;
}) {
  const { t, dir } = useTranslation();
  const startRef = useRef<HTMLButtonElement>(null);
  // Live from the start: Radix and autoFocus place focus. Drawn under the
  // intro: focus waits, and comes to "Start the tour" once the intro is gone.
  const liveAtMount = useRef(live);
  useEffect(() => {
    if (live && !liveAtMount.current) startRef.current?.focus({ preventScroll: true });
  }, [live]);
  const [picked, setPicked] = useState<Set<OnboardingGoal>>(() => new Set(initial.filter((g) => offered.includes(g))));
  const asks = offered.length > 0;
  const chosen = () => offered.filter((g) => picked.has(g));
  const pickRef = useRef(onPick);
  pickRef.current = onPick;
  useEffect(() => {
    pickRef.current?.(offered.filter((g) => picked.has(g)));
  }, [picked, offered]);
  const toggle = (goal: OnboardingGoal) =>
    setPicked((prev) => {
      const next = new Set(prev);
      if (next.has(goal)) next.delete(goal);
      else next.add(goal);
      return next;
    });
  const Forward = dir === 'rtl' ? ArrowLeft : ArrowRight;
  const title = firstName
    ? t('onboarding.welcome.titleNamed', { name: firstName })
    : t('onboarding.welcome.title');

  return (
    <DialogPrimitive.Root open onOpenChange={(open) => { if (!open) onLater(chosen()); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="ob-intro-in fixed inset-0 z-[90] bg-[rgba(10,16,28,0.56)]" />
        <DialogPrimitive.Content
          dir={dir}
          // A click beside the card is not "Later": only its buttons, X or Esc close it.
          onInteractOutside={(e) => e.preventDefault()}
          onOpenAutoFocus={(e) => {
            if (!liveAtMount.current) e.preventDefault();
          }}
          onEscapeKeyDown={(e) => {
            if (!live || e.repeat) e.preventDefault();
          }}
          onKeyDownCapture={dropHeldKeys}
          data-onboarding="welcome"
          className="ob-pop fixed left-1/2 top-1/2 z-[91] max-h-[calc(100dvh-24px)] w-[min(640px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[20px] border border-border bg-card text-card-foreground shadow-2xl focus:outline-none"
        >
          <div className="relative border-b border-border/70 bg-primary/[0.06] px-6 pb-5 pt-7 sm:px-9">
            <DialogPrimitive.Close
              className="absolute end-4 top-4 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
              aria-label={t('onboarding.welcome.close')}
            >
              <X className="h-[18px] w-[18px]" aria-hidden />
            </DialogPrimitive.Close>
            <BrandLogo className="mb-4 h-11 w-11 rounded-xl" alt="" />
            <DialogPrimitive.Title className="text-xl font-bold leading-8 text-foreground sm:text-2xl">{title}</DialogPrimitive.Title>
            <DialogPrimitive.Description className="mt-1.5 text-sm leading-7 text-muted-foreground sm:text-[15px]">
              {asks ? t('onboarding.welcome.subtitle') : t('onboarding.welcome.subtitleMember')}
            </DialogPrimitive.Description>
          </div>

          {asks && (
            <div className="px-6 pt-5 sm:px-9">
              <p className="mb-3 text-xs font-medium text-muted-foreground">{t('onboarding.welcome.pickHint')}</p>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2" role="group" aria-label={t('onboarding.welcome.pickHint')}>
                {offered.map((goal, i) => {
                  const Icon = GOAL_ICON[goal];
                  const on = picked.has(goal);
                  // An odd last card spans the row.
                  const wide = offered.length % 2 === 1 && i === offered.length - 1;
                  return (
                    <button
                      key={goal}
                      type="button"
                      aria-pressed={on}
                      data-goal={goal}
                      onClick={() => toggle(goal)}
                      className={cn(
                        'group relative flex items-start gap-3 rounded-2xl border p-4 text-start transition-all',
                        'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-card',
                        on ? 'border-primary bg-primary/[0.07] shadow-sm' : 'border-border hover:border-primary/40 hover:bg-muted/50',
                        wide && 'sm:col-span-2',
                      )}
                    >
                      <span
                        className={cn(
                          'flex h-10 w-10 shrink-0 items-center justify-center rounded-xl transition-colors',
                          on ? 'bg-primary text-primary-foreground' : 'bg-muted text-muted-foreground group-hover:text-foreground',
                        )}
                      >
                        <Icon className="h-5 w-5" aria-hidden />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-bold leading-6 text-foreground">{t(`onboarding.welcome.goals.${goal}.title`)}</span>
                        <span className="mt-0.5 block text-xs leading-5 text-muted-foreground">{t(`onboarding.welcome.goals.${goal}.body`)}</span>
                      </span>
                      <span
                        aria-hidden
                        className={cn(
                          'mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full border transition-colors',
                          on ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/30',
                        )}
                      >
                        {on && <Check className="ob-check-in h-3 w-3" strokeWidth={3.5} />}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          <div className="flex flex-col-reverse items-stretch gap-3 px-6 pb-6 pt-6 sm:flex-row sm:items-center sm:px-9">
            <span className="flex items-center gap-1.5 text-xs text-muted-foreground sm:me-auto">
              <Clock className="h-3.5 w-3.5" aria-hidden />
              {asks ? t('onboarding.welcome.duration') : t('onboarding.welcome.durationMember')}
            </span>
            <Button type="button" variant="ghost" className="rounded-xl" onClick={() => onLater(chosen())} data-onboarding-action="later">
              {t('onboarding.welcome.later')}
            </Button>
            <Button
              ref={startRef}
              type="button"
              className="gap-2 rounded-xl px-5"
              onClick={() => onStart(chosen())}
              data-onboarding-action="start"
              autoFocus={liveAtMount.current}
            >
              {t('onboarding.welcome.start')}
              <Forward className="h-4 w-4" aria-hidden />
            </Button>
          </div>
          <p className="border-t border-border/70 px-6 py-3 text-center text-[11px] text-muted-foreground sm:px-9">
            {t('onboarding.welcome.replayHint')}
          </p>
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}
