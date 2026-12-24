import { Link } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Cpu, Loader2, Lock } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { RadioGroup, RadioGroupItem } from '@/components/ui/radio-group';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import {
  AiModelChoiceError,
  aiModelChoiceApi,
  modelOptionValue,
  parseModelOptionValue,
  formatApproxCost,
  modelChoiceQueryKey,
  type ModelChoiceView,
} from '@/lib/aiModelChoiceApi';
import { isolate } from '../testRunLabels';
import { InstantNote, SectionCard } from './ui';

const PLATFORM = 'platform';

const ERRORS: Record<string, TranslationKey> = {
  plan_upgrade_required: 'aiAgent.persona.model.error.plan_upgrade_required',
  model_not_available: 'aiAgent.persona.model.error.model_not_available',
  owner_or_admin_required: 'aiAgent.persona.model.error.owner_or_admin_required',
  migration_required: 'aiAgent.persona.model.error.migration_required',
  catalog_unavailable: 'aiAgent.persona.model.error.catalog_unavailable',
};

/**
 * The workspace's AI model (plan key `ai_model_choice`): "Platform default
 * (recommended)" and the models the Super Admin offers to workspaces,
 * cheapest first, each with its approximate cost per conversation and the
 * conversations the monthly credit pays for. Owners and admins change it
 * (saved at once); members see it. Without the plan key: a locked card with
 * the plan line and an upgrade link, and no model names.
 */
export function ModelChoiceSection({ workspaceId }: { workspaceId: string }) {
  const { t, locale, dir } = useTranslation();
  const wsPath = useWorkspacePath();
  const qc = useQueryClient();
  const query = useQuery({
    queryKey: modelChoiceQueryKey(workspaceId),
    queryFn: () => aiModelChoiceApi.get(workspaceId),
    staleTime: 30_000,
  });
  const save = useMutation({
    mutationFn: (value: string) => aiModelChoiceApi.save(workspaceId, value === PLATFORM ? null : parseModelOptionValue(value)),
    onSuccess: (view) => {
      qc.setQueryData(modelChoiceQueryKey(workspaceId), view);
      toast.success(t('aiAgent.persona.model.saved'));
    },
    onError: (e) => {
      const code = e instanceof AiModelChoiceError ? e.code : '';
      toast.error(t(ERRORS[code] ?? 'aiAgent.persona.model.error.generic'));
    },
  });

  const view: ModelChoiceView | undefined = query.data;
  const section = (children: React.ReactNode) => (
    <SectionCard
      id="model"
      icon={Cpu}
      tone="bg-indigo-500/10 text-indigo-600 ring-indigo-500/20 dark:text-indigo-300"
      title={t('aiAgent.persona.model.title')}
      desc={t('aiAgent.persona.model.desc')}
    >
      {children}
    </SectionCard>
  );

  if (query.isLoading) {
    return section(<div className="flex justify-center py-4"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>);
  }
  // The card is an extra: when it cannot be read (no AI module, an outage), the page goes on without it.
  if (!view) return null;

  if (view.access === 'locked') {
    return section(
      <div data-model-choice="locked" className="flex flex-col gap-3 rounded-lg border border-dashed border-border/70 p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-start gap-2.5">
          <Lock className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" aria-hidden />
          <div className="space-y-1">
            <p className="text-sm font-medium">{t('billing.plans.feat.ai_model_choice')}</p>
            <p className="text-xs text-muted-foreground">{t('aiAgent.persona.model.locked')}</p>
          </div>
        </div>
        <Button asChild size="sm" variant="outline">
          <Link to={wsPath('/billing')}>{t('aiAgent.persona.model.upgrade')}</Link>
        </Button>
      </div>,
    );
  }

  const canEdit = view.access === 'edit';
  const selected = view.choice && view.choice.inUse ? modelOptionValue(view.choice) : PLATFORM;
  // Only a definite "no longer offered" is stale. While the catalog cannot be
  // read (inUse null, catalogOk false) nothing is shown as stale and nothing
  // can be saved: a blip must never offer to delete a valid choice.
  const staleChoice = !!view.choice && view.choice.inUse === false;
  const catalogDown = view.catalogOk === false || (!!view.choice && view.choice.inUse === null);
  const busy = save.isPending;

  return section(
    <div className="space-y-4" data-model-choice={view.access}>
      {catalogDown && (
        <p role="status" data-model-catalog="unavailable" className="text-xs text-muted-foreground">{t('aiAgent.persona.model.catalogUnavailable')}</p>
      )}
      {staleChoice && view.choice && (
        <div role="status" className="flex flex-col gap-2 rounded-md border border-amber-500/30 bg-amber-500/10 px-3 py-2 text-xs text-amber-800 dark:text-amber-200 sm:flex-row sm:items-center sm:justify-between">
          <p>
            {t('aiAgent.persona.model.notInUse', { model: isolate(view.choice.displayName) })}
          </p>
          {/* The radio already shows the platform default, so clicking it sends
              nothing: this clears the stored choice, which would otherwise come
              back if the model is offered again. */}
          {canEdit && (
            <Button size="sm" variant="outline" className="shrink-0" disabled={busy} onClick={() => save.mutate(PLATFORM)}>
              {t('aiAgent.persona.model.useDefault')}
            </Button>
          )}
        </div>
      )}
      <RadioGroup
        dir={dir}
        aria-label={t('aiAgent.persona.model.title')}
        value={selected}
        onValueChange={(v) => { if (v !== selected) save.mutate(v); }}
        disabled={!canEdit || busy || catalogDown}
        className="grid gap-2"
      >
        {[{ value: PLATFORM, option: null }, ...view.options.map((o) => ({ value: modelOptionValue(o), option: o }))].map(({ value, option }) => {
          const itemId = `persona-model-${value.replace(/[^A-Za-z0-9_-]/g, '_')}`;
          return (
            <label
              key={value}
              htmlFor={itemId}
              className={cn(
                'flex items-start gap-3 rounded-lg border border-border/50 px-3 py-2.5 transition-colors',
                canEdit ? 'cursor-pointer hover:border-primary/40 hover:bg-accent/30' : 'cursor-default',
                'has-[[data-state=checked]]:border-primary/60 has-[[data-state=checked]]:bg-primary/5',
              )}
            >
              <RadioGroupItem
                value={value}
                id={itemId}
                className="mt-0.5 shrink-0"
                aria-labelledby={`${itemId}-title`}
                // A stale stored choice leaves the platform default checked,
                // and a click on the checked radio changes no value: clear the
                // stored row from here as well (the notice has a button too).
                onClick={value === PLATFORM && staleChoice && !catalogDown && canEdit && !busy ? () => save.mutate(PLATFORM) : undefined}
              />
              <span className="min-w-0 flex-1">
                {option ? (
                  <>
                    <span id={`${itemId}-title`} className="block text-sm font-medium leading-snug" data-latin-digits="" dir="ltr">
                      {option.displayName}
                    </span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">
                      {option.costPerConversation === null
                        ? t('aiAgent.persona.model.priceIncomplete')
                        : t('aiAgent.persona.model.perConversation', { cost: formatApproxCost(option.costPerConversation, view.currency, locale) })}
                      {option.conversationsWithCredit !== null && option.conversationsWithCredit > 0 && (
                        <> · {t('aiAgent.persona.model.conversations', { count: new Intl.NumberFormat(locale).format(option.conversationsWithCredit) })}</>
                      )}
                    </span>
                  </>
                ) : (
                  <>
                    <span id={`${itemId}-title`} className="block text-sm font-medium leading-snug">{t('aiAgent.persona.model.platformDefault')}</span>
                    <span className="mt-0.5 block text-xs text-muted-foreground">{t('aiAgent.persona.model.platformDefaultHint')}</span>
                  </>
                )}
              </span>
            </label>
          );
        })}
      </RadioGroup>
      {view.options.length === 0 && !catalogDown && <p className="text-xs text-muted-foreground">{t('aiAgent.persona.model.noOptions')}</p>}
      <p className="text-xs text-muted-foreground">{t('aiAgent.persona.model.fallbackNote')}</p>
      <p className="text-xs text-muted-foreground">{t('aiAgent.persona.model.estimateNote')}</p>
      {canEdit ? <InstantNote>{t('aiAgent.persona.model.instant')}</InstantNote> : (
        <p className="text-xs text-muted-foreground">{t('aiAgent.persona.model.viewOnly')}</p>
      )}
    </div>,
  );
}
