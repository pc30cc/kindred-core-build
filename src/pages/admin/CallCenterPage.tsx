import { useState, useEffect, useMemo, useRef } from 'react';
import {
  useCallCenterAdminPlatform, useUpdateCallCenterAdminPlatform, useCallCenterAdminWorkspaces,
} from '@/hooks/useCallCenter';
import { callCenterAdminApi, callCenterDiagnosticsApi, type CallCenterPlatformSettings, type LiveKitDiagnostics } from '@/lib/call-center-api';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, StatTile, StatusPill, ToolbarSearch } from '@/components/admin/AdminUi';
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@/components/ui/collapsible';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { toast } from '@/hooks/use-toast';
import { AlertCircle, ShieldCheck, Server, Building2, Search, Activity, Loader2, CheckCircle2, XCircle, AlertTriangle, ShieldAlert, PhoneCall, Music, Languages, Upload, Disc3, Power, ToggleRight, Gauge, PhoneForwarded, Sparkles } from 'lucide-react';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { RecordingRetentionPanel } from '@/components/admin/calls/RecordingRetentionPanel';
import { useTranslation } from '@/i18n';
import { Link } from 'react-router-dom';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

function DiagRow({ label, value, mono, ok }: { label: string; value: string; mono?: boolean; ok?: boolean }) {
  return (
    <div className="flex min-w-0 items-center justify-between gap-2 rounded-lg border bg-muted/20 px-3 py-2">
      <span className="shrink-0 text-xs text-muted-foreground">{label}</span>
      <span dir={mono ? 'ltr' : undefined} className={`min-w-0 text-end text-xs [overflow-wrap:anywhere] ${mono ? 'font-mono' : ''} ${ok === false ? 'text-destructive' : ok === true ? 'text-emerald-600 dark:text-emerald-400' : ''}`}>
        {ok === true && <CheckCircle2 className="inline h-3 w-3 me-1" />}
        {ok === false && <XCircle className="inline h-3 w-3 me-1" />}
        {value}
      </span>
    </div>
  );
}

type Settings = Partial<CallCenterPlatformSettings>;

/** The fields of `draft` that differ from the settings it started from. */
function unsaved(draft: Settings, base: Settings): Settings {
  return Object.fromEntries(
    Object.entries(draft).filter(([k, v]) => JSON.stringify(v) !== JSON.stringify(base[k as keyof Settings])),
  );
}

/** What an audio upload stores by itself. */
function uploadedFields(kind: 'music' | 'announcement' | 'queue', saved: Settings, draft: Settings, position?: number): Settings {
  if (kind === 'music') {
    const { ringback_music_path, ringback_music_url, ringback_mode, ringback_enabled } = saved;
    return { ringback_music_path, ringback_music_url, ringback_mode, ringback_enabled };
  }
  if (kind === 'announcement') return { ringback_announcement_audio_path: saved.ringback_announcement_audio_path };
  const key = String(position);
  const path = saved.ringback_queue_audio_paths?.[key];
  return { ringback_queue_audio_paths: { ...draft.ringback_queue_audio_paths, ...(path ? { [key]: path } : {}) } };
}

export default function AdminCallCenterPage() {
  const { t } = useTranslation();
  const { data, isLoading } = useCallCenterAdminPlatform();
  const update = useUpdateCallCenterAdminPlatform();
  const { data: ws } = useCallCenterAdminWorkspaces();
  const LOCALES: Array<{ key: string; label: string; placeholder: string }> = [
    { key: 'default', label: t('callCenter.adminPage.disabledMessage.defaultLocale'), placeholder: t('callCenter.adminPage.disabledMessage.placeholder') },
    { key: 'en', label: t('callCenter.adminPage.languages.names.en'), placeholder: t('callCenter.adminPage.disabledMessage.placeholders.en') },
    { key: 'tr', label: t('callCenter.adminPage.languages.names.tr'), placeholder: t('callCenter.adminPage.disabledMessage.placeholders.tr') },
    { key: 'fa', label: t('callCenter.adminPage.languages.names.fa'), placeholder: t('callCenter.adminPage.disabledMessage.placeholders.fa') },
  ];
  const WIDGET_LOCALES: Array<{ code: 'en' | 'fa' | 'tr'; label: string; native: string }> = [
    { code: 'en', label: t('callCenter.adminPage.languages.names.en'), native: 'English' },
    { code: 'fa', label: t('callCenter.adminPage.languages.names.fa'), native: 'فارسی' },
    { code: 'tr', label: t('callCenter.adminPage.languages.names.tr'), native: 'Türkçe' },
  ];
  const DIAGNOSTIC_WARNINGS: Record<string, string> = {
    livekit_disabled: t('callCenter.adminPage.livekit.warnings.disabled'),
    livekit_api_key_missing: t('callCenter.adminPage.livekit.warnings.apiKeyMissing'),
    livekit_api_secret_missing: t('callCenter.adminPage.livekit.warnings.apiSecretMissing'),
    livekit_url_missing: t('callCenter.adminPage.livekit.warnings.urlMissing'),
    recording_storage_credentials_missing: t('callCenter.adminPage.livekit.warnings.storageCredentialsMissing'),
    livekit_v1_rtc_path_not_supported: t('callCenter.adminPage.livekit.warnings.v1PathUnsupported'),
    livekit_server_unreachable: t('callCenter.adminPage.livekit.warnings.serverUnreachable'),
  };
  const LIMITS: Array<[keyof CallCenterPlatformSettings, string]> = [
    ['max_concurrent_calls_per_workspace', t('callCenter.adminPage.limits.maxConcurrent')],
    ['max_queue_size_per_workspace', t('callCenter.adminPage.limits.maxQueue')],
    ['max_monthly_call_minutes_per_workspace', t('callCenter.adminPage.limits.maxMonthlyMinutes')],
    ['max_callback_requests_per_month', t('callCenter.adminPage.limits.maxCallbacks')],
    ['max_recording_storage_mb', t('callCenter.adminPage.limits.maxRecordingMb')],
  ];
  const CALLBACK_TOGGLES: Array<[keyof CallCenterPlatformSettings, string, string]> = [
    ['callback_show_when_online', t('callCenter.adminPage.callbacks.showWhenOnline'), t('callCenter.adminPage.callbacks.showWhenOnlineHint')],
    ['callback_require_contact', t('callCenter.adminPage.callbacks.requireContact'), t('callCenter.adminPage.callbacks.requireContactHint')],
    ['callback_honeypot_enabled', t('callCenter.adminPage.callbacks.honeypot'), t('callCenter.adminPage.callbacks.honeypotHint')],
  ];
  const CALLBACK_NUMBERS: Array<[keyof CallCenterPlatformSettings, string, string]> = [
    ['callback_min_seconds_between_requests', t('callCenter.adminPage.callbacks.cooldown'), t('callCenter.adminPage.callbacks.cooldownHint')],
    ['callback_max_per_ip_per_hour', t('callCenter.adminPage.callbacks.maxPerIp'), t('callCenter.adminPage.callbacks.maxPerIpHint')],
    ['callback_min_form_seconds', t('callCenter.adminPage.callbacks.minFormSec'), t('callCenter.adminPage.callbacks.minFormSecHint')],
    ['callback_min_message_length', t('callCenter.adminPage.callbacks.minMsgLen'), t('callCenter.adminPage.callbacks.minMsgLenHint')],
  ];
  const RINGBACK_MODES: Array<{ value: 'tone' | 'music' | 'off'; label: string; hint: string }> = [
    { value: 'tone', label: t('callCenter.adminPage.ringback.toneLabel'), hint: t('callCenter.adminPage.ringback.toneHint') },
    { value: 'music', label: t('callCenter.adminPage.ringback.musicLabel'), hint: t('callCenter.adminPage.ringback.musicHint') },
    { value: 'off', label: t('callCenter.adminPage.ringback.offLabel'), hint: t('callCenter.adminPage.ringback.offHint') },
  ];
  const QUEUE_TOGGLES: Array<[keyof CallCenterPlatformSettings, string, string]> = [
    ['queue_show_position', t('callCenter.adminPage.ringback.showPosition'), t('callCenter.adminPage.ringback.showPositionHint')],
    ['queue_show_eta', t('callCenter.adminPage.ringback.showEta'), t('callCenter.adminPage.ringback.showEtaHint')],
    ['operator_new_call_sound_enabled', t('callCenter.adminPage.ringback.soundOnNewCall'), t('callCenter.adminPage.ringback.soundOnNewCallHint')],
  ];
  const QUEUE_NUMBERS: Array<[keyof CallCenterPlatformSettings, string, string]> = [
    ['queue_eta_seconds_per_position', t('callCenter.adminPage.ringback.etaPerPos'), t('callCenter.adminPage.ringback.etaPerPosHint')],
    ['queue_offer_callback_after_seconds', t('callCenter.adminPage.ringback.offerCallback'), t('callCenter.adminPage.ringback.offerCallbackHint')],
  ];
  const [draft, setDraft] = useState<Partial<CallCenterPlatformSettings>>({});
  const [jsonText, setJsonText] = useState('{}');
  const [messages, setMessages] = useState<Record<string, string>>({});
  const [jsonError, setJsonError] = useState<string | null>(null);
  const [wsSearch, setWsSearch] = useState('');
  const [diag, setDiag] = useState<LiveKitDiagnostics | null>(null);
  const [diagBusy, setDiagBusy] = useState(false);
  const [diagErr, setDiagErr] = useState<string | null>(null);
  const [audioBusy, setAudioBusy] = useState<string | null>(null);
  const firstWorkspaceId = ws?.workspaces?.[0]?.workspace_id || null;

  async function runDiagnostics() {
    if (!firstWorkspaceId) {
      toast({ title: t('callCenter.adminPage.livekit.noWorkspace'), variant: 'destructive' });
      return;
    }
    setDiagBusy(true); setDiagErr(null);
    try {
      const d = await callCenterDiagnosticsApi.getLiveKit(firstWorkspaceId);
      setDiag(d);
    } catch (e) {
      setDiagErr((e as Error)?.message || t('callCenter.adminPage.livekit.diagnosticsFailed'));
    } finally {
      setDiagBusy(false);
    }
  }

  // The settings the draft started from. When the page reads them again (the
  // window regains focus, say), what was changed since and not saved stays.
  const base = useRef<Partial<CallCenterPlatformSettings>>({});
  useEffect(() => {
    if (data?.settings) {
      const before = base.current;
      base.current = data.settings;
      setDraft((d) => ({ ...data.settings, ...unsaved(d, before) }));
      // The message's fields follow the same rule, a JSON text not finished yet included.
      if (jsonError || 'disabled_message' in unsaved(draft, before)) return;
      const dm = (data.settings.disabled_message || {}) as Record<string, string>;
      setJsonText(JSON.stringify(dm, null, 2));
      setMessages({
        default: dm.default || '',
        en: dm.en || '',
        tr: dm.tr || '',
        fa: dm.fa || '',
      });
    }
    // Only a new read fills the page; the draft is looked at as it is then.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [data?.settings]);

  useUnsavedChanges(!!jsonError || Object.keys(unsaved(draft, base.current)).length > 0);

  function updateMessage(key: string, value: string) {
    const next = { ...messages, [key]: value };
    setMessages(next);
    const cleaned = Object.fromEntries(Object.entries(next).filter(([, v]) => v.trim()));
    setDraft((d) => ({ ...d, disabled_message: cleaned }));
    setJsonText(JSON.stringify(cleaned, null, 2));
    setJsonError(null);
  }
  if (isLoading || !data) return <p className="text-sm text-muted-foreground">{t('callCenter.common.loading')}</p>;

  async function save() {
    if (jsonError) { toast({ title: t('callCenter.adminPage.toasts.invalidJson'), variant: 'destructive' }); return; }
    try {
      // What was changed here only: another admin may have changed the rest since.
      const changes = unsaved(draft, base.current);
      if (Object.keys(changes).length) await update.mutateAsync(changes);
      base.current = { ...base.current, ...changes };
      // Drawn again, so the page knows that nothing waits any more.
      setDraft((d) => ({ ...d }));
      toast({ title: t('callCenter.adminPage.toasts.saved'), description: t('callCenter.adminPage.toasts.cacheInvalidated') + '.' });
    } catch (err) {
      const e = err as Error;
      toast({ title: t('callCenter.adminPage.toasts.saveFailed'), description: e.message, variant: 'destructive' });
    }
  }
  async function invalidate() {
    await callCenterAdminApi.invalidateCache();
    toast({ title: t('callCenter.adminPage.toasts.cacheInvalidated') });
  }

  async function uploadRingbackAudio(kind: 'music' | 'announcement' | 'queue', file: File | null, queuePosition?: number) {
    if (!file) return;
    const key = kind === 'queue' ? `queue-${queuePosition}` : kind;
    setAudioBusy(key);
    try {
      const r = await callCenterAdminApi.uploadRingbackAudio({ kind, file, queue_position: queuePosition });
      // The upload saved its own fields only: every other change on the page
      // is still waiting for Save.
      const uploaded = (d: Partial<CallCenterPlatformSettings>) => ({ ...d, ...uploadedFields(kind, r.settings, d, queuePosition) });
      base.current = uploaded(base.current);
      setDraft(uploaded);
      toast({ title: t('callCenter.adminPage.ringback.audioUploaded'), description: t('callCenter.adminPage.ringback.audioUploadedHint') });
    } catch (err) {
      const e = err as Error;
      toast({ title: t('callCenter.settingsPage.uploadFailed'), description: e.message, variant: 'destructive' });
    } finally {
      setAudioBusy(null);
    }
  }

  const enabledFlag = (on: boolean) => (on
    ? <CheckCircle2 className="h-4 w-4 text-success" aria-label="✓" />
    : <span className="text-muted-foreground">—</span>);
  const filteredWs = (ws?.workspaces || []).filter((w) => {
    if (!wsSearch) return true;
    const s = wsSearch.toLowerCase();
    return (w.workspaces?.name || '').toLowerCase().includes(s) || (w.workspaces?.slug || '').toLowerCase().includes(s);
  });
  const draftFields = draft as Record<string, unknown>;
  const toggleRow = (k: keyof CallCenterPlatformSettings, label: string, hint?: string, disabled?: boolean, badge?: string) => (
    <div key={k as string} className={`flex items-start justify-between gap-3 py-3 first:pt-0 last:pb-0 ${disabled ? 'opacity-60' : ''}`}>
      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <Label>{label}</Label>
          {badge && <span className="rounded-full border bg-muted px-1.5 py-0.5 text-[10px] text-muted-foreground">{badge}</span>}
        </div>
        {hint && <p className="mt-0.5 text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch
        checked={!!draftFields[k]}
        disabled={disabled}
        onCheckedChange={disabled ? () => {} : (v) => setDraft({ ...draft, [k]: v } as Partial<CallCenterPlatformSettings>)}
      />
    </div>
  );
  const numberField = (k: keyof CallCenterPlatformSettings, label: string, hint?: string, clamp = true) => (
    <div key={k as string} className="space-y-1.5">
      <Label>{label}</Label>
      <Input
        type="number"
        min={clamp ? 0 : undefined}
        value={String(draftFields[k] ?? 0)}
        onChange={(e) => setDraft({ ...draft, [k]: clamp ? Math.max(0, parseInt(e.target.value || '0', 10)) : parseInt(e.target.value || '0', 10) } as Partial<CallCenterPlatformSettings>)}
      />
      {hint && <p className="text-[11px] text-muted-foreground">{hint}</p>}
    </div>
  );
  const AUDIO_ACCEPT = 'audio/mpeg,audio/mp3,audio/wav,audio/x-wav,audio/ogg,audio/webm,audio/mp4,audio/aac';

  return (
    <div className="max-w-6xl space-y-6">
      <AdminPageHeader
        icon={PhoneCall}
        title={t('callCenter.adminPage.title')}
        description={t('callCenter.adminPage.subtitle')}
        meta={<StatusPill tone={draft.call_center_enabled ? 'success' : 'danger'}>{draft.call_center_enabled ? t('callCenter.adminPage.stats.on') : t('callCenter.adminPage.stats.off')}</StatusPill>}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile icon={ShieldCheck} tone={draft.call_center_enabled ? 'success' : 'danger'} label={t('callCenter.adminPage.stats.killSwitch')} value={draft.call_center_enabled ? t('callCenter.adminPage.stats.on') : t('callCenter.adminPage.stats.off')} />
        <StatTile icon={Building2} tone="info" label={t('callCenter.adminPage.stats.enabledWs')} value={data.stats.enabled_workspaces} />
        <StatTile icon={Server} tone="violet" label={t('callCenter.adminPage.stats.activeCalls')} value={data.stats.active_calls} />
        <StatTile icon={AlertCircle} tone="warning" label={t('callCenter.adminPage.stats.waiting')} value={data.stats.waiting_calls} />
      </div>

      <Tabs defaultValue="kill" className="space-y-4">
        <AdminTabsList>
          <AdminTabsTrigger value="kill"><Power className="h-4 w-4" />{t('callCenter.adminPage.tabs.kill')}</AdminTabsTrigger>
          <AdminTabsTrigger value="recording"><Disc3 className="h-4 w-4" />{t('callCenter.adminPage.tabs.recording')}</AdminTabsTrigger>
          <AdminTabsTrigger value="features"><ToggleRight className="h-4 w-4" />{t('callCenter.adminPage.tabs.features')}</AdminTabsTrigger>
          <AdminTabsTrigger value="limits"><Gauge className="h-4 w-4" />{t('callCenter.adminPage.tabs.limits')}</AdminTabsTrigger>
          <AdminTabsTrigger value="callbacks"><PhoneForwarded className="h-4 w-4" />{t('callCenter.adminPage.tabs.callbacks')}</AdminTabsTrigger>
          <AdminTabsTrigger value="ringback"><Music className="h-4 w-4" />{t('callCenter.adminPage.tabs.ringback')}</AdminTabsTrigger>
          <AdminTabsTrigger value="languages"><Languages className="h-4 w-4" />{t('callCenter.adminPage.tabs.languages')}</AdminTabsTrigger>
          <AdminTabsTrigger value="livekit"><Activity className="h-4 w-4" />{t('callCenter.adminPage.tabs.livekit')}</AdminTabsTrigger>
          <AdminTabsTrigger value="workspaces"><Building2 className="h-4 w-4" />{t('callCenter.adminPage.tabs.workspaces')}</AdminTabsTrigger>
          <AdminTabsTrigger value="retention"><ShieldAlert className="h-4 w-4" />{t('callCenter.adminPage.tabs.retention')}</AdminTabsTrigger>
        </AdminTabsList>

        <TabsContent value="kill" className="mt-0 space-y-4">
          <AdminPanel
            icon={Power}
            tone={draft.call_center_enabled ? 'success' : 'danger'}
            title={t('callCenter.adminPage.kill.title')}
            description={t('callCenter.adminPage.kill.hint')}
            action={<Switch checked={!!draft.call_center_enabled} onCheckedChange={(v) => setDraft({ ...draft, call_center_enabled: v })} />}
          >
            <div className="space-y-3">
              <div>
                <Label>{t('callCenter.adminPage.disabledMessage.label')}</Label>
                <p className="text-xs text-muted-foreground">{t('callCenter.adminPage.disabledMessage.hint')}</p>
              </div>
              <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                {LOCALES.map((l) => (
                  <div key={l.key} className="space-y-1.5">
                    <Label className="text-xs">{l.label}</Label>
                    <Input value={messages[l.key] || ''} onChange={(e) => updateMessage(l.key, e.target.value)} placeholder={l.placeholder} />
                  </div>
                ))}
              </div>
              <Collapsible className="rounded-lg border bg-muted/20 px-3 py-2">
                <CollapsibleTrigger className="text-xs font-medium text-muted-foreground hover:text-foreground">{t('callCenter.adminPage.disabledMessage.advancedJson')}</CollapsibleTrigger>
                <CollapsibleContent>
                  <textarea
                    dir="ltr"
                    className={`mt-2 min-h-[100px] w-full rounded border bg-background p-2 font-mono text-xs ${jsonError ? 'border-destructive' : 'border-input'}`}
                    value={jsonText}
                    onChange={(e) => {
                      const v = e.target.value;
                      setJsonText(v);
                      try { const parsed = JSON.parse(v); setDraft((d) => ({ ...d, disabled_message: parsed })); setJsonError(null); }
                      catch (err) { setJsonError((err as Error).message); }
                    }}
                  />
                  {jsonError && <p className="mt-1 text-xs text-destructive">{t('callCenter.adminPage.disabledMessage.jsonError')} {jsonError}</p>}
                </CollapsibleContent>
              </Collapsible>
            </div>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="recording" className="mt-0 space-y-4">
          <AdminPanel
            icon={Disc3}
            title={t('callCenter.admin.recording.title')}
            description={t('callCenter.admin.recording.description')}
            footer={(
              <Button asChild variant="outline" size="sm">
                <Link to="/admin/voice-video?tab=recordings">{t('callCenter.admin.recording.retentionLink')}</Link>
              </Button>
            )}
          >
            <div className="space-y-4">
              <div className="flex items-start justify-between gap-3">
                <div className="min-w-0">
                  <Label>{t('callCenter.admin.recording.toggleLabel')}</Label>
                  <p className="text-xs text-muted-foreground">{t('callCenter.admin.recording.toggleHint')}</p>
                </div>
                <Switch
                  checked={!!draft.call_recording_enabled}
                  onCheckedChange={(v) => setDraft({ ...draft, call_recording_enabled: v })}
                />
              </div>
              <div className="space-y-1 rounded-lg border bg-muted/20 p-3">
                <div className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t('callCenter.admin.recording.providerStatus')}</div>
                <p className="text-xs text-muted-foreground">{t('callCenter.admin.recording.providerUnknown')}</p>
              </div>
            </div>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="features" className="mt-0">
          <div className="grid gap-4 lg:grid-cols-2">
            <AdminPanel icon={ToggleRight} title={t('callCenter.adminPage.featureToggles.title')} description={t('callCenter.adminPage.featureToggles.core')}>
              <div className="divide-y">
                {toggleRow('voice_calls_enabled', t('callCenter.adminPage.featureToggles.voiceCalls'))}
                {toggleRow('video_calls_enabled', t('callCenter.adminPage.featureToggles.videoCalls'))}
                {toggleRow('callback_requests_enabled', t('callCenter.adminPage.featureToggles.callbackRequests'))}
              </div>
            </AdminPanel>
            <AdminPanel icon={Sparkles} tone="neutral" title={t('callCenter.admin.comingSoon')}>
              <div className="divide-y">
                {toggleRow('screen_share_enabled', t('callCenter.adminPage.featureToggles.screenShare'), undefined, true, t('callCenter.admin.comingSoon'))}
                {toggleRow('call_transfer_enabled', t('callCenter.adminPage.featureToggles.callTransfer'), undefined, true, t('callCenter.admin.comingSoon'))}
                {toggleRow('advanced_routing_enabled', t('callCenter.adminPage.featureToggles.advancedRouting'), undefined, true, t('callCenter.admin.comingSoon'))}
              </div>
            </AdminPanel>
          </div>
        </TabsContent>

        <TabsContent value="limits" className="mt-0 space-y-4">
          <AdminPanel icon={Gauge} title={t('callCenter.adminPage.limits.title')} description={t('callCenter.adminPage.limits.hint')}>
            <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
              {LIMITS.map(([k, label]) => numberField(k, label, undefined, false))}
            </div>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="callbacks" className="mt-0 space-y-4">
          <AdminPanel icon={ShieldAlert} tone="warning" title={t('callCenter.adminPage.callbacks.title')} description={t('callCenter.adminPage.callbacks.hint')}>
            <div className="space-y-5">
              <div className="divide-y">
                {CALLBACK_TOGGLES.map(([k, label, hint]) => toggleRow(k, label, hint))}
              </div>
              <div className="grid grid-cols-1 gap-4 border-t pt-4 sm:grid-cols-2">
                {CALLBACK_NUMBERS.map(([k, label, hint]) => numberField(k, label, hint))}
              </div>
            </div>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="ringback" className="mt-0 space-y-4">
          <AdminPanel
            icon={PhoneCall}
            title={t('callCenter.adminPage.ringback.title')}
            description={t('callCenter.adminPage.ringback.hint')}
            footer={<Button onClick={save} disabled={update.isPending}>{t('callCenter.adminPage.ringback.saveBtn')}</Button>}
          >
            <div className="space-y-5">
              <div className="rounded-xl border bg-muted/10 p-3">
                {toggleRow('ringback_enabled', t('callCenter.adminPage.ringback.enable'), t('callCenter.adminPage.ringback.enableHint'))}
              </div>

              <div className="space-y-2">
                <Label className="flex items-center gap-2"><Music className="h-3.5 w-3.5" /> {t('callCenter.adminPage.ringback.mode')}</Label>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {RINGBACK_MODES.map((m) => {
                    const active = (draft.ringback_mode || 'tone') === m.value;
                    return (
                      <button
                        key={m.value}
                        type="button"
                        onClick={() => setDraft({ ...draft, ringback_mode: m.value })}
                        className={`rounded-xl border p-3 text-start transition ${active ? 'border-primary bg-primary/5 ring-1 ring-primary' : 'border-input hover:bg-muted/40'}`}
                      >
                        <div className="text-sm font-semibold">{m.label}</div>
                        <div className="mt-0.5 text-xs text-muted-foreground">{m.hint}</div>
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className="space-y-3 rounded-xl border bg-muted/10 p-3 sm:p-4">
                <div>
                  <Label className="flex items-center gap-2"><Upload className="h-3.5 w-3.5" /> {t('callCenter.adminPage.ringback.uploadsTitle')}</Label>
                  <p className="mt-1 text-[11px] text-muted-foreground">{t('callCenter.adminPage.ringback.uploadsHint')}</p>
                </div>
                <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                  <div className="min-w-0 space-y-1.5">
                    <Label className="text-xs">{t('callCenter.adminPage.ringback.holdMusic')}</Label>
                    <Input
                      type="file"
                      accept={AUDIO_ACCEPT}
                      disabled={audioBusy === 'music'}
                      onChange={(e) => uploadRingbackAudio('music', e.target.files?.[0] || null)}
                    />
                    {draft.ringback_music_url && <audio className="h-8 w-full" controls src={draft.ringback_music_url} />}
                  </div>
                  <div className="min-w-0 space-y-1.5">
                    <Label className="text-xs">{t('callCenter.adminPage.ringback.generalAnnouncement')}</Label>
                    <Input
                      type="file"
                      accept={AUDIO_ACCEPT}
                      disabled={audioBusy === 'announcement'}
                      onChange={(e) => uploadRingbackAudio('announcement', e.target.files?.[0] || null)}
                    />
                  </div>
                </div>
                <div className="space-y-2 border-t pt-3">
                  <Label className="text-xs">{t('callCenter.adminPage.ringback.queueAudioTitle')}</Label>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-2 lg:grid-cols-3">
                    {[1, 2, 3, 4, 5, 6].map((pos) => (
                      <div key={pos} className="min-w-0 space-y-1 rounded-lg border bg-card p-2">
                        <div className="flex items-center justify-between gap-2">
                          <Label className="text-[11px]">{t('callCenter.adminPage.ringback.queueLabel', { pos: String(pos) })}</Label>
                          {(draft.ringback_queue_audio_paths || {})[String(pos)] && (
                            <StatusPill tone="success" icon={CheckCircle2}>{t('callCenter.adminPage.ringback.uploaded')}</StatusPill>
                          )}
                        </div>
                        <Input
                          type="file"
                          accept={AUDIO_ACCEPT}
                          disabled={audioBusy === `queue-${pos}`}
                          onChange={(e) => uploadRingbackAudio('queue', e.target.files?.[0] || null, pos)}
                        />
                      </div>
                    ))}
                  </div>
                </div>
              </div>

              <div className="divide-y border-t pt-4">
                {QUEUE_TOGGLES.map(([k, label, hint]) => toggleRow(k, label, hint))}
              </div>

              <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
                {QUEUE_NUMBERS.map(([k, label, hint]) => numberField(k, label, hint))}
              </div>
            </div>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="languages" className="mt-0 space-y-4">
          <AdminPanel
            icon={Languages}
            title={t('callCenter.adminPage.languages.title')}
            description={t('callCenter.adminPage.languages.hint')}
            footer={<Button onClick={save} disabled={update.isPending}>{t('callCenter.adminPage.languages.saveBtn')}</Button>}
          >
            <div className="space-y-5">
              <div className="space-y-1.5">
                <Label>{t('callCenter.adminPage.languages.defaultLabel')}</Label>
                <Select
                  value={(draft.widget_default_locale as string) || 'en'}
                  onValueChange={(v) => {
                    const next = { ...draft, widget_default_locale: v as CallCenterPlatformSettings['widget_default_locale'] };
                    // Auto-include the default in the available set.
                    const avail = (draft.widget_available_locales || []).slice();
                    if (!avail.includes(v)) avail.push(v);
                    next.widget_available_locales = avail;
                    setDraft(next);
                  }}
                >
                  <SelectTrigger className="w-full sm:w-64"><SelectValue /></SelectTrigger>
                  <SelectContent>
                    {WIDGET_LOCALES.map((l) => (
                      <SelectItem key={l.code} value={l.code}>
                        {l.label} <span className="ms-1 text-muted-foreground">({l.native})</span>
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <p className="text-[11px] text-muted-foreground">{t('callCenter.adminPage.languages.defaultHint')}</p>
              </div>

              <div className="border-t pt-4">
                <Label>{t('callCenter.adminPage.languages.availableLabel')}</Label>
                <p className="mb-2 text-xs text-muted-foreground">{t('callCenter.adminPage.languages.availableHint')}</p>
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-3">
                  {WIDGET_LOCALES.map((l) => {
                    const list = (draft.widget_available_locales || []) as string[];
                    const isOn = list.includes(l.code);
                    const isDefault = (draft.widget_default_locale || 'en') === l.code;
                    return (
                      <label
                        key={l.code}
                        className={`flex cursor-pointer items-center justify-between gap-2 rounded-xl border px-3 py-2.5 transition ${
                          isOn ? 'border-primary bg-primary/5' : 'border-input hover:bg-muted/40'
                        } ${isDefault ? 'ring-1 ring-primary' : ''}`}
                      >
                        <span className="min-w-0 text-sm">
                          {l.label} <span className="ms-1 text-muted-foreground">{l.native}</span>
                          {isDefault && (
                            <span className="ms-2 rounded-full border border-primary/30 bg-primary/10 px-1.5 py-0.5 text-[10px] text-primary">
                              {t('callCenter.adminPage.languages.default')}
                            </span>
                          )}
                        </span>
                        <Switch
                          checked={isOn}
                          disabled={isDefault}
                          onCheckedChange={(v) => {
                            let next = list.slice();
                            if (v) {
                              if (!next.includes(l.code)) next.push(l.code);
                            } else {
                              next = next.filter((c) => c !== l.code);
                            }
                            if (next.length === 0) next = [draft.widget_default_locale || 'en'];
                            setDraft({ ...draft, widget_available_locales: next });
                          }}
                        />
                      </label>
                    );
                  })}
                </div>
              </div>
            </div>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="livekit" className="mt-0 space-y-4">
          <AdminPanel
            icon={Activity}
            tone="sky"
            title={t('callCenter.adminPage.livekit.title')}
            description={t('callCenter.adminPage.livekit.hint')}
            action={(
              <Button size="sm" variant="outline" onClick={runDiagnostics} disabled={diagBusy || !firstWorkspaceId}>
                {diagBusy ? <Loader2 className="h-3.5 w-3.5 animate-spin" /> : <Activity className="h-3.5 w-3.5" />}
                <span className="ms-1.5">{t('callCenter.adminPage.livekit.runDiagnostics')}</span>
              </Button>
            )}
          >
            {diagErr && <p className="text-xs text-destructive">{diagErr}</p>}
            {diag && (
              <div className="space-y-3 text-sm">
                <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                  <DiagRow label={t('callCenter.adminPage.livekit.serverUrl')} value={diag.server_url_public || '—'} mono />
                  <DiagRow label={t('callCenter.adminPage.livekit.normalized')} value={diag.server_url_public_normalized || '—'} mono />
                  <DiagRow label={t('callCenter.adminPage.livekit.apiKey')} value={diag.api_key_present ? t('callCenter.adminPage.livekit.present') : t('callCenter.adminPage.livekit.missing')} ok={diag.api_key_present} />
                  <DiagRow label={t('callCenter.adminPage.livekit.apiSecret')} value={diag.api_secret_present ? t('callCenter.adminPage.livekit.present') : t('callCenter.adminPage.livekit.missing')} ok={diag.api_secret_present} />
                  <DiagRow
                    label="/rtc/validate"
                    value={diag.health.rtc_validate_status == null ? '—' : String(diag.health.rtc_validate_status)}
                    ok={diag.health.rtc_validate_status != null && diag.health.rtc_validate_status !== 404}
                  />
                  <DiagRow
                    label="/rtc/v1/validate"
                    value={diag.health.rtc_v1_validate_status == null ? '—' : String(diag.health.rtc_v1_validate_status)}
                    ok={diag.health.rtc_v1_validate_status != null && diag.health.rtc_v1_validate_status !== 404}
                  />
                </div>
                {diag.warnings.length > 0 && (
                  <div className="space-y-1">
                    {diag.warnings.map((w) => (
                      <div key={w} className="flex items-start gap-2 rounded-lg border border-amber-500/30 bg-amber-500/10 px-2.5 py-1.5 text-xs text-amber-700 dark:text-amber-400">
                        <AlertTriangle className="mt-0.5 h-3.5 w-3.5 shrink-0" />
                        <span className="min-w-0">{DIAGNOSTIC_WARNINGS[w] || w}</span>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}
            {!diag && !diagErr && (
              <div className="flex flex-col items-center gap-2 rounded-xl border border-dashed py-8 text-center text-xs text-muted-foreground">
                <Activity className="h-6 w-6 opacity-50" />
                {t('callCenter.adminPage.livekit.hint')}
              </div>
            )}
          </AdminPanel>
        </TabsContent>

        <TabsContent value="workspaces" className="mt-0 space-y-4">
          <AdminPanel
            icon={Building2}
            flush
            title={t('callCenter.adminPage.workspacesPanel.title')}
            action={(
              <ToolbarSearch
                icon={Search}
                className="w-full sm:w-64"
                placeholder={t('callCenter.adminPage.workspacesPanel.search')}
                value={wsSearch}
                onChange={(e) => setWsSearch(e.target.value)}
              />
            )}
          >
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow>
                  <TableHead>{t('callCenter.adminPage.workspacesPanel.headers.workspace')}</TableHead>
                  <TableHead>{t('callCenter.adminPage.workspacesPanel.headers.slug')}</TableHead>
                  <TableHead>{t('callCenter.adminPage.workspacesPanel.headers.enabled')}</TableHead>
                  <TableHead>{t('callCenter.adminPage.workspacesPanel.headers.voice')}</TableHead>
                  <TableHead>{t('callCenter.adminPage.workspacesPanel.headers.video')}</TableHead>
                  <TableHead>{t('callCenter.adminPage.workspacesPanel.headers.callback')}</TableHead>
                  <TableHead>{t('callCenter.admin.workspaces.recording')}</TableHead>
                  <TableHead>{t('callCenter.adminPage.workspacesPanel.headers.publicKey')}</TableHead>
                  <TableHead>{t('callCenter.adminPage.workspacesPanel.headers.updated')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {filteredWs.map((w) => (
                  <TableRow key={w.workspace_id}>
                    <TableCell data-primary data-label={t('callCenter.adminPage.workspacesPanel.headers.workspace')} className="font-medium max-md:[overflow-wrap:anywhere]">{w.workspaces?.name || w.workspace_id}</TableCell>
                    <TableCell data-label={t('callCenter.adminPage.workspacesPanel.headers.slug')} className="text-muted-foreground"><bdi>{w.workspaces?.slug || '—'}</bdi></TableCell>
                    <TableCell data-label={t('callCenter.adminPage.workspacesPanel.headers.enabled')}>{w.enabled
                      ? <StatusPill tone="success">{t('callCenter.adminPage.stats.on')}</StatusPill>
                      : <StatusPill tone="neutral">{t('callCenter.adminPage.stats.off')}</StatusPill>}</TableCell>
                    <TableCell data-label={t('callCenter.adminPage.workspacesPanel.headers.voice')}>{enabledFlag(!!w.voice_enabled)}</TableCell>
                    <TableCell data-label={t('callCenter.adminPage.workspacesPanel.headers.video')}>{enabledFlag(!!w.video_enabled)}</TableCell>
                    <TableCell data-label={t('callCenter.adminPage.workspacesPanel.headers.callback')}>{enabledFlag(!!w.callback_enabled)}</TableCell>
                    <TableCell data-label={t('callCenter.admin.workspaces.recording')}>{enabledFlag(!!w.recording_enabled)}</TableCell>
                    <TableCell data-label={t('callCenter.adminPage.workspacesPanel.headers.publicKey')} className="max-w-[180px] truncate font-mono text-xs max-md:max-w-none max-md:[overflow-wrap:anywhere]" dir="ltr">{w.public_key || '—'}</TableCell>
                    <TableCell data-label={t('callCenter.adminPage.workspacesPanel.headers.updated')} className="text-muted-foreground">{w.updated_at ? new Date(w.updated_at).toLocaleDateString() : '—'}</TableCell>
                  </TableRow>
                ))}
                {(!ws || ws.workspaces.length === 0) && (
                  <TableRow><TableCell colSpan={9} className="py-8 text-center text-muted-foreground">{t('callCenter.adminPage.workspacesPanel.empty')}</TableCell></TableRow>
                )}
              </TableBody>
            </Table>
          </AdminPanel>
        </TabsContent>

        <TabsContent value="retention" className="mt-0 space-y-4">
          <AdminPanel icon={ShieldAlert} title={t('callCenter.adminPage.retentionCard.title')} description={t('callCenter.adminPage.retentionCard.hint')}>
            <RecordingRetentionPanel />
          </AdminPanel>
        </TabsContent>
      </Tabs>

      <div className="sticky bottom-4 z-10 flex flex-wrap gap-2 rounded-xl border bg-background/95 p-2 shadow-sm backdrop-blur">
        <Button onClick={save} disabled={update.isPending}>{t('callCenter.adminPage.buttons.savePlatform')}</Button>
        <Button variant="outline" onClick={invalidate}>{t('callCenter.adminPage.buttons.invalidateCache')}</Button>
      </div>
    </div>
  );
}
