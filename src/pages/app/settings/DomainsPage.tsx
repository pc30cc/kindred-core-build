import { useState } from 'react';
import { useTranslation } from '@/i18n';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { useWorkspaceDomains, type WorkspaceDomain } from '@/hooks/useWorkspaceDomains';
import { API_BASE } from '@/lib/api';
import { SettingsRequestError, settingsErrorMessage } from '@/lib/settingsErrors';
import { useMutation, useQueryClient } from '@tanstack/react-query';
import { toast } from '@/hooks/use-toast';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Plus, Trash2, Globe, CheckCircle, AlertCircle } from 'lucide-react';

/** A domains request; a refusal carries the server's code (DOMAIN_TAKEN, MALFORMED, …) for the sentence shown. */
async function domainsApi<T>(path: string, options?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}${path}`, {
    credentials: 'include',
    ...options,
    headers: { 'Content-Type': 'application/json', ...options?.headers },
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new SettingsRequestError(String(body.code || body.error || ''), res.status);
  return body as T;
}

const nameOf = (domain: WorkspaceDomain) => domain.shown || domain.domain;

export default function SettingsDomainsPage() {
  const { t } = useTranslation();
  const workspace = useCurrentWorkspace();
  const qc = useQueryClient();
  const [newDomain, setNewDomain] = useState('');
  /** The domain whose removal is being asked about. */
  const [removing, setRemoving] = useState<WorkspaceDomain | null>(null);

  const { data: domains, isLoading, isError, isFetching, refetch } = useWorkspaceDomains(workspace?.id);

  const failed = (err: unknown) => toast({
    title: t('settings.domainsPage.failed'),
    description: settingsErrorMessage(err, t),
    variant: 'destructive',
  });

  const addDomain = useMutation({
    mutationFn: (domain: string) =>
      domainsApi(`/api/workspaces/${workspace!.id}/domains`, {
        method: 'POST',
        body: JSON.stringify({ domain }),
      }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['domains'] });
      setNewDomain('');
      toast({ title: t('settings.domainsPage.added') });
    },
    onError: failed,
  });

  const deleteDomain = useMutation({
    mutationFn: (id: string) =>
      domainsApi(`/api/workspaces/${workspace!.id}/domains/${id}`, { method: 'DELETE' }),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['domains'] });
      toast({ title: t('settings.domainsPage.removed') });
    },
    onError: failed,
  });

  const setPrimary = useMutation({
    mutationFn: (id: string) =>
      domainsApi(`/api/workspaces/${workspace!.id}/domains/${id}/primary`, { method: 'PATCH' }),
    onSuccess: () => qc.invalidateQueries({ queryKey: ['domains'] }),
    onError: failed,
  });

  const submit = () => {
    const value = newDomain.trim();
    if (value && !addDomain.isPending) addDomain.mutate(value);
  };

  // The registered website is fixed for good (owner, 2026-10-28): it is not
  // removed, and while it is the primary no other row takes the flag (the
  // server refuses both too). Other domains are managed as before.
  const primaryFixed = !!domains?.some(d => d.is_primary && d.fixed);

  return (
    <div className="space-y-6 animate-fade-in">
      <h1 className="text-2xl font-bold text-foreground">{t('settings.domains')}</h1>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('settings.domainsPage.addTitle')}</CardTitle>
          <CardDescription>{t('settings.domainsPage.addDescription')}</CardDescription>
        </CardHeader>
        <CardContent>
          <div className="flex gap-2">
            <Input
              placeholder="example.com"
              dir="ltr"
              aria-label={t('settings.domainsPage.domainLabel')}
              value={newDomain}
              onChange={e => setNewDomain(e.target.value)}
              onKeyDown={e => e.key === 'Enter' && submit()}
            />
            <Button onClick={submit} disabled={!newDomain.trim() || addDomain.isPending}>
              <Plus className="h-4 w-4 me-1" /> {t('settings.domainsPage.add')}
            </Button>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle className="text-base">{t('settings.domainsPage.listTitle')}</CardTitle>
          <CardDescription>{t('settings.domainsPage.verifiedHint')}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-3">
          {isLoading ? (
            <p className="text-sm text-muted-foreground">{t('common.loading')}</p>
          ) : isError && !domains ? (
            <div role="alert" className="text-center py-6 space-y-3">
              <p className="text-sm text-destructive">{t('settings.domainsPage.loadFailed')}</p>
              <Button variant="outline" size="sm" disabled={isFetching} onClick={() => void refetch()}>
                {t('common.retry')}
              </Button>
            </div>
          ) : !domains?.length ? (
            <div className="text-center py-6">
              <Globe className="h-8 w-8 text-muted-foreground mx-auto mb-2" />
              <p className="text-sm text-muted-foreground">{t('settings.domainsPage.empty')}</p>
            </div>
          ) : (
            domains.map(domain => (
              <div key={domain.id} className="flex items-center justify-between gap-2 rounded-lg bg-muted px-4 py-3 max-sm:flex-wrap">
                <div className="flex min-w-0 flex-wrap items-center gap-3">
                  {domain.verified ? (
                    <CheckCircle className="h-4 w-4 text-success" aria-hidden />
                  ) : (
                    <AlertCircle className="h-4 w-4 text-warning" aria-hidden />
                  )}
                  <span className="min-w-0 break-all font-mono text-sm" dir="ltr" data-latin-digits>{nameOf(domain)}</span>
                  {domain.is_primary && <Badge>{t('settings.domainsPage.primary')}</Badge>}
                  <Badge variant="outline" className="text-xs">
                    {domain.verified ? t('settings.domainsPage.verified') : t('settings.domainsPage.unverified')}
                  </Badge>
                  {!domain.verified && (
                    <p className="basis-full text-xs text-muted-foreground">{t('settings.domainsPage.unverifiedHint')}</p>
                  )}
                </div>
                <div className="flex shrink-0 gap-2">
                  {!domain.is_primary && !primaryFixed && (
                    <Button variant="ghost" size="sm" onClick={() => setPrimary.mutate(domain.id)}>
                      {t('settings.domainsPage.setPrimary')}
                    </Button>
                  )}
                  {!domain.fixed && (
                    <Button
                      variant="ghost"
                      size="icon"
                      aria-label={t('settings.domainsPage.remove', { domain: nameOf(domain) })}
                      title={t('settings.domainsPage.remove', { domain: nameOf(domain) })}
                      onClick={() => setRemoving(domain)}
                    >
                      <Trash2 className="h-4 w-4 text-destructive" aria-hidden />
                    </Button>
                  )}
                </div>
              </div>
            ))
          )}
        </CardContent>
      </Card>

      <AlertDialog open={!!removing} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('settings.domainsPage.removeTitle')}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                {removing && (
                  <p dir="ltr" data-latin-digits className="break-all text-center font-mono text-foreground sm:text-start rtl:sm:text-end">
                    {nameOf(removing)}
                  </p>
                )}
                <p>{t(removing?.verified ? 'settings.domainsPage.removeStops' : 'settings.domainsPage.removeUnverified')}</p>
                {removing?.seo_data && <p>{t('settings.domainsPage.removeSeoData')}</p>}
                {removing?.is_primary && <p>{t('settings.domainsPage.removePrimary')}</p>}
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (removing) deleteDomain.mutate(removing.id); }}
            >
              {t('settings.domainsPage.removeConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
