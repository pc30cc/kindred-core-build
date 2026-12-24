import { useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { adminFetch } from '@/hooks/useAdmin';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import { toast } from '@/hooks/use-toast';
import { Check, Clock, Globe, Pencil, ShieldCheck, Star, X } from 'lucide-react';
import { AdminPageHeader, AdminPanel, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { LoadFailed } from '@/components/admin/LoadFailed';

/** A row of GET /api/admin/management/domains. */
interface AdminDomainRow {
  id: string;
  domain: string | null;
  workspace_id: string;
  verified: boolean | null;
  is_primary: boolean | null;
  /** The workspace's registered website (server/services/ownerWebsite.ts). */
  fixed?: boolean;
  workspaces?: { name: string | null } | null;
}

export default function AdminDomainsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState('');

  const { data: domains, isLoading, isError, refetch } = useQuery({
    queryKey: ['admin-all-domains'],
    queryFn: async () => {
      const body = await adminFetch<{ domains: AdminDomainRow[] }>('/api/admin/management/domains');
      return body.domains;
    },
  });

  const patch = useMutation({
    mutationFn: (vars: { id: string; domain?: string; is_primary?: boolean }) =>
      adminFetch(`/api/admin/management/domains/${vars.id}`, {
        method: 'PATCH',
        body: JSON.stringify({ domain: vars.domain, is_primary: vars.is_primary }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['admin-all-domains'] });
      setEditingId(null);
      toast({ description: t('admin.domains.updated') });
    },
    onError: (err: unknown) => {
      toast({ variant: 'destructive', description: err instanceof Error ? err.message : String(err) });
    },
  });

  // A registered website is fixed for good (owner, 2026-10-28): it is not
  // edited, and while it is its workspace's primary no other row takes the
  // flag (the server refuses both too). Other rows edit as before.
  const primaryFixed = new Set((domains ?? []).filter((d) => d.is_primary && d.fixed).map((d) => d.workspace_id));

  const list = domains ?? [];
  const verifiedCount = list.filter((d) => d.verified).length;
  const primaryCount = list.filter((d) => d.is_primary).length;
  /** A figure is counted from the list; without one there is no zero to show. */
  const shown = (n: number) => (domains ? n : '—');

  return (
    <div className="space-y-6">
      <AdminPageHeader icon={Globe} title={t('admin.domains.title')} description={t('admin.domains.subtitle')} />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile icon={Globe} label={t('adminPages.lookSettings.domains.total')} value={shown(list.length)} loading={isLoading} />
        <StatTile icon={ShieldCheck} tone="success" label={t('adminPages.lookSettings.domains.verified')} value={shown(verifiedCount)} loading={isLoading} />
        <StatTile icon={Clock} tone="warning" label={t('adminPages.lookSettings.domains.pending')} value={shown(list.length - verifiedCount)} loading={isLoading} />
        <StatTile icon={Star} tone="violet" label={t('adminPages.lookSettings.domains.primary')} value={shown(primaryCount)} loading={isLoading} />
      </div>

      <AdminPanel icon={Globe} title={t('adminPages.lookSettings.domains.listTitle')} description={t('adminPages.lookSettings.domains.listHint')} flush>
        {isError && !domains ? <div className="p-4"><LoadFailed onRetry={() => void refetch()} /></div> : (
        <Table className="admin-table-cards">
          <TableHeader>
            <TableRow>
              <TableHead>{t('admin.domains.domain')}</TableHead>
              <TableHead>{t('admin.common.workspace')}</TableHead>
              <TableHead>{t('admin.domains.verified')}</TableHead>
              <TableHead>{t('admin.domains.primary')}</TableHead>
              <TableHead className="text-end">{t('admin.domains.actions')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {!domains && (
              <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">{t('admin.common.loading')}</TableCell></TableRow>
            )}
            {domains?.length === 0 && (
              <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">{t('admin.domains.empty')}</TableCell></TableRow>
            )}
            {list.map((d) => (
              <TableRow key={d.id}>
                <TableCell data-primary data-label={t('admin.domains.domain')}>
                  {editingId === d.id ? (
                    <Input
                      value={draft}
                      autoFocus
                      onChange={e => setDraft(e.target.value)}
                      onKeyDown={e => {
                        if (e.key === 'Enter' && draft.trim()) patch.mutate({ id: d.id, domain: draft.trim() });
                        if (e.key === 'Escape') setEditingId(null);
                      }}
                      className="h-8 min-w-0 font-mono text-sm"
                      dir="ltr"
                    />
                  ) : (
                    <div className="flex flex-col items-end gap-0.5 md:items-start">
                      <bdi dir="ltr" className="font-mono text-sm font-medium text-foreground max-md:[overflow-wrap:anywhere]">{d.domain}</bdi>
                      {d.fixed && <span className="text-xs text-muted-foreground">{t('adminPages.lookSettings.domains.fixed')}</span>}
                    </div>
                  )}
                </TableCell>
                <TableCell data-label={t('admin.common.workspace')} className="text-sm text-foreground/80">{d.workspaces?.name ?? '—'}</TableCell>
                <TableCell data-label={t('admin.domains.verified')}>
                  <StatusPill tone={d.verified ? 'success' : 'warning'} icon={d.verified ? ShieldCheck : Clock}>
                    {d.verified ? t('admin.domains.verified') : t('admin.common.pending')}
                  </StatusPill>
                </TableCell>
                <TableCell data-label={t('admin.domains.primary')} className="text-sm">
                  {d.is_primary
                    ? <StatusPill tone="info" icon={Star}>{t('admin.common.yes')}</StatusPill>
                    : <span className="text-muted-foreground">{t('admin.common.no')}</span>}
                </TableCell>
                <TableCell data-label={t('admin.domains.actions')} className="md:text-end">
                  {editingId === d.id ? (
                    <div className="flex justify-end gap-1">
                      <Button size="icon" variant="ghost" disabled={!draft.trim() || patch.isPending}
                        onClick={() => patch.mutate({ id: d.id, domain: draft.trim() })}>
                        <Check className="h-4 w-4 text-success" />
                      </Button>
                      <Button size="icon" variant="ghost" onClick={() => setEditingId(null)}>
                        <X className="h-4 w-4" />
                      </Button>
                    </div>
                  ) : (
                    <div className="flex justify-end gap-1">
                      {!d.is_primary && !primaryFixed.has(d.workspace_id) && (
                        <Button size="sm" variant="outline" disabled={patch.isPending}
                          onClick={() => patch.mutate({ id: d.id, is_primary: true })}>
                          <Star className="h-4 w-4 me-1" />
                          {t('admin.domains.setPrimary')}
                        </Button>
                      )}
                      {!d.fixed && (
                        <Button size="icon" variant="ghost" className="h-9 w-9"
                          onClick={() => { setEditingId(d.id); setDraft(d.domain ?? ''); }}>
                          <Pencil className="h-4 w-4" />
                        </Button>
                      )}
                      {d.fixed && <span className="text-muted-foreground">—</span>}
                    </div>
                  )}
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
