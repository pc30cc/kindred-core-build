import { useEffect, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, MonitorPlay, Play, Send, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Label } from '@/components/ui/label';
import { useAuth } from '@/features/auth/AuthContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { randomUuid } from '@/lib/uuid';
import { bridgeRequest, type BridgeSettings } from './api';
import { bridgeProviderLabel } from './providerLabel';
import { deliveryReason } from './deliveryReason';
import { TidioCheck } from './TidioCheck';
import { isInternationalBridgeProvider, type BridgeBatch, type BridgeBatchItem, type BridgeAllowedProvider, type BridgePreview } from '../../../shared/widgetBridge';
import type { LiveData } from './LivePanel';

export interface SingleSiteDraft {
  url: string;
  provider: BridgeAllowedProvider;
  body: string;
}

function validTarget(value: string) {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port && !/\s/.test(value);
  } catch { return false; }
}

const pending = (item?: BridgeBatchItem) => !item || ['queued', 'preparing', 'dispatching'].includes(item.delivery);

export function SingleSitePanel({ workspaceId, draft, settings, dirty, onSettings, onBack, onWatch }: {
  workspaceId: string; draft: SingleSiteDraft; settings: BridgeSettings; dirty: boolean;
  onSettings: () => void; onBack: () => void; onWatch: () => void;
}) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const qc = useQueryClient();
  const [body, setBody] = useState(draft.body);
  const requestId = useRef<string | null>(null);
  const testId = useRef<string | null>(null);
  const locked = useRef(false);
  const liveKey = ['widget-bridge-live', user?.id, workspaceId];
  // Observe the viewer's single poll without starting another timer on hidden tabs.
  const live = useQuery<LiveData>({
    queryKey: liveKey, enabled: false, queryFn: () => bridgeRequest<LiveData>(workspaceId, '/live'),
  });
  const preview = live.data?.preview;
  const testing = preview?.status === 'queued' || preview?.status === 'running';
  const key = ['widget-bridge-batches', user?.id, workspaceId];
  const batches = useQuery({
    queryKey: key, queryFn: () => bridgeRequest<{ batches: BridgeBatch[] }>(workspaceId, '/batches'),
    refetchInterval: 5000,
  });
  const active = batches.data?.batches.some(batch => batch.status === 'running' || batch.status === 'paused');
  const blocked = dirty ? 'widgetBridge.single.unsaved' : !settings.enabled ? 'widgetBridge.single.off'
    : !settings.allowedProviders.includes(draft.provider) ? 'widgetBridge.single.disallowed' : null;
  const valid = validTarget(draft.url) && isInternationalBridgeProvider(draft.provider);
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: key });
    void qc.invalidateQueries({ queryKey: ['widget-bridge-contacts', user?.id, workspaceId] });
    void qc.invalidateQueries({ queryKey: ['widget-bridge-directory', user?.id, workspaceId] });
  };
  const register = async () => {
    const current = await qc.fetchQuery({
      queryKey: liveKey, staleTime: 0, retry: false, networkMode: 'always',
      queryFn: () => bridgeRequest<LiveData>(workspaceId, '/live'),
    });
    if (current.campaign) throw new Error('active_batch');
    if (current.preview?.status === 'queued' || current.preview?.status === 'running') throw new Error('preview_conflict');
  };
  const test = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async () => {
      await register();
      testId.current ||= randomUuid();
      // The test never includes the message, visitor profile or a send flag.
      return bridgeRequest<{ preview: BridgePreview }>(workspaceId, '/previews', 'POST', {
        url: draft.url, provider: draft.provider, clientPreviewId: testId.current,
      });
    },
    onSuccess: async ({ preview }) => {
      testId.current = null;
      await qc.cancelQueries({ queryKey: liveKey });
      qc.setQueryData<LiveData>(liveKey, { preview, frame: null });
      onWatch();
    },
    onSettled: () => {
      locked.current = false;
      void qc.invalidateQueries({ queryKey: liveKey });
    },
  });
  const send = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: async () => {
      // Register the viewer before the worker can pick up this one URL.
      await register();
      requestId.current ||= randomUuid();
      return bridgeRequest<{ batch: { id: string } }>(workspaceId, '/batches', 'POST', {
        urls: [draft.url], provider: draft.provider, body: body.trim(), auto: false, clientBatchId: requestId.current,
      });
    },
    onSuccess: async () => {
      await qc.cancelQueries({ queryKey: liveKey });
      qc.setQueryData<LiveData>(liveKey, { frame: null });
      void qc.invalidateQueries({ queryKey: liveKey });
      refresh(); onWatch();
    },
    onError: () => { locked.current = false; refresh(); },
  });
  const id = send.data?.batch.id;
  const detail = useQuery({
    queryKey: ['widget-bridge-single', user?.id, workspaceId, id], enabled: !!id,
    queryFn: () => bridgeRequest<{ items: BridgeBatchItem[] }>(workspaceId, `/batches/${id}?offset=0`),
    refetchInterval: query => pending(query.state.data?.items[0]) ? 1500 : false,
  });
  const item = detail.data?.items[0];
  const reason = item && deliveryReason(item);
  const done = !pending(item);
  useEffect(() => {
    if (done) {
      locked.current = false;
      void qc.invalidateQueries({ queryKey: ['widget-bridge-directory', user?.id, workspaceId] });
    }
  }, [done, qc, user?.id, workspaceId]);
  const stop = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: () => bridgeRequest(workspaceId, `/batches/${id}`, 'DELETE'),
    onSuccess: () => { refresh(); void detail.refetch(); void qc.invalidateQueries({ queryKey: liveKey }); },
  });
  const canStart = !blocked && valid && batches.isSuccess && !active && !testing && !test.isPending && !send.isPending;
  const ready = canStart && !!body.trim() && body.length <= 2000 && !id;
  const canTest = canStart && (!id || done);
  const conflict = test.error?.message === 'preview_conflict' || send.error?.message === 'preview_conflict';
  return <section className="min-w-0 space-y-4 rounded-xl border p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="font-semibold">{t('widgetBridge.single.title')}</h2>
      <Button type="button" size="sm" variant="ghost" disabled={test.isPending || send.isPending} onClick={onBack}>
        <ArrowLeft aria-hidden className="me-2 h-4 w-4 rtl:rotate-180" />{t('widgetBridge.tabs.lists')}
      </Button>
    </div>
    <div className="space-y-1 rounded-lg bg-muted p-3 text-sm">
      <span className="font-medium">{bridgeProviderLabel(draft.provider, t)}</span>
      <p dir="ltr" data-latin-digits className="break-all">{draft.url}</p>
      {draft.provider === 'tidio' && !send.isPending && (!id ||
        (item?.delivery === 'failed' && item.error === 'tidio_no_panel')) && <TidioCheck url={draft.url} />}
    </div>
    <div className="flex flex-wrap items-center gap-3 rounded-lg border border-primary/30 bg-primary/5 p-3">
      <Button type="button" variant="outline" disabled={!canTest} onClick={() => {
        if (canTest && !locked.current) { locked.current = true; test.mutate(); }
      }}>
        <Play aria-hidden className="me-2 h-4 w-4" />{t(test.isPending ? 'widgetBridge.preview.starting' : 'widgetBridge.preview.test')}
      </Button>
      <p className="min-w-0 flex-1 basis-44 text-xs text-muted-foreground">{t(testing ? 'widgetBridge.preview.busy' : 'widgetBridge.preview.hint')}</p>
    </div>
    <div className="space-y-2">
      <Label htmlFor="bridge-single-body">{t('widgetBridge.single.message')}</Label>
      <textarea id="bridge-single-body" rows={5} maxLength={2000} className="w-full rounded-md border bg-background p-3 text-sm"
        value={body} disabled={send.isPending || !!id}
        onChange={event => { setBody(event.target.value); requestId.current = null; send.reset(); }} />
      <p className="text-xs text-muted-foreground">{t('widgetBridge.single.hint')}</p>
    </div>
    {!id && blocked && <div className="flex flex-wrap items-center gap-2 rounded-lg border p-3 text-sm">
      <span className="min-w-0 flex-1 basis-44">{t(blocked)}</span>
      <Button type="button" size="sm" variant="outline" onClick={onSettings}>{t('widgetBridge.single.settings')}</Button>
    </div>}
    {!valid && <p role="alert">{t('widgetBridge.errors.public_https_required')}</p>}
    {!id && (active || send.error?.message === 'active_batch' || test.error?.message === 'active_batch') && <p role="status" className="text-sm">{t('widgetBridge.batch.activeNotice')}</p>}
    {id && <div className="rounded-lg border bg-primary/5 p-3 text-sm font-medium" role="status">
      {!item ? t('widgetBridge.loading') : t((item.delivery === 'skipped' ? 'widgetBridge.batch.skipped' : `widgetBridge.delivery.${item.delivery}`) as TranslationKey)}
      {reason && <p className="mt-1 text-xs text-muted-foreground">{t(reason)}</p>}
    </div>}
    <div className="flex flex-wrap gap-2">
      {!id && <Button type="button" disabled={!ready} onClick={() => {
        if (ready && !locked.current) { locked.current = true; test.reset(); send.mutate(); }
      }}><Send aria-hidden className="me-2 h-4 w-4" />{send.isPending ? t('widgetBridge.loading') : t('widgetBridge.single.send')}</Button>}
      {id && !done && item?.delivery !== 'dispatching' && <Button type="button" variant="destructive"
        disabled={stop.isPending || stop.isSuccess} onClick={() => stop.mutate()}>
        <Square aria-hidden className="me-2 h-4 w-4" />{t('widgetBridge.batch.stop')}
      </Button>}
      <Button type="button" variant="outline" onClick={onWatch}>
        <MonitorPlay aria-hidden className="me-2 h-4 w-4" />{t('widgetBridge.single.watch')}
      </Button>
    </div>
    {conflict && !testing && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.preview.conflict')}</p>}
    {test.error && !conflict && test.error.message !== 'active_batch' && <p role="alert" className="text-sm text-destructive">
      {t(test.error.message === 'public_https_required' ? 'widgetBridge.errors.public_https_required' : 'widgetBridge.preview.error')}
    </p>}
    {send.error && !conflict && send.error.message !== 'active_batch' && <p role="alert" className="text-sm text-destructive">
      {t(requestId.current ? 'widgetBridge.single.error' : 'widgetBridge.live.error')}
    </p>}
    {(batches.error || detail.error || stop.error) && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.outcomes.readError')}</p>}
  </section>;
}
