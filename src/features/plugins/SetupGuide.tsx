/**
 * Setting a plugin up, in the page itself: what to have ready, then the
 * numbered steps, with the live piece each step needs inside it (the form,
 * the addresses to copy, the download).
 *
 * The pieces work without the words: when the guide cannot be loaded, or takes
 * long, they are shown on their own, so nobody is kept from connecting. They
 * stay there when it arrives after all: a field that moves while somebody is
 * typing in it loses what comes next.
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Check, ClipboardCheck, ListChecks, RefreshCw } from 'lucide-react';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import { GuideList, GuideText } from './GuideText';
import { usePluginGuide } from './guides';
import type { GuideSlot, GuideStep, PluginGuideParams } from './guides/types';

export type GuideSlots = Partial<Record<GuideSlot, ReactNode>>;

export function SetupSteps({ steps, slots = {}, done = {} }: {
  steps: readonly GuideStep[];
  slots?: GuideSlots;
  /** Pieces whose step is behind the owner: its number becomes a tick. */
  done?: Partial<Record<GuideSlot, boolean>>;
}) {
  return (
    <ol className="space-y-0">
      {steps.map((step, index) => {
        const isDone = !!step.slot && done[step.slot] === true;
        const last = index === steps.length - 1;
        return (
          <li key={step.title} className="relative flex gap-3.5 pb-6 last:pb-0" data-setup-step={step.slot ?? index + 1}>
            {!last && <span aria-hidden className="absolute bottom-0 start-[15px] top-9 w-px bg-border" />}
            <span
              aria-hidden
              className={cn(
                'relative flex h-8 w-8 shrink-0 items-center justify-center rounded-full text-sm font-semibold ring-1',
                isDone ? 'bg-success/10 text-success ring-success/25' : 'bg-primary/10 text-primary ring-primary/25',
              )}
            >
              {isDone ? <Check className="h-4 w-4" /> : index + 1}
            </span>
            <div className="min-w-0 flex-1 space-y-2 pt-1">
              <h4 className="text-sm font-semibold leading-snug text-foreground">
                <GuideText>{step.title}</GuideText>
              </h4>
              {step.body?.map((line) => (
                <p key={line} className="text-sm leading-relaxed text-muted-foreground">
                  <GuideText>{line}</GuideText>
                </p>
              ))}
              {step.variants && (
                <div className="grid gap-2 sm:grid-cols-2">
                  {step.variants.map((variant) => (
                    <div key={variant.label} className="space-y-1.5 rounded-lg border border-border/70 bg-muted/30 p-3">
                      <p className="text-xs font-semibold text-foreground"><GuideText>{variant.label}</GuideText></p>
                      {variant.body.map((line) => (
                        <p key={line} className="text-sm leading-relaxed text-muted-foreground"><GuideText>{line}</GuideText></p>
                      ))}
                    </div>
                  ))}
                </div>
              )}
              {step.slot && slots[step.slot] && <div className="pt-1">{slots[step.slot]}</div>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

/** How long the pieces wait for the words. */
const GUIDE_FIRST_MS = 4_000;

export function SetupGuide({ pluginId, params, slots = {}, done }: {
  pluginId: string;
  params?: PluginGuideParams;
  slots?: GuideSlots;
  done?: Partial<Record<GuideSlot, boolean>>;
}) {
  const { t } = useTranslation();
  const { guide, isLoading, isError, retry } = usePluginGuide(pluginId, params);
  const [onTheirOwn, setOnTheirOwn] = useState(false);
  const waiting = !guide && isLoading;
  if (!guide && !isLoading && !onTheirOwn) setOnTheirOwn(true);
  useEffect(() => {
    if (!waiting) return;
    const timer = window.setTimeout(() => setOnTheirOwn(true), GUIDE_FIRST_MS);
    return () => window.clearTimeout(timer);
  }, [waiting]);

  return (
    <div className="space-y-4">
      {!guide && isError && (
        <Panel className="flex flex-wrap items-center justify-between gap-3">
          <p className="text-sm text-muted-foreground">{t('plugins.guide.loadFailed')}</p>
          <Button type="button" variant="outline" size="sm" onClick={retry}>
            <RefreshCw className="me-2 h-4 w-4" aria-hidden />
            {t('plugins.guide.retry')}
          </Button>
        </Panel>
      )}
      {onTheirOwn && Object.entries(slots).filter(([, piece]) => piece).map(([slot, piece]) => <Panel key={slot}>{piece}</Panel>)}
      {waiting && (
        <div className="space-y-4" aria-busy>
          <Skeleton className="h-28 rounded-xl" />
          <Skeleton className="h-72 rounded-xl" />
        </div>
      )}
      {guide && (
        <>
          <Panel className="space-y-3.5 sm:p-5">
            <SectionHeading wrap icon={ClipboardCheck} title={t('plugins.guide.requirements')} tone="info" />
            <GuideList items={guide.requirements} />
          </Panel>
          <Panel className="space-y-5 sm:p-5">
            <SectionHeading wrap icon={ListChecks} title={t('plugins.guide.steps')} />
            <SetupSteps steps={guide.steps} slots={onTheirOwn ? {} : slots} done={done} />
          </Panel>
          <Panel className="space-y-3.5 sm:p-5">
            <SectionHeading wrap icon={Check} title={t('plugins.guide.check')} tone="success" />
            <GuideList items={guide.check} />
          </Panel>
        </>
      )}
    </div>
  );
}
