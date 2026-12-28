import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useAuth } from '@/features/auth/AuthContext';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { randomUuid } from '@/lib/uuid';
import { bridgeRequest } from './api';
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';
import { bridgeProviders } from './providers';
import { type BridgeBatchDraft, type BridgeProvider, type BridgeBatch, type BridgeBatchItem } from '../../../shared/widgetBridge';
import { bridgeProviderLabel } from './providerLabel';
import { deliveryReason } from './deliveryReason';
import { TidioCheck } from './TidioCheck';

export function BatchPanel({ workspaceId, enabled, followup, sendBlock }: {
  workspaceId: string; enabled: boolean; followup?: BridgeBatchDraft | null;
  sendBlock?: (provider: BridgeProvider) => TranslationKey | null;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [sites, setSites] = useState('');
  const [provider, setProvider] = useState<BridgeProvider>('auto');
  const [body, setBody] = useState('');
  const [auto, setAuto] = useState(true);
  const [selected, setSelected] = useState<string | null>(null);
  const [failuresOnly, setFailuresOnly] = useState(false);
  const selectBatch = (id: string, failed = false) => { setSelected(id); setFailuresOnly(failed); };
  const requestId = useRef<string | null>(null);
  useEffect(() => { if (followup) { setSites(followup.urls.join('\n')); setProvider(followup.provider || 'auto'); if (followup.body) setBody(followup.body); requestId.current = null; } }, [followup]);
  const urls = [...new Set(sites.split(/\r?\n/).map(url => url.trim()).filter(Boolean).map(url => {
    const value = /^https?:\/\//i.test(url) ? url : `https://${url}`;
    try { const parsed = new URL(value); parsed.hash = ''; return parsed.toString(); } catch { return value; }
  }))];
  const queryKey = ['widget-bridge-batches', user?.id, workspaceId];
  const batches = useQuery({ queryKey, queryFn: () => bridgeRequest<{ batches: BridgeBatch[] }>(workspaceId, '/batches'), refetchInterval: 5000 });
  // A campaign can hold a whole directory list: its sites come 200 at a time.
  const items = useInfiniteQuery({ queryKey: [...queryKey, selected], enabled: !!selected, initialPageParam: 0,
    queryFn: ({ pageParam }) => bridgeRequest<{ items: BridgeBatchItem[]; hasMore?: boolean }>(workspaceId, `/batches/${selected}?offset=${pageParam}`),
    getNextPageParam: last => last.hasMore && last.items.length ? last.items[last.items.length - 1].position : undefined, refetchInterval: 5000 });
  const rows = items.data?.pages.flatMap(page => page.items) ?? [];
  const visibleRows = failuresOnly ? rows.filter(item => item.delivery === 'failed') : rows;
  const invalidate = () => { void qc.invalidateQueries({ queryKey }); void qc.invalidateQueries({ queryKey: ['widget-bridge-contacts'] }); };
  const start = useMutation({ mutationFn: () => {
    requestId.current ||= randomUuid();
    return bridgeRequest<{ batch: { id: string } }>(workspaceId, '/batches', 'POST', { urls, body, ...(provider === 'auto' ? {} : { provider }), ...(auto ? { auto } : {}), clientBatchId: requestId.current });
  }, onSuccess: result => { selectBatch(result.batch.id); setSites(''); requestId.current = null; invalidate(); } });
  const stop = useMutation({ mutationFn: (id: string) => bridgeRequest(workspaceId, `/batches/${id}`, 'DELETE'), onSuccess: invalidate });
  const resume = useMutation({ mutationFn: ({ batch, auto: all }: { batch: BridgeBatch; auto?: boolean }) => bridgeRequest(workspaceId, `/batches/${batch.id}/continue`, 'POST',
    { reviewVersion: batch.review_version, ...(all ? { auto: true } : {}) }), onSuccess: invalidate });
  const active = batches.data?.batches.some(batch => batch.status === 'running' || batch.status === 'paused');
  const blocked = sendBlock?.(provider);
  const error = start.error || stop.error || resume.error || batches.error || items.error;
  return <section className="space-y-4 rounded-xl border p-5">
    <h2 className="font-semibold">{t('widgetBridge.batch.title')}</h2>
    <p className="text-sm text-muted-foreground">{t('widgetBridge.batch.description')}</p>
    <div className="space-y-2"><Label htmlFor="bridge-batch-provider">{t('widgetBridge.lists.sendProvider')}</Label>
      <select id="bridge-batch-provider" className="h-10 w-full rounded-md border bg-background px-3" value={provider} disabled={start.isPending}
        onChange={event => { setProvider(event.target.value as BridgeProvider); requestId.current = null; }}>
        <option value="auto">{t('widgetBridge.lists.allProviders')}</option>
        {bridgeProviders.map(value => <option key={value} value={value}>{bridgeProviderLabel(value, t)}</option>)}
      </select>
    </div>
    <div className="space-y-2"><Label htmlFor="bridge-batch-sites">{t('widgetBridge.batch.sites')}</Label>
      <textarea id="bridge-batch-sites" dir="ltr" data-latin-digits rows={7} maxLength={1024000} className="w-full rounded-md border bg-background p-3 text-sm"
        value={sites} disabled={start.isPending} onChange={event => { setSites(event.target.value); requestId.current = null; }} />
      <p className="text-xs text-muted-foreground">{t('widgetBridge.batch.count')}: {urls.length} / 500</p>
    </div>
    <div className="space-y-2"><Label htmlFor="bridge-batch-body">{t('widgetBridge.batch.message')}</Label>
      <textarea id="bridge-batch-body" rows={4} maxLength={2000} className="w-full rounded-md border bg-background p-3 text-sm"
        value={body} disabled={start.isPending} onChange={event => { setBody(event.target.value); requestId.current = null; }} />
      <p className="text-xs text-muted-foreground">{t('widgetBridge.batch.links')}</p>
    </div>
    <label className="flex items-start gap-2 text-sm">
      <input type="checkbox" className="mt-1" checked={auto} disabled={start.isPending} onChange={event => { setAuto(event.target.checked); requestId.current = null; }} />
      <span><span className="font-medium">{t('widgetBridge.batch.auto')}</span><span className="block text-xs text-muted-foreground">{t('widgetBridge.batch.autoHelp')}</span></span>
    </label>
    {blocked && <p className="text-sm text-muted-foreground">{t(blocked)}</p>}
    <Button disabled={!enabled || !!blocked || active || start.isPending || !urls.length || urls.length>500 || !body.trim()}
      onClick={() => start.mutate()}>{t('widgetBridge.batch.start')}</Button>
    {active && <p className="text-sm text-muted-foreground">{t('widgetBridge.batch.activeNotice')}</p>}
    {error && <p role="alert" className="text-sm text-destructive">{t(!SHIPS_IRAN_KIT && (items.error || batches.error || stop.error) ? 'widgetBridge.outcomes.readError' : 'widgetBridge.batch.error')}</p>}
    <div className="space-y-3">
      {batches.data?.batches.map(batch => <div key={batch.id} className="rounded-lg border p-3">
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="ghost" className="max-w-full truncate" onClick={() => selectBatch(batch.id)}>{batch.body.slice(0,60)}</Button>
          <span className="text-sm">{t(`widgetBridge.batch.${batch.status}`)}</span>
          {batch.round_size >= batch.total && <span className="rounded bg-primary/10 px-1.5 py-0.5 text-xs text-primary">{t(!SHIPS_IRAN_KIT && batch.total === 1 ? 'widgetBridge.single.title' : 'widgetBridge.batch.auto')}</span>}
          {!SHIPS_IRAN_KIT && batch.failed > 0 && <Button type="button" size="sm" variant="outline"
            onClick={() => selectBatch(batch.id, !(selected === batch.id && failuresOnly))}>
            {t(selected === batch.id && failuresOnly ? 'widgetBridge.outcomes.showAll' : 'widgetBridge.outcomes.showFailures')}
          </Button>}
          {batch.status==='paused' && <Button disabled={resume.isPending || !enabled} onClick={() => resume.mutate({ batch, auto: true })}>{t('widgetBridge.batch.continueAuto')}</Button>}
          {batch.status==='paused' && batch.round_size < batch.total && <Button variant="outline" disabled={resume.isPending || !enabled} onClick={() => resume.mutate({ batch })}>{t('widgetBridge.pacing.continue')}</Button>}
          {(batch.status==='running' || batch.status==='paused') && <Button variant="destructive" disabled={stop.isPending} onClick={() => stop.mutate(batch.id)}>{t('widgetBridge.batch.stop')}</Button>}
        </div>
        <p className="text-xs text-muted-foreground">{t('widgetBridge.pacing.roundSize')}: {batch.round_size} · {t('widgetBridge.pacing.interval')}: {batch.interval_seconds}</p>
        {batch.status==='paused' && <p className="my-2 text-sm">{t('widgetBridge.pacing.review')}</p>}
        <p className="text-xs text-muted-foreground">{t('widgetBridge.batch.count')}: {batch.total} · {t('widgetBridge.delivery.sent')}: {batch.sent} · {t('widgetBridge.delivery.queued')}: {batch.pending} · {t('widgetBridge.delivery.failed')}: {batch.failed} · {t('widgetBridge.delivery.uncertain')}: {batch.uncertain} · {t('widgetBridge.batch.skipped')}: {batch.skipped}{(SHIPS_IRAN_KIT || !!batch.clicked) && <> · {t('widgetBridge.batch.clicked')}: {batch.clicked ?? 0}</>}</p>
      </div>)}
    </div>
    {selected && <div key={selected} className="max-h-80 overflow-auto rounded-lg border">
      {failuresOnly && <p role="status" className="sticky top-0 border-b bg-background p-3 text-xs font-medium">
        {items.isPending ? t('widgetBridge.loading') : t('widgetBridge.outcomes.loaded', { count: visibleRows.length, total: rows.length })}
      </p>}
      {visibleRows.map(item => {
        const reason = SHIPS_IRAN_KIT ? (item.error ? 'widgetBridge.batch.review' : null) : deliveryReason(item);
        return <div key={item.position} className="flex flex-wrap justify-between gap-2 border-b p-3 text-xs">
          <span dir="ltr" data-latin-digits className="break-all">{item.position}. {item.url}</span>
          <span>{t((item.delivery==='skipped' ? 'widgetBridge.batch.skipped' : `widgetBridge.delivery.${item.delivery}`) as TranslationKey)}</span>
          {(item.clicks ?? 0)>0 && <span className="rounded bg-emerald-100 px-1.5 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200">{t('widgetBridge.inbox.clicked')} · <span dir="ltr" data-latin-digits>{item.clicks}</span></span>}
          {reason && <span className="basis-full text-muted-foreground">{t(reason)}</span>}
          {!SHIPS_IRAN_KIT && item.delivery === 'failed' && item.error === 'tidio_no_panel' && <TidioCheck url={item.url} />}
        </div>;
      })}
      {items.hasNextPage && <div className="p-2 text-center"><Button variant="ghost" disabled={items.isFetchingNextPage} onClick={() => void items.fetchNextPage()}>{t('widgetBridge.batch.more')}</Button></div>}
    </div>}
  </section>;
}
