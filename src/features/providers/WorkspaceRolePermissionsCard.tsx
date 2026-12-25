/**
 * Phase 8C — Workspace overrides for call channel role permissions.
 *
 * Each cell shows three states: "inherit" (platform default), "allow",
 * "deny". Switching to inherit clears the workspace override row. A fixed
 * cell (shared/callPermissions.ts: what the owner and admins may always do,
 * what a viewer never can) says its value and cannot be changed.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Loader2, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  fetchWorkspaceRolePermissions,
  setWorkspaceRolePermission,
  type WorkspaceRolePermissionsResponse,
} from '@/lib/workspace-calls-api';
import type { CallPermissionKey, RoleSlug } from '@/lib/admin-calls-api';
import { useToast } from '@/hooks/use-toast';
import { cn } from '@/lib/utils';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import { fixedCallPermission } from '../../../shared/callPermissions';

type Tri = 'inherit' | 'allow' | 'deny';

function readTri(value: boolean | null): Tri {
  if (value === null) return 'inherit';
  return value ? 'allow' : 'deny';
}

function nextTri(t: Tri): Tri {
  if (t === 'inherit') return 'allow';
  if (t === 'allow') return 'deny';
  return 'inherit';
}

function triToGranted(t: Tri): boolean | null {
  if (t === 'inherit') return null;
  return t === 'allow';
}

export function WorkspaceRolePermissionsCard({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [data, setData] = useState<WorkspaceRolePermissionsResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const loadId = useRef(0);
  const [pending, setPending] = useState<string | null>(null);

  const load = useCallback(async () => {
    // Another workspace's settings never stay on screen while this one's load.
    const id = ++loadId.current;
    const isCurrent = () => loadId.current === id;
    setData(null);
    setPending(null);
    setLoadError(null);
    setLoading(true);
    try {
      const next = await fetchWorkspaceRolePermissions(workspaceId);
      if (isCurrent()) setData(next);
    } catch (e) {
      if (!isCurrent()) return;
      setLoadError(e);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => { void load(); }, [load]);

  async function cycle(role: RoleSlug, perm: CallPermissionKey) {
    if (!data) return;
    // What comes back belongs to what the card shows now, not to a workspace opened since.
    const shown = loadId.current;
    const current = readTri(data.workspace[role][perm]);
    const next = nextTri(current);
    const cellKey = `${role}::${perm}`;
    setPending(cellKey);
    const prev = data.workspace[role][perm];
    setData({
      ...data,
      workspace: { ...data.workspace, [role]: { ...data.workspace[role], [perm]: triToGranted(next) } },
    });
    try {
      await setWorkspaceRolePermission(workspaceId, {
        role_slug: role,
        permission_key: perm,
        granted: triToGranted(next),
      });
    } catch (e) {
      if (loadId.current === shown) setData(d => d && ({
        ...d,
        workspace: { ...d.workspace, [role]: { ...d.workspace[role], [perm]: prev } },
      }));
      toast({ title: t('settings.providersPage.saveFailed'), description: settingsErrorMessage(e, t), variant: 'destructive' });
    } finally {
      if (loadId.current === shown) setPending(null);
    }
  }

  if (!loading && !data) {
    return (
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div role="alert" className="min-w-0">
            <p className="text-sm text-destructive">{t('settings.providersPage.permissions.loadFailed')}</p>
            <p className="text-xs text-muted-foreground break-words">{settingsErrorMessage(loadError, t)}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => void load()}>{t('common.retry')}</Button>
        </CardContent>
      </Card>
    );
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
    <Card>
      <CardHeader>
        <CardTitle className="flex items-center gap-2">
          <ShieldCheck className="h-5 w-5" /> {t('settings.providersPage.permissions.title')}
        </CardTitle>
        <CardDescription>
          {t('settings.providersPage.permissions.description')}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <div className="overflow-x-auto -mx-2">
          <table className="w-full text-sm">
            <thead>
              <tr className="border-b border-border">
                <th className="text-start font-medium text-xs text-muted-foreground px-2 py-2">{t('settings.providersPage.permissions.permission')}</th>
                {data.roles.map((r) => (
                  <th key={r} className="text-center font-medium text-xs text-muted-foreground px-2 py-2">{t(`admin.voiceVideo.permissions.roles.${r}` as TranslationKey)}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.permissions.map((p) => (
                <tr key={p} className="border-b border-border/50 last:border-0">
                  <td className="px-2 py-2 text-[12px] font-medium text-foreground">
                    {t(`admin.voiceVideo.permissions.items.${p}.label` as TranslationKey)}
                  </td>
                  {data.roles.map((r) => {
                    const tri = readTri(data.workspace[r][p]);
                    const platformValue = data.platform[r][p];
                    const cellKey = `${r}::${p}`;
                    const fixed = fixedCallPermission(r, p);
                    if (fixed !== null) {
                      return (
                        <td key={r} className="px-2 py-2 text-center text-[11px] text-muted-foreground">
                          {t(fixed ? 'settings.providersPage.permissions.always' : 'settings.providersPage.permissions.never')}
                        </td>
                      );
                    }
                    return (
                      <td key={r} className="px-2 py-2 text-center">
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={pending === cellKey}
                          onClick={() => void cycle(r, p)}
                          className="h-7 px-2 min-w-[68px]"
                        >
                          {pending === cellKey ? (
                            <Loader2 className="h-3 w-3 animate-spin" />
                          ) : (
                            <Badge
                              variant="outline"
                              className={cn(
                                'text-[10px] border',
                                tri === 'allow' && 'bg-success/15 text-success border-success/30',
                                tri === 'deny' && 'bg-destructive/15 text-destructive border-destructive/30',
                                tri === 'inherit' && 'bg-muted/40 text-muted-foreground border-border',
                              )}
                            >
                              {tri === 'inherit'
                                ? t('settings.providersPage.permissions.inherit', { value: platformValue ? t('settings.providersPage.permissions.allow') : t('settings.providersPage.permissions.deny') })
                                : t(`settings.providersPage.permissions.${tri}`)}
                            </Badge>
                          )}
                        </Button>
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </CardContent>
    </Card>
  );
}