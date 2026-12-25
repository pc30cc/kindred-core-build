/**
 * Providers tab: one card per AI vendor the runtime supports. The key is a
 * password field that is never filled from the server (a saved key shows as
 * its fingerprint; blank keeps it); Test and Sync run on the server through
 * the AI Runtime.
 */
import { cn } from '@/lib/utils';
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
import { Latin, TLatin } from './shared';
import { errorText, syncRefusal, useRefreshOverview } from './logic';

function ProviderCard({ provider, encryptionAvailable }: { provider: AiProviderState; encryptionAvailable: boolean }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const [apiKey, setApiKey] = useState('');
  const [baseUrl, setBaseUrl] = useState(provider.baseUrl ?? '');
  const [orgId, setOrgId] = useState(provider.orgId ?? '');
  const [enabled, setEnabled] = useState(provider.enabled);
  const [outcome, setOutcome] = useState<{ ok: boolean; text: React.ReactNode } | null>(null);
  const [removeOpen, setRemoveOpen] = useState(false);

  // Only what was changed here goes to the server: the card starts from the
  // server's row (ProvidersTab keys it by the row's updatedAt, so a change
  // made elsewhere, e.g. "Move the current key here", shows at once), and a
  // field left alone is never sent back over a newer value.
  const save = useMutation({
    mutationFn: () => aiModelsApi.saveProvider(provider.id, {
      ...(enabled !== provider.enabled ? { enabled } : {}),
      ...(apiKey.trim() ? { apiKey: apiKey.trim() } : {}),
      ...(baseUrl.trim() !== (provider.baseUrl ?? '') ? { baseUrl: baseUrl.trim() || null } : {}),
      ...(provider.takesOrgId && orgId.trim() !== (provider.orgId ?? '') ? { orgId: orgId.trim() || null } : {}),
    }),
    onSuccess: async () => {
      setApiKey('');
      await refresh();
      toast({ title: t('adminAiModels.providers.saved'), description: provider.label });
    },
    onError: (err) => toast({ title: errorText(t, err, 'providers'), variant: 'destructive' }),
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
        ? { ok: true, text: <TLatin text={(v) => t('adminAiModels.providers.testOk', { ...v, ms: r.latencyMs ?? 0 })} values={{ model: r.model }} /> }
        : { ok: false, text: <TLatin text={(v) => t('adminAiModels.providers.testFailed', v)} values={{ error: r.error ?? '' }} /> });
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
        text: (
          <>
            {t('adminAiModels.providers.synced', { listed: r.listed, added: r.added })}
            {missing ? <> <TLatin text={(v) => t('adminAiModels.providers.syncMissing', v)} values={{ models: missing }} /></> : null}
          </>
        ),
      });
      await refresh();
    },
    onError: (err) => {
      const why = syncRefusal(t, err);
      setOutcome({ ok: false, text: 'said' in why ? <TLatin text={(v) => t('adminAiModels.providers.syncFailed', v)} values={{ error: why.said }} /> : why.text });
    },
  });

  const status = provider.usable ? (provider.lastTest && !provider.lastTest.ok ? 'lastTestFailed' : 'ready') : provider.secretSet || provider.enabled ? 'off' : 'notConfigured';
  const busy = save.isPending || remove.isPending || test.isPending || sync.isPending;

  return (
    <Card className="border-border/60" data-provider={provider.id}>
      <CardContent className="space-y-3 p-4">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-2">
            <span className="text-sm font-medium text-foreground"><Latin className="font-sans">{provider.label}</Latin></span>
            <Badge variant="outline" className={cn('h-5 text-[10px]', status === 'lastTestFailed' && 'border-destructive/30 text-destructive')} data-status={status}>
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
                <TLatin text={(v) => t('adminAiModels.providers.apiKeySet', v)} values={{ fingerprint: provider.fingerprint ?? '' }} />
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

/**
 * The earlier single-provider setting (`default_ai_provider`), while it still
 * holds a plaintext key: what it is for, and its one action, removing that
 * key (design §2.4), with the warning about the workers that cannot read
 * encrypted keys.
 */
function LegacyKeyCard({ overview }: { overview: AiModelsOverview }) {
  const { t } = useI18n();
  const refresh = useRefreshOverview();
  const [open, setOpen] = useState(false);
  const remove = useMutation({
    mutationFn: aiModelsApi.removeLegacyKey,
    onSuccess: async () => {
      setOpen(false);
      await refresh();
      toast({ title: t('adminAiModels.legacy.removed') });
    },
    onError: (err) => {
      setOpen(false);
      toast({ title: errorText(t, err), variant: 'destructive' });
    },
  });
  const legacy = overview.legacy;
  if (!legacy) return null;
  return (
    <Card className="border-amber-500/40" data-testid="legacy-key-card">
      <CardContent className="space-y-2 p-4">
        <p className="text-sm font-medium text-foreground">{t('adminAiModels.legacy.title')}</p>
        <p className="text-xs text-muted-foreground">
          <TLatin text={(v) => t('adminAiModels.legacy.body', v)} values={{ provider: legacy.provider, model: legacy.model ?? '—' }} />
        </p>
        <Button size="sm" variant="outline" className="text-destructive" onClick={() => setOpen(true)} disabled={remove.isPending}>
          <Trash2 className="me-1 h-3.5 w-3.5" />
          {t('adminAiModels.legacy.remove')}
        </Button>
      </CardContent>
      <AlertDialog open={open} onOpenChange={setOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('adminAiModels.legacy.removeTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('adminAiModels.legacy.removeBody')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('adminAiModels.price.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => remove.mutate()}>{t('adminAiModels.legacy.remove')}</AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}

export function ProvidersTab({ overview }: { overview: AiModelsOverview }) {
  return (
    <div className="space-y-3">
      <div className="grid gap-3 lg:grid-cols-2">
        {overview.providers.map((p) => (
          <ProviderCard key={`${p.id}:${p.updatedAt ?? ''}`} provider={p} encryptionAvailable={overview.encryptionAvailable} />
        ))}
      </div>
      <LegacyKeyCard overview={overview} />
    </div>
  );
}
