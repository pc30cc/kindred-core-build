import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/AuthContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Maximize2, Minimize2, MonitorPlay } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { bridgeRequest } from './api';
import { SHIPS_IRAN_KIT } from '../../../shared/buildBrand';
import type { BridgeLiveCampaign, BridgeLiveFrame } from '../../../shared/widgetBridge';

function RespokLiveView({ frame, updatedAt, failed, children }: {
  frame?: BridgeLiveFrame; updatedAt: number; failed: boolean; children: ReactNode;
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
  const current = !error && !loading && (frame?.live || frame?.step === 'failed') ? frame : null;
  const imageError = !!current?.image && brokenCapture === current.capturedAt;
  const status = error || imageError || loading ? null : current?.live && current.step !== 'failed'
    ? <span className="flex items-center gap-2 text-xs font-medium text-destructive"><span className="h-2 w-2 rounded-full bg-destructive motion-safe:animate-pulse" />{t('widgetBridge.live.on')}</span>
    : <span className="text-xs text-muted-foreground">{t('widgetBridge.live.off')}</span>;
  const details = <div role="status" className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1 text-sm">
    {status}
    {current?.step && <span>{t(`widgetBridge.live.steps.${current.step}` as TranslationKey)}</span>}
    {current?.url && <span dir="ltr" data-latin-digits className="min-w-0 truncate text-muted-foreground" title={current.url}>{current.url}</span>}
  </div>;
  const display = <div className="flex h-full w-full items-center justify-center overflow-hidden rounded-lg border bg-muted">
    {error || imageError
      ? <p role="alert" className="p-4 text-center text-sm text-destructive">{t('widgetBridge.live.error')}</p>
      : current?.image
        ? <img src={current.image} alt={t('widgetBridge.live.alt')} className="h-full w-full object-contain" onError={() => setBrokenCapture(current.capturedAt)} />
        : <p role="status" className="p-4 text-center text-sm text-muted-foreground">{loading || current?.live ? t('widgetBridge.loading') : t('widgetBridge.live.idle')}</p>}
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
    {!error && !loading && children}
    {!expanded && details}
    <div className="aspect-video w-full">{!expanded && display}</div>
    {!expanded && captured}
    <p className="text-xs text-muted-foreground">{t('widgetBridge.live.help')}</p>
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
        {expanded && <>{details}<div className="min-h-0 flex-1">{display}</div>{captured}</>}
      </div>
    </dialog>
  </section>;
}

/**
 * What the worker's browser shows right now. Polling only while this panel is
 * on screen is what tells the worker to capture (each read keeps it watching
 * for 20 s), so a hidden tab costs the worker nothing.
 */
export function LivePanel({ workspaceId, active }: { workspaceId: string; active: boolean }) {
  const { t, locale } = useTranslation();
  const { user } = useAuth();
  const live = useQuery({
    queryKey: ['widget-bridge-live', user?.id, workspaceId],
    enabled: active, refetchInterval: 1500, retry: false,
    queryFn: () => bridgeRequest<{ frame: BridgeLiveFrame; campaign?: BridgeLiveCampaign | null }>(workspaceId, '/live'),
  });
  const qc = useQueryClient();
  const resume = useMutation({
    mutationFn: (batch: BridgeLiveCampaign) => bridgeRequest(workspaceId, `/batches/${batch.id}/continue`, 'POST', { reviewVersion: batch.review_version, auto: true }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey: ['widget-bridge-live'] }); void qc.invalidateQueries({ queryKey: ['widget-bridge-batches'] }); },
  });
  const campaign = live.data?.campaign ?? null;
  const seconds = campaign ? Math.max(0, Math.ceil((new Date(campaign.next_send_at).getTime() - Date.now()) / 1000)) : 0;
  const frame = live.data?.frame;
  const progress = campaign && <div className={`space-y-1 rounded-lg border p-3 text-sm ${campaign.status === 'paused' ? 'border-warning/50 bg-warning/10' : 'bg-muted/40'}`}>
      <p className="text-xs text-muted-foreground">{t('widgetBridge.live.campaign.progress', { done: campaign.done, total: campaign.total, sent: campaign.sent, failed: campaign.failed })}</p>
      {campaign.status === 'paused'
        ? <><p className="font-medium">{t('widgetBridge.live.campaign.paused')}: {t(`widgetBridge.live.campaign.${campaign.state}` as TranslationKey, { url: campaign.last_url ?? '' })}</p>
          <Button size="sm" disabled={resume.isPending} onClick={() => resume.mutate(campaign)}>{t('widgetBridge.live.campaign.continueAuto')}</Button></>
        : <p>{campaign.state === 'wait' && seconds > 0 ? t('widgetBridge.live.campaign.wait', { seconds }) : t('widgetBridge.live.campaign.next')}</p>}
      {campaign.next_url && <p className="text-xs text-muted-foreground">{t('widgetBridge.live.campaign.nextSite')} ({campaign.next_position}/{campaign.total}): <span dir="ltr" data-latin-digits>{campaign.next_url}</span></p>}
    </div>;
  if (!SHIPS_IRAN_KIT) return active
    ? <RespokLiveView key={workspaceId} frame={frame} updatedAt={live.dataUpdatedAt} failed={live.isError || live.isPaused}>{progress}</RespokLiveView>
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
