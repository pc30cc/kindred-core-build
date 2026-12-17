import { useQuery } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/AuthContext';
import { useTranslation, type TranslationKey } from '@/i18n';
import { MonitorPlay } from 'lucide-react';
import { bridgeRequest } from './api';
import type { BridgeLiveFrame } from '../../../shared/widgetBridge';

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
    queryFn: () => bridgeRequest<{ frame: BridgeLiveFrame }>(workspaceId, '/live'),
  });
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
