/** The result of "Run diagnostics" on a channel, in words. */
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import type { ChannelDiagnosticsReport } from '@/lib/plugins-api';
import { findBotProvider, type BotProviderId } from '../../../shared/channels/botProviders';
import { channelStateKey, checkErrorKey } from './channelWords';

function Address({ label, url }: { label: string; url: string | null | undefined }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd dir="ltr" data-latin-digits="" className="break-all font-mono text-[11px] rtl:text-end">{url || '—'}</dd>
    </div>
  );
}

export function ChannelDiagnostics({ report, provider, providerLabel }: {
  report: ChannelDiagnosticsReport;
  provider: BotProviderId;
  providerLabel: string;
}) {
  const { t } = useTranslation();
  const said = { provider: providerLabel };
  const box = 'space-y-2 rounded-lg bg-muted p-3 text-xs';
  if (report.reason) return <p className={box}>{t('plugins.telegram.diag.notConnected')}</p>;

  const answered = report.probeStatus === 'succeeded';
  const managesWebhook = findBotProvider(provider)?.supportsWebhookRegistration !== false;
  return (
    <dl className={box}>
      <div className="flex justify-between gap-3">
        <dt className="text-muted-foreground">{t('plugins.telegram.diag.state')}</dt>
        <dd>{t(channelStateKey(report.integrationStatus ?? (report.connected ? 'connected' : 'error')))}</dd>
      </div>
      {!answered ? (
        <p className="text-destructive">
          {report.probeError ? t(checkErrorKey(report.probeError, provider), said) : t('plugins.telegram.diag.noAnswer', said)}
        </p>
      ) : managesWebhook ? (
        <>
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t('plugins.telegram.diag.webhook')}</dt>
            <dd className={report.webhookMatches ? undefined : 'text-destructive'}>
              {report.webhookMatches
                ? t('plugins.telegram.diag.webhookRight')
                : t('plugins.telegram.diag.webhookWrong', { action: t('plugins.action.repairWebhook') })}
            </dd>
          </div>
          {!report.webhookMatches && (
            <>
              <Address label={t('plugins.telegram.diag.registered', said)} url={report.webhookUrl} />
              <Address label={t('plugins.telegram.diag.expected')} url={report.expectedWebhookUrl} />
            </>
          )}
          <div className="flex justify-between gap-3">
            <dt className="text-muted-foreground">{t('plugins.telegram.diag.waiting', said)}</dt>
            <dd>{report.pendingUpdateCount ?? 0}</dd>
          </div>
        </>
      ) : (
        <p className="text-muted-foreground">{t('plugins.telegram.diag.nothingElse', said)}</p>
      )}
      {report.lastErrorMessage && (
        <div>
          <dt className="text-muted-foreground">
            {t('plugins.telegram.diag.providerError', said)}
            {report.lastErrorAt ? ` · ${formatDateTime(report.lastErrorAt)}` : ''}
          </dt>
          <dd dir="ltr" data-latin-digits="" className="break-words rtl:text-end">{report.lastErrorMessage}</dd>
        </div>
      )}
    </dl>
  );
}
