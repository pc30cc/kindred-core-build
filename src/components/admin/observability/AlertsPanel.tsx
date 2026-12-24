import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { AlertTriangle, History, ListChecks, RefreshCw, Webhook } from 'lucide-react';
import {
  fetchAlertRules,
  fetchAlertEvents,
  evaluateAlertsNow,
  updateAlertRule,
  fetchAlertWebhookConfig,
  updateAlertWebhookConfig,
  type AlertRule,
} from '@/lib/admin-alerts-api';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ReadPending } from '@/components/common/ReadPending';
import { pollState } from '@/lib/queryRetry';
import { refusalText } from '@/lib/refusedFields';

type Translate = ReturnType<typeof useTranslation>['t'];

function severityBadge(severity: 'warn' | 'critical' | 'resolved', t: Translate) {
  const label = t(`admin.observability.alerts.severity.${severity}` as TranslationKey);
  if (severity === 'critical') return <Badge className="bg-destructive/15 text-destructive">{label}</Badge>;
  if (severity === 'warn') return <Badge className="bg-warning/15 text-warning">{label}</Badge>;
  return <Badge variant="outline">{label}</Badge>;
}

function RuleRow({ rule }: { rule: AlertRule }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const [warn, setWarn] = useState<string>(String(rule.warn_threshold));
  const [critical, setCritical] = useState<string>(String(rule.critical_threshold));
  const [windowSec, setWindowSec] = useState<string>(String(rule.window_seconds));

  const mut = useMutation({
    mutationFn: (patch: Parameters<typeof updateAlertRule>[1]) => updateAlertRule(rule.id, patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-alert-rules'] });
      toast({ title: t('admin.observability.alerts.ruleUpdated' as TranslationKey) });
    },
    onError: (err: Error) => {
      toast({
        title: t('admin.observability.alerts.updateFailed' as TranslationKey),
        description: refusalText(err, t, t('settings.errors.generic'), {
          warn_threshold: t('admin.observability.alerts.warnThreshold' as TranslationKey),
          critical_threshold: t('admin.observability.alerts.criticalThreshold' as TranslationKey),
          window_seconds: t('admin.observability.alerts.windowSeconds' as TranslationKey),
        }),
        variant: 'destructive',
      });
      // What was not saved does not stay in the fields.
      setWarn(String(rule.warn_threshold));
      setCritical(String(rule.critical_threshold));
      setWindowSec(String(rule.window_seconds));
    },
  });

  return (
    <div className="rounded-md border border-border p-3 space-y-2">
      <div className="flex items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex items-center gap-2">
            <span className="font-medium text-foreground">{rule.title}</span>
            <Badge variant="outline" className="text-xs">
              {rule.kind}
            </Badge>
          </div>
          {rule.description && <p className="text-xs text-muted-foreground mt-0.5">{rule.description}</p>}
          <p className="text-[11px] font-mono text-muted-foreground mt-0.5 truncate">
            {rule.kind === 'count' && rule.metric}
            {rule.kind === 'ratio' && `${rule.numerator} / ${rule.denominator}`}
            {(rule.kind === 'perf_p95' || rule.kind === 'perf_p99' || rule.kind === 'perf_error_rate') &&
              `${rule.route_group} · ${rule.aggregation || rule.kind}`}
            {(rule.kind === 'process_avg' || rule.kind === 'process_ratio') &&
              `${rule.metric} · ${rule.aggregation || rule.kind}`}
            {rule.kind === 'combined' &&
              t('admin.observability.alerts.combinedRules' as TranslationKey, {
                count: (rule.subrules || []).length,
              })}
          </p>
        </div>
        <Switch checked={rule.enabled} onCheckedChange={(v) => mut.mutate({ enabled: v })} disabled={mut.isPending} />
      </div>
      <div className="grid grid-cols-3 gap-2">
        <div>
          <Label className="text-[11px] text-muted-foreground">
            {t('admin.observability.alerts.warnThreshold' as TranslationKey)}
          </Label>
          <Input
            type="number"
            step="any"
            value={warn}
            onChange={(e) => setWarn(e.target.value)}
            onBlur={() => {
              // An emptied field is not a threshold of zero: it goes back to the saved one.
              if (!warn.trim()) { setWarn(String(rule.warn_threshold)); return; }
              const n = Number(warn);
              if (Number.isFinite(n) && n !== rule.warn_threshold) {
                mut.mutate({ warn_threshold: n });
              }
            }}
          />
        </div>
        <div>
          <Label className="text-[11px] text-muted-foreground">
            {t('admin.observability.alerts.criticalThreshold' as TranslationKey)}
          </Label>
          <Input
            type="number"
            step="any"
            value={critical}
            onChange={(e) => setCritical(e.target.value)}
            onBlur={() => {
              if (!critical.trim()) { setCritical(String(rule.critical_threshold)); return; }
              const n = Number(critical);
              if (Number.isFinite(n) && n !== rule.critical_threshold) {
                mut.mutate({ critical_threshold: n });
              }
            }}
          />
        </div>
        <div>
          <Label className="text-[11px] text-muted-foreground">
            {t('admin.observability.alerts.windowSeconds' as TranslationKey)}
          </Label>
          <Input
            type="number"
            min={60}
            max={3600}
            value={windowSec}
            onChange={(e) => setWindowSec(e.target.value)}
            onBlur={() => {
              if (!windowSec.trim()) { setWindowSec(String(rule.window_seconds)); return; }
              const n = parseInt(windowSec, 10);
              if (Number.isFinite(n) && n !== rule.window_seconds) {
                mut.mutate({ window_seconds: n });
              }
            }}
          />
        </div>
      </div>
    </div>
  );
}

function WebhookConfigCard() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const cfgQ = useQuery({
    queryKey: ['admin-alert-webhook'],
    queryFn: fetchAlertWebhookConfig,
  });
  const [url, setUrl] = useState<string>('');
  const [secret, setSecret] = useState<string>('');
  const [hasInitialized, setHasInitialized] = useState(false);

  if (cfgQ.data && !hasInitialized) {
    setUrl(cfgQ.data.webhook_url || '');
    setHasInitialized(true);
  }

  const saveMut = useMutation({
    mutationFn: (input: Parameters<typeof updateAlertWebhookConfig>[0]) => updateAlertWebhookConfig(input),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-alert-webhook'] });
      setSecret('');
      toast({ title: t('admin.observability.alerts.webhookSaved' as TranslationKey) });
    },
    onError: (err: Error) =>
      toast({
        title: t('admin.observability.alerts.saveFailed' as TranslationKey),
        description: refusalText(err, t, t('settings.errors.generic'), {
          webhook_url: t('admin.observability.alerts.webhookUrl' as TranslationKey),
          webhook_secret: t('admin.observability.alerts.signingSecret' as TranslationKey),
        }),
        variant: 'destructive',
      }),
  });

  const toggleMut = useMutation({
    // Only the switch: the saved address is not this control's to send.
    mutationFn: (enabled: boolean) => updateAlertWebhookConfig({ alerting_enabled: enabled }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['admin-alert-webhook'] }),
    onError: (err: Error) =>
      toast({
        title: t('admin.observability.alerts.saveFailed' as TranslationKey),
        description: err.message,
        variant: 'destructive',
      }),
  });

  return (
    <AdminPanel icon={Webhook} title={t('admin.observability.alerts.webhookTitle' as TranslationKey)} action={<><Switch checked={!!cfgQ.data && cfgQ.data.alerting_enabled !== false} disabled={!cfgQ.data || toggleMut.isPending} onCheckedChange={(v) => toggleMut.mutate(v)} /></>}>
      <div className="space-y-3">
        {cfgQ.isError && !cfgQ.data && (
          <p role="alert" className="text-xs text-destructive">{t('admin.observability.metrics.loadFailed' as TranslationKey)}</p>
        )}
        <p className="text-xs text-muted-foreground">
          {t('admin.observability.alerts.webhookDescriptionBefore' as TranslationKey)}{' '}
          <code className="font-mono">X-Alert-Signature</code>{' '}
          {t('admin.observability.alerts.webhookDescriptionAfter' as TranslationKey)}
        </p>
        <div>
          <Label className="text-xs">{t('admin.observability.alerts.webhookUrl' as TranslationKey)}</Label>
          <Input
            type="url"
            placeholder="https://hooks.example.com/alerts"
            value={url}
            onChange={(e) => setUrl(e.target.value)}
          />
        </div>
        <div>
          <Label className="text-xs">
            {t('admin.observability.alerts.signingSecret' as TranslationKey)}{' '}
            {cfgQ.data?.webhook_secret_set && t('admin.observability.alerts.secretIsSet' as TranslationKey)}
          </Label>
          <Input
            type="password"
            placeholder={cfgQ.data?.webhook_secret_set ? '••••••••' : t('admin.observability.alerts.optional' as TranslationKey)}
            value={secret}
            onChange={(e) => setSecret(e.target.value)}
            autoComplete="new-password"
          />
        </div>
        <div className="flex justify-end">
          <Button
            size="sm"
            disabled={!cfgQ.data || saveMut.isPending}
            onClick={() =>
              saveMut.mutate({
                webhook_url: url.trim() === '' ? null : url.trim(),
                ...(secret ? { webhook_secret: secret } : {}),
              })
            }
          >
            {t('admin.observability.alerts.saveWebhook' as TranslationKey)}
          </Button>
        </div>
            </div>
    </AdminPanel>
  );
}

export default function AlertsPanel() {
  const { t, locale } = useTranslation();
  const qc = useQueryClient();
  const { toast } = useToast();
  const rulesQ = useQuery({
    queryKey: ['admin-alert-rules'],
    queryFn: fetchAlertRules,
  });
  const eventsQ = useQuery({
    queryKey: ['admin-alert-events'],
    queryFn: () => fetchAlertEvents({ limit: 50 }),
    refetchInterval: 30_000,
  });
  const evalMut = useMutation({
    mutationFn: evaluateAlertsNow,
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['admin-alert-events'] });
      qc.invalidateQueries({ queryKey: ['admin-alert-active'] });
      toast({
        title: t('admin.observability.alerts.evaluationComplete' as TranslationKey),
        description: t('admin.observability.alerts.evaluationSummary' as TranslationKey, {
          evaluated: data.result.evaluated,
          changes: data.result.state_changes,
        }),
      });
    },
    onError: (err: Error) =>
      toast({
        title: t('admin.observability.alerts.evaluationFailed' as TranslationKey),
        description: err.message,
        variant: 'destructive',
      }),
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-2">
          <AlertTriangle className="h-4 w-4 text-warning" />
          <h2 className="text-base font-semibold text-foreground sm:text-lg">{t('admin.observability.alerts.title' as TranslationKey)}</h2>
        </div>
        <Button size="sm" variant="outline" onClick={() => evalMut.mutate()} disabled={evalMut.isPending}>
          <RefreshCw className={`h-4 w-4 me-1 ${evalMut.isPending ? 'animate-spin' : ''}`} />
          {t('admin.observability.alerts.evaluateNow' as TranslationKey)}
        </Button>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <AdminPanel icon={ListChecks} title={t('admin.observability.alerts.rules' as TranslationKey)}>
          <div className="space-y-3">
            {!rulesQ.data && (
              <ReadPending
                query={rulesQ}
                skeleton={<p className="text-muted-foreground text-sm">{t('admin.observability.alerts.loadingRules' as TranslationKey)}</p>}
              />
            )}
            {(rulesQ.data?.rules || []).map((r) => (
              <RuleRow key={r.id} rule={r} />
            ))}
                    </div>
        </AdminPanel>

        <WebhookConfigCard />
      </div>

      <AdminPanel icon={History} tone="violet" title={t('admin.observability.alerts.recentEvents' as TranslationKey)} flush>
          <Table className="admin-table-cards">
            <TableHeader>
              <TableRow>
                <TableHead>{t('admin.observability.alerts.time' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.alerts.rule' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.alerts.severityLabel' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.alerts.state' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.alerts.value' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.alerts.threshold' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.alerts.webhook' as TranslationKey)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(eventsQ.data?.events || []).map((e) => (
                <TableRow key={e.id}>
                  <TableCell data-label={t('admin.observability.alerts.time' as TranslationKey)} className="text-muted-foreground text-xs whitespace-nowrap">
                    {new Date(e.fired_at).toLocaleString(locale)}
                  </TableCell>
                  <TableCell data-primary className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{e.rule_slug}</TableCell>
                  <TableCell data-label={t('admin.observability.alerts.severityLabel' as TranslationKey)}>{severityBadge(e.severity, t)}</TableCell>
                  <TableCell data-label={t('admin.observability.alerts.state' as TranslationKey)} className="text-xs">{t(`admin.observability.alerts.states.${e.state}` as TranslationKey)}</TableCell>
                  <TableCell data-label={t('admin.observability.alerts.value' as TranslationKey)} className="text-xs">
                    {e.metric_value != null ? Number(e.metric_value).toLocaleString(locale) : '—'}
                  </TableCell>
                  <TableCell data-label={t('admin.observability.alerts.threshold' as TranslationKey)} className="text-xs">
                    {e.threshold_value != null ? Number(e.threshold_value).toLocaleString(locale) : '—'}
                  </TableCell>
                  <TableCell data-label={t('admin.observability.alerts.webhook' as TranslationKey)} className="text-xs">
                    <Badge variant="outline" className="text-[10px]">
                      {e.webhook_status || '—'}
                    </Badge>
                  </TableCell>
                </TableRow>
              ))}
              {!eventsQ.data && (
                <TableRow>
                  <TableCell colSpan={7}><ReadPending query={pollState(eventsQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} /></TableCell>
                </TableRow>
              )}
              {eventsQ.data?.events.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="text-center text-muted-foreground text-sm">
                    {t('admin.observability.alerts.noEvents' as TranslationKey)}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
              </AdminPanel>
    </div>
  );
}
