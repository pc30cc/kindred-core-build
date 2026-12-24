/**
 * Phase 8C — Workspace call channel settings.
 *
 * Each toggle is bounded by the corresponding global gate. If the global
 * gate is off, the workspace toggle is disabled and shows a hint.
 * Effective state (global AND workspace) is summarised at the bottom so
 * admins can verify what visitors actually see.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Separator } from '@/components/ui/separator';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Loader2, Phone, Video } from 'lucide-react';
import {
  fetchWorkspaceCallSettings,
  updateWorkspaceCallSettings,
  type WorkspaceCallSettingsResponse,
  type WorkspaceCallOverrides,
} from '@/lib/workspace-calls-api';
import { useToast } from '@/hooks/use-toast';
import { settingsErrorMessage } from '@/lib/settingsErrors';

interface CallToggleRow {
  key: keyof WorkspaceCallOverrides;
  globalKey: keyof WorkspaceCallSettingsResponse['global_gates'];
}

const ROWS: CallToggleRow[] = [
  { key: 'voice_calls_enabled', globalKey: 'voice_calls_enabled_global' },
  { key: 'video_calls_enabled', globalKey: 'video_calls_enabled_global' },
  { key: 'call_queue_enabled', globalKey: 'call_queue_enabled_global' },
  { key: 'call_recording_enabled', globalKey: 'call_recording_enabled_global' },
  { key: 'visitor_initiated_audio_enabled', globalKey: 'visitor_initiated_audio_enabled_global' },
  { key: 'visitor_initiated_video_enabled', globalKey: 'visitor_initiated_video_enabled_global' },
];

export function WorkspaceCallSettingsCard({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const { toast } = useToast();
  const [data, setData] = useState<WorkspaceCallSettingsResponse | null>(null);
  const [saving, setSaving] = useState<string | null>(null);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<unknown>(null);
  const loadId = useRef(0);

  const load = useCallback(async () => {
    // Another workspace's settings never stay on screen while this one's load.
    const id = ++loadId.current;
    const isCurrent = () => loadId.current === id;
    setData(null);
    setSaving(null);
    setLoadError(null);
    setLoading(true);
    try {
      const next = await fetchWorkspaceCallSettings(workspaceId);
      if (isCurrent()) setData(next);
    } catch (e) {
      if (!isCurrent()) return;
      setLoadError(e);
    } finally {
      if (isCurrent()) setLoading(false);
    }
  }, [workspaceId]);

  useEffect(() => { void load(); }, [load]);

  async function toggle(row: CallToggleRow, value: boolean) {
    if (!data) return;
    // What comes back belongs to what the card shows now, not to a workspace opened since.
    const shown = loadId.current;
    setSaving(row.key);
    const prev = data.overrides[row.key];
    setData({ ...data, overrides: { ...data.overrides, [row.key]: value } });
    try {
      const r = await updateWorkspaceCallSettings(workspaceId, { [row.key]: value } as Partial<WorkspaceCallOverrides>);
      if (loadId.current === shown) setData(prev2 => prev2 ? { ...prev2, overrides: r.overrides, effective: r.effective } : prev2);
    } catch (e) {
      if (loadId.current === shown) setData(d => d && ({ ...d, overrides: { ...d.overrides, [row.key]: prev } }));
      toast({ title: t('settings.providersPage.saveFailed'), description: settingsErrorMessage(e, t), variant: 'destructive' });
    } finally {
      if (loadId.current === shown) setSaving(null);
    }
  }

  if (!loading && !data) {
    return (
      <Card>
        <CardContent className="flex flex-wrap items-center justify-between gap-3 p-4">
          <div role="alert" className="min-w-0">
            <p className="text-sm text-destructive">{t('settings.providersPage.calls.loadFailed')}</p>
            <p className="text-xs text-muted-foreground break-words">{settingsErrorMessage(loadError, t)}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => void load()}>{t('common.retry')}</Button>
        </CardContent>
      </Card>
    );
  }

  if (loading || !data) {
    return (
      <Card>
        <CardContent className="flex items-center justify-center py-12">
          <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
        </CardContent>
      </Card>
    );
  }

  const masterDisabled = !data.global_gates.enabled;

  return (
    <div className="space-y-4">
      <Card>
        <CardHeader>
          <CardTitle className="flex items-center gap-2">
            <Phone className="h-5 w-5" /> {t('settings.providersPage.calls.title')}
          </CardTitle>
          <CardDescription>
            {t('settings.providersPage.calls.description')}
          </CardDescription>
        </CardHeader>
        <CardContent className="space-y-1">
          {masterDisabled && (
            <div className="rounded-md border border-warning/30 bg-warning/5 px-3 py-2 text-[12px] text-warning mb-3">
              {t('settings.providersPage.calls.platformDisabled')}
            </div>
          )}
          {ROWS.map((row) => {
            const globalOn = !!data.global_gates[row.globalKey];
            const wsValue = !!data.overrides[row.key];
            const disabled = !globalOn || saving === row.key;
            return (
              <div key={row.key} className="flex items-start justify-between gap-3 py-2">
                <div className="flex-1 min-w-0">
                  <Label className="text-sm flex items-center gap-2">
                    {t(`settings.providersPage.calls.rows.${row.key}.label` as TranslationKey)}
                    {!globalOn && <Badge variant="outline" className="text-[9px]">{t('settings.providersPage.calls.platformOff')}</Badge>}
                  </Label>
                  <p className="text-xs text-muted-foreground">{t(`settings.providersPage.calls.rows.${row.key}.hint` as TranslationKey)}</p>
                </div>
                <Switch aria-label={t(`settings.providersPage.calls.rows.${row.key}.label` as TranslationKey)} checked={wsValue && globalOn} disabled={disabled} onCheckedChange={(v) => void toggle(row, v)} />
              </div>
            );
          })}

          <Separator className="my-3" />

          <div className="flex items-center justify-between gap-3 py-2">
            <div className="flex-1 min-w-0">
              <Label className="text-sm" htmlFor="call-video-quality">{t('settings.providersPage.calls.quality')}</Label>
              <p className="text-xs text-muted-foreground">
                {t('settings.providersPage.calls.qualityHint')}
              </p>
            </div>
            <Select
              value={data.overrides.default_video_quality || 'auto'}
              onValueChange={(v) => {
                const shown = loadId.current;
                setSaving('default_video_quality');
                const prev = data.overrides.default_video_quality;
                setData({ ...data, overrides: { ...data.overrides, default_video_quality: v as WorkspaceCallOverrides['default_video_quality'] } });
                updateWorkspaceCallSettings(workspaceId, { default_video_quality: v as WorkspaceCallOverrides['default_video_quality'] })
                  .then((r) => loadId.current === shown && setData(p => p ? { ...p, overrides: r.overrides, effective: r.effective } : p))
                  .catch((e) => {
                    if (loadId.current === shown) setData(d => d && ({ ...d, overrides: { ...d.overrides, default_video_quality: prev } }));
                    toast({ title: t('settings.providersPage.saveFailed'), description: settingsErrorMessage(e, t), variant: 'destructive' });
                  })
                  .finally(() => { if (loadId.current === shown) setSaving(null); });
              }}
            >
              <SelectTrigger id="call-video-quality" className="w-[140px]"><SelectValue /></SelectTrigger>
              <SelectContent>
                <SelectItem value="auto">{t('settings.providersPage.calls.qualities.auto')}</SelectItem>
                <SelectItem value="low">{t('settings.providersPage.calls.qualities.low')}</SelectItem>
                <SelectItem value="medium">{t('settings.providersPage.calls.qualities.medium')}</SelectItem>
                <SelectItem value="high">{t('settings.providersPage.calls.qualities.high')}</SelectItem>
                <SelectItem value="hd">{t('settings.providersPage.calls.qualities.hd')}</SelectItem>
              </SelectContent>
            </Select>
          </div>

          <Separator className="my-3" />

          <div className="grid grid-cols-2 sm:grid-cols-3 gap-2 text-[11px]">
            <EffBadge label={t('settings.providersPage.calls.effective.voice')} on={data.effective.voice_enabled} />
            <EffBadge label={t('settings.providersPage.calls.effective.video')} on={data.effective.video_enabled} icon={Video} />
            <EffBadge label={t('settings.providersPage.calls.effective.queue')} on={data.effective.queue_enabled} />
            <EffBadge label={t('settings.providersPage.calls.effective.recording')} on={data.effective.recording_enabled} />
            <EffBadge label={t('settings.providersPage.calls.effective.visitorAudio')} on={data.effective.visitor_initiated_audio} />
            <EffBadge label={t('settings.providersPage.calls.effective.visitorVideo')} on={data.effective.visitor_initiated_video} />
          </div>
          <p className="text-[10px] text-muted-foreground mt-1">
            {t('settings.providersPage.calls.effectiveHint')}
          </p>
        </CardContent>
      </Card>
    </div>
  );
}

function EffBadge({ label, on, icon: Icon }: { label: string; on: boolean; icon?: React.ComponentType<{ className?: string }> }) {
  const { t } = useTranslation();
  return (
    <div className={
      'rounded-md px-2 py-1.5 border flex items-center gap-1.5 ' +
      (on
        ? 'bg-success/10 border-success/30 text-success'
        : 'bg-muted/40 border-border text-muted-foreground')
    }>
      {Icon && <Icon className="h-3 w-3" />}
      <span className="font-medium">{label}</span>
      <span className="ms-auto text-[10px] uppercase tracking-wide">{on ? t('settings.providersPage.calls.on') : t('settings.providersPage.calls.off')}</span>
    </div>
  );
}