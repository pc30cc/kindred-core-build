import { useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatTile, StatusPill, type TileTone } from '@/components/admin/AdminUi';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { cn } from '@/lib/utils';
import { pollState } from '@/lib/queryRetry';
import {
  Shield, AlertTriangle, Ban, Activity, Eye, Lock,
  CheckCircle, XCircle, Clock, TrendingUp, ShieldCheck,
} from 'lucide-react';
import { formatPattern as format } from '@/lib/date';
import {
  useSecurityStats,
  useSecurityEvents,
  useBlockedIPs,
  useBlockIP,
  useUnblockIP,
  useResolveSecurityEvent,
} from '@/hooks/useSecurity';
import { toast } from '@/lib/toast';
import { toAsciiDigits } from '@/lib/asciiDigits';
import { useTranslation, type TranslationKey } from '@/i18n';

const severityTone: Record<string, 'info' | 'warning' | 'danger'> = {
  info: 'info',
  warn: 'warning',
  error: 'danger',
  critical: 'danger',
};

export default function AdminSecurityPage() {
  const { t } = useTranslation();
  const statsRead = useSecurityStats();
  const eventsRead = useSecurityEvents(200);
  const { data: stats } = statsRead;
  const { data: events, refetch: readEvents } = eventsRead;
  // Both are read again every 30 s: a failure stands until a read succeeds.
  const statsFailed = pollState(statsRead).isError;
  const eventsFailed = pollState(eventsRead).isError;
  const { data: blockedIPs, isError: blockedFailed, refetch: readBlocked } = useBlockedIPs();
  const blockIP = useBlockIP();
  const unblockIP = useUnblockIP();
  const resolveEvent = useResolveSecurityEvent();

  const [blockIPInput, setBlockIPInput] = useState('');
  const [blockReason, setBlockReason] = useState('');
  const eventTypeLabels: Record<string, string> = {
    login_failed: t('admin.security.eventTypes.loginFailed'), rate_limited: t('admin.security.eventTypes.rateLimited'),
    captcha_failed: t('admin.security.eventTypes.captchaFailed'), ip_blocked: t('admin.security.eventTypes.ipBlocked'),
    brute_force: t('admin.security.eventTypes.bruteForce'), abuse_detected: t('admin.security.eventTypes.abuseDetected'),
    suspicious_activity: t('admin.security.eventTypes.suspiciousActivity'),
  };

  const handleBlockIP = () => {
    if (!blockIPInput.trim() || !blockReason.trim()) {
      toast.error(t('admin.security.blocklist.bothNeeded'));
      return;
    }
    blockIP.mutate({ ip: toAsciiDigits(blockIPInput).trim(), reason: blockReason.trim() }, {
      onSuccess: () => {
        setBlockIPInput('');
        setBlockReason('');
      },
      onError: (err) => {
        toast.error(t(
          err.message === 'invalid_ip' ? 'admin.security.blocklist.invalidIp'
            : err.message === 'ip_already_blocked' ? 'admin.security.blocklist.alreadyBlocked'
              : err.message === 'cannot_block_own_ip' ? 'admin.security.blocklist.ownIp'
                : 'admin.security.blocklist.blockFailed',
        ));
      },
    });
  };

  const configGroups: Array<{ icon: typeof Lock; tone: TileTone; title: string; rows: Array<[string, string, boolean?]>; wide?: boolean }> = [
    { icon: Lock, tone: 'info', title: t('admin.security.config.rateLimiting'), rows: [
      [t('admin.security.config.authEndpoints'), t('admin.security.config.authLimit')],
      [t('admin.security.config.emailSending'), t('admin.security.config.emailLimit')],
      [t('admin.security.config.widgetEndpoints'), t('admin.security.config.widgetLimit')],
      [t('admin.security.config.visitorTracking'), t('admin.security.config.visitorLimit')],
      [t('admin.security.config.adminEndpoints'), t('admin.security.config.adminLimit')],
      [t('admin.security.config.globalAbuse'), t('admin.security.config.globalLimit')],
    ] },
    { icon: Shield, tone: 'violet', title: t('admin.security.config.bruteForceProtection'), rows: [
      [t('admin.security.config.detectionWindow'), t('admin.security.config.fifteenMinutes')],
      [t('admin.security.config.maxFailures'), t('admin.security.config.fivePerIdentity')],
      [t('admin.security.config.lockoutBase'), t('admin.security.config.fiveMinutes')],
      [t('admin.security.config.lockoutScaling'), t('admin.security.config.progressive')],
    ] },
    { icon: Activity, tone: 'warning', title: t('admin.security.config.abuseDetection'), wide: true, rows: [
      [t('admin.security.config.detection'), t('admin.security.config.detectionLimit')],
      [t('admin.common.action'), t('admin.security.config.logFlag')],
      [t('admin.security.config.emailAbuse'), t('admin.security.config.emailLimit')],
      [t('admin.security.config.widgetAbuse'), t('admin.security.config.widgetLimit')],
      [t('admin.security.config.ipBlocking'), t('admin.security.config.manualOnly')],
      [t('admin.security.config.cacheTtl'), t('admin.security.config.cacheValue')],
    ] },
    { icon: TrendingUp, tone: 'sky', title: t('admin.security.config.architecture'), wide: true, rows: [
      ['RLS', t('admin.security.config.rlsValue')],
      [t('admin.security.config.adminAccess'), 'has_role() SECURITY DEFINER', true],
      [t('admin.security.config.session'), t('admin.security.config.sessionValue')],
      [t('admin.security.config.serviceRole'), t('admin.security.config.serviceRoleValue')],
      [t('admin.security.config.inputValidation'), t('admin.security.config.inputValidationValue')],
      ['CORS', t('admin.security.config.corsValue')],
      [t('admin.security.config.headers'), t('admin.security.config.headersValue')],
      [t('admin.security.config.auditLogging'), t('admin.security.config.auditValue')],
    ] },
  ];

  const L = {
    time: t('admin.common.time'),
    event: t('admin.security.event'),
    severity: t('admin.security.severity'),
    email: t('admin.security.email'),
    endpoint: t('admin.security.endpoint'),
    status: t('admin.security.status'),
    ip: t('admin.security.blocklist.ip'),
    reason: t('admin.security.blocklist.reason'),
    blockedAt: t('admin.security.blocklist.blockedAt'),
    expires: t('admin.security.blocklist.expires'),
  };

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={Shield}
        title={t('admin.security.title')}
        description={t('admin.security.subtitle')}
        // Said only while the readings do arrive.
        actions={eventsFailed || statsFailed ? undefined : <StatusPill tone="success" icon={Activity}>{t('admin.security.liveMonitoring')}</StatusPill>}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile icon={XCircle} tone="danger" label={t('admin.security.stats.failedLogins')} value={stats?.failed_logins_24h ?? '—'} loading={!stats && !statsFailed} />
        <StatTile icon={Clock} tone="warning" label={t('admin.security.stats.rateLimited')} value={stats?.rate_limited_24h ?? '—'} loading={!stats && !statsFailed} />
        <StatTile icon={Ban} tone="sky" label={t('admin.security.stats.blockedIps')} value={stats?.blocked_ips ?? '—'} loading={!stats && !statsFailed} />
        <StatTile icon={AlertTriangle} tone="info" label={t('admin.security.stats.unresolved')} value={stats?.unresolved_events ?? '—'} loading={!stats && !statsFailed} />
      </div>

      {stats && (stats.brute_force_24h > 0 || stats.abuse_detected_24h > 0 || stats.critical_events_24h > 0) && (
        <div role="alert" className="flex items-start gap-3 rounded-xl border border-destructive/40 bg-destructive/5 p-4 shadow-sm">
          <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-lg bg-destructive/10 text-destructive"><AlertTriangle className="h-4 w-4" /></span>
          <div className="min-w-0 text-sm text-foreground">
            <p className="font-semibold text-destructive">{t('admin.security.threats.title')}</p>
            <div className="mt-1 flex flex-wrap gap-x-3 gap-y-1 text-muted-foreground">
              {stats.brute_force_24h > 0 && <span>{t('admin.security.threats.bruteForce', { count: stats.brute_force_24h })}</span>}
              {stats.abuse_detected_24h > 0 && <span>{t('admin.security.threats.abuse', { count: stats.abuse_detected_24h })}</span>}
              {stats.critical_events_24h > 0 && <span>{t('admin.security.threats.critical', { count: stats.critical_events_24h })}</span>}
            </div>
          </div>
        </div>
      )}

      <Tabs defaultValue="events" className="space-y-4">
        <AdminTabsList>
          <AdminTabsTrigger value="events"><Activity className="h-4 w-4" />{t('admin.security.tabs.events')}</AdminTabsTrigger>
          <AdminTabsTrigger value="blocked"><Ban className="h-4 w-4" />{blockedIPs ? t('admin.security.tabs.blocked', { count: blockedIPs.length }) : t('admin.security.stats.blockedIps')}</AdminTabsTrigger>
          <AdminTabsTrigger value="config"><Lock className="h-4 w-4" />{t('admin.security.tabs.config')}</AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="events" className="mt-0">
          <AdminPanel flush icon={Activity} title={t('admin.security.tabs.events')} description={t('adminPages.securityVerify.eventsHint')}>
            {eventsFailed && !events ? <div className="p-4"><LoadFailed onRetry={() => void readEvents()} /></div> : (
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow>
                  <TableHead>{L.event}</TableHead>
                  <TableHead>{L.time}</TableHead>
                  <TableHead>{L.severity}</TableHead>
                  <TableHead>IP</TableHead>
                  <TableHead>{L.email}</TableHead>
                  <TableHead>{L.endpoint}</TableHead>
                  <TableHead>{L.status}</TableHead>
                  <TableHead><span className="sr-only">{t('admin.common.action')}</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!events && (
                  <TableRow><TableCell colSpan={8} className="py-8 text-center text-muted-foreground">{t('admin.common.loading')}</TableCell></TableRow>
                )}
                {events?.length === 0 && (
                  <TableRow><TableCell colSpan={8} className="py-10 text-center text-muted-foreground">
                    <Shield className="mx-auto mb-2 h-8 w-8 opacity-50" />
                    {t('admin.security.emptyEvents')}
                  </TableCell></TableRow>
                )}
                {events?.map(ev => (
                  <TableRow key={ev.id}>
                    <TableCell data-primary data-label={L.event} className="text-sm font-medium text-foreground md:min-w-[120px]">
                      {eventTypeLabels[ev.event_type] || ev.event_type}
                    </TableCell>
                    <TableCell data-label={L.time} className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                      <bdi>{ev.created_at ? format(new Date(ev.created_at), 'MM-dd HH:mm:ss') : '—'}</bdi>
                    </TableCell>
                    <TableCell data-label={L.severity}>
                      <StatusPill tone={severityTone[ev.severity] || 'neutral'}>{t(`admin.security.severities.${ev.severity}` as TranslationKey)}</StatusPill>
                    </TableCell>
                    <TableCell data-label="IP" className="font-mono text-xs text-foreground"><bdi>{ev.ip_address || '—'}</bdi></TableCell>
                    <TableCell data-label={L.email} className="max-w-[200px] text-xs text-foreground [overflow-wrap:anywhere] max-md:max-w-none"><bdi>{ev.user_email || '—'}</bdi></TableCell>
                    <TableCell data-label={L.endpoint} className="max-w-[200px] font-mono text-xs text-muted-foreground [overflow-wrap:anywhere] max-md:max-w-none"><bdi>{ev.endpoint || '—'}</bdi></TableCell>
                    <TableCell data-label={L.status}>
                      {ev.resolved
                        ? <StatusPill tone="success" icon={CheckCircle}>{t('admin.security.resolved')}</StatusPill>
                        : <StatusPill tone="warning" icon={Eye}>{t('admin.security.open')}</StatusPill>}
                    </TableCell>
                    <TableCell className="text-end">
                      {!ev.resolved && (ev.severity === 'error' || ev.severity === 'critical') && (
                        <Button
                          size="sm"
                          variant="outline"
                          onClick={() => resolveEvent.mutate(ev.id, { onError: () => toast.error(t('admin.security.resolveFailed')) })}
                          disabled={resolveEvent.isPending}
                          className="whitespace-nowrap"
                        >
                          <CheckCircle className="me-1.5 h-3.5 w-3.5" />
                          {t('admin.security.resolve')}
                        </Button>
                      )}
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            )}
          </AdminPanel>
        </TabsContent>

        <TabsContent value="blocked" className="mt-0">
          <AdminPanel
            flush
            icon={Ban}
            tone="danger"
            title={t('admin.security.blocklist.title')}
            description={t('adminPages.securityVerify.blockHint')}
          >
            <div className="grid gap-2 border-b bg-muted/30 p-4 sm:grid-cols-[minmax(0,200px)_minmax(0,1fr)_auto] sm:px-5">
              <Input
                placeholder={t('admin.security.blocklist.ipPlaceholder')}
                aria-label={L.ip}
                value={blockIPInput}
                onChange={e => setBlockIPInput(e.target.value)}
                dir="ltr"
                className="font-mono"
              />
              <Input
                placeholder={L.reason}
                aria-label={L.reason}
                value={blockReason}
                onChange={e => setBlockReason(e.target.value)}
              />
              <Button onClick={handleBlockIP} disabled={blockIP.isPending}>
                <Ban className="me-1.5 h-4 w-4" />
                {t('admin.security.blocklist.block')}
              </Button>
            </div>

            {blockedFailed && !blockedIPs ? <div className="p-4"><LoadFailed onRetry={() => void readBlocked()} /></div> : (
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow>
                  <TableHead>{L.ip}</TableHead>
                  <TableHead>{L.reason}</TableHead>
                  <TableHead>{L.blockedAt}</TableHead>
                  <TableHead>{L.expires}</TableHead>
                  <TableHead><span className="sr-only">{t('admin.common.action')}</span></TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {!blockedIPs && (
                  <TableRow><TableCell colSpan={5} className="py-8 text-center text-muted-foreground">{t('admin.common.loading')}</TableCell></TableRow>
                )}
                {blockedIPs?.length === 0 && (
                  <TableRow><TableCell colSpan={5} className="py-10 text-center text-muted-foreground">
                    <ShieldCheck className="mx-auto mb-2 h-8 w-8 opacity-50" />
                    {t('admin.security.blocklist.empty')}
                  </TableCell></TableRow>
                )}
                {blockedIPs?.map(ip => (
                  <TableRow key={ip.id}>
                    <TableCell data-primary data-label={L.ip} className="font-mono text-sm text-foreground"><bdi>{ip.ip_address}</bdi></TableCell>
                    <TableCell data-label={L.reason} className="text-sm text-foreground max-md:[overflow-wrap:anywhere]">{ip.reason}</TableCell>
                    <TableCell data-label={L.blockedAt} className="whitespace-nowrap text-xs tabular-nums text-muted-foreground">
                      <bdi>{ip.created_at ? format(new Date(ip.created_at), 'yyyy-MM-dd HH:mm') : '—'}</bdi>
                    </TableCell>
                    <TableCell data-label={L.expires} className="text-xs text-foreground">
                      {ip.blocked_until
                        ? <bdi className="tabular-nums">{format(new Date(ip.blocked_until), 'yyyy-MM-dd HH:mm')}</bdi>
                        : <StatusPill tone="danger">{t('admin.security.blocklist.permanent')}</StatusPill>}
                    </TableCell>
                    <TableCell className="text-end">
                      <Button size="sm" variant="outline" className="border-destructive/40 text-destructive hover:bg-destructive/10 hover:text-destructive" onClick={() => unblockIP.mutate(ip.id, { onError: () => toast.error(t('admin.security.blocklist.unblockFailed')) })}>
                        {t('admin.security.blocklist.unblock')}
                      </Button>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
            )}
          </AdminPanel>
        </TabsContent>

        <TabsContent value="config" className="mt-0">
          <div className="grid gap-4 lg:grid-cols-2">
            {configGroups.map(group => (
              <AdminPanel key={group.title} icon={group.icon} tone={group.tone} title={group.title} className={group.wide ? 'lg:col-span-2' : undefined}>
                <dl className={group.wide ? 'grid divide-y lg:grid-cols-2 lg:gap-x-8 lg:divide-y-0' : 'divide-y'}>
                  {group.rows.map(([label, value, ltr]) => (
                    <ConfigRow key={label} label={label} value={value} ltr={ltr} wide={group.wide} />
                  ))}
                </dl>
              </AdminPanel>
            ))}
          </div>
        </TabsContent>
      </Tabs>
    </div>
  );
}

function ConfigRow({ label, value, ltr, wide }: { label: string; value: string; ltr?: boolean; wide?: boolean }) {
  return (
    <div className={cn('flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 py-2.5 text-sm', wide && 'lg:border-b lg:border-border/60')}>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className={cn('min-w-0 font-medium text-foreground [overflow-wrap:anywhere]', ltr && 'font-mono text-xs')}>{ltr ? <bdi dir="ltr">{value}</bdi> : value}</dd>
    </div>
  );
}
