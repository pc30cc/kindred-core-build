/**
 * Phase 8C — Platform-default role permissions for call channels.
 *
 * Every role × permission of shared/callPermissions.ts. Each cell is a
 * switch that PUTs to /api/admin/calls/role-permissions; a fixed cell (what
 * the owner and admins may always do, what a viewer never can) is locked.
 * Workspace admins can override the others via the workspace UI.
 */
import { useEffect, useState } from 'react';
import { Card, CardContent } from '@/components/ui/card';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Switch } from '@/components/ui/switch';
import { Loader2, ShieldCheck } from 'lucide-react';
import {
  fetchPlatformRolePermissions,
  updatePlatformRolePermission,
  type CallPermissionKey,
  type RoleSlug,
  type RolePermissionMatrixResponse,
} from '@/lib/admin-calls-api';
import { useToast } from '@/hooks/use-toast';
import { useTranslation, type TranslationKey } from '@/i18n';
import { fixedCallPermission } from '../../../../shared/callPermissions';

export function RolePermissionsPanel() {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [data, setData] = useState<RolePermissionMatrixResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [pending, setPending] = useState<string | null>(null);

  async function load() {
    setLoading(true);
    try {
      setData(await fetchPlatformRolePermissions());
    } catch (e: unknown) {
      toast({
        title: t('admin.voiceVideo.permissions.loadFailed' as TranslationKey),
        description: e instanceof Error ? e.message : String(e),
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    void load();
    // Mount-only: load() reads t/toast, and a language switch must not refetch.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  async function toggle(role: RoleSlug, perm: CallPermissionKey, granted: boolean) {
    if (!data) return;
    const cellKey = `${role}::${perm}`;
    setPending(cellKey);
    // Optimistic update so the UI feels immediate.
    const prev = data.matrix[role][perm];
    setData({
      ...data,
      matrix: { ...data.matrix, [role]: { ...data.matrix[role], [perm]: granted } },
    });
    try {
      await updatePlatformRolePermission({ role_slug: role, permission_key: perm, granted });
    } catch (e: unknown) {
      // Roll back.
      setData(
        (d) =>
          d && {
            ...d,
            matrix: { ...d.matrix, [role]: { ...d.matrix[role], [perm]: prev } },
          },
      );
      toast({ title: t('admin.voiceVideo.control.saveFailed' as TranslationKey), description: e instanceof Error ? e.message : String(e), variant: 'destructive' });
    } finally {
      setPending(null);
    }
  }

  if (loading || !data) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  return (
    <AdminPanel
      icon={ShieldCheck}
      tone="violet"
      title={t('admin.voiceVideo.permissions.title' as TranslationKey)}
      description={t('admin.voiceVideo.permissions.description' as TranslationKey)}
      flush
    >
        <div className="md:overflow-x-auto">
          <table className="admin-table-cards w-full text-sm">
            <thead>
              <tr className="border-b border-border bg-muted/30">
                <th className="text-start font-medium text-xs text-muted-foreground px-4 py-2.5 sm:px-5">
                  {t('admin.voiceVideo.permissions.permission' as TranslationKey)}
                </th>
                {data.roles.map((r) => (
                  <th key={r} className="text-center font-medium text-xs text-muted-foreground px-3 py-2.5 capitalize">
                    {t(`admin.voiceVideo.permissions.roles.${r}` as TranslationKey)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.permissions.map((p) => {
                return (
                  <tr key={p} className="border-b border-border/50 last:border-0 hover:bg-muted/20">
                    <td data-primary className="px-4 py-3 sm:px-5">
                      <div className="flex min-w-0 flex-col">
                      <div className="font-medium text-foreground text-[13px]">
                        {t(`admin.voiceVideo.permissions.items.${p}.label` as TranslationKey)}
                      </div>
                      <div className="text-[11px] text-muted-foreground">
                        {t(`admin.voiceVideo.permissions.items.${p}.hint` as TranslationKey)}
                      </div>
                      </div>
                    </td>
                    {data.roles.map((r) => {
                      const cellKey = `${r}::${p}`;
                      const fixed = fixedCallPermission(r, p);
                      return (
                        <td
                          key={r}
                          data-label={t(`admin.voiceVideo.permissions.roles.${r}` as TranslationKey)}
                          className="px-3 py-3 text-center"
                        >
                          <div className="inline-flex items-center justify-center">
                            <Switch
                              checked={fixed ?? data.matrix[r][p]}
                              disabled={fixed !== null || pending === cellKey}
                              aria-label={`${t(`admin.voiceVideo.permissions.roles.${r}` as TranslationKey)}: ${t(`admin.voiceVideo.permissions.items.${p}.label` as TranslationKey)}`}
                              onCheckedChange={(v) => void toggle(r, p, v)}
                            />
                          </div>
                        </td>
                      );
                    })}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
    </AdminPanel>
  );
}
