import { useRef, useState } from 'react';
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/AuthContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { randomUuid } from '@/lib/uuid';
import { bridgeRequest } from './api';
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';
import type { SingleSiteDraft } from './SingleSitePanel';
import { isInternationalBridgeProvider, isInternationalBridgeDirectory, bridgeDirectoryFilters, type BridgeBatchDraft, type BridgeDirectoryFilter, type BridgeDirectoryList, type BridgeDirectorySite } from '../../../shared/widgetBridge';

/**
 * Imported directories (e.g. Enamad), one list per widget found on each site,
 * with each site's send state in this workspace. Reading never sends: the
 * prepare button only fills the batch draft, which the Super Admin starts.
 */
export function DirectoryPanel({ workspaceId, onPrepare, onStarted, onReview, sendBlock }: {
  workspaceId: string; onPrepare: (draft: BridgeBatchDraft) => void; onStarted?: () => void;
  onReview?: (draft: SingleSiteDraft) => void; sendBlock?: (provider: SingleSiteDraft['provider']) => TranslationKey | null;
}) {
  const { t, locale } = useTranslation();
  const { user } = useAuth();
  const lists = useQuery({
    queryKey: ['widget-bridge-directory', user?.id, workspaceId],
    queryFn: () => bridgeRequest<{ lists: BridgeDirectoryList[] }>(workspaceId, '/directory'),
    refetchInterval: 15000,
  });
  const [picked, setPicked] = useState('');
  const [status, setStatus] = useState<BridgeDirectoryFilter>('all');
  const [search, setSearch] = useState('');
  const [count, setCount] = useState(20);
  const visibleLists = (lists.data?.lists ?? []).filter(entry => SHIPS_IRAN_KIT || isInternationalBridgeDirectory(entry.key));
  const list = visibleLists.find(value => value.key === picked) || visibleLists[0];
  const q = search.trim().toLowerCase().replace(/[^a-z0-9.-]/g, '');
  const sites = useInfiniteQuery({
    queryKey: ['widget-bridge-directory', user?.id, workspaceId, list?.key, status, q],
    enabled: !!list, refetchInterval: 15000, initialPageParam: 0,
    queryFn: ({ pageParam }) => bridgeRequest<{ sites: BridgeDirectorySite[]; total: number; hasMore: boolean }>(workspaceId,
      `/directory/${list!.key}?status=${status}&offset=${pageParam}${q ? `&q=${encodeURIComponent(q)}` : ''}`),
    getNextPageParam: (page, pages) => page.hasMore ? pages.length * 100 : undefined,
  });
  const qc = useQueryClient();
  const [bodies, setBodies] = useState<Record<string, string>>({});
  const body = list ? bodies[list.key] ?? list.body ?? '' : '';
  const saveBody = useMutation({
    mutationFn: (input: { key: string; body: string }) => bridgeRequest<{ body: string | null }>(workspaceId, `/directory/${input.key}/message`, 'PUT', { body: input.body }),
    onSuccess: (_result, input) => {
      setBodies(old => { const next = { ...old }; delete next[input.key]; return next; });
      void qc.invalidateQueries({ queryKey: ['widget-bridge-directory', user?.id, workspaceId] });
    },
  });
  const bodyDirty = !!list && bodies[list.key] !== undefined && bodies[list.key] !== (list.body ?? '');
  const prepare = useMutation({
    mutationFn: () => bridgeRequest<{ draft: BridgeBatchDraft }>(workspaceId, `/directory/${list!.key}/next?limit=${count}`),
    onSuccess: result => onPrepare(result.draft),
  });
  // A whole list in one automatic campaign: every site not messaged yet, or
  // every site whose last send failed. One request id per click, kept for its
  // own list and mode until that click is answered: a retry after a lost
  // answer never starts a second campaign, and another list never reads this one's.
  const sendIds = useRef(new Map<string, string>());
  const send = useMutation({
    mutationFn: ({ key, mode }: { key: string; mode: 'new' | 'failed' }) => {
      const clientBatchId = sendIds.current.get(`${key}:${mode}`) ?? randomUuid();
      sendIds.current.set(`${key}:${mode}`, clientBatchId);
      return bridgeRequest<{ batch: { id: string }; count: number }>(workspaceId, `/directory/${key}/send`, 'POST', { mode, clientBatchId });
    },
    onSuccess: (_result, { key, mode }) => {
      sendIds.current.delete(`${key}:${mode}`);
      void qc.invalidateQueries({ queryKey: ['widget-bridge-directory'] });
      void qc.invalidateQueries({ queryKey: ['widget-bridge-batches'] });
      void qc.invalidateQueries({ queryKey: ['widget-bridge-contacts'] });
      onStarted?.();
    },
  });
  const number = (value: number) => value.toLocaleString(locale);
  const rows = sites.data?.pages.flatMap(page => page.sites) || [];
  const provider = list?.provider;
  const singleProvider = !SHIPS_IRAN_KIT && provider && provider === list.key && isInternationalBridgeProvider(provider) ? provider : null;
  const adapter = SHIPS_IRAN_KIT ? provider : singleProvider;
  const blocked = adapter && sendBlock?.(adapter);
  const stateOf = (site: BridgeDirectorySite): TranslationKey => site.replied ? 'widgetBridge.directory.replied'
    : site.last_delivery ? `widgetBridge.delivery.${site.last_delivery}` as TranslationKey : 'widgetBridge.directory.new';
  return <section className="space-y-4 rounded-xl border p-5">
    <h2 className="font-semibold">{t('widgetBridge.directory.title')}</h2>
    <p className="text-sm text-muted-foreground">{t('widgetBridge.directory.help')}</p>
    {lists.error && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.directory.error')}</p>}
    {lists.data && !visibleLists.length && <p className="text-sm text-muted-foreground">{t('widgetBridge.directory.empty')}</p>}
    {list && <>
      <div className="grid gap-4 sm:grid-cols-3">
        <div className="space-y-2 sm:col-span-2"><Label htmlFor="bridge-directory-list">{t('widgetBridge.directory.list')}</Label>
          <select id="bridge-directory-list" className="h-10 w-full rounded-md border bg-background px-3" value={list.key} disabled={send.isPending}
            onChange={event => { setPicked(event.target.value); prepare.reset(); send.reset(); }}>
            {visibleLists.map(value => <option key={value.key} value={value.key}>
              {value.label} · {number(value.total)} · {t('widgetBridge.directory.messaged')}: {number(value.messaged)}
            </option>)}
          </select></div>
        <div className="space-y-2"><Label htmlFor="bridge-directory-status">{t('widgetBridge.directory.filter')}</Label>
          <select id="bridge-directory-status" className="h-10 w-full rounded-md border bg-background px-3" value={status}
            onChange={event => setStatus(event.target.value as BridgeDirectoryFilter)}>
            {bridgeDirectoryFilters.map(value => <option key={value} value={value}>{t(`widgetBridge.directory.filters.${value}`)}</option>)}
          </select></div>
      </div>
      <p className="text-sm">{t('widgetBridge.directory.total')}: {number(list.total)} · {t('widgetBridge.directory.messaged')}: {number(list.messaged)} · {t('widgetBridge.directory.filters.new')}: {number(list.total - list.messaged)} · {t('widgetBridge.directory.failed')}: {number(list.failed ?? 0)}</p>
      <div className="space-y-2"><Label htmlFor="bridge-directory-search">{t('widgetBridge.directory.search')}</Label>
        <Input id="bridge-directory-search" dir="ltr" data-latin-digits value={search} maxLength={100} onChange={event => setSearch(event.target.value)} /></div>
      {!SHIPS_IRAN_KIT && !adapter && <p className="text-sm text-muted-foreground">{t('widgetBridge.directory.noAdapter')}</p>}
      <div className="max-h-96 overflow-auto rounded-lg border">
        {rows.map(site => <div key={site.domain} className="flex flex-wrap items-center justify-between gap-2 border-b p-3 text-sm">
          <span dir="ltr" data-latin-digits className="min-w-0 flex-1 basis-32 truncate" title={site.domain}>{site.domain}</span>
          <span className="text-xs text-muted-foreground">{t(stateOf(site))}
            {site.clicks>0 && <> · <span className="text-emerald-700 dark:text-emerald-300">{t('widgetBridge.directory.clicked')}</span></>}
            {site.last_message_at && <> · <span dir="ltr" data-latin-digits>{new Date(site.last_message_at).toLocaleString(locale)}</span></>}</span>
          {singleProvider && onReview && <Button type="button" size="sm" variant="outline" disabled={send.isPending}
            onClick={() => onReview({ url: site.url, provider: singleProvider, body })}>
            {t('widgetBridge.single.review')}<span className="sr-only"> {site.domain}</span>
          </Button>}
        </div>)}
        {sites.data && !rows.length && <p className="p-3 text-sm text-muted-foreground">{t('widgetBridge.directory.none')}</p>}
      </div>
      {sites.data && <p className="text-xs text-muted-foreground">{t('widgetBridge.directory.shown')}: {number(rows.length)} / {number(sites.data.pages[0]?.total ?? 0)}</p>}
      {sites.hasNextPage && <Button variant="outline" disabled={sites.isFetchingNextPage} onClick={() => void sites.fetchNextPage()}>{t('widgetBridge.moreSites')}</Button>}
      <div className="space-y-2"><Label htmlFor="bridge-directory-body">{t('widgetBridge.directory.body')}</Label>
        <textarea id="bridge-directory-body" rows={8} maxLength={2000} className="w-full rounded-md border bg-background p-3 text-sm"
          value={body} disabled={saveBody.isPending}
          onChange={event => { saveBody.reset(); setBodies(old => ({ ...old, [list.key]: event.target.value })); }} />
        <p className="text-xs text-muted-foreground">{t('widgetBridge.directory.bodyHelp')} · {body.length} / 2000</p>
        <Button variant="outline" disabled={saveBody.isPending || !bodyDirty} onClick={() => saveBody.mutate({ key: list.key, body })}>{t('widgetBridge.directory.saveBody')}</Button>
        {saveBody.isSuccess && <p role="status" className="text-sm">{t('widgetBridge.directory.bodySaved')}</p>}
        {saveBody.error && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.directory.error')}</p>}
      </div>
      {adapter && <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3">
        <p className="text-xs text-muted-foreground">{t(blocked || 'widgetBridge.directory.sendHelp')}</p>
        <div className="flex flex-wrap gap-3">
          <Button disabled={!!blocked || send.isPending || bodyDirty || !list.body || list.total === list.messaged} onClick={() => send.mutate({ key: list.key, mode: 'new' })}>
            {t('widgetBridge.directory.sendAll', { count: number(list.total - list.messaged) })}</Button>
          <Button variant="outline" disabled={!!blocked || send.isPending || bodyDirty || !list.body || !list.failed} onClick={() => send.mutate({ key: list.key, mode: 'failed' })}>
            {t('widgetBridge.directory.resendFailed', { count: number(list.failed ?? 0) })}</Button>
        </div>
        {send.isSuccess && <p role="status" className="text-sm">{t('widgetBridge.directory.sendStarted', { count: number(send.data.count) })}</p>}
        {send.error && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.directory.sendError')}</p>}
      </div>}
      {adapter ? <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-2"><Label htmlFor="bridge-directory-count">{t('widgetBridge.directory.count')}</Label>
          <Input id="bridge-directory-count" type="number" min={1} max={500} className="w-32" value={count}
            onChange={event => setCount(Number(event.target.value))} /></div>
        <Button variant="outline" disabled={prepare.isPending || bodyDirty || !Number.isInteger(count) || count < 1 || count > 500 || list.total === list.messaged}
          onClick={() => prepare.mutate()}>{t('widgetBridge.directory.prepare')}</Button>
      </div> : SHIPS_IRAN_KIT && <p className="text-sm text-muted-foreground">{t('widgetBridge.directory.noAdapter')}</p>}
      <p className="text-xs text-muted-foreground">{t('widgetBridge.directory.review')}</p>
      {prepare.isSuccess && <p role="status" className="text-sm">{t('widgetBridge.directory.prepared')}: {number(prepare.data.draft.urls.length)}</p>}
      {(sites.error || prepare.error) && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.directory.error')}</p>}
    </>}
  </section>;
}
