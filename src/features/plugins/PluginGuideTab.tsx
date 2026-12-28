/**
 * Everything written about a plugin that is not a step under way: what it
 * brings, how it is set up, what switching it off and removing it do, its
 * limits, what is kept, and what to do when something is wrong.
 *
 * It is read in every state, also before the plan has the plugin: someone
 * deciding about it finds the whole answer here.
 */
import { Fragment, type ComponentType, type ReactNode } from 'react';
import {
  Check, CircleHelp, ClipboardCheck, EyeOff, Info, ListChecks, PauseCircle, RefreshCw, ShieldCheck, ShoppingBag, Sparkles, Trash2, Wrench,
} from 'lucide-react';
import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@/components/ui/accordion';
import { Skeleton } from '@/components/ui/skeleton';
import { Panel, SectionHeading, type Tone } from '@/features/calls/callCenterUi';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useKeysOnSale } from '@/hooks/useKeysOnSale';
import { useTranslation } from '@/i18n';
import { SHOP_PLAN_KEYS } from '@/lib/widgetTabs';
import { ErrorState } from '@/pages/app/billing/shared';
import { GuideList, GuideText } from './GuideText';
import { usePluginGuide } from './guides';
import { useGuideParams } from './guides/params';
import type { GuideNote } from './guides/types';
import { SetupSteps } from './SetupGuide';

export function PluginGuideTab({ pluginId, workspaceId, showSteps }: {
  pluginId: string;
  workspaceId: string;
  /** The steps are not on screen in the set-up section. */
  showSteps: boolean;
}) {
  const { t } = useTranslation();
  const { guide, isError, retry } = usePluginGuide(pluginId, useGuideParams(pluginId));

  if (!guide) {
    return isError ? (
      <ErrorState message={t('plugins.guide.loadFailed')} retryLabel={t('plugins.guide.retry')} onRetry={retry} />
    ) : (
      <div className="space-y-4" aria-busy>
        <Skeleton className="h-44 rounded-xl" />
        <Skeleton className="h-64 rounded-xl" />
      </div>
    );
  }

  return (
    <div className="space-y-4">
      <Section icon={Sparkles} title={t('plugins.guide.benefits')} filled={guide.benefits.length > 0}>
        <ul className="grid gap-x-8 gap-y-4 sm:grid-cols-2">
          {guide.benefits.map((benefit) => (
            <li key={benefit.title} className="flex gap-3">
              <span aria-hidden className="mt-0.5 flex h-5 w-5 shrink-0 items-center justify-center rounded-full bg-success/10 text-success">
                <Check className="h-3.5 w-3.5" />
              </span>
              <div className="min-w-0">
                <h4 className="text-sm font-semibold text-foreground"><GuideText>{benefit.title}</GuideText></h4>
                <p className="mt-1 text-sm leading-relaxed text-muted-foreground"><GuideText>{benefit.body}</GuideText></p>
              </div>
            </li>
          ))}
        </ul>
      </Section>

      {showSteps && (
        <Fragment>
          <Points icon={ClipboardCheck} tone="info" title={t('plugins.guide.requirements')} items={guide.requirements} />
          <Section icon={ListChecks} title={t('plugins.guide.steps')} filled={guide.steps.length > 0}>
            <SetupSteps steps={guide.steps} />
          </Section>
          <Points icon={Check} tone="success" title={t('plugins.guide.check')} items={guide.check} />
        </Fragment>
      )}

      {guide.shopInChat && <ShopInChat workspaceId={workspaceId} items={guide.shopInChat} />}
      <Points icon={Info} tone="info" title={t('plugins.guide.limits')} items={guide.limits} />
      <Points icon={EyeOff} tone="neutral" title={t('plugins.guide.hideChat')} items={guide.hideChat} />
      <Points icon={RefreshCw} title={t('plugins.guide.update')} items={guide.update} />

      <div className="grid items-start gap-4 lg:grid-cols-2">
        <Points icon={PauseCircle} tone="neutral" title={t('plugins.guide.turnOff')} items={guide.turnOff} />
        <Points icon={Trash2} tone="neutral" title={t('plugins.guide.remove')} items={guide.remove} />
      </div>

      <Points icon={ShieldCheck} tone="success" title={t('plugins.guide.privacy')} items={guide.privacy} />
      <Questions icon={Wrench} tone="warning" title={t('plugins.guide.problems')} notes={guide.problems} />
      <Questions icon={CircleHelp} title={t('plugins.guide.faq')} notes={guide.faq} />
    </div>
  );
}

type Icon = ComponentType<{ className?: string }>;

function Section({ icon, title, tone, filled, children }: { icon: Icon; title: string; tone?: Tone; filled: boolean; children: ReactNode }) {
  if (!filled) return null;
  return (
    <Panel className="space-y-4 sm:p-5">
      <SectionHeading wrap icon={icon} title={title} tone={tone} />
      {children}
    </Panel>
  );
}

function Points({ icon, title, tone, items = [] }: { icon: Icon; title: string; tone?: Tone; items?: readonly string[] }) {
  return (
    <Section icon={icon} title={title} tone={tone} filled={items.length > 0}>
      <GuideList items={items} />
    </Section>
  );
}

/** Told only where a part of it can be had: in this workspace's plan, or in one on sale. */
function ShopInChat({ workspaceId, items }: { workspaceId: string; items: readonly string[] }) {
  const { t } = useTranslation();
  const plan = usePlanAccess(workspaceId);
  const onSale = useKeysOnSale(SHOP_PLAN_KEYS);
  if (!onSale.length && !SHOP_PLAN_KEYS.some((key) => plan.feature(key))) return null;
  return <Points icon={ShoppingBag} title={t('plugins.guide.shopInChat')} items={items} />;
}

function Questions({ icon, title, tone, notes }: { icon: Icon; title: string; tone?: Tone; notes: readonly GuideNote[] }) {
  const { dir } = useTranslation();
  return (
    <Section icon={icon} title={title} tone={tone} filled={notes.length > 0}>
      <Accordion type="multiple" dir={dir}>
        {notes.map((note) => (
          <AccordionItem key={note.title} value={note.title} className="last:border-b-0">
            <AccordionTrigger className="gap-3 py-3 text-start text-sm font-medium leading-relaxed">
              <span><GuideText>{note.title}</GuideText></span>
            </AccordionTrigger>
            <AccordionContent className="leading-relaxed text-muted-foreground">
              <GuideText>{note.body}</GuideText>
            </AccordionContent>
          </AccordionItem>
        ))}
      </Accordion>
    </Section>
  );
}
