import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/AuthContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { MonitorPlay } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { bridgeRequest } from './api';
import type { BridgeLiveCampaign, BridgeLiveFrame } from '../../../shared/widgetBridge';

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
    {campaign && <div className={`space-y-1 rounded-lg border p-3 text-sm ${campaign.status === 'paused' ? 'border-warning/50 bg-warning/10' : 'bg-muted/40'}`}>
      <p className="text-xs text-muted-foreground">{t('widgetBridge.live.campaign.progress', { done: campaign.done, total: campaign.total, sent: campaign.sent, failed: campaign.failed })}</p>
      {campaign.status === 'paused'
        ? <><p className="font-medium">{t('widgetBridge.live.campaign.paused')}: {t(`widgetBridge.live.campaign.${campaign.state}` as TranslationKey, { url: campaign.last_url ?? '' })}</p>
          <Button size="sm" disabled={resume.isPending} onClick={() => resume.mutate(campaign)}>{t('widgetBridge.live.campaign.continueAuto')}</Button></>
        : <p>{campaign.state === 'wait' && seconds > 0 ? t('widgetBridge.live.campaign.wait', { seconds }) : t('widgetBridge.live.campaign.next')}</p>}
      {campaign.next_url && <p className="text-xs text-muted-foreground">{t('widgetBridge.live.campaign.nextSite')} ({campaign.next_position}/{campaign.total}): <span dir="ltr" data-latin-digits>{campaign.next_url}</span></p>}
    </div>}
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
