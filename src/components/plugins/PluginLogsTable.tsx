/**
 * What a plugin received, sent and worked on lately, on the workspace's page
 * and on Super Admin's.
 *
 * Payload-free by design: the API answers a kind, a status and a reason only,
 * so no message text and no credential can reach this list. A workspace reads
 * the reason in words; Super Admin also sees the job, the workspace and the
 * reason as it was stored.
 */

import { useMemo } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Activity, ArrowDownLeft, ArrowUpRight, FileDown, MailSearch, MousePointerClick, Plug, RefreshCw, Workflow, type LucideIcon } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/ui/skeleton';
import { TLatin } from '@/features/aiModels/shared';
import { EmptyState, Panel, SectionHeading, StatusChip, type Tone } from '@/features/calls/callCenterUi';
import { isCode, usePluginErrors } from '@/features/plugins/pluginErrors';
import { usePluginNames } from '@/features/plugins/pluginNames';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { adminPluginsApi, pluginsApi, type PluginLogEntry } from '@/lib/plugins-api';
import { cn } from '@/lib/utils';
import { ErrorState } from '@/pages/app/billing/shared';
import { pluginErrorKeyOf } from '../../../shared/plugins/errorCodes';

type LogEvent = 'inbound' | 'outbound' | 'action' | 'connection' | 'file' | 'check' | 'other';
type LogStatus = 'pending' | 'running' | 'processing' | 'succeeded' | 'processed' | 'failed' | 'cancelled' | 'ignored' | 'duplicate';

const EVENT_ICON: Record<LogEvent, LucideIcon> = {
  inbound: ArrowDownLeft,
  outbound: ArrowUpRight,
  action: MousePointerClick,
  connection: Plug,
  file: FileDown,
  check: MailSearch,
  other: Workflow,
};

const STATUS_TONE: Record<LogStatus, Tone> = {
  pending: 'info',
  running: 'info',
  processing: 'info',
  succeeded: 'success',
  processed: 'success',
  failed: 'danger',
  cancelled: 'neutral',
  ignored: 'neutral',
  duplicate: 'neutral',
};

/** channel_jobs.job_type (`telegram_outbound_media`, `provider_operation`…) in the terms of the page. */
function eventOf({ kind, type, operation }: PluginLogEntry): LogEvent {
  if (kind === 'inbound' || type.endsWith('_inbound_event')) return 'inbound';
  if (type.endsWith('_inbound_media') || operation === 'media_fetch') return 'file';
  if (/_outbound_(message|media)$/.test(type)) return 'outbound';
  if (type === 'provider_outbound_action') return 'action';
  if (operation === 'avatar_fetch') return 'other';
  if (type === 'provider_operation' || /_(webhook_repair|profile_sync)$/.test(type)) return 'connection';
  if (/_(sync|poll)_inbox$/.test(type)) return 'check';
  return 'other';
}

/** A received message is an event and the job that handled it: one line. A customer's profile photo is nobody's news. */
function isForWorkspace({ kind, type, operation }: PluginLogEntry): boolean {
  return kind === 'inbound' || !(type.endsWith('_inbound_event') || operation === 'avatar_fetch');
}

function isKnownStatus(status: string): status is LogStatus {
  return status in STATUS_TONE;
}

/** The code inside a stored reason ("telegram_403: bot was blocked"), when it is one we have words for. */
function codeIn(reason: string): string | null {
  return reason.split(/[\s:,;()]+/).find((word) => pluginErrorKeyOf(word)) ?? null;
}

export function PluginLogsTable({
  pluginId,
  workspaceId,
  scope,
}: {
  pluginId: string;
  /** Required for the workspace scope, ignored for the admin scope. */
  workspaceId?: string;
  scope: 'workspace' | 'admin';
}) {
  const { t } = useTranslation();
  const isAdmin = scope === 'admin';
  // Of a mailbox only sent email is recorded; what it received is in the Email Inbox.
  const sentOnly = !isAdmin && pluginId === 'yahoomail';

  const { data, isError, isFetching, refetch } = useQuery({
    queryKey: ['plugins', 'logs', scope, pluginId, workspaceId ?? null],
    queryFn: () => (isAdmin ? adminPluginsApi.logs(pluginId) : pluginsApi.logs(workspaceId!, pluginId)),
    enabled: isAdmin || !!workspaceId,
    refetchInterval: 30_000,
  });

  const rows = useMemo(
    () => (data?.items ?? []).filter((row) => isAdmin || isForWorkspace(row)),
    [data, isAdmin],
  );

  if (!data && isError) {
    return <ErrorState message={t('plugins.logs.loadFailed')} retryLabel={t('plugins.list.retry')} onRetry={() => void refetch()} />;
  }

  return (
    <Panel className="space-y-4 sm:p-5">
      <SectionHeading
        wrap
        icon={Activity}
        title={t('plugins.logs.title')}
        action={
          <Button type="button" size="sm" variant="outline" disabled={isFetching} onClick={() => void refetch()}>
            <RefreshCw className={cn('h-4 w-4', isFetching && 'animate-spin')} aria-hidden />
            {t('plugins.logs.refresh')}
          </Button>
        }
      />
      <p className="text-sm leading-relaxed text-muted-foreground">{t(sentOnly ? 'plugins.logs.hintSent' : 'plugins.logs.hint')}</p>

      {!data ? (
        <Skeleton className="h-40 rounded-lg" />
      ) : rows.length === 0 ? (
        <EmptyState icon={Activity} title={t(sentOnly ? 'plugins.logs.emptySent' : 'plugins.logs.empty')} />
      ) : (
        <ul className="divide-y divide-border/60">
          {rows.map((row) => <LogRow key={`${row.kind}-${row.id}`} row={row} pluginId={pluginId} isAdmin={isAdmin} />)}
        </ul>
      )}
    </Panel>
  );
}

function LogRow({ row, pluginId, isAdmin }: { row: PluginLogEntry; pluginId: string; isAdmin: boolean }) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(pluginId));
  const event = eventOf(row);
  const Icon = EVENT_ICON[event];
  const failed = row.status === 'failed';
  const code = row.error ? codeIn(row.error) : null;
  const reason = failed || code ? words(code) : null;

  return (
    <li className="flex gap-3 py-3 first:pt-0 last:pb-0">
      <span
        aria-hidden
        className={cn(
          'mt-0.5 flex h-8 w-8 shrink-0 items-center justify-center rounded-lg',
          failed ? 'bg-destructive/10 text-destructive' : 'bg-muted/60 text-muted-foreground',
        )}
      >
        <Icon className={cn('h-4 w-4', (event === 'inbound' || event === 'outbound') && 'rtl:-scale-x-100')} />
      </span>
      <div className="min-w-0 flex-1 space-y-1">
        <div className="flex flex-wrap items-center gap-x-2.5 gap-y-1">
          <span className="text-sm font-medium text-foreground">{t(`plugins.logs.event.${event}`)}</span>
          <StatusChip tone={isKnownStatus(row.status) ? STATUS_TONE[row.status] : 'neutral'} dot>
            <span className="text-foreground">
              {isKnownStatus(row.status) ? t(`plugins.logs.status.${row.status}`) : row.status}
            </span>
          </StatusChip>
          {(row.attempts ?? 0) > 1 && (
            <span className="text-xs text-muted-foreground">{t('plugins.logs.attempts', { count: row.attempts ?? 0 })}</span>
          )}
          <time dateTime={row.at} className="ms-auto text-xs text-muted-foreground">{formatDateTime(row.at)}</time>
        </div>
        {reason && (
          <p className="text-sm leading-relaxed text-muted-foreground">
            <span className="font-medium text-foreground">{reason.title}.</span> {reason.body}
            {!code && row.error && isCode(row.error) && !isAdmin && (
              <>
                {' '}
                <TLatin text={({ value }) => t('plugins.page.errorCode', { code: value })} values={{ value: row.error }} />
              </>
            )}
          </p>
        )}
        {isAdmin && (
          <p dir="ltr" data-latin-digits className="break-all text-start font-mono text-xs text-muted-foreground">
            {[row.type, row.operation, row.workspaceId, row.error].filter(Boolean).join(' · ')}
          </p>
        )}
      </div>
    </li>
  );
}

export default PluginLogsTable;
