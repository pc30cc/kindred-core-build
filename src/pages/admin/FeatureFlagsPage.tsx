import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Switch } from '@/components/ui/switch';
import { useAdminFeatureFlags, adminFetch } from '@/hooks/useAdmin';
import { useQueryClient } from '@tanstack/react-query';
import { toast } from '@/lib/toast';
import { useTranslation } from '@/i18n';
import { Flag, ToggleLeft, ToggleRight, Layers } from 'lucide-react';
import { AdminPageHeader, AdminPanel, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { LoadFailed } from '@/components/admin/LoadFailed';

export default function AdminFeatureFlagsPage() {
  const { t } = useTranslation();
  const { data: flags, isLoading, isError, refetch } = useAdminFeatureFlags();
  const qc = useQueryClient();

  const toggleFlag = async (id: string, enabled: boolean) => {
    try {
      await adminFetch(`/api/admin/management/feature-flags/${id}`, {
        method: 'PATCH',
        body: JSON.stringify({ enabled }),
      });
    } catch {
      toast.error(t('admin.featureFlags.updateFailed'));
      return;
    }
    toast.success(t('admin.featureFlags.updated'));
    qc.invalidateQueries({ queryKey: ['admin-feature-flags'] });
  };

  // A flag's words are the panel's; the row's own text stands in for a flag without any.
  const words = (key: string, part: 'names' | 'descriptions', fallback: string) => {
    const path = `adminPages.lookSettings.flags.${part}.${key}`;
    const text = t(path as never);
    return text === path ? fallback : text;
  };

  // Counted only from an answer: a list that could not be read has no zero.
  const on = flags?.filter((f) => f.enabled).length;

  return (
    <div className="space-y-6">
      <AdminPageHeader icon={Flag} title={t('admin.featureFlags.title')} description={t('admin.featureFlags.subtitle')} />

      <div className="grid grid-cols-3 gap-3">
        <StatTile icon={Layers} label={t('adminPages.lookSettings.flags.total')} value={flags?.length ?? '—'} loading={isLoading} />
        <StatTile icon={ToggleRight} tone="success" label={t('adminPages.lookSettings.flags.on')} value={on ?? '—'} loading={isLoading} />
        <StatTile icon={ToggleLeft} tone="neutral" label={t('adminPages.lookSettings.flags.off')} value={flags ? flags.length - on : '—'} loading={isLoading} />
      </div>

      <AdminPanel icon={Flag} title={t('adminPages.lookSettings.flags.listTitle')} description={t('adminPages.lookSettings.flags.listHint')} flush>
        {isError && !flags ? <div className="p-4"><LoadFailed onRetry={() => void refetch()} /></div> : (
        <Table className="admin-table-cards">
          <TableHeader>
            <TableRow>
              <TableHead>{t('admin.featureFlags.key')}</TableHead>
              <TableHead>{t('admin.common.description')}</TableHead>
              <TableHead className="text-end">{t('admin.common.enabled')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!flags && (
              <TableRow><TableCell colSpan={3} className="text-center text-muted-foreground">{t('admin.common.loading')}</TableCell></TableRow>
            )}
            {flags?.map(f => (
              <TableRow key={f.id}>
                <TableCell data-primary data-label={t('admin.featureFlags.key')}>
                  <span className="block text-sm font-medium text-foreground">{words(f.key, 'names', f.key)}</span>
                  <bdi dir="ltr" className="font-mono text-xs text-muted-foreground max-md:[overflow-wrap:anywhere]">{f.key}</bdi>
                </TableCell>
                <TableCell data-label={t('admin.common.description')} className="text-sm text-muted-foreground">{words(f.key, 'descriptions', f.description || '—')}</TableCell>
                <TableCell data-label={t('admin.common.enabled')} className="md:text-end">
                  <div className="inline-flex items-center gap-2">
                    <StatusPill tone={f.enabled ? 'success' : 'neutral'}>
                      {f.enabled ? t('adminPages.lookSettings.flags.on') : t('adminPages.lookSettings.flags.off')}
                    </StatusPill>
                    <Switch
                      checked={f.enabled ?? false}
                      onCheckedChange={(v) => toggleFlag(f.id, v)}
                      aria-label={words(f.key, 'names', f.key)}
                    />
                  </div>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
        )}
      </AdminPanel>
    </div>
  );
}
