/**
 * Delivery diagnostics — the last 50 dispatches with their real outcome.
 *
 * `attempted` rows are not failures: a row is claimed before the send and
 * updated after it, so a row stuck on `attempted` means the process died
 * mid-dispatch, which is a genuinely different signal from `failed`.
 * `suppressed` rows were never sent: the person had reached the policy's
 * notifications per minute.
 */
import { useState } from 'react';
import { Activity, BellOff, CheckCircle2, CircleDashed, RefreshCw, XCircle, Inbox, Smartphone, type LucideIcon } from 'lucide-react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminPanel, StatTile, StatusPill, type Tone } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { useI18n, useTranslation, type TranslationKey } from '@/i18n';
import { useDispatchLog, type PushPlatformSettings } from '@/hooks/useAdminNotifications';
import { cn } from '@/lib/utils';
import { NotificationLogCleanup } from './NotificationLogCleanup';

const FILTERS = ['all', 'sent', 'failed', 'attempted'] as const;

const TOTAL_ICON = { devices: Smartphone, accepted: CheckCircle2, failed: XCircle } as const;

const STATUS_META: Record<string, { tone: Tone; icon: LucideIcon; labelKey: TranslationKey }> = {
  sent: { tone: 'success', icon: CheckCircle2, labelKey: 'adminPages.notifications.statusSent' },
  failed: { tone: 'danger', icon: XCircle, labelKey: 'adminPages.notifications.statusFailed' },
  attempted: { tone: 'warning', icon: CircleDashed, labelKey: 'adminPages.notifications.statusAttempted' },
  suppressed: { tone: 'neutral', icon: BellOff, labelKey: 'adminPages.notifications.statusSuppressed' },
};

export function NotificationDiagnosticsTab({
  active,
  draft,
  set,
}: {
  active: boolean;
  draft: PushPlatformSettings;
  set: (patch: Partial<PushPlatformSettings>) => void;
}) {
  const { t } = useTranslation();
  const { locale } = useI18n();
  const [status, setStatus] = useState<string>('all');
  const { data, isLoading, refetch, isFetching } = useDispatchLog(status);

  const dateLocale = locale === 'fa' ? 'fa-IR' : locale === 'tr' ? 'tr-TR' : 'en-US';
  const format = new Intl.DateTimeFormat(dateLocale, { dateStyle: 'short', timeStyle: 'medium' });

  return (
    <div className="space-y-4">
      <NotificationLogCleanup draft={draft} set={set} />
      <AdminPanel
        icon={Activity}
        title={t('admin.notifications.diagnostics.title')}
        description={t('admin.notifications.diagnostics.subtitle')}
        flush
        action={
          <>
            <div className="flex max-w-full items-center gap-1 overflow-x-auto rounded-xl border bg-muted/40 p-1">
              {FILTERS.map((entry) => (
                <button
                  key={entry}
                  type="button"
                  onClick={() => setStatus(entry)}
                  aria-pressed={status === entry}
                  className={cn(
                    'shrink-0 rounded-lg px-2.5 py-1 text-xs font-medium transition-colors',
                    status === entry
                      ? 'bg-card text-primary shadow-sm'
                      : 'text-muted-foreground hover:text-foreground',
                  )}
                >
                  {t(`admin.notifications.diagnostics.filter.${entry}` as TranslationKey)}
                </button>
              ))}
            </div>
            <Button
              size="icon"
              variant="outline"
              className="h-8 w-8"
              onClick={() => refetch()}
              disabled={!active || isFetching}
              aria-label={t('adminPages.notifications.refresh')}
              title={t('adminPages.notifications.refresh')}
            >
              <RefreshCw className={cn('h-3.5 w-3.5', isFetching && 'animate-spin')} />
            </Button>
          </>
        }
      >
        {data && (
          <div className="grid grid-cols-1 gap-2 border-b p-3 sm:grid-cols-3 sm:gap-3 sm:p-4">
            {(['devices', 'accepted', 'failed'] as const).map((key) => (
              <StatTile
                key={key}
                icon={TOTAL_ICON[key]}
                tone={key === 'failed' ? (data.totals.failed > 0 ? 'danger' : 'neutral') : key === 'accepted' ? 'success' : 'info'}
                label={t(`admin.notifications.diagnostics.total.${key}` as TranslationKey)}
                value={data.totals[key]}
                className="shadow-none"
              />
            ))}
          </div>
        )}

        {isLoading ? (
          <div className="p-4"><Skeleton className="h-64 w-full" /></div>
        ) : !data?.entries.length ? (
          <div className="flex flex-col items-center gap-2 py-12 text-center text-sm text-muted-foreground">
            <Inbox className="h-8 w-8 opacity-40" />
            {t('admin.notifications.diagnostics.empty')}
          </div>
        ) : (
          <Table className="admin-table-cards">
            <TableHeader>
              <TableRow>
                <TableHead>{t('adminPages.notifications.colEvent')}</TableHead>
                <TableHead>{t('adminPages.notifications.colStatus')}</TableHead>
                <TableHead>{t('adminPages.notifications.colDevices')}</TableHead>
                <TableHead>{t('adminPages.notifications.colTime')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.entries.map((entry) => {
                const meta = STATUS_META[entry.status] ?? STATUS_META.attempted;
                return (
                  <TableRow key={entry.id}>
                    <TableCell data-primary data-label={t('adminPages.notifications.colEvent')}>
                      <div className="flex min-w-0 flex-col items-end gap-0.5 md:items-start">
                        <span className="font-medium">
                          {t(`admin.notifications.events.${entry.notification_type}` as TranslationKey)}
                        </span>
                        {entry.error && (
                          <bdi dir="ltr" data-latin-digits="" className="block max-w-full font-mono text-[11px] text-destructive md:max-w-[28rem] md:truncate max-md:[overflow-wrap:anywhere]" title={entry.error}>
                            {entry.error}
                          </bdi>
                        )}
                      </div>
                    </TableCell>
                    <TableCell data-label={t('adminPages.notifications.colStatus')}>
                      <StatusPill tone={meta.tone} icon={meta.icon}>
                        {t(meta.labelKey)}
                      </StatusPill>
                    </TableCell>
                    <TableCell data-label={t('adminPages.notifications.colDevices')} className="text-muted-foreground">
                      {t('admin.notifications.diagnostics.deviceSummary', {
                        accepted: entry.accepted_count,
                        devices: entry.device_count,
                      })}
                    </TableCell>
                    <TableCell data-label={t('adminPages.notifications.colTime')} className="whitespace-nowrap text-xs text-muted-foreground">
                      {format.format(new Date(entry.created_at))}
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        )}
      </AdminPanel>
    </div>
  );
}
