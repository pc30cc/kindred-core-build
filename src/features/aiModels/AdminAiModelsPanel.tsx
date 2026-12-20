/**
 * ADMIN — AI MODELS AND PROVIDERS (Super Admin → Providers → AI)
 *
 * The AI panel of Super Admin → Providers. It has its own panel, like email,
 * SMS and storage, because the generic vendor workspace held one vendor and
 * one model, offered a hard-coded model list with retired ids and no price,
 * dropped a vendor's key when another was picked and tested with a browser
 * stub. Everything here goes through /api/admin/ai
 * (server/routes/adminAiModels.ts, src/lib/aiModelsApi.ts):
 *
 *   Providers         one card per vendor: switch, key (never shown back:
 *                     a fingerprint), endpoint, Test and Sync on the server
 *   Models and prices every model, cheapest conversation first, provider and
 *                     customer prices, Enabled / Workspaces may choose
 *   Routing           default + ordered fallbacks + budget + embedding,
 *                     Test chain, and a price confirmation on a new default
 *   Health            dead and cooling marks, with Clear
 *
 * Runbook: docs/operations/AI_MODELS.md.
 */
import { useQuery, useMutation } from '@tanstack/react-query';
import { AlertTriangle, Cpu, HeartPulse, Info, KeyRound, Loader2, RefreshCw, Route } from 'lucide-react';
import { Alert, AlertDescription } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { AdminTabsList, AdminTabsTrigger } from '@/components/admin/AdminUi';
import { toast } from '@/hooks/use-toast';
import { useI18n } from '@/i18n';
import { AI_MODELS_QUERY_KEY, AiModelsApiError, aiModelsApi, type AiModelsOverview } from '@/lib/aiModelsApi';
import { ProvidersTab } from './ProvidersTab';
import { ModelsTab } from './ModelsTab';
import { RoutingTab } from './RoutingTab';
import { HealthTab } from './HealthTab';
import { errorText, overviewBanners, tOr, useRefreshOverview } from './logic';
import { TLatin } from './shared';

function Banner({ tone, children, action }: { tone: 'warn' | 'info'; children: React.ReactNode; action?: React.ReactNode }) {
  return (
    <Alert variant={tone === 'warn' ? 'destructive' : 'default'} className="py-2">
      <div className="flex flex-wrap items-center gap-2">
        {tone === 'warn' ? <AlertTriangle className="h-4 w-4" /> : <Info className="h-4 w-4" />}
        <AlertDescription className="flex-1 text-xs">{children}</AlertDescription>
        {action}
      </div>
    </Alert>
  );
}

export default function AdminAiModelsPanel() {
  const { t } = useI18n();
  const refresh = useRefreshOverview();
  const q = useQuery({ queryKey: AI_MODELS_QUERY_KEY, queryFn: aiModelsApi.overview, retry: false });

  const importLegacy = useMutation({
    mutationFn: aiModelsApi.importLegacy,
    onSuccess: async (r) => {
      await refresh();
      // A field-less price_required / model_retired is about the moved model
      // itself (it never reached the chain); anything else is a save-time
      // reason, in the routing section's words (never a raw code).
      const aboutHead = !!r.reason && !r.field && (r.reason === 'price_required' || r.reason === 'model_retired');
      const reason = !r.reason ? ''
        : aboutHead ? t(r.reason === 'price_required'
          ? 'adminAiModels.legacy.headReasons.price_required'
          : 'adminAiModels.legacy.headReasons.model_retired')
          : errorText(t, new AiModelsApiError(r.reason, 422, r.field), 'routing');
      toast({
        title: t('adminAiModels.banners.legacyImported', {
          detail: r.chained ? t('adminAiModels.banners.legacyChained') : t('adminAiModels.banners.legacyNotChained', { reason }),
        }),
        ...(r.skipped?.length ? {
          description: (
            <span className="block" data-testid="legacy-skipped">
              {t('adminAiModels.legacy.skipped')}
              {r.skipped.map((x) => (
                <span key={x.model} className="block">
                  <TLatin
                    text={(v) => t('adminAiModels.legacy.skippedItem', {
                      ...v,
                      reason: tOr(t, `adminAiModels.legacy.reasons.${x.reason}`, errorText(t, new AiModelsApiError(x.reason, 422), 'routing')),
                    })}
                    values={{ model: x.model }}
                  />
                </span>
              ))}
            </span>
          ),
        } : {}),
      });
    },
    onError: (err) => toast({ title: errorText(t, err), variant: 'destructive' }),
  });

  if (q.isLoading) {
    return <p className="flex items-center gap-2 py-6 text-sm text-muted-foreground"><Loader2 className="h-4 w-4 animate-spin" />{t('adminAiModels.loading')}</p>;
  }
  if (q.error || !q.data) {
    const migration = q.error instanceof AiModelsApiError && q.error.code === 'migration_required';
    return (
      <Banner tone={migration ? 'info' : 'warn'} action={!migration && (
        <Button size="sm" variant="outline" onClick={() => q.refetch()}><RefreshCw className="me-1 h-3.5 w-3.5" />{t('adminAiModels.retry')}</Button>
      )}>
        {migration ? t('adminAiModels.migrationRequired') : t('adminAiModels.loadFailed')}
      </Banner>
    );
  }
  const o = q.data;
  return (
    <div className="space-y-4" data-edition={o.edition}>
      <p className="text-xs text-muted-foreground">{t('adminAiModels.description')}</p>
      {overviewBanners(o).map((b) => (
        <Banner
          key={b.key}
          tone={b.tone}
          action={b.key === 'legacy' ? (
            <Button size="sm" variant="outline" onClick={() => importLegacy.mutate()} disabled={importLegacy.isPending}>
              {importLegacy.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
              {t('adminAiModels.banners.legacyImport')}
            </Button>
          ) : undefined}
        >
          <TLatin
            text={(v) => t(`adminAiModels.banners.${b.key}` as never, v as never)}
            values={{ models: b.models ?? '', provider: o.legacy?.provider ?? '', model: o.legacy?.model ?? '—' }}
          />
        </Banner>
      ))}
      <Tabs defaultValue="providers" className="space-y-3">
        <AdminTabsList>
          <AdminTabsTrigger value="providers"><KeyRound className="h-4 w-4" aria-hidden />{t('adminAiModels.tabs.providers')}</AdminTabsTrigger>
          <AdminTabsTrigger value="models"><Cpu className="h-4 w-4" aria-hidden />{t('adminAiModels.tabs.models')}</AdminTabsTrigger>
          <AdminTabsTrigger value="routing"><Route className="h-4 w-4" aria-hidden />{t('adminAiModels.tabs.routing')}</AdminTabsTrigger>
          <AdminTabsTrigger value="health"><HeartPulse className="h-4 w-4" aria-hidden />{t('adminAiModels.tabs.health')}</AdminTabsTrigger>
        </AdminTabsList>
        <TabsContent value="providers"><ProvidersTab overview={o} /></TabsContent>
        <TabsContent value="models"><ModelsTab overview={o} /></TabsContent>
        <TabsContent value="routing"><RoutingTab overview={o} /></TabsContent>
        <TabsContent value="health"><HealthTab overview={o} /></TabsContent>
      </Tabs>
    </div>
  );
}
