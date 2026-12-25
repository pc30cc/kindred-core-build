/**
 * Phase 6C — Admin-visible snapshot of what handshake clients are receiving.
 * Read-only, every 15s, from the platform's own endpoint: it needs no workspace,
 * and a policy that could not be read is said to be unknown, never shown as the
 * built-in default.
 */
import { AdminPanel } from '@/components/admin/AdminUi';
import { Badge } from '@/components/ui/badge';
import { useQuery } from '@tanstack/react-query';
import { realtimeControlApi } from '@/lib/realtime-control-api';
import { Activity, Lock } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';

function bool(v: boolean, on = 'on', off = 'off') {
  return v ? (
    <Badge className="bg-warning/15 text-warning">{on}</Badge>
  ) : (
    <Badge variant="outline">{off}</Badge>
  );
}

export default function EffectivePolicyPanel() {
  const { t } = useTranslation();
  const { data: policy, isLoading, isError } = useQuery({
    queryKey: ['admin-realtime-effective-policy'],
    queryFn: () => realtimeControlApi.effective(),
    refetchInterval: 15_000,
  });
  return (
    <AdminPanel
      icon={Activity}
      title={t('admin.system.policy.title' as TranslationKey)}
      description={<>{t('admin.system.policy.description' as TranslationKey)} <span className="font-mono">failover_epoch</span>.</>}
      action={policy?.provider_locked ? (
        <Badge variant="outline" className="gap-1">
          <Lock className="h-3 w-3" /> {t('admin.system.policy.locked' as TranslationKey)}
        </Badge>
      ) : undefined}
    >
      {isLoading && <p className="text-sm text-muted-foreground">{t('admin.common.loading' as TranslationKey)}</p>}
      {/* Also over the last values read: they are not known to be current any more. */}
      {isError && (
        <p role="alert" className="mb-3 text-sm text-destructive">{t('admin.observability.realtimeControl.loadFailed' as TranslationKey)}</p>
      )}
      {policy && (
      <div className="space-y-4">
        <dl className="grid grid-cols-2 gap-2 sm:gap-3 lg:grid-cols-4">
          <div className="min-w-0 rounded-lg border bg-muted/30 px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t('admin.system.policy.provider' as TranslationKey)}</dt>
            <dd className="font-mono text-sm text-foreground [overflow-wrap:anywhere]">{policy.effective_provider}</dd>
          </div>
          <div className="min-w-0 rounded-lg border bg-muted/30 px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t('admin.system.policy.epoch' as TranslationKey)}</dt>
            <dd className="font-mono text-xs text-foreground [overflow-wrap:anywhere]">{policy.failover_epoch}</dd>
          </div>
          <div className="min-w-0 rounded-lg border bg-muted/30 px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t('admin.system.policy.version' as TranslationKey)}</dt>
            <dd className="font-mono text-xs text-foreground [overflow-wrap:anywhere]">{policy.policy_version}</dd>
          </div>
          <div className="min-w-0 rounded-lg border bg-muted/30 px-3 py-2">
            <dt className="text-xs text-muted-foreground">{t('admin.system.policy.backoff' as TranslationKey)}</dt>
            <dd className="font-mono text-sm text-foreground" dir="ltr">
              ×{policy.reconnect_backoff_multiplier}
            </dd>
          </div>
        </dl>
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
          <span className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{t('admin.system.policy.forcePolling' as TranslationKey)}:</span>
            {bool(policy.force_polling, t('admin.system.policy.forced' as TranslationKey), t('admin.system.policy.auto' as TranslationKey))}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{t('admin.system.policy.typing' as TranslationKey)}:</span>
            {bool(policy.typing_suppressed, t('admin.system.policy.suppressed' as TranslationKey), t('admin.system.policy.allowed' as TranslationKey))}
          </span>
          <span className="flex items-center gap-1.5">
            <span className="text-xs text-muted-foreground">{t('admin.system.policy.degradedLabel' as TranslationKey)}:</span>
            {bool(policy.degraded_mode, t('admin.common.yes' as TranslationKey), t('admin.common.no' as TranslationKey))}
          </span>
        </div>
      </div>
      )}
    </AdminPanel>
  );
}
