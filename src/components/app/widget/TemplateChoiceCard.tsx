/**
 * Widget → Appearance → Widget template: the workspace owner picks one of the
 * templates the Super Admin keeps enabled, and sets that template's options.
 *
 * The picker shows only when two or more templates are enabled; with a single
 * one the card is there only for that template's own options, if it has any
 * (WidgetPage decides, from GET /api/widget-settings/:workspaceId/templates:
 * templateCardVisible). A plan without the Appearance editor sees the choice
 * disabled, with the upgrade hint. The pick and the options go through the
 * page's draft (the live preview follows at once) and the ordinary settings
 * PATCH, except the examples of the platform's own workspace: those stay in
 * the draft until Save, and Undo puts back what was there.
 */
import { useState, type ReactNode } from 'react';
import * as RadioGroupPrimitive from '@radix-ui/react-radio-group';
import { Check, Info, LayoutTemplate, Sparkles } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { templateDescription, templateDisplayName, templateFeatureLine } from '@/lib/widgetTemplateNames';
import type { TemplateOptionsPlan } from '../../../../shared/visitorWidgetPlanKeys';
import type { WorkspaceWidgetCatalog } from '@/hooks/useWidgetCatalog';
import type { FlowOffer } from '@/features/widgetFlows/flowOffer';
import { TemplateSketch } from './TemplateSketch';
import { TemplateOptionsFields, type TopicBooking } from './TemplateOptionsFields';
import { chatTemplateOptionKeys, readTemplateOptions, type ChatTemplateOptions } from '../../../../shared/chatTemplateCatalog';

export interface TemplateChoiceCardProps {
  view: WorkspaceWidgetCatalog;
  /** What visitors would wear with the current draft. */
  effectiveId: string;
  /** The drafted choice (null = the default). */
  draftId: string | null | undefined;
  /** The drafted options (widget_template_options). */
  draftOptions: unknown;
  /** The plan allows customising the appearance (widget_appearance). */
  planAllows: boolean;
  /** What the plan gives of the options with a key of their own. */
  plan: TemplateOptionsPlan;
  /** A pick, stored as picked (the default's id too: it then stays when the default moves). */
  onChoose: (id: string) => void;
  onOptionsChange: (next: ChatTemplateOptions) => void;
  /** An option is not one that can be saved (a page address): the drafted options wait. */
  optionsUnsaved?: boolean;
  /** The visitors' language (what a label nobody wrote reads). */
  visitorLocale?: string;
  /** Where "book a time" goes here, and the field of the workspace's own link; none from an older backend. */
  booking?: TopicBooking | null;
  bookingField?: ReactNode;
  /** The guided flows a topic can start. */
  flows?: FlowOffer;
  /** The links to the translations of what is written here. */
  translations?: { topics: ReactNode; askExamples: ReactNode };
  /** "Fill with examples" (shared/widgetStarterPresets.ts), only in the platform's own workspace. */
  examples?: {
    /** The examples are in the draft and wait for Save or Undo. */
    pending: boolean;
    onFill: () => void;
    onSave: () => void;
    onUndo: () => void;
  } | null;
}

export function TemplateChoiceCard({
  view, effectiveId, draftId, draftOptions, planAllows, plan, onChoose, onOptionsChange, optionsUnsaved, visitorLocale, booking, bookingField, flows, translations, examples,
}: TemplateChoiceCardProps) {
  const { t } = useTranslation();
  const locked = !planAllows || !view.planAllowsChoice;
  // Nothing to choose with a single template: only its options.
  const picker = view.templates.length >= 2;
  const defaultEntry = view.templates.find((tpl) => tpl.id === view.defaultId);
  const defaultName = templateDisplayName(t, view.defaultId, defaultEntry?.name);
  const effective = view.templates.find((tpl) => tpl.id === effectiveId);
  // The stored choice is unavailable, and the owner has not picked another.
  const unavailable = view.selectedUnavailable && (draftId ?? null) === view.selectedId;
  const chosenName = view.selectedId ? templateDisplayName(t, view.selectedId) : '';
  // No pick at all: visitors wear the catalog's default, and another one if
  // the Super Admin moves the default.
  const following = (draftId ?? null) === null;
  // A pick is stored as picked, the default's entry included: an owner who
  // picks it keeps it when the Super Admin moves the default (and is counted
  // as having chosen it).
  const choose = (id: string) => onChoose(id);
  const ownOptions = readTemplateOptions(draftOptions);
  // Keep a row the owner is still typing (the cleaner drops empty rows).
  if (draftOptions && typeof draftOptions === 'object') {
    const raw = draftOptions as ChatTemplateOptions;
    if (Array.isArray(raw.topics)) ownOptions.topics = raw.topics;
    if (Array.isArray(raw.askExamples)) ownOptions.askExamples = raw.askExamples;
  }
  const [asking, setAsking] = useState(false);
  const optionKeys = effective ? chatTemplateOptionKeys(effective.id) : [];
  const takesExamples = optionKeys.includes('topics') || optionKeys.includes('askExamples');
  // What the examples would replace: this form's rows, the platform's defaults included.
  const filled = (['topics', 'askExamples'] as const).some((key) =>
    optionKeys.includes(key) && ((ownOptions[key] ?? effective?.options[key] ?? []) as unknown[]).length > 0);

  return (
    <Card className="card-elevated" data-tpl-card>
      <CardHeader className="pb-3">
        <CardTitle className="flex items-center gap-2 text-base">
          <LayoutTemplate className="h-4 w-4 text-primary" /> {t('widgetCatalog.workspace.title')}
        </CardTitle>
        {picker && <CardDescription>{t('widgetCatalog.workspace.description')}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4 p-6 pt-0">
        {unavailable && (
          <p className="flex items-start gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs leading-relaxed text-amber-800 dark:text-amber-300">
            <Info className="mt-px h-3.5 w-3.5 shrink-0" />
            <span>{t('widgetCatalog.workspace.unavailable', { chosen: chosenName, name: defaultName })}</span>
          </p>
        )}
        {picker && following && !locked && (
          <p className="text-xs leading-relaxed text-muted-foreground" data-tpl-follows-default>
            {t('widgetCatalog.workspace.followsDefault', { name: defaultName })}
          </p>
        )}
        {picker && (
          <RadioGroupPrimitive.Root
            aria-label={t('widgetCatalog.workspace.title')}
            value={effectiveId}
            disabled={locked}
            onValueChange={choose}
            className={cn('grid grid-cols-2 gap-3 sm:grid-cols-3', locked && 'opacity-60')}
          >
            {view.templates.map((tpl) => {
              const selected = tpl.id === effectiveId;
              const name = templateDisplayName(t, tpl.id, tpl.name);
              return (
                <RadioGroupPrimitive.Item
                  key={tpl.id}
                  value={tpl.id}
                  data-tpl-choice={tpl.id}
                  // An unavailable stored choice, or no choice at all, shows
                  // the default checked, and Radix reports no change for a
                  // checked entry: a click there is the owner picking the
                  // default, stored as such.
                  onClick={(unavailable || following) && selected ? () => choose(tpl.id) : undefined}
                  className={cn(
                    'group relative flex flex-col gap-2 rounded-xl border bg-background p-2.5 text-start transition-colors',
                    'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
                    'disabled:cursor-not-allowed',
                    selected ? 'border-primary ring-1 ring-primary' : 'border-border hover:border-foreground/25',
                  )}
                >
                  <TemplateSketch id={tpl.id} />
                  <span className="flex items-start gap-2 px-0.5">
                    <span
                      aria-hidden
                      className={cn(
                        'mt-0.5 flex h-4 w-4 shrink-0 items-center justify-center rounded-full border transition-colors',
                        selected ? 'border-primary bg-primary text-primary-foreground' : 'border-muted-foreground/40',
                      )}
                    >
                      {selected && <Check className="h-3 w-3" strokeWidth={3} />}
                    </span>
                    <span className="min-w-0">
                      <span className="flex flex-wrap items-center gap-1.5 text-sm font-medium leading-5">
                        {name}
                        {tpl.isDefault && <Badge variant="secondary" className="px-1.5 py-0 text-[10px]">{t('widgetCatalog.workspace.default')}</Badge>}
                      </span>
                      <span className="mt-0.5 hidden text-xs leading-snug text-muted-foreground sm:block">{templateDescription(t, tpl.id)}</span>
                      {/* What visitors get with it (typing, the queue, the end line, a rating…). */}
                      <span className="mt-1 block text-[11px] leading-snug text-muted-foreground" data-tpl-features>{templateFeatureLine(t, tpl.id)}</span>
                    </span>
                  </span>
                </RadioGroupPrimitive.Item>
              );
            })}
          </RadioGroupPrimitive.Root>
        )}
        {locked && <p className="text-[11px] text-primary">{t('plan.locked.upgradeHint')}</p>}

        {effective && !locked && optionKeys.length > 0 && (
          <div className="space-y-3 rounded-lg border border-border/70 p-3">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <p className="text-xs font-medium">{t('widgetCatalog.workspace.settings')}</p>
              {examples && !examples.pending && takesExamples && (
                <Button type="button" variant="outline" size="sm" className="h-8" title={t('widgetCatalog.workspace.examplesHint')} data-fill-examples onClick={() => (filled ? setAsking(true) : examples.onFill())}>
                  <Sparkles className="me-1 h-3.5 w-3.5" aria-hidden />{t('widgetCatalog.workspace.examples')}
                </Button>
              )}
            </div>
            {examples?.pending && (
              <div role="status" data-examples-pending className="flex flex-wrap items-center justify-between gap-2 rounded-lg bg-primary/5 px-3 py-2">
                <p className="min-w-0 flex-1 basis-48 text-xs leading-relaxed">{t('widgetCatalog.workspace.examplesReady')}</p>
                <div className="flex gap-2">
                  <Button type="button" size="sm" className="h-8" disabled={optionsUnsaved} onClick={examples.onSave}>{t('widgetCatalog.workspace.examplesSave')}</Button>
                  <Button type="button" variant="ghost" size="sm" className="h-8" onClick={examples.onUndo}>{t('widgetCatalog.workspace.examplesUndo')}</Button>
                </div>
              </div>
            )}
            {optionsUnsaved && (
              <p role="status" data-options-unsaved className="text-xs text-amber-800 dark:text-amber-300">{t('widgetCatalog.workspace.optionsNotSaved')}</p>
            )}
            <TemplateOptionsFields
              templateId={effective.id}
              value={ownOptions}
              plan={plan}
              inherited={effective.options}
              onChange={onOptionsChange}
              allowReset
              idPrefix="ws-template"
              visitorLocale={visitorLocale}
              booking={booking}
              bookingField={bookingField}
              flows={flows}
              translations={translations}
            />
          </div>
        )}
      </CardContent>
      <AlertDialog open={asking} onOpenChange={setAsking}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('widgetCatalog.workspace.examplesConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('widgetCatalog.workspace.examplesConfirm')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('widgetCatalog.workspace.examplesCancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => examples?.onFill()}>{t('widgetCatalog.workspace.examplesReplace')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
