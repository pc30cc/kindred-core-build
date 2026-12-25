/**
 * The App Store submission checklist.
 *
 * Every requirement Apple applies to this app, grouped, with a live verdict:
 *   pass    — verified from the saved settings or from the project on disk
 *   fail    — a value is missing or wrong; the fix text says exactly which
 *   manual  — not verified: most of these only a human can confirm
 *             (screenshots uploaded, tested on a real device); acknowledging
 *             one records who confirmed and when
 *
 * The verdicts come from the server so the same rules apply to a CI check as
 * to this screen; the prose is local so every requirement reads in the
 * operator's own language.
 */
import { useState } from 'react';
import {
  AlertTriangle, CheckCircle2, ChevronDown, CircleDashed, ClipboardCheck, Filter, XCircle,
} from 'lucide-react';
import { AdminPanel, StatusPill } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { toast } from '@/hooks/use-toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import { cn } from '@/lib/utils';
import {
  useAcknowledgeRequirement,
  type CheckGroup, type MobileAppSettings, type ReadinessCheck, type ReadinessSummary,
} from '@/hooks/useMobileApp';
import { useIosProjectText } from './useIosProjectText';

const GROUP_ORDER: CheckGroup[] = [
  'identity', 'build', 'privacy', 'account', 'review', 'store', 'push', 'compliance', 'technical',
];

type FilterMode = 'all' | 'todo' | 'blockers';

export function MobileAppStoreTab({
  checks,
  summary,
  settings,
}: {
  checks: ReadinessCheck[];
  summary: ReadinessSummary;
  settings: MobileAppSettings;
}) {
  const { t } = useTranslation();
  const acknowledge = useAcknowledgeRequirement();
  const [filter, setFilter] = useState<FilterMode>('all');
  const saveFailed = (e: unknown) => toast({
    title: t('admin.mobileApp.common.saveFailed'),
    description: e instanceof Error ? e.message : undefined,
    variant: 'destructive',
  });

  const visible = checks.filter((check) => {
    if (filter === 'todo') return check.status !== 'pass';
    if (filter === 'blockers') return check.severity === 'blocker' && check.status !== 'pass';
    return true;
  });

  return (
    <div className="space-y-4">
      <AdminPanel
        icon={ClipboardCheck}
        tone={summary.submittable ? 'success' : 'danger'}
        title={t('admin.mobileApp.appStore.title')}
        description={t('admin.mobileApp.appStore.subtitle')}
        action={(
          <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border bg-card p-1">
            <Filter className="mx-1.5 h-3.5 w-3.5 shrink-0 text-muted-foreground" />
            {(['all', 'todo', 'blockers'] as FilterMode[]).map((mode) => (
              <button
                key={mode}
                type="button"
                onClick={() => setFilter(mode)}
                className={cn(
                  'shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                  filter === mode
                    ? 'bg-primary/10 text-primary'
                    : 'text-muted-foreground hover:bg-muted',
                )}
              >
                {t(`admin.mobileApp.appStore.filter.${mode}` as TranslationKey)}
              </button>
            ))}
          </div>
        )}
      >
        <p
          className={cn(
            'flex items-start gap-2 rounded-xl border p-3 text-sm',
            summary.submittable
              ? 'border-success/30 bg-success/10 text-success'
              : 'border-destructive/30 bg-destructive/10 text-destructive',
          )}
        >
          {summary.submittable
            ? <CheckCircle2 className="mt-0.5 h-4 w-4 shrink-0" />
            : <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />}
          <span className="min-w-0">
            {summary.submittable
              ? t('admin.mobileApp.appStore.readyMessage')
              : t('admin.mobileApp.appStore.blockedMessage', { count: summary.blockers })}
          </span>
        </p>
      </AdminPanel>

      {GROUP_ORDER.map((group) => {
        const groupChecks = visible.filter((check) => check.group === group);
        if (!groupChecks.length) return null;
        const open = groupChecks.filter((check) => check.status !== 'pass').length;
        return (
          <AdminPanel
            key={group}
            icon={open > 0 ? CircleDashed : CheckCircle2}
            tone={open > 0 ? 'warning' : 'success'}
            title={t(`admin.mobileApp.groups.${group}.title` as TranslationKey)}
            description={t(`admin.mobileApp.groups.${group}.description` as TranslationKey)}
            action={open > 0 ? (
              <StatusPill tone="warning">{t('admin.mobileApp.appStore.openCount', { count: open })}</StatusPill>
            ) : undefined}
          >
            <div className="space-y-1.5">
              {groupChecks.map((check) => (
                <CheckRow
                  key={check.id}
                  check={check}
                  acknowledged={Boolean(settings.checklist?.[check.id]?.done)}
                  onAcknowledge={(done) => acknowledge.mutate({ key: check.id, done }, { onError: saveFailed })}
                  pending={acknowledge.isPending}
                />
              ))}
            </div>
          </AdminPanel>
        );
      })}
    </div>
  );
}

function CheckRow({
  check,
  acknowledged,
  onAcknowledge,
  pending,
}: {
  check: ReadinessCheck;
  acknowledged: boolean;
  onAcknowledge: (done: boolean) => void;
  pending: boolean;
}) {
  const { t } = useTranslation();
  const ios = useIosProjectText();
  const [open, setOpen] = useState(false);

  const Icon =
    check.status === 'pass' ? CheckCircle2 : check.status === 'fail' ? XCircle : CircleDashed;
  const tone =
    check.status === 'pass'
      ? 'text-success'
      : check.status === 'fail'
        ? 'text-destructive'
        : 'text-warning';

  return (
    <Collapsible open={open} onOpenChange={setOpen}>
      <div className="rounded-xl border border-border/70">
        <CollapsibleTrigger className="flex w-full items-start gap-3 p-3 text-start">
          <Icon className={cn('mt-0.5 h-[18px] w-[18px] shrink-0', tone)} />
          <span className="min-w-0 flex-1">
            <span className="flex flex-wrap items-center gap-2">
              <span className="text-sm font-medium">
                {t(`admin.mobileApp.checks.${check.id}.title` as TranslationKey)}
              </span>
              {check.severity === 'blocker' && check.status !== 'pass' && (
                <Badge variant="destructive" className="gap-1 px-1.5 py-0 text-[10px]">
                  <AlertTriangle className="h-2.5 w-2.5" />
                  {t('admin.mobileApp.appStore.blocker')}
                </Badge>
              )}
              {check.guideline && (
                <span className="rounded bg-muted px-1.5 py-0.5 font-mono text-[10px] text-muted-foreground">
                  {check.guideline}
                </span>
              )}
            </span>
            <span className="mt-0.5 block truncate text-xs text-muted-foreground">
              {t(`admin.mobileApp.checks.${check.id}.requirement` as TranslationKey)}
            </span>
          </span>
          <ChevronDown
            className={cn(
              'mt-0.5 h-4 w-4 shrink-0 text-muted-foreground transition-transform',
              open && 'rotate-180',
            )}
          />
        </CollapsibleTrigger>
        <CollapsibleContent>
          <div className="space-y-3 border-t border-border/70 p-3 text-sm">
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('admin.mobileApp.appStore.requirementLabel')}
              </p>
              <p className="mt-1">{t(`admin.mobileApp.checks.${check.id}.requirement` as TranslationKey)}</p>
            </div>
            <div>
              <p className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
                {t('admin.mobileApp.appStore.fixLabel')}
              </p>
              <p className="mt-1 whitespace-pre-line text-muted-foreground">
                {t(`admin.mobileApp.checks.${check.id}.fix` as TranslationKey, ios)}
              </p>
            </div>
            {check.evidence && (
              <p dir="ltr" className="rounded-lg bg-muted/60 px-2 py-1 font-mono text-[11.5px]">
                {check.evidence}
              </p>
            )}
            {/* Only what a tick settles (the server says which); anything else is
                a value to fill in or a configuration gap to fix. */}
            {check.acknowledgeable && (
              <Button
                size="sm"
                variant={acknowledged ? 'outline' : 'default'}
                disabled={pending}
                onClick={() => onAcknowledge(!acknowledged)}
              >
                {acknowledged
                  ? t('admin.mobileApp.appStore.unacknowledge')
                  : t('admin.mobileApp.appStore.acknowledge')}
              </Button>
            )}
          </div>
        </CollapsibleContent>
      </div>
    </Collapsible>
  );
}
