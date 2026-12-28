import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/AuthContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Maximize2, Minimize2, MonitorPlay, Square } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { bridgeRequest } from './api';
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';
import { deliveryReason } from './deliveryReason';
import type { BridgeLiveCampaign, BridgeLiveFrame, BridgePreview } from '../../../shared/widgetBridge';

export type LiveData = {
  frame: BridgeLiveFrame | null; campaign?: BridgeLiveCampaign | null; preview?: BridgePreview | null;
};

function RespokLiveView({ frame, preview, updatedAt, failed, children }: {
  frame?: BridgeLiveFrame | null; preview?: BridgePreview | null; updatedAt: number; failed: boolean; children: ReactNode;
}) {
  const { t, locale } = useTranslation();
  const dialog = useRef<HTMLDialogElement>(null);
  const [expanded, setExpanded] = useState(false);
  // A newly shown tab must receive a fresh response before displaying cached frames.
  const [watchingSince, setWatchingSince] = useState(Date.now);
  const [expiredAt, setExpiredAt] = useState<number>();
  const [brokenCapture, setBrokenCapture] = useState<string | null>();
  useEffect(() => {
    const onVisibility = () => { if (!document.hidden) setWatchingSince(Date.now()); };
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, []);
  useEffect(() => {
    // Bound a stalled request locally, using the server's ten-second freshness window.
    const timer = window.setTimeout(() => setExpiredAt(updatedAt), 10_000);
    return () => window.clearTimeout(timer);
  }, [updatedAt]);

  const error = failed || expiredAt === updatedAt;
  const loading = updatedAt < watchingSince;
  const current = !error && !loading && (frame?.live || frame?.step === 'failed' || frame?.step === 'ready') ? frame : null;
  const imageError = !!current?.image && brokenCapture === current.capturedAt;
  const status = error || imageError || loading ? null : current?.live && current.step !== 'failed' && current.step !== 'sent'
    && current.step !== 'ready' && current.step !== 'stopped' && preview?.status !== 'queued'
    ? <span className="flex items-center gap-2 text-xs font-medium text-destructive"><span className="h-2 w-2 rounded-full bg-destructive motion-safe:animate-pulse" />{t('widgetBridge.live.on')}</span>
    : !preview && !current && <span className="text-xs text-muted-foreground">{t('widgetBridge.live.off')}</span>;
  const details = <div role="status" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
    {status}
    {!loading && !error && (preview?.step || current?.step) && <span>{t(`widgetBridge.live.steps.${preview?.step ?? current?.step}` as TranslationKey)}</span>}
    {!loading && !error && (preview?.url || current?.url) && <span dir="ltr" data-latin-digits className="min-w-0 truncate text-muted-foreground" title={preview?.url ?? current?.url ?? ''}>{preview?.url ?? current?.url}</span>}
  </div>;
  const display = <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-lg border bg-muted">
    {error || imageError
      ? <p role="alert" className="p-4 text-center text-sm text-destructive">{t('widgetBridge.live.error')}</p>
      : current?.image
        ? <img src={current.image} alt={t('widgetBridge.live.alt')} className="h-full w-full object-contain" onError={() => setBrokenCapture(current.capturedAt)} />
        : <p role="status" className="p-4 text-center text-sm text-muted-foreground">{t(loading ? 'widgetBridge.loading'
          : preview?.status === 'queued' ? 'widgetBridge.preview.queued'
          : preview?.status === 'running' ? 'widgetBridge.preview.capturing'
          : preview?.status === 'stopped' ? 'widgetBridge.preview.idle'
          : preview ? 'widgetBridge.preview.noFrame'
          : current?.live ? 'widgetBridge.loading' : 'widgetBridge.preview.idle')}</p>}
  </div>;
  const captured = current?.capturedAt && <p className="text-xs text-muted-foreground">{t('widgetBridge.live.captured')}: <time dir="ltr" data-latin-digits dateTime={current.capturedAt}>{new Date(current.capturedAt).toLocaleTimeString(locale)}</time></p>;
  const title = <h2 className="flex items-center gap-2 font-semibold"><MonitorPlay aria-hidden className="h-4 w-4 shrink-0" />{t('widgetBridge.live.title')}</h2>;
  return <section className="min-w-0 space-y-3 rounded-xl border p-4 sm:p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      {title}
      <Button type="button" size="sm" variant="outline" aria-haspopup="dialog"
        onClick={() => { dialog.current?.showModal(); setExpanded(true); }}>
        <Maximize2 aria-hidden className="me-2 h-4 w-4" />{t('widgetBridge.single.expand')}
      </Button>
    </div>
    {!expanded && children}
    {!expanded && details}
    <div className="aspect-video w-full">{!expanded && display}</div>
    {!expanded && captured}
    <p className="text-xs text-muted-foreground">{t('widgetBridge.preview.help')}</p>
    <dialog ref={dialog} aria-label={t('widgetBridge.live.title')} onClose={() => setExpanded(false)}
      onClick={event => { if (event.target === event.currentTarget) event.currentTarget.close(); }}
      className="!m-auto h-[94dvh] max-h-[96dvh] w-[96vw] max-w-[96vw] overflow-hidden rounded-xl border bg-background p-0 text-foreground shadow-xl backdrop:bg-black/75">
      <div className="flex h-full flex-col gap-3 p-3 sm:p-5">
        <div className="flex items-center justify-between gap-2">
          {expanded && title}
          <Button type="button" size="sm" variant="outline" aria-label={t('widgetBridge.single.collapse')} onClick={() => dialog.current?.close()}>
            <Minimize2 aria-hidden className="h-4 w-4" /><span className="ms-2 hidden sm:inline">{t('widgetBridge.single.collapse')}</span>
          </Button>
        </div>
        {expanded && <>{children}{details}<div className="min-h-0 flex-1">{display}</div>{captured}</>}
      </div>
    </dialog>
  </section>;
}

/**
 * What the worker's browser shows right now. Polling only while this panel is
 * on screen is what tells the worker to capture (each read keeps it watching
 * for 20 s), so a hidden tab costs the worker nothing.
 */
export function LivePanel({ workspaceId, active, selection }: {
  workspaceId: string; active: boolean; selection?: { url: string; provider: string } | null;
}) {
  const { t, locale } = useTranslation();
  const { user } = useAuth();
  const live = useQuery({
    queryKey: ['widget-bridge-live', user?.id, workspaceId],
    enabled: active, refetchInterval: SHIPS_IRAN_KIT ? 1500 : 1000, retry: false,
    queryFn: () => bridgeRequest<LiveData>(workspaceId, '/live'),
  });
  const qc = useQueryClient();
  const refresh = () => {
    void qc.invalidateQueries({ queryKey: ['widget-bridge-live', user?.id, workspaceId] });
    void qc.invalidateQueries({ queryKey: ['widget-bridge-batches', user?.id, workspaceId] });
    void qc.invalidateQueries({ queryKey: ['widget-bridge-single', user?.id, workspaceId] });
  };
  const stop = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: (path: string) => bridgeRequest(workspaceId, path, 'DELETE'),
    onSettled: refresh,
  });
  const resume = useMutation({
    retry: false, networkMode: 'always',
    mutationFn: (batch: BridgeLiveCampaign) => bridgeRequest(workspaceId, `/batches/${batch.id}/continue`, 'POST', { reviewVersion: batch.review_version, auto: true }),
    onSettled: refresh,
  });
  const campaign = live.data?.campaign ?? null;
  const preview = campaign ? null : live.data?.preview ?? null;
  const running = preview?.status === 'queued' || preview?.status === 'running';
  const sameSite = !selection || !preview || (selection.url === preview.url && selection.provider === preview.provider);
  const visible = sameSite ? preview : null;
  const reason = visible?.status === 'failed' && deliveryReason({ delivery: 'failed', error: visible.error });
  const stopping = stop.isPending || resume.isPending;
  const testStatus = preview && (running || sameSite) && <div className="space-y-2 rounded-lg border border-primary/30 bg-primary/5 p-3 text-sm">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="font-medium" role="status">{t(!sameSite ? 'widgetBridge.preview.other'
        : preview.status === 'ready' ? 'widgetBridge.preview.ready'
        : preview.status === 'failed' ? 'widgetBridge.preview.failed'
        : preview.status === 'stopped' ? 'widgetBridge.preview.stopped'
        : 'widgetBridge.preview.active')}</p>
      {running && <Button type="button" size="sm" variant="destructive" disabled={stopping}
        onClick={() => stop.mutate(`/previews/${preview.id}`)}>
        <Square aria-hidden className="me-2 h-4 w-4" />{t('widgetBridge.preview.stop')}
      </Button>}
    </div>
    {!sameSite && <bdi dir="ltr" className="block break-all">{preview.url}</bdi>}
    {reason && <p>{t(reason)}</p>}
  </div>;
  const seconds = campaign ? Math.max(0, Math.ceil((new Date(campaign.next_send_at).getTime() - Date.now()) / 1000)) : 0;
  const frame = live.data?.frame;
  const progress = campaign && <div className={`space-y-1 rounded-lg border p-3 text-sm ${campaign.status === 'paused' ? 'border-warning/50 bg-warning/10' : 'bg-muted/40'}`}>
      <p className="text-xs text-muted-foreground">{t('widgetBridge.live.campaign.progress', { done: campaign.done, total: campaign.total, sent: campaign.sent, failed: campaign.failed })}</p>
      {campaign.status === 'paused'
        ? <><p className="font-medium">{t('widgetBridge.live.campaign.paused')}: {t(`widgetBridge.live.campaign.${campaign.state}` as TranslationKey, { url: campaign.last_url ?? '' })}</p>
          <Button size="sm" disabled={stopping || live.isError} onClick={() => {
            if (SHIPS_IRAN_KIT || window.confirm(t('widgetBridge.preview.confirmAuto'))) resume.mutate(campaign);
          }}>{t('widgetBridge.live.campaign.continueAuto')}</Button></>
        : <p>{campaign.state === 'wait' && seconds > 0 ? t('widgetBridge.live.campaign.wait', { seconds }) : t('widgetBridge.live.campaign.next')}</p>}
      {campaign.next_url && <p className="text-xs text-muted-foreground">{t('widgetBridge.live.campaign.nextSite')} ({campaign.next_position}/{campaign.total}): <span dir="ltr" data-latin-digits>{campaign.next_url}</span></p>}
      {!SHIPS_IRAN_KIT && <Button type="button" size="sm" variant="destructive" disabled={stopping}
        onClick={() => stop.mutate(`/batches/${campaign.id}`)}>
        <Square aria-hidden className="me-2 h-4 w-4" />{t('widgetBridge.batch.stop')}
      </Button>}
    </div>;
  if (!SHIPS_IRAN_KIT) return active
    ? <RespokLiveView key={workspaceId} frame={frame && (!selection || frame.url === selection.url)
      && (!preview || (sameSite && frame.url === preview.url && !frame.contactId && preview.status !== 'stopped')) ? frame : null}
      preview={visible} updatedAt={live.dataUpdatedAt} failed={live.isError || live.isPaused}>
      {testStatus}{progress}
      {(resume.error || stop.error) && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.preview.controlError')}</p>}
    </RespokLiveView>
    : null;
  const showing = !!frame?.image && (frame.live || frame.step === 'failed');
  return <section className="space-y-3 rounded-xl border p-5">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h2 className="flex items-center gap-2 font-semibold"><MonitorPlay className="h-4 w-4" />{t('widgetBridge.live.title')}</h2>
      {frame?.live
        ? <span className="flex items-center gap-2 text-xs font-medium text-destructive"><span className="h-2 w-2 animate-pulse rounded-full bg-destructive" />{t('widgetBridge.live.on')}</span>
        : <span className="text-xs text-muted-foreground">{t('widgetBridge.live.off')}</span>}
    </div>
    {frame?.step && <p className="text-sm">{t(`widgetBridge.live.steps.${frame.step}` as TranslationKey)}
      {frame.url && <> · <span dir="ltr" data-latin-digits className="text-muted-foreground">{frame.url}</span></>}</p>}
    {progress}
    <div className="relative aspect-video w-full overflow-hidden rounded-lg border bg-muted">
      {showing
        ? <img src={frame!.image!} alt={t('widgetBridge.live.alt')} className="h-full w-full object-contain" />
        : <p className="absolute inset-0 flex items-center justify-center p-6 text-center text-sm text-muted-foreground">{t('widgetBridge.live.idle')}</p>}
    </div>
    {frame?.capturedAt && <p className="text-xs text-muted-foreground">{t('widgetBridge.live.captured')}: <span dir="ltr" data-latin-digits>{new Date(frame.capturedAt).toLocaleTimeString(locale)}</span></p>}
    <p className="text-xs text-muted-foreground">{t('widgetBridge.live.help')}</p>
    {live.error && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.live.error')}</p>}
  </section>;
}
