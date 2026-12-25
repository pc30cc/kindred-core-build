import { WHMCS_CONNECTION_PERMISSIONS } from '../../../shared/commerce/whmcs';
/**
 * Super Admin — single plugin control page (never a dialog).
 *
 * Tabs keep the two very different concerns apart: availability policy (the
 * outer gate every workspace is subject to) and runtime observability.
 */

import { useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation, type TranslationKey } from '@/i18n';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatusPill, type Tone } from '@/components/admin/AdminUi';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { Card } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Skeleton } from '@/components/ui/skeleton';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { adminPluginsApi, type PluginRolloutStatus } from '@/lib/plugins-api';
import { pluginName } from '@/lib/pluginName';
import { ChannelsRuntimePanel } from '@/components/plugins/ChannelsRuntimePanel';
import { ChannelsWorkerStatus } from '@/components/plugins/ChannelsWorkerStatus';
import { PluginLogsTable } from '@/components/plugins/PluginLogsTable';
import { GmailAdminSetupCard } from '@/components/plugins/GmailAdminSetupCard';
import { YahooAdminSetupCard } from '@/components/plugins/YahooAdminSetupCard';
import { ArrowLeft, ArrowRight, Plug, ShieldCheck, Sparkles, Store, MessageSquare } from 'lucide-react';

const ROLLOUT_OPTIONS: PluginRolloutStatus[] = ['hidden', 'coming_soon', 'beta', 'public'];
const ROLLOUT_TONE: Record<PluginRolloutStatus, Tone> = { hidden: 'neutral', coming_soon: 'warning', beta: 'info', public: 'success' };

type PluginPatch = Parameters<typeof adminPluginsApi.update>[1];
type PluginPolicy = NonNullable<PluginPatch['policy']>;

/** One section switched in the policy's map of them. */
const withSection = (map: 'opencartSections' | 'whmcsSections', section: string, on: boolean) => (policy: PluginPolicy): PluginPolicy => ({
  ...policy,
  [map]: { ...(policy[map] as Record<string, boolean> | undefined), [section]: on },
});

export default function AdminPluginDetailPage() {
  const { t, dir } = useTranslation();
  const { pluginId = '' } = useParams();
  const qc = useQueryClient();
  const BackIcon = dir === 'rtl' ? ArrowRight : ArrowLeft;

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin', 'plugins'],
    queryFn: () => adminPluginsApi.list(),
  });

  const item = useMemo(() => (data?.items ?? []).find((p) => p.id === pluginId) ?? null, [data, pluginId]);

  const update = useMutation({
    // The policy is stored whole, so one switch of it is changed on the policy
    // as it is now, not as this page last read it.
    mutationFn: async (patch: PluginPatch | ((policy: PluginPolicy) => PluginPolicy)) => {
      if (typeof patch !== 'function') return adminPluginsApi.update(pluginId, patch);
      const { items } = await adminPluginsApi.list();
      const stored = items.find((p) => p.id === pluginId);
      if (!stored) throw new Error(t('plugins.error.unknown_plugin'));
      return adminPluginsApi.update(pluginId, { policy: patch(stored.policy ?? {}) });
    },
    onSuccess: () => {
      toast({ title: t('plugins.admin.saved') });
      // The switches stay disabled until the page shows what was saved.
      return qc.invalidateQueries({ queryKey: ['admin', 'plugins'] });
    },
    onError: (err: unknown) =>
      toast({ variant: 'destructive', title: t('plugins.admin.saveFailed'), description: err instanceof Error ? err.message : undefined }),
  });

  if (isLoading) {
    return (
      <div className="mx-auto w-full max-w-6xl space-y-4 p-4 md:p-6">
        <Skeleton className="h-10 w-48" />
        <Skeleton className="h-72 rounded-xl" />
      </div>
    );
  }

  // Only a list that was read can say that a plugin is unknown.
  if (isError && !data) {
    return <div className="mx-auto w-full max-w-6xl p-4 md:p-6"><LoadFailed onRetry={() => void refetch()} /></div>;
  }

  if (!item) {
    return (
      <div className="mx-auto w-full max-w-6xl p-4 md:p-6">
        <Card className="p-10 text-center text-sm text-muted-foreground">
          {t('plugins.error.unknown_plugin')}
        </Card>
      </div>
    );
  }

  const toggles = [
    ['enabled', item.enabled, t('plugins.admin.enabled')],
    ['marketplace_visible', item.marketplaceVisible, t('plugins.admin.marketplaceVisible')],
    ['installable', item.installable, t('plugins.admin.installable')],
    ['maintenance_mode', item.maintenanceMode, t('plugins.admin.maintenanceMode')],
    ['featured', item.featured, t('plugins.admin.featured')],
  ] as const;

  const categoryLabel = (c: string) => { const k = `plugins.category.${c}`; const v = t(k as TranslationKey); return v === k ? c : v; };
  const rolloutLabel = (opt: PluginRolloutStatus) => t(`adminPages.plugins.rollout.${opt}` as TranslationKey);
  const aiEnabled = (item.policy as Record<string, unknown> | null)?.aiEnabled !== false;
  const menuEventsVisible = (item.policy as Record<string, unknown> | null)?.menuEventsVisible !== false;


  return (
    <div className="mx-auto w-full max-w-6xl space-y-6 p-4 md:p-6">
      <Button asChild variant="ghost" size="sm" className="-ms-2 text-muted-foreground">
        <Link to="/admin/plugins">
          <BackIcon className="me-1.5 h-4 w-4" />
          {t('plugins.admin.title')}
        </Link>
      </Button>

      <AdminPageHeader
        icon={Plug}
        title={pluginName(t, item.id)}
        meta={
          <>
            <Badge variant="outline"><bdi>v{item.version}</bdi></Badge>
            <Badge variant="secondary">{categoryLabel(item.category)}</Badge>
            <StatusPill tone={ROLLOUT_TONE[item.rolloutStatus] ?? 'neutral'}>{rolloutLabel(item.rolloutStatus)}</StatusPill>
          </>
        }
        description={t('adminPages.plugins.detail.policyDescription')}
      />

      {item.category === 'channels' && <ChannelsWorkerStatus />}
      {item.id === 'gmail' && <GmailAdminSetupCard />}
      {item.id === 'yahoomail' && <YahooAdminSetupCard />}

      <Tabs defaultValue="policy" className="space-y-4" dir={dir}>
        <AdminTabsList>
          <AdminTabsTrigger value="policy">{t('plugins.tab.policy')}</AdminTabsTrigger>
          <AdminTabsTrigger value="runtime">{t('plugins.tab.runtime')}</AdminTabsTrigger>
          <AdminTabsTrigger value="logs">{t('plugins.tab.logs')}</AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="policy" className="space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
          <AdminPanel icon={ShieldCheck} title={t('adminPages.plugins.detail.policyTitle')} description={t('adminPages.plugins.detail.policyDescription')}>
            <div className="space-y-1">
            {toggles.map(([field, current, label]) => (
              <div key={field} className="flex min-h-10 items-center justify-between gap-3">
                <Label className="text-sm font-normal">{label}</Label>
                <Switch
                  aria-label={label}
                  checked={!!current}
                  disabled={update.isPending}
                  onCheckedChange={(v) => update.mutate({ [field]: v })}
                />
              </div>
            ))}
            </div>
          </AdminPanel>

          <AdminPanel icon={Store} tone="sky" title={t('plugins.admin.rolloutStatus')} description={t('adminPages.plugins.detail.rolloutHint')}>
              <Select
                value={item.rolloutStatus}
                disabled={update.isPending}
                onValueChange={(v) => update.mutate({ rollout_status: v as PluginRolloutStatus })}
              >
                <SelectTrigger aria-label={t('plugins.admin.rolloutStatus')}><SelectValue /></SelectTrigger>
                <SelectContent>
                  {ROLLOUT_OPTIONS.map((opt) => (
                    <SelectItem key={opt} value={opt}>{rolloutLabel(opt)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
          </AdminPanel>
          </div>

          {(item.supportsAI || item.id === 'opencart' || item.id === 'whmcs' || item.id === 'telegram' || item.id === 'bale') && (
          <AdminPanel icon={item.supportsAI ? Sparkles : MessageSquare} tone="violet" title={t('adminPages.plugins.detail.channelTitle')}>
          <div className="space-y-4 [&>*:first-child]:border-t-0 [&>*:first-child]:pt-0">
            {/* Master AI switch: absent policy means ON, so existing plugins
                keep answering until an admin deliberately turns AI off. */}
            {item.supportsAI && (
              <div className="flex items-start justify-between gap-3 border-t pt-3">
                <div>
                  <Label className="text-sm font-normal">{t('plugins.admin.aiEnabled')}</Label>
                  <p className="mt-1 max-w-md text-xs text-muted-foreground">
                    {t('plugins.admin.aiEnabledHint')}
                  </p>
                </div>
                <Switch
                  aria-label={t('plugins.admin.aiEnabled')}
                  checked={aiEnabled}
                  disabled={update.isPending}
                  onCheckedChange={(v) =>
                    update.mutate((policy) => ({ ...policy, aiEnabled: v }))
                  }
                />
              </div>
            )}

            {item.id === 'opencart' && (
              <section className="space-y-4 border-t pt-4">
                <h2 className="font-medium">{t('plugins.opencart.platform.title')}</h2>
                <p className="text-xs text-muted-foreground">{t('plugins.opencart.platform.description')}</p>
                {(['products', 'prices', 'stock', 'reviews', 'orders', 'tracking'] as const).map((section) => {
                  const sections = (item.policy?.opencartSections ?? {}) as Record<string, boolean>;
                  return <div key={section} className="flex items-center justify-between gap-3">
                    <Label htmlFor={`opencart-${section}`}>{t(`plugins.opencart.permissions.${section}`)}</Label>
                    <Switch id={`opencart-${section}`} checked={sections[section] !== false} disabled={update.isPending}
                      onCheckedChange={(value) => update.mutate(withSection('opencartSections', section, value))} />
                  </div>;
                })}
              </section>
            )}

            {item.id === 'whmcs' && (
              <section className="space-y-4 border-t pt-4">
                <div>
                  <h2 className="font-medium">{t('plugins.whmcs.platform.title')}</h2>
                  <p className="mt-1 text-xs text-muted-foreground">{t('plugins.whmcs.platform.description')}</p>
                </div>
                <div className="flex items-center justify-between gap-3">
                  <div><Label htmlFor="whmcs-auto-update">{t('plugins.whmcs.autoUpdate')}</Label>
                    <p className="mt-1 text-xs text-muted-foreground">{t('plugins.whmcs.autoUpdateHint')}</p></div>
                  <Switch id="whmcs-auto-update" checked={item.policy?.autoUpdateEnabled !== false} disabled={update.isPending}
                    onCheckedChange={(value) => update.mutate((policy) => ({ ...policy, autoUpdateEnabled: value }))} />
                </div>
                {WHMCS_CONNECTION_PERMISSIONS.map((section) => {
                  const sections = (item.policy?.whmcsSections ?? {}) as Record<string, boolean>;
                  return (
                    <div key={section} className="flex items-center justify-between gap-3">
                      <Label htmlFor={`whmcs-${section}`}>{t(`plugins.whmcs.permissions.${section}` as TranslationKey)}</Label>
                      <Switch id={`whmcs-${section}`} checked={sections[section] !== false} disabled={update.isPending}
                        onCheckedChange={(value) => update.mutate(withSection('whmcsSections', section, value))} />
                    </div>
                  );
                })}
              </section>
            )}

            {(item.id === 'telegram' || item.id === 'bale') && (
              <div className="flex items-start justify-between gap-3 border-t pt-3">
                <div>
                  <Label className="text-sm font-normal">{t('plugins.admin.menuEventsVisible')}</Label>
                  <p className="mt-1 max-w-md text-xs text-muted-foreground">
                    {t('plugins.admin.menuEventsVisibleHint')}
                  </p>
                </div>
                <Switch
                  aria-label={t('plugins.admin.menuEventsVisible')}
                  checked={menuEventsVisible}
                  disabled={update.isPending}
                  onCheckedChange={(v) =>
                    update.mutate((policy) => ({ ...policy, menuEventsVisible: v }))
                  }
                />
              </div>
            )}

          </div>
          </AdminPanel>
          )}
        </TabsContent>


        <TabsContent value="runtime">
          <ChannelsRuntimePanel />
        </TabsContent>

        <TabsContent value="logs">
          <PluginLogsTable pluginId={item.id} scope="admin" />
        </TabsContent>
      </Tabs>
    </div>
  );
}
