/**
 * Readiness at a glance: the score, what is blocking submission right now,
 * and the state of the things this server can actually observe (push
 * credentials, the native checkout, the generated files).
 */
import { AlertTriangle, CheckCircle2, CircleDashed, Gauge, Server, Smartphone, XCircle } from 'lucide-react';
import { AdminPanel, Field, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { Progress } from '@/components/ui/progress';
import { Button } from '@/components/ui/button';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { MobileAppPayload } from '@/hooks/useMobileApp';
import { useIosProjectText } from './useIosProjectText';

export function MobileOverviewTab({
  data,
  onGoToTab,
}: {
  data: MobileAppPayload;
  onGoToTab: (tab: string) => void;
}) {
  const { t } = useTranslation();
  const ios = useIosProjectText();
  const { summary, checks, environment, settings } = data;

  const blockers = checks.filter((c) => c.severity === 'blocker' && c.status !== 'pass');

  const stats = [
    { key: 'passed', value: summary.passed, icon: CheckCircle2, tone: 'success' },
    { key: 'failed', value: summary.failed, icon: XCircle, tone: 'danger' },
    { key: 'manual', value: summary.manual, icon: CircleDashed, tone: 'warning' },
    { key: 'blockers', value: summary.blockers, icon: AlertTriangle, tone: 'danger' },
  ] as const;

  // A key on Apple's sandbox gateway is present but wrong for an App Store
  // build, so it reads as a warning with its own word — and so does a key
  // that is set but cannot be read, which is not the same as no key at all.
  const env = [
    {
      key: 'apnsConfigured',
      ok: environment.apns.configured && environment.apns.environment === 'production',
      label: environment.apns.problem === 'invalid_key'
        ? t('admin.mobileApp.overview.invalidKey')
        : environment.apns.environment === 'sandbox' ? t('admin.mobileApp.overview.sandbox') : undefined,
    },
    { key: 'pushConfigured', ok: environment.pushConfigured },
    { key: 'nativeProject', ok: environment.nativeProject.available },
    { key: 'appIcon', ok: environment.nativeProject.appIcon1024 },
    { key: 'privacyManifestFile', ok: environment.nativeProject.privacyManifestFile },
    { key: 'pushEntitlement', ok: environment.nativeProject.pushEntitlement },
  ];

  return (
    <div className="space-y-4">
      <AdminPanel
        icon={Gauge}
        tone={summary.submittable ? 'success' : 'warning'}
        title={t('admin.mobileApp.overview.title')}
        description={t('admin.mobileApp.overview.subtitle')}
        action={(
          <StatusPill tone={summary.submittable ? 'success' : 'danger'} icon={summary.submittable ? CheckCircle2 : XCircle}>
            {summary.submittable
              ? t('admin.mobileApp.overview.readyToSubmit')
              : t('admin.mobileApp.overview.notReady')}
          </StatusPill>
        )}
      >
        <div className="space-y-4">
          <div className="flex flex-wrap items-end gap-x-4 gap-y-1">
            <p className="text-4xl font-bold tabular-nums tracking-tight">{summary.score}%</p>
            <p className="pb-1 text-xs text-muted-foreground">
              {t('admin.mobileApp.overview.ofRequirements', {
                passed: summary.passed,
                total: summary.total,
              })}
            </p>
          </div>
          <Progress value={summary.score} />
        </div>
      </AdminPanel>

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        {stats.map((stat) => (
          <StatTile
            key={stat.key}
            icon={stat.icon}
            tone={stat.tone}
            label={t(`admin.mobileApp.overview.stat.${stat.key}` as TranslationKey)}
            value={stat.value}
          />
        ))}
      </div>

      <div className="grid gap-4 lg:grid-cols-2">
        <AdminPanel icon={Smartphone} className="[&>div:last-child]:overflow-hidden" title={t('admin.mobileApp.overview.appCard')}>
          <dl className="-mb-px">
            <Field label={t('admin.mobileApp.identity.displayName')} value={settings.display_name} />
            <Field label={t('admin.mobileApp.identity.bundleId')} value={settings.bundle_id} mono ltr />
            <Field
              label={t('admin.mobileApp.build.version')}
              value={`${settings.marketing_version} (${settings.build_number})`}
              mono
              ltr
            />
            <Field
              label={t('admin.mobileApp.identity.teamId')}
              value={settings.apple_team_id || t('admin.mobileApp.common.notSet')}
              mono={Boolean(settings.apple_team_id)}
              ltr={Boolean(settings.apple_team_id)}
            />
            <Field
              label={t('admin.mobileApp.build.minimumOs')}
              value={`iOS ${settings.minimum_os_version}`}
              mono
              ltr
            />
          </dl>
        </AdminPanel>

        <AdminPanel
          icon={Server}
          tone="sky"
          title={t('admin.mobileApp.overview.environmentCard')}
          description={t('admin.mobileApp.overview.environmentHint', ios)}
        >
          <ul className="divide-y">
            {env.map((entry) => (
              <li key={entry.key} className="flex items-center justify-between gap-3 py-2.5 text-sm first:pt-0 last:pb-0">
                <span className="min-w-0 text-muted-foreground">
                  {t(`admin.mobileApp.overview.env.${entry.key}` as TranslationKey)}
                </span>
                {entry.ok ? (
                  <StatusPill tone="success" icon={CheckCircle2}>{t('admin.mobileApp.common.present')}</StatusPill>
                ) : (
                  <StatusPill tone="warning" icon={CircleDashed}>
                    {entry.label ?? t('admin.mobileApp.common.missing')}
                  </StatusPill>
                )}
              </li>
            ))}
          </ul>
        </AdminPanel>
      </div>

      {blockers.length > 0 && (
        <AdminPanel
          icon={AlertTriangle}
          tone="danger"
          className="border-destructive/40"
          title={t('admin.mobileApp.overview.blockersTitle')}
          action={(
            <Button size="sm" variant="outline" onClick={() => onGoToTab('appStore')}>
              {t('admin.mobileApp.overview.openChecklist')}
            </Button>
          )}
        >
          <ul className="space-y-2">
            {blockers.slice(0, 8).map((check) => (
              <li key={check.id} className="flex items-start gap-2 text-sm">
                <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
                <span className="min-w-0">{t(`admin.mobileApp.checks.${check.id}.title` as TranslationKey)}</span>
              </li>
            ))}
          </ul>
          {blockers.length > 8 && (
            <p className="mt-2 text-xs text-muted-foreground">
              {t('admin.mobileApp.overview.andMore', { count: blockers.length - 8 })}
            </p>
          )}
        </AdminPanel>
      )}
    </div>
  );
}
