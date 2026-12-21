import { useEffect, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { bridgeRequest } from './api';
import { bridgeEgressRoutes, type BridgeEgressRoute, type BridgeRouteState } from '../../../shared/widgetBridge';

/**
 * Where the sending browser's connections leave from (owner, 2026-12-21):
 * this server, the Iran server or the owner's Mac. The browser is the
 * server's in every case; changing the route stops no campaign.
 */
export function RoutePanel({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const queryKey = ['widget-bridge-route', workspaceId];
  const state = useQuery({ queryKey, queryFn: () => bridgeRequest<BridgeRouteState>(workspaceId, '/route'), refetchInterval: 10000 });
  const [choice, setChoice] = useState<BridgeEgressRoute>('auto');
  const current = state.data?.route ?? 'auto';
  useEffect(() => { setChoice(current); }, [current]);
  const save = useMutation({
    mutationFn: () => bridgeRequest(workspaceId, '/route', 'PUT', { route: choice }),
    onSuccess: () => { void qc.invalidateQueries({ queryKey }); },
  });
  const status = (route: BridgeEgressRoute) => {
    if (route === 'auto' || !state.data?.available) return null;
    const up = state.data.available[route] === true;
    return <span className={up ? 'text-success' : 'text-muted-foreground'}>{up ? t('widgetBridge.route.connected') : t('widgetBridge.route.notConnected')}</span>;
  };
  return <fieldset className="space-y-3 rounded-xl border p-5" data-testid="bridge-route">
    <legend className="px-1 font-semibold">{t('widgetBridge.route.title')}</legend>
    <p className="text-xs text-muted-foreground">{t('widgetBridge.route.help')}</p>
    {bridgeEgressRoutes.map(route => <label key={route} className="flex items-start gap-2 text-sm">
      <input type="radio" name="bridge-route" className="mt-1" value={route} checked={choice === route} onChange={() => setChoice(route)} />
      <span><span className="font-medium">{t(`widgetBridge.route.${route}`)}</span> {status(route)}
        <span className="block text-xs text-muted-foreground">{t(`widgetBridge.route.${route}Help`)}</span></span>
    </label>)}
    <Button size="sm" disabled={save.isPending || !state.data || choice === current} onClick={() => save.mutate()}>{t('widgetBridge.route.save')}</Button>
    {save.isSuccess && choice === current && <p role="status" className="text-sm text-success">{t('widgetBridge.route.saved')}</p>}
    {(save.error || state.error) && <p role="alert" className="text-sm text-destructive">{t('widgetBridge.route.error')}</p>}
  </fieldset>;
}
