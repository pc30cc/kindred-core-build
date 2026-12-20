/**
 * The cards after the tour's last step, centred over the dimmed panel:
 *  - AiTeaserCard: on a plan without AI, for the owner only (steps.ts
 *    showsAiTeaser): what the AI assistant does, and "See the plans";
 *  - DoneCard: the end of the tour, leading to the setup checklist (owner
 *    and admins) or back to work (everyone else).
 */
import type { ReactNode } from 'react';
import * as DialogPrimitive from '@radix-ui/react-dialog';
import { Check, PartyPopper, Sparkles, X } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { dropHeldKeys } from './heldKeys';

function CenterCard({ label, onClose, children, name }: { label: string; onClose: () => void; children: ReactNode; name: string }) {
  const { t, dir } = useTranslation();
  return (
    <DialogPrimitive.Root open onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogPrimitive.Portal>
        <DialogPrimitive.Overlay className="ob-intro-in fixed inset-0 z-[90] bg-[rgba(10,16,28,0.56)]" />
        <DialogPrimitive.Content
          dir={dir}
          // Only the card's buttons, X or Esc close it, never a click beside it
          // (nor a key held down since the tour).
          onInteractOutside={(e) => e.preventDefault()}
          onEscapeKeyDown={(e) => {
            if (e.repeat) e.preventDefault();
          }}
          onKeyDownCapture={dropHeldKeys}
          aria-label={label}
          data-onboarding={name}
          className="ob-pop fixed left-1/2 top-1/2 z-[91] max-h-[calc(100dvh-24px)] w-[min(460px,calc(100vw-24px))] -translate-x-1/2 -translate-y-1/2 overflow-y-auto rounded-[20px] border border-border bg-card text-card-foreground shadow-2xl focus:outline-none"
        >
          <DialogPrimitive.Close
            className="absolute end-4 top-4 z-10 rounded-full p-1.5 text-muted-foreground transition-colors hover:bg-foreground/5 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            aria-label={t('onboarding.welcome.close')}
          >
            <X className="h-[18px] w-[18px]" aria-hidden />
          </DialogPrimitive.Close>
          {children}
        </DialogPrimitive.Content>
      </DialogPrimitive.Portal>
    </DialogPrimitive.Root>
  );
}

export function AiTeaserCard({ onPlans, onLater }: { onPlans: () => void; onLater: () => void }) {
  const { t } = useTranslation();
  const points = [t('onboarding.teaser.p1'), t('onboarding.teaser.p2'), t('onboarding.teaser.p3')];
  return (
    <CenterCard label={t('onboarding.teaser.title')} onClose={onLater} name="ai-teaser">
      <div className="relative overflow-hidden rounded-t-[20px] bg-gradient-to-br from-violet-500/15 via-primary/10 to-transparent px-7 pb-5 pt-8">
        <span className="inline-flex items-center gap-1.5 rounded-full bg-violet-500/15 px-2.5 py-1 text-[11px] font-semibold text-violet-700 dark:text-violet-300">
          <Sparkles className="h-3.5 w-3.5" aria-hidden />
          {t('onboarding.teaser.badge')}
        </span>
        <DialogPrimitive.Title className="mt-3 text-xl font-bold leading-8 text-foreground">{t('onboarding.teaser.title')}</DialogPrimitive.Title>
        <DialogPrimitive.Description className="mt-1 text-sm leading-7 text-muted-foreground">{t('onboarding.teaser.body')}</DialogPrimitive.Description>
      </div>
      <ul className="space-y-2.5 px-7 pt-4">
        {points.map((point) => (
          <li key={point} className="flex items-start gap-2.5 text-sm leading-6 text-foreground">
            <span className="mt-1 flex h-4 w-4 shrink-0 items-center justify-center rounded-full bg-primary/15 text-primary">
              <Check className="h-3 w-3" strokeWidth={3} aria-hidden />
            </span>
            {point}
          </li>
        ))}
      </ul>
      <div className="flex flex-col-reverse gap-2 px-7 pb-5 pt-6 sm:flex-row sm:justify-end">
        <Button type="button" variant="ghost" className="rounded-xl" onClick={onLater}>
          {t('onboarding.teaser.later')}
        </Button>
        <Button type="button" className="rounded-xl px-5" onClick={onPlans} autoFocus data-onboarding-action="plans">
          {t('onboarding.teaser.cta')}
        </Button>
      </div>
      <p className="border-t border-border/70 px-7 py-3 text-center text-[11px] text-muted-foreground">{t('onboarding.teaser.ownerOnly')}</p>
    </CenterCard>
  );
}

/** `onClose`: the card's X or Esc (just ends the run; the button may do more). */
export function DoneCard({ forAdmin, onContinue, onClose }: { forAdmin: boolean; onContinue: () => void; onClose: () => void }) {
  const { t } = useTranslation();
  return (
    <CenterCard label={t('onboarding.done.title')} onClose={onClose} name="done">
      <div className="flex flex-col items-center px-7 pb-6 pt-9 text-center">
        <span className="ob-check-in flex h-14 w-14 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <PartyPopper className="h-7 w-7" aria-hidden />
        </span>
        <DialogPrimitive.Title className="mt-4 text-xl font-bold leading-8 text-foreground">{t('onboarding.done.title')}</DialogPrimitive.Title>
        <DialogPrimitive.Description className="mt-1.5 max-w-[340px] text-sm leading-7 text-muted-foreground">
          {forAdmin ? t('onboarding.done.body') : t('onboarding.done.bodyMember')}
        </DialogPrimitive.Description>
        <Button type="button" className="mt-6 rounded-xl px-6" onClick={onContinue} autoFocus data-onboarding-action="continue">
          {forAdmin ? t('onboarding.done.cta') : t('onboarding.done.ctaMember')}
        </Button>
      </div>
    </CenterCard>
  );
}
