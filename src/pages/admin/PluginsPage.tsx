/**
 * Super Admin — platform-wide plugin controls.
 *
 * These switches are the outer gate: a workspace can never use a plugin the
 * platform has disabled, regardless of its plan.
 */

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Card } from '@/components/ui/card';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Badge } from '@/components/ui/badge';
import { Skeleton } from '@/components/ui/skeleton';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { adminPluginsApi, type AdminPluginItem, type PluginRolloutStatus } from '@/lib/plugins-api';
import { pluginName } from '@/lib/pluginName';
import { ChannelsRuntimePanel } from '@/components/plugins/ChannelsRuntimePanel';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { Settings2, Plug, Power, Globe2, Wrench, ChevronRight, ChevronLeft } from 'lucide-react';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { AdminPageHeader, StatTile, StatusPill, type Tone } from '@/components/admin/AdminUi';

const ROLLOUT_OPTIONS: PluginRolloutStatus[] = ['hidden', 'coming_soon', 'beta', 'public'];
const ROLLOUT_TONE: Record<PluginRolloutStatus, Tone> = { hidden: 'neutral', coming_soon: 'warning', beta: 'info', public: 'success' };

type ToggleField = 'enabled' | 'marketplace_visible' | 'installable' | 'maintenance_mode' | 'featured';

export default function AdminPluginsPage() {
  const { t, dir } = useTranslation();
  const qc = useQueryClient();
  const Chevron = dir === 'rtl' ? ChevronLeft : ChevronRight;

  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin', 'plugins'],
    queryFn: () => adminPluginsApi.list(),
  });

  const update = useMutation({
    mutationFn: ({ pluginId, patch }: { pluginId: string; patch: Parameters<typeof adminPluginsApi.update>[1] }) =>
      adminPluginsApi.update(pluginId, patch),
    onSuccess: () => {
      toast({ title: t('plugins.admin.saved') });
      qc.invalidateQueries({ queryKey: ['admin', 'plugins'] });
    },
    onError: (err: unknown) =>
      toast({ variant: 'destructive', title: t('plugins.admin.saveFailed'), description: err instanceof Error ? err.message : undefined }),
  });

  const items = data?.items ?? [];
  // A list that was not read is not an empty one.
  const failed = isError && !data;
  const count = (n: number) => (failed ? '—' : n);
  const categoryLabel = (c: string) => { const k = `plugins.category.${c}`; const v = t(k as TranslationKey); return v === k ? c : v; };
  const rolloutLabel = (opt: PluginRolloutStatus) => t(`adminPages.plugins.rollout.${opt}` as TranslationKey);

  function Toggle({ item, field, label }: { item: AdminPluginItem; field: ToggleField; label: string }) {
    const current = {
      enabled: item.enabled,
      marketplace_visible: item.marketplaceVisible,
      installable: item.installable,
      maintenance_mode: item.maintenanceMode,
      featured: item.featured,
    }[field];
    return (
      <div className="flex min-h-9 items-center justify-between gap-3">
        <Label className="text-sm font-normal text-foreground/80">{label}</Label>
        <Switch
          aria-label={`${pluginName(t, item.id)}: ${label}`}
          checked={!!current}
          disabled={update.isPending}
          onCheckedChange={(v) => update.mutate({ pluginId: item.id, patch: { [field]: v } })}
        />
      </div>
    );
  }

  return (
    <div className="mx-auto w-full max-w-7xl space-y-6 p-4 md:p-6">
      <AdminPageHeader
        icon={Plug}
        title={t('plugins.admin.title')}
        description={t('plugins.admin.subtitle')}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile icon={Plug} label={t('adminPages.plugins.list.total')} value={count(items.length)} loading={isLoading} />
        <StatTile icon={Power} tone="success" label={t('adminPages.plugins.list.enabled')} value={count(items.filter((i) => i.enabled).length)} loading={isLoading} />
        <StatTile icon={Globe2} tone="sky" label={t('adminPages.plugins.list.public')} value={count(items.filter((i) => i.rolloutStatus === 'public').length)} loading={isLoading} />
        <StatTile icon={Wrench} tone="warning" label={t('adminPages.plugins.list.maintenance')} value={count(items.filter((i) => i.maintenanceMode).length)} loading={isLoading} />
      </div>

      {isLoading ? (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {Array.from({ length: 6 }).map((_, i) => <Skeleton key={i} className="h-80 rounded-xl" />)}
        </div>
      ) : failed ? (
        <LoadFailed onRetry={() => void refetch()} />
      ) : items.length === 0 ? (
        <Card className="p-10 text-center text-sm text-muted-foreground">{t('adminPages.plugins.list.empty')}</Card>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {items.map((item) => (
            <Card key={item.id} className="flex min-w-0 flex-col overflow-hidden shadow-sm">
              <div className="flex items-start justify-between gap-3 p-4 pb-3">
                <div className="flex min-w-0 items-center gap-3">
                  <span className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl ${item.enabled ? 'bg-primary/10 text-primary' : 'bg-muted text-muted-foreground'}`}>
                    <Plug className="h-5 w-5" />
                  </span>
                  <div className="min-w-0">
                    <div className="truncate font-semibold">{pluginName(t, item.id)}</div>
                    <div className="mt-0.5 flex flex-wrap items-center gap-1.5">
                      <Badge variant="outline" className="h-5 px-1.5 text-[10px]"><bdi>v{item.version}</bdi></Badge>
                      <Badge variant="secondary" className="h-5 px-1.5 text-[10px]">{categoryLabel(item.category)}</Badge>
                    </div>
                  </div>
                </div>
                <StatusPill tone={ROLLOUT_TONE[item.rolloutStatus] ?? 'neutral'}>{rolloutLabel(item.rolloutStatus)}</StatusPill>
              </div>

              <div className="space-y-1 border-t px-4 py-3">
                <Toggle item={item} field="enabled" label={t('plugins.admin.enabled')} />
                <Toggle item={item} field="marketplace_visible" label={t('plugins.admin.marketplaceVisible')} />
                <Toggle item={item} field="installable" label={t('plugins.admin.installable')} />
                <Toggle item={item} field="maintenance_mode" label={t('plugins.admin.maintenanceMode')} />
                <Toggle item={item} field="featured" label={t('plugins.admin.featured')} />
              </div>

              <div className="space-y-1.5 border-t px-4 py-3">
                <Label className="text-xs font-normal text-muted-foreground">
                  {t('plugins.admin.rolloutStatus')}
                </Label>
                <Select
                  value={item.rolloutStatus}
                  disabled={update.isPending}
                  onValueChange={(v) =>
                    update.mutate({ pluginId: item.id, patch: { rollout_status: v as PluginRolloutStatus } })
                  }
                >
                  <SelectTrigger aria-label={`${pluginName(t, item.id)}: ${t('plugins.admin.rolloutStatus')}`}><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {ROLLOUT_OPTIONS.map((opt) => (
                      <SelectItem key={opt} value={opt}>{rolloutLabel(opt)}</SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="mt-auto border-t bg-muted/30 px-4 py-3">
                <Button asChild variant="outline" size="sm" className="w-full justify-between bg-background">
                  <Link to={`/admin/plugins/${item.id}`}>
                    <span className="flex items-center"><Settings2 className="me-1.5 h-4 w-4" />{t('plugins.admin.openDetail')}</span>
                    <Chevron className="h-4 w-4" />
                  </Link>
                </Button>
              </div>
            </Card>
          ))}
        </div>
      )}

      <ChannelsRuntimePanel />
    </div>
  );
}
