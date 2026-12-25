/**
 * Routing tab: the default model, its ordered fallbacks (moved with up and
 * down buttons, like the widget template catalog), the failover budget and
 * the embedding provider. Only enabled models with a price, on a usable
 * provider, can be picked ("no price, no route"). Changing the default
 * opens a confirmation with the old and new price per 1M tokens, per
 * conversation and the resulting conversations of each Human + AI plan,
 * counted with the website's own function (shared/planLimits.ts
 * aiConversationsEstimate) at the profile in use, so the "After" column is
 * what the pricing pages show once it is saved (the billing page counts the
 * same way). Saved, it applies from the next message. The token profile
 * card (ProfileCard) sits above the routing.
 */
import { useEffect, useMemo, useState } from 'react';
import { useMutation } from '@tanstack/react-query';
import { ArrowDown, ArrowUp, CheckCircle2, Loader2, Plus, TestTube, Trash2, XCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { useI18n } from '@/i18n';
import { aiModelsApi, type AiModelRow, type AiModelsOverview, type FailoverBudget, type RouteRef } from '@/lib/aiModelsApi';
import { DEFAULT_FAILOVER } from '../../../shared/ai/modelRouting';
import { EMBEDDING_MODEL } from '../../../shared/ai/modelCatalog';
import { aiConversationsEstimate } from '../../../shared/planLimits';
import { formatCount, formatCustomer, formatUsd } from './format';
import { Latin, TLatin } from './shared';
import { ProfileCard } from './ProfileCard';
import { customerAmount, errorText, moveItem, refKey, routableModels, useRefreshOverview } from './logic';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

const NONE = '__none__';

/** A plan's "≈ N conversations" at a model's cost, as the pricing pages count it; null without a price. */
function plansCount(creditIrr: number, costIrr: number | null): number | null {
  return costIrr && costIrr > 0 ? aiConversationsEstimate(creditIrr, costIrr) : null;
}

function ModelOption({ row, overview }: { row: AiModelRow; overview: AiModelsOverview }) {
  const { locale } = useI18n();
  return (
    <span className="flex items-center gap-2">
      <Latin>{row.model}</Latin>
      <span className="text-[11px] text-muted-foreground">
        {formatCustomer(row.perConversation.customer ?? customerAmount(row.perConversation.irr, overview), overview, locale)}
      </span>
    </span>
  );
}

function ConfirmDefault({
  overview, from, to, open, onCancel, onConfirm, saving,
}: {
  overview: AiModelsOverview; from: AiModelRow | null; to: AiModelRow; open: boolean;
  onCancel: () => void; onConfirm: () => void; saving: boolean;
}) {
  const { t, locale } = useI18n();
  const per1M = (row: AiModelRow | null) =>
    row?.price ? `${formatUsd(row.price.input, 'en')} · ${formatUsd(row.price.output, 'en')}` : '—';
  const perConv = (row: AiModelRow | null) => formatCustomer(row?.perConversation.customer ?? null, overview, locale);
  const planName = (p: AiModelsOverview['humanAiPlans'][number]) => p.localizedNames[locale] || p.name;
  return (
    <AlertDialog open={open} onOpenChange={(v) => { if (!v) onCancel(); }}>
      <AlertDialogContent className="max-w-lg">
        <AlertDialogHeader>
          <AlertDialogTitle>{t('adminAiModels.routing.confirmTitle')}</AlertDialogTitle>
          <AlertDialogDescription>{t('adminAiModels.routing.confirmBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <table className="w-full text-xs" data-testid="confirm-default">
          <thead className="text-muted-foreground">
            <tr>
              <th />
              <th className="p-1 text-start font-medium">{t('adminAiModels.routing.confirmOld')}</th>
              <th className="p-1 text-start font-medium">{t('adminAiModels.routing.confirmNew')}</th>
            </tr>
          </thead>
          <tbody>
            <tr>
              <td className="p-1 text-muted-foreground">{t('adminAiModels.models.columns.model')}</td>
              <td className="p-1">{from ? <Latin>{from.model}</Latin> : '—'}</td>
              <td className="p-1"><Latin>{to.model}</Latin></td>
            </tr>
            <tr>
              <td className="p-1 text-muted-foreground">{t('adminAiModels.routing.confirmPrice')}</td>
              <td className="p-1" dir="ltr" data-latin-digits>{per1M(from)}</td>
              <td className="p-1" dir="ltr" data-latin-digits>{per1M(to)}</td>
            </tr>
            <tr>
              <td className="p-1 text-muted-foreground">{t('adminAiModels.routing.confirmPerConversation')}</td>
              <td className="p-1" data-testid="confirm-old-conversation">{perConv(from)}</td>
              <td className="p-1" data-testid="confirm-new-conversation">{perConv(to)}</td>
            </tr>
            {overview.humanAiPlans.length > 0 && (
              <tr><td colSpan={3} className="p-1 pt-2 text-muted-foreground">{t('adminAiModels.routing.confirmPlans')}</td></tr>
            )}
            {overview.humanAiPlans.map((p) => (
              <tr key={p.slug} data-plan={p.slug}>
                <td className="p-1">{planName(p)}</td>
                <td className="p-1">≈ {formatCount(plansCount(p.aiCreditIrr, from?.perConversation.irr ?? null), locale)}</td>
                <td className="p-1">≈ {formatCount(plansCount(p.aiCreditIrr, to.perConversation.irr), locale)}</td>
              </tr>
            ))}
          </tbody>
        </table>
        {overview.humanAiPlans.length > 0 && (
          <p className="text-[11px] text-muted-foreground" data-testid="confirm-public-note">
            {t('adminAiModels.routing.confirmPublic')}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel>{t('adminAiModels.routing.cancel')}</AlertDialogCancel>
          <AlertDialogAction onClick={onConfirm} disabled={saving}>{t('adminAiModels.routing.confirm')}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export function RoutingTab({ overview }: { overview: AiModelsOverview }) {
  const { t, locale } = useI18n();
  const refresh = useRefreshOverview();
  const stored = overview.routing;
  const [chain, setChain] = useState<RouteRef[]>(stored?.chain ?? []);
  const [embedding, setEmbedding] = useState<RouteRef | null>(stored?.embedding ?? null);
  const [failover, setFailover] = useState<FailoverBudget>(stored?.failover ?? DEFAULT_FAILOVER);
  const [confirmOpen, setConfirmOpen] = useState(false);
  const [results, setResults] = useState<Array<RouteRef & { ok: boolean; latencyMs?: number; error: string | null }> | null>(null);

  useEffect(() => {
    setChain(overview.routing?.chain ?? []);
    setEmbedding(overview.routing?.embedding ?? null);
    setFailover(overview.routing?.failover ?? DEFAULT_FAILOVER);
  }, [overview.routing]);

  const routable = useMemo(() => routableModels(overview), [overview]);
  const byKey = useMemo(() => new Map(overview.models.map((m) => [refKey(m), m])), [overview.models]);
  const head = chain[0] ?? null;
  const storedHead = stored?.chain[0] ?? null;
  const dirty = JSON.stringify({ chain, embedding, failover }) !== JSON.stringify({
    chain: stored?.chain ?? [], embedding: stored?.embedding ?? null, failover: stored?.failover ?? DEFAULT_FAILOVER,
  });
  useUnsavedChanges(dirty);
  // Only a provider whose text-embedding-3-small has a price can be the
  // embedding provider (no price, no route); the saved one stays listed.
  const embeddingProviders = overview.providers.filter((p) => p.embeddings && p.usable
    && (overview.models.some((m) => m.provider === p.id && m.model === EMBEDDING_MODEL && m.priced) || p.id === stored?.embedding?.provider));

  const save = useMutation({
    mutationFn: () => aiModelsApi.saveRouting({ chain, embedding, failover }),
    onSuccess: async (r) => {
      setConfirmOpen(false);
      await refresh();
      if (r.legacyMirror === 'failed') toast({ title: t('adminAiModels.routing.savedNotMirrored'), variant: 'destructive' });
      else toast({ title: t('adminAiModels.routing.saved') });
    },
    onError: (err) => {
      setConfirmOpen(false);
      toast({ title: errorText(t, err, 'routing'), variant: 'destructive' });
    },
  });

  // Saved, but the legacy row kept its old model: Save writes it again.
  const mirrorFailed = save.data?.legacyMirror === 'failed';

  const test = useMutation({
    mutationFn: () => aiModelsApi.testRouting(chain),
    onMutate: () => setResults(null),
    onSuccess: (r) => setResults(r.results),
    onError: (err) => toast({ title: errorText(t, err, 'routing'), variant: 'destructive' }),
  });

  const onSave = () => {
    if (head && (!storedHead || refKey(head) !== refKey(storedHead))) setConfirmOpen(true);
    else save.mutate();
  };

  const setHead = (key: string) => {
    const row = routable.find((m) => refKey(m) === key);
    if (!row) return;
    const ref = { provider: row.provider, model: row.model };
    setChain([ref, ...chain.slice(1).filter((r) => refKey(r) !== key)]);
  };
  const addFallback = (key: string) => {
    const row = routable.find((m) => refKey(m) === key);
    if (!row || chain.some((r) => refKey(r) === key)) return;
    setChain([...chain, { provider: row.provider, model: row.model }]);
  };
  const fallbackOptions = routable.filter((m) => !chain.some((r) => refKey(r) === refKey(m)));
  const num = (v: string) => (v.trim() === '' ? NaN : Number(v));

  return (
    <div className="space-y-4">
      <ProfileCard overview={overview} />
      <Card className="border-border/60">
        <CardContent className="space-y-4 p-4">
          <div className="space-y-1">
            <Label className="text-sm">{t('adminAiModels.routing.defaultModel')}</Label>
            <p className="text-[11px] text-muted-foreground">{t('adminAiModels.routing.defaultHint')}</p>
            <Select value={head ? refKey(head) : ''} onValueChange={setHead}>
              <SelectTrigger className="max-w-md" data-testid="default-model"><SelectValue placeholder={t('adminAiModels.routing.choose')} /></SelectTrigger>
              <SelectContent>
                {routable.map((m) => (
                  <SelectItem key={refKey(m)} value={refKey(m)}><ModelOption row={m} overview={overview} /></SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="space-y-2">
            <Label className="text-sm">{t('adminAiModels.routing.fallbacks')}</Label>
            <p className="text-[11px] text-muted-foreground">{t('adminAiModels.routing.fallbacksHint')}</p>
            {chain.length <= 1 && <p className="text-xs text-amber-500">{t('adminAiModels.routing.noFallbacks')}</p>}
            <ol className="space-y-1" data-testid="fallbacks">
              {chain.slice(1).map((ref, idx) => {
                const i = idx + 1;
                const row = byKey.get(refKey(ref));
                return (
                  <li key={refKey(ref)} className="flex items-center gap-2 rounded-md border border-border/60 px-2 py-1 text-xs" data-ref={refKey(ref)}>
                    <span className="w-5 text-muted-foreground">{i + 1}.</span>
                    <Latin className="flex-1">{ref.model}</Latin>
                    <span className="text-muted-foreground">{row ? formatCustomer(row.perConversation.customer, overview, locale) : ''}</span>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={t('adminAiModels.routing.moveUp')}
                      disabled={i <= 1} onClick={() => setChain(moveItem(chain, i, -1))}><ArrowUp className="h-3.5 w-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7" aria-label={t('adminAiModels.routing.moveDown')}
                      disabled={i >= chain.length - 1} onClick={() => setChain(moveItem(chain, i, 1))}><ArrowDown className="h-3.5 w-3.5" /></Button>
                    <Button size="icon" variant="ghost" className="h-7 w-7 text-destructive" aria-label={t('adminAiModels.routing.remove')}
                      onClick={() => setChain(chain.filter((_, k) => k !== i))}><Trash2 className="h-3.5 w-3.5" /></Button>
                  </li>
                );
              })}
            </ol>
            {head && fallbackOptions.length > 0 && (
              <Select value="" onValueChange={addFallback}>
                <SelectTrigger className="h-8 max-w-md text-xs" data-testid="add-fallback">
                  <Plus className="me-1 h-3.5 w-3.5" /><SelectValue placeholder={t('adminAiModels.routing.addFallback')} />
                </SelectTrigger>
                <SelectContent>
                  {fallbackOptions.map((m) => (
                    <SelectItem key={refKey(m)} value={refKey(m)}><ModelOption row={m} overview={overview} /></SelectItem>
                  ))}
                </SelectContent>
              </Select>
            )}
          </div>

          <div className="grid gap-3 sm:grid-cols-3">
            <div className="space-y-1">
              <Label htmlFor="ai-attempts" className="text-xs">{t('adminAiModels.routing.maxAttempts')}</Label>
              <Input id="ai-attempts" type="number" min={1} max={6} dir="ltr" value={String(failover.max_attempts)}
                onChange={(e) => setFailover({ ...failover, max_attempts: num(e.target.value) })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ai-interactive" className="text-xs">{t('adminAiModels.routing.interactiveDeadline')}</Label>
              <Input id="ai-interactive" type="number" min={5} max={120} dir="ltr" value={String(failover.interactive_deadline_ms / 1000)}
                onChange={(e) => setFailover({ ...failover, interactive_deadline_ms: num(e.target.value) * 1000 })} />
            </div>
            <div className="space-y-1">
              <Label htmlFor="ai-background" className="text-xs">{t('adminAiModels.routing.backgroundDeadline')}</Label>
              <Input id="ai-background" type="number" min={10} max={300} dir="ltr" value={String(failover.background_deadline_ms / 1000)}
                onChange={(e) => setFailover({ ...failover, background_deadline_ms: num(e.target.value) * 1000 })} />
            </div>
          </div>

          <div className="space-y-1">
            <Label className="text-sm">{t('adminAiModels.routing.embedding')}</Label>
            <p className="text-[11px] text-muted-foreground">{t('adminAiModels.routing.embeddingHint')}{' '}<TLatin text={(v) => t('adminAiModels.routing.embeddingNeedsPrice', v)} values={{ model: EMBEDDING_MODEL }} /></p>
            <Select value={embedding?.provider ?? NONE} onValueChange={(v) => setEmbedding(v === NONE ? null : { provider: v, model: EMBEDDING_MODEL })}>
              <SelectTrigger className="max-w-md"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value={NONE}>{t('adminAiModels.routing.embeddingNone')}</SelectItem>
                {embeddingProviders.map((p) => (
                  <SelectItem key={p.id} value={p.id}><Latin className="font-sans">{p.label}</Latin> · <Latin>{EMBEDDING_MODEL}</Latin></SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={onSave} disabled={!head || (!dirty && !mirrorFailed) || save.isPending}>
              {save.isPending && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" />}
              {t('adminAiModels.routing.save')}
            </Button>
            <Button variant="outline" onClick={() => test.mutate()} disabled={!chain.length || test.isPending}>
              {test.isPending ? <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" /> : <TestTube className="me-1 h-3.5 w-3.5" />}
              {test.isPending ? t('adminAiModels.routing.testing') : t('adminAiModels.routing.test')}
            </Button>
            {dirty && <span className="text-xs text-amber-500">{t('adminAiModels.routing.unsaved')}</span>}
          </div>
          {results && (
            <ul className="space-y-1" role="status">
              {results.map((r) => (
                <li key={refKey(r)} className={`flex items-start gap-1.5 text-xs ${r.ok ? 'text-emerald-500' : 'text-destructive'}`}>
                  {r.ok ? <CheckCircle2 className="mt-0.5 h-3.5 w-3.5 shrink-0" /> : <XCircle className="mt-0.5 h-3.5 w-3.5 shrink-0" />}
                  <span>{r.ok
                    ? <TLatin text={(v) => t('adminAiModels.routing.testOk', { ...v, ms: r.latencyMs ?? 0 })} values={{ model: r.model }} />
                    : <TLatin text={(v) => t('adminAiModels.routing.testFailed', v)} values={{ model: r.model, error: r.error ?? '' }} />}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      {head && byKey.get(refKey(head)) && (
        <ConfirmDefault
          overview={overview}
          from={storedHead ? byKey.get(refKey(storedHead)) ?? null : null}
          to={byKey.get(refKey(head))!}
          open={confirmOpen}
          saving={save.isPending}
          onCancel={() => setConfirmOpen(false)}
          onConfirm={() => save.mutate()}
        />
      )}
    </div>
  );
}
