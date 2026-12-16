/**
 * Providers tab: one card per AI vendor the runtime supports. The key is a
 * password field that is never filled from the server (a saved key shows as
 * its fingerprint; blank keeps it); Test and Sync run on the server through
 * the AI Runtime.
 */
import { useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { CheckCircle2, Loader2, RefreshCw, TestTube, Trash2, XCircle } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { toast } from '@/hooks/use-toast';
import { useI18n } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { aiModelsApi, type AiModelsOverview, type AiProviderState } from '@/lib/aiModelsApi';
import { Latin } from './shared';
import { errorText, useRefreshOverview } from './logic';

function ProviderCard({ provider, encryptionAvailable }: { provider: AiProviderState; encryptionAvailable: boolean }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? '');
  const [orgId, setOrgId] = useState(provider.orgId ?? '');
  const [enabled, setEnabled] = useState(provider.enabled);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: string } | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);

  const save = useMutation({
    mutationFn: () => aiModelsApi.saveProvider(provider.id, {
      enabled,
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(provider.requiresBaseUrl || baseUrl || provider.baseUrl ? { baseUrl: baseUrl.trim() || null } : {}),
      ...(provider.takesOrgId ? { orgId: orgId.trim() || null } : {}),
    }),
    onSuccess: async () => {
      setApiKey('');
      await refresh();
      toast({ title: t('adminAiModels.providers.saved'), description: provider.label });
    },
    onError: (err) => toast({ title: errorText(t, err), variant: 'destructive' }),
  });

  const remove = useMutation({
    mutationFn: () => aiModelsApi.removeProviderKey(provider.id),
    onSuccess: async () => {
      setRemoveOpen(false);
      setEnabled(false);
      await refresh();
      toast({ title: t('adminAiModels.providers.keyRemoved') });
    },
    onError: (err) => {
      setRemoveOpen(false);
      toast({ title: errorText(t, err), variant: 'destructive' });
    },
  });

  const test = useMutation({
    mutationFn: () => aiModelsApi.testProvider(provider.id),
    onMutate: () => setOutcome(null),
    onSuccess: async (r) => {
      setOutcome(r.ok
        ? { ok: true, text: t('adminAiModels.providers.testOk', { ms: r.latencyMs ?? 0, model: r.model }) }
        : { ok: false, text: t('adminAiModels.providers.testFailed', { error: r.error ?? '' }) });
      await refresh();
    },
    onError: (err) => setOutcome({ ok: false, text: errorText(t, err) }),
  });

  const sync = useMutation({
    mutationFn: () => aiModelsApi.syncProvider(provider.id),
    onMutate: () => setOutcome(null),
    onSuccess: async (r) => {
      const missing = r.missingFromChain.map((m) => m.model).join(', ');
      setOutcome({
        ok: !missing,
        text: [t('adminAiModels.providers.synced', { listed: r.listed, added: r.added }), missing ? t('adminAiModels.providers.syncMissing', { models: missing }) : '']
          .filter(Boolean).join(' '),
      });
      await refresh();
    },
    onError: (err) => setOutcome({ ok: false, text: errorText(t, err) }),
  });

  const status = provider.usable ? 'ready' : provider.secretSet || provider.enabled ? 'off' : 'notConfigured';
  const busy = save.isPending || remove.isPending || test.isPending || sync.isPending;

  return (
    <Card className="border-border/60" data-provider={provider.id}>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground"><Latin className="font-sans">{provider.label}</Latin></span>
            <Badge variant="outline" className="h-5 text-[10px]" data-status={status}>
              {t(`adminAiModels.providers.${status}` as never)}
            </Badge>
          </div>
          <label className="flex items-center gap-2 text-xs text-muted-foreground">
            {t('adminAiModels.providers.enabled')}
            <Switch checked={enabled} onCheckedChange={setEnabled} aria-label={t('adminAiModels.providers.enabled')} />
          </label>
        </div>

        <div className="grid gap-3 sm:grid-cols-2">
          <div className="space-y-1">
            <Label htmlFor={`ai-key-${provider.id}`} className="text-xs">{t('adminAiModels.providers.apiKey')}</Label>
            <Input
              id={`ai-key-${provider.id}`}
              type="password"
              autoComplete="off"
              dir="ltr"
              value={apiKey}
              disabled={!encryptionAvailable}
              placeholder={t('adminAiModels.providers.apiKeyPlaceholder')}
              onChange={(e) => setApiKey(e.target.value)}
            />
            {provider.keyUnreadable ? (
              <p className="text-[11px] text-destructive">{t('adminAiModels.providers.apiKeyUnreadable')}</p>
            ) : provider.secretSet ? (
              <p className="text-[11px] text-muted-foreground">
                {t('adminAiModels.providers.apiKeySet', { fingerprint: provider.fingerprint ?? '' })}
              </p>
            ) : provider.keyOptional ? (
              <p className="text-[11px] text-muted-foreground">{t('adminAiModels.providers.keyOptional')}</p>
            ) : null}
          </div>
          {(provider.requiresBaseUrl || provider.id === 'openai' || provider.baseUrl) && (
            <div className="space-y-1">
              <Label htmlFor={`ai-url-${provider.id}`} className="text-xs">{t('adminAiModels.providers.baseUrl')}</Label>
              <Input id={`ai-url-${provider.id}`} dir="ltr" value={baseUrl} onChange={(e) => setBaseUrl(e.target.value)} placeholder="https://" />
              <p className="text-[11px] text-muted-foreground">
                {provider.requiresBaseUrl ? t('adminAiModels.providers.baseUrlRequired') : t('adminAiModels.providers.baseUrlHint')}
              </p>
            </div>
          )}
          {provider.takesOrgId && (
            <div className="space-y-1">
              <Label htmlFor={`ai-org-${provider.id}`} className="text-xs">{t('adminAiModels.providers.orgId')}</Label>
              <Input id={`ai-org-${provider.id}`} dir="ltr" value={orgId} onChange={(e) => setOrgId(e.target.value)} />
            </div>
          )}
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" onClick={() => save.mutate()} disabled={busy}>
            {save.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
            {t('adminAiModels.providers.save')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => test.mutate()} disabled={busy || !provider.secretSet && !provider.keyOptional}>
            {test.isPending ? <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" /> : <TestTube className="me-1 h-3.5 w-3.5" />}
            {t('adminAiModels.providers.test')}
          </Button>
          <Button size="sm" variant="outline" onClick={() => sync.mutate()} disabled={busy || !provider.secretSet && !provider.keyOptional}>
            {sync.isPending ? <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" /> : <RefreshCw className="me-1 h-3.5 w-3.5" />}
            {t('adminAiModels.providers.sync')}
          </Button>
          {provider.secretSet && (
            <Button size="sm" variant="ghost" className="text-destructive" onClick={() => setRemoveOpen(true)} disabled={busy}>
              <Trash2 className="me-1 h-3.5 w-3.5" />
              {t('adminAiModels.providers.removeKey')}
            </Button>
          )}
        </div>

        {outcome && (
          <p className={`flex items-start gap-1.5 text-xs ${outcome.ok ? 'text-emerald-500' : 'text-destructive'}`} role="status">
            {outcome.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
            <span>{outcome.text}</span>
          </p>
        )}
        <p className="text-[11px] text-muted-foreground">
          {provider.lastTest
            ? t('adminAiModels.providers.lastTest', { when: formatDateTime(provider.lastTest.at, undefined, locale) })
            : t('adminAiModels.providers.lastTestNone')}
          {' · '}
          {provider.modelsSyncedAt
            ? t('adminAiModels.providers.lastSync', { when: formatDateTime(provider.modelsSyncedAt, undefined, locale) })
            : t('adminAiModels.providers.lastSyncNone')}
        </p>
      </CardContent>

      <AlertDialog open={removeOpen} onOpenChange={setRemoveOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('adminAiModels.providers.removeKeyTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('adminAiModels.providers.removeKeyBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('adminAiModels.price.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>{t('adminAiModels.providers.removeKey')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

export function ProvidersTab({ overview }: { overview: AiModelsOverview }) {
  return (
    <div className="grid gap-3 lg:grid-cols-2">
      {overview.providers.map((p) => (
        <ProviderCard key={p.id} provider={p} encryptionAvailable={overview.encryptionAvailable} />
      ))}
    </div>
  );
}
