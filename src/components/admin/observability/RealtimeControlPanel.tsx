/**
 * Phase 6A — Realtime Control & Failover settings panel.
 *
 * Configuration-only. The active provider continues to flow through
 * `resolveRealtimeProvider()`; the failover engine that consumes these
 * settings is delivered in Phase 6B.
 */
import { useEffect, useMemo, useRef, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminPanel } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Switch } from '@/components/ui/switch';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import { ArrowDown, ArrowUp, History, ListOrdered, Lock, Radio, RotateCcw, Save, SlidersHorizontal, TrendingDown } from 'lucide-react';
import { realtimeControlApi, type RealtimeControlBundle, type RealtimeControlSettings, type RealtimeProviderId } from '@/lib/realtime-control-api';
import FailoverStatePanel from './FailoverStatePanel';
import { useTranslation, type TranslationKey } from '@/i18n';
import { refusalText } from '@/lib/refusedFields';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';

const PROVIDER_LABEL: Record<RealtimeProviderId, string> = {
  centrifugo: 'Centrifugo',
  supabase_realtime: 'Supabase Realtime',
  polling_builtin: 'Polling',
};

const ALL_PROVIDERS: RealtimeProviderId[] = ['centrifugo', 'supabase_realtime', 'polling_builtin'];

function healthBadge(status: string, label: string) {
  if (status === 'healthy') return <Badge className="bg-success/15 text-success">{label}</Badge>;
  if (status === 'degraded') return <Badge className="bg-warning/15 text-warning">{label}</Badge>;
  if (status === 'down') return <Badge variant="destructive">{label}</Badge>;
  return <Badge variant="outline">{label}</Badge>;
}

function NumberField({
  id,
  label,
  hint,
  value,
  onChange,
  step = 1,
  min,
  max,
}: {
  id: string;
  label: string;
  hint?: string;
  value: number;
  onChange: (n: number) => void;
  step?: number;
  min?: number;
  max?: number;
}) {
  return (
    <div className="space-y-1">
      <Label htmlFor={id} className="text-foreground">
        {label}
      </Label>
      <Input
        id={id}
        type="number"
        step={step}
        min={min}
        max={max}
        value={value}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
    </div>
  );
}

function BoolRow({
  id,
  label,
  hint,
  checked,
  onChange,
}: {
  id: string;
  label: string;
  hint?: string;
  checked: boolean;
  onChange: (b: boolean) => void;
}) {
  return (
    <div className="flex items-start justify-between gap-4 rounded-md border border-border px-3 py-2">
      <div className="space-y-0.5">
        <Label htmlFor={id} className="text-foreground">
          {label}
        </Label>
        {hint && <p className="text-xs text-muted-foreground">{hint}</p>}
      </div>
      <Switch id={id} checked={checked} onCheckedChange={onChange} />
    </div>
  );
}

const same = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

/** The settings the draft changes, compared with the ones it started from. */
function changedSettings(
  draft: RealtimeControlSettings,
  baseline: RealtimeControlSettings,
): Partial<RealtimeControlSettings> {
  return Object.fromEntries(
    Object.entries(draft).filter(([k, v]) => !same(v, baseline[k as keyof RealtimeControlSettings])),
  ) as Partial<RealtimeControlSettings>;
}

export default function RealtimeControlPanel() {
  const { t, locale } = useTranslation();
  const qc = useQueryClient();
  const { toast } = useToast();

  const q = useQuery({
    queryKey: ['admin-realtime-control'],
    queryFn: () => realtimeControlApi.get(),
    refetchInterval: 30_000,
  });
  const auditQ = useQuery({
    queryKey: ['admin-realtime-control-audit'],
    queryFn: () => realtimeControlApi.audit(),
    refetchInterval: 60_000,
  });

  const [draft, setDraft] = useState<RealtimeControlSettings | null>(null);

  // The server settings the draft was made from. When they change (another
  // admin, another tab), what is edited here stays and the rest follows them.
  const baseline = useRef<RealtimeControlSettings | null>(null);
  const adopt = (settings: RealtimeControlSettings, sent: Partial<RealtimeControlSettings> = {}) => {
    const before = baseline.current;
    baseline.current = settings;
    setDraft((d) => {
      if (!d || !before) return settings;
      // What was just saved takes the value the server stored for it, unless
      // it was changed again while the save was under way.
      return { ...settings, ...changedSettings(d, { ...before, ...sent }) };
    });
  };

  const serverSettings = q.data?.settings;
  useEffect(() => {
    if (serverSettings) adopt(serverSettings);
  }, [serverSettings]);

  const patch = useMemo(
    () => (draft && serverSettings ? changedSettings(draft, serverSettings) : {}),
    [draft, serverSettings],
  );
  const dirty = Object.keys(patch).length > 0;
  useUnsavedChanges(dirty);

  const save = useMutation({
    mutationFn: (patch: Partial<RealtimeControlSettings>) => realtimeControlApi.update(patch),
    onSuccess: ({ settings }, sent) => {
      adopt(settings, sent);
      qc.setQueryData<RealtimeControlBundle>(['admin-realtime-control'], (old) => (old ? { ...old, settings } : old));
      qc.invalidateQueries({ queryKey: ['admin-realtime-control'] });
      qc.invalidateQueries({ queryKey: ['admin-realtime-control-audit'] });
      toast({ title: t('admin.observability.realtimeControl.saved' as TranslationKey) });
    },
    onError: (err: Error) =>
      toast({
        title: t('admin.observability.realtimeControl.saveFailed' as TranslationKey),
        description: refusalText(err, t, t('settings.errors.generic'), {
          realtime_reconnect_backoff_multiplier_on_overload: t('admin.observability.realtimeControl.degradation.backoff' as TranslationKey),
          realtime_degraded_mode_ttl_seconds: t('admin.observability.realtimeControl.degradation.ttl' as TranslationKey),
          realtime_failover_cooldown_seconds: t('admin.observability.realtimeControl.thresholds.cooldown' as TranslationKey),
          realtime_failback_stable_window_seconds: t('admin.observability.realtimeControl.thresholds.stableWindow' as TranslationKey),
          realtime_failover_error_threshold: t('admin.observability.realtimeControl.thresholds.errorRate' as TranslationKey),
          realtime_failover_latency_threshold_ms: t('admin.observability.realtimeControl.thresholds.latency' as TranslationKey),
          realtime_failover_health_window_seconds: t('admin.observability.realtimeControl.thresholds.healthWindow' as TranslationKey),
        }),
        variant: 'destructive',
      }),
  });

  if (q.isError && !q.data) {
    return <p role="alert" className="text-destructive text-sm">{t('admin.observability.realtimeControl.loadFailed' as TranslationKey)}</p>;
  }
  if (!q.data || !draft) {
    return <p className="text-muted-foreground text-sm">{t('admin.observability.realtimeControl.loading' as TranslationKey)}</p>;
  }

  const set = <K extends keyof RealtimeControlSettings>(k: K, v: RealtimeControlSettings[K]) =>
    setDraft((d) => (d ? { ...d, [k]: v } : d));

  function moveProvider(idx: number, dir: -1 | 1) {
    setDraft((d) => {
      if (!d) return d;
      const order = [...d.realtime_provider_order];
      const j = idx + dir;
      if (j < 0 || j >= order.length) return d;
      [order[idx], order[j]] = [order[j], order[idx]];
      return { ...d, realtime_provider_order: order };
    });
  }

  function resetDefaults() {
    if (!q.data) return;
    setDraft(q.data.defaults);
  }

  const active = q.data.active;

  return (
    <div className="space-y-6">
      {/* Active provider snapshot */}
      <AdminPanel icon={Radio} title={t('admin.observability.realtimeControl.activeProvider' as TranslationKey)} description={<>{t('admin.observability.realtimeControl.activeDescriptionBefore' as TranslationKey)}
            <span className="font-mono"> realtime_provider_lock</span>.
            {t('admin.observability.realtimeControl.activeDescriptionAfter' as TranslationKey)}</>}>
          <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
            <div>
              <p className="text-xs text-muted-foreground">
                {t('admin.observability.realtimeControl.configured' as TranslationKey)}
              </p>
              <p className="font-mono text-sm text-foreground">{active.configured_vendor}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">
                {t('admin.observability.realtimeControl.effective' as TranslationKey)}
              </p>
              <p className="font-mono text-sm text-foreground">{active.effective_vendor}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">{t('admin.observability.realtimeControl.source' as TranslationKey)}</p>
              <p className="font-mono text-sm text-foreground">{active.source}</p>
            </div>
            <div>
              <p className="text-xs text-muted-foreground">{t('admin.observability.realtimeControl.health' as TranslationKey)}</p>
              <div>
                {healthBadge(
                  active.health.status,
                  t(`admin.observability.realtimeControl.status.${active.health.status}` as TranslationKey),
                )}
              </div>
            </div>
          </div>
          {active.health.message && <p className="mt-2 text-xs text-muted-foreground">{active.health.message}</p>}
              </AdminPanel>

      {/* Phase 6B — Failover engine state */}
      <FailoverStatePanel />

      {/* Degradation policy */}
      <AdminPanel icon={TrendingDown} tone="warning" title={t('admin.observability.realtimeControl.degradation.title' as TranslationKey)} description={t('admin.observability.realtimeControl.degradation.description' as TranslationKey)}>
        <div className="space-y-3">
          <BoolRow
            id="deg-enabled"
            label={t('admin.observability.realtimeControl.degradation.enable' as TranslationKey)}
            hint={t('admin.observability.realtimeControl.degradation.enableHint' as TranslationKey)}
            checked={draft.realtime_degraded_mode_enabled}
            onChange={(v) => set('realtime_degraded_mode_enabled', v)}
          />
          <BoolRow
            id="deg-typing"
            label={t('admin.observability.realtimeControl.degradation.disableTyping' as TranslationKey)}
            hint={t('admin.observability.realtimeControl.degradation.disableTypingHint' as TranslationKey)}
            checked={draft.realtime_disable_typing_on_overload}
            onChange={(v) => set('realtime_disable_typing_on_overload', v)}
          />
          <BoolRow
            id="deg-polling"
            label={t('admin.observability.realtimeControl.degradation.forcePolling' as TranslationKey)}
            hint={t('admin.observability.realtimeControl.degradation.forcePollingHint' as TranslationKey)}
            checked={draft.realtime_force_polling_on_critical_degradation}
            onChange={(v) => set('realtime_force_polling_on_critical_degradation', v)}
          />
          <BoolRow
            id="deg-auto-recover"
            label={t('admin.observability.realtimeControl.degradation.autoRecover' as TranslationKey)}
            hint={t('admin.observability.realtimeControl.degradation.autoRecoverHint' as TranslationKey)}
            checked={draft.realtime_degraded_mode_auto_recover}
            onChange={(v) => set('realtime_degraded_mode_auto_recover', v)}
          />
          <BoolRow
            id="deg-fail-open"
            label={t('admin.observability.realtimeControl.degradation.failOpen' as TranslationKey)}
            hint={t('admin.observability.realtimeControl.degradation.failOpenHint' as TranslationKey)}
            checked={draft.realtime_fail_open_if_control_plane_stale}
            onChange={(v) => set('realtime_fail_open_if_control_plane_stale', v)}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField
              id="deg-backoff"
              label={t('admin.observability.realtimeControl.degradation.backoff' as TranslationKey)}
              hint={t('admin.observability.realtimeControl.degradation.backoffHint' as TranslationKey)}
              value={draft.realtime_reconnect_backoff_multiplier_on_overload}
              onChange={(n) => set('realtime_reconnect_backoff_multiplier_on_overload', n)}
              step={0.1}
              min={1}
              max={10}
            />
            <NumberField
              id="deg-ttl"
              label={t('admin.observability.realtimeControl.degradation.ttl' as TranslationKey)}
              hint={t('admin.observability.realtimeControl.degradation.ttlHint' as TranslationKey)}
              value={draft.realtime_degraded_mode_ttl_seconds}
              onChange={(n) => set('realtime_degraded_mode_ttl_seconds', n)}
              min={30}
              max={86_400}
            />
          </div>
                </div>
      </AdminPanel>

      {/* Provider priority */}
      <AdminPanel icon={ListOrdered} tone="sky" title={t('admin.observability.realtimeControl.priority.title' as TranslationKey)} description={t('admin.observability.realtimeControl.priority.description' as TranslationKey)}>
        <div className="space-y-3">
          <div className="space-y-2">
            {draft.realtime_provider_order.map((p, idx) => (
              <div key={p} className="flex items-center justify-between rounded-md border border-border px-3 py-2">
                <div className="flex items-center gap-3">
                  <Badge variant="outline" className="font-mono">
                    {idx + 1}
                  </Badge>
                  <span className="text-sm text-foreground">
                    {p === 'polling_builtin'
                      ? t('admin.observability.realtimeControl.pollingBuiltin' as TranslationKey)
                      : PROVIDER_LABEL[p]}
                  </span>
                  <span className="text-xs text-muted-foreground font-mono">{p}</span>
                </div>
                <div className="flex items-center gap-1">
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => moveProvider(idx, -1)}
                    disabled={idx === 0}
                    aria-label={t('admin.observability.realtimeControl.priority.moveUp' as TranslationKey)}
                  >
                    <ArrowUp className="h-4 w-4" />
                  </Button>
                  <Button
                    size="icon"
                    variant="ghost"
                    onClick={() => moveProvider(idx, 1)}
                    disabled={idx === draft.realtime_provider_order.length - 1}
                    aria-label={t('admin.observability.realtimeControl.priority.moveDown' as TranslationKey)}
                  >
                    <ArrowDown className="h-4 w-4" />
                  </Button>
                </div>
              </div>
            ))}
          </div>

          <div className="space-y-1">
            <Label className="text-foreground flex items-center gap-2">
              <Lock className="h-3.5 w-3.5" />
              {t('admin.observability.realtimeControl.priority.manualLock' as TranslationKey)}
            </Label>
            <Select
              value={draft.realtime_provider_lock ?? '__none'}
              onValueChange={(v) => set('realtime_provider_lock', v === '__none' ? null : (v as RealtimeProviderId))}
            >
              <SelectTrigger>
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="__none">
                  {t('admin.observability.realtimeControl.priority.noneAuto' as TranslationKey)}
                </SelectItem>
                {ALL_PROVIDERS.map((p) => (
                  <SelectItem key={p} value={p}>
                    {p === 'polling_builtin'
                      ? t('admin.observability.realtimeControl.pollingBuiltin' as TranslationKey)
                      : PROVIDER_LABEL[p]}
                  </SelectItem>
                ))}
              </SelectContent>
            </Select>
            <p className="text-xs text-muted-foreground">
              {t('admin.observability.realtimeControl.priority.lockHint' as TranslationKey)}
            </p>
          </div>
                </div>
      </AdminPanel>

      {/* Failover thresholds */}
      <AdminPanel icon={SlidersHorizontal} tone="violet" title={t('admin.observability.realtimeControl.thresholds.title' as TranslationKey)} description={t('admin.observability.realtimeControl.thresholds.description' as TranslationKey)}>
        <div className="space-y-3">
          <BoolRow
            id="fo-enabled"
            label={t('admin.observability.realtimeControl.thresholds.enableFailover' as TranslationKey)}
            hint={t('admin.observability.realtimeControl.thresholds.enableFailoverHint' as TranslationKey)}
            checked={draft.realtime_failover_enabled}
            onChange={(v) => set('realtime_failover_enabled', v)}
          />
          <BoolRow
            id="fb-enabled"
            label={t('admin.observability.realtimeControl.thresholds.enableFailback' as TranslationKey)}
            hint={t('admin.observability.realtimeControl.thresholds.enableFailbackHint' as TranslationKey)}
            checked={draft.realtime_failback_enabled}
            onChange={(v) => set('realtime_failback_enabled', v)}
          />
          <div className="grid gap-4 sm:grid-cols-2">
            <NumberField
              id="fo-cooldown"
              label={t('admin.observability.realtimeControl.thresholds.cooldown' as TranslationKey)}
              hint={t('admin.observability.realtimeControl.thresholds.cooldownHint' as TranslationKey)}
              value={draft.realtime_failover_cooldown_seconds}
              onChange={(n) => set('realtime_failover_cooldown_seconds', n)}
              min={30}
              max={86_400}
            />
            <NumberField
              id="fb-stable"
              label={t('admin.observability.realtimeControl.thresholds.stableWindow' as TranslationKey)}
              hint={t('admin.observability.realtimeControl.thresholds.stableWindowHint' as TranslationKey)}
              value={draft.realtime_failback_stable_window_seconds}
              onChange={(n) => set('realtime_failback_stable_window_seconds', n)}
              min={30}
              max={86_400}
            />
            <NumberField
              id="fo-error"
              label={t('admin.observability.realtimeControl.thresholds.errorRate' as TranslationKey)}
              hint={t('admin.observability.realtimeControl.thresholds.errorRateHint' as TranslationKey)}
              value={draft.realtime_failover_error_threshold}
              onChange={(n) => set('realtime_failover_error_threshold', n)}
              step={0.005}
              min={0}
              max={1}
            />
            <NumberField
              id="fo-latency"
              label={t('admin.observability.realtimeControl.thresholds.latency' as TranslationKey)}
              hint={t('admin.observability.realtimeControl.thresholds.latencyHint' as TranslationKey)}
              value={draft.realtime_failover_latency_threshold_ms}
              onChange={(n) => set('realtime_failover_latency_threshold_ms', n)}
              min={50}
              max={60_000}
            />
            <NumberField
              id="fo-window"
              label={t('admin.observability.realtimeControl.thresholds.healthWindow' as TranslationKey)}
              hint={t('admin.observability.realtimeControl.thresholds.healthWindowHint' as TranslationKey)}
              value={draft.realtime_failover_health_window_seconds}
              onChange={(n) => set('realtime_failover_health_window_seconds', n)}
              min={30}
              max={86_400}
            />
          </div>
                </div>
      </AdminPanel>

      {/* Save bar */}
      <div className="flex items-center justify-end gap-2">
        <Button variant="outline" onClick={resetDefaults} disabled={save.isPending}>
          <RotateCcw className="h-4 w-4 me-2" />
          {t('admin.observability.realtimeControl.resetDefaults' as TranslationKey)}
        </Button>
        <Button onClick={() => save.mutate(patch)} disabled={!dirty || save.isPending}>
          <Save className="h-4 w-4 me-2" />
          {save.isPending
            ? t('admin.observability.realtimeControl.saving' as TranslationKey)
            : dirty
              ? t('admin.observability.realtimeControl.saveChanges' as TranslationKey)
              : t('admin.observability.realtimeControl.noChanges' as TranslationKey)}
        </Button>
      </div>

      {/* Audit */}
      <AdminPanel icon={History} tone="neutral" title={t('admin.observability.realtimeControl.audit.title' as TranslationKey)} flush>
          <Table className="admin-table-cards">
            <TableHeader>
              <TableRow>
                <TableHead>{t('admin.observability.realtimeControl.audit.time' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.realtimeControl.audit.action' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.realtimeControl.audit.result' as TranslationKey)}</TableHead>
                <TableHead>{t('admin.observability.realtimeControl.audit.diff' as TranslationKey)}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {(auditQ.data ?? []).map((e) => (
                <TableRow key={e.id}>
                  <TableCell data-label={t('admin.observability.realtimeControl.audit.time' as TranslationKey)} className="text-muted-foreground text-xs whitespace-nowrap">
                    {new Date(e.created_at).toLocaleString(locale)}
                  </TableCell>
                  <TableCell data-primary className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{e.action}</TableCell>
                  <TableCell data-label={t('admin.observability.realtimeControl.audit.result' as TranslationKey)} className="text-xs">{e.result ?? '—'}</TableCell>
                  <TableCell data-label={t('admin.observability.realtimeControl.audit.diff' as TranslationKey)} className="text-xs text-muted-foreground max-w-[420px] truncate">
                    {e.config_diff && Object.keys(e.config_diff).length ? JSON.stringify(e.config_diff) : '—'}
                  </TableCell>
                </TableRow>
              ))}
              {auditQ.isError && !auditQ.data && (
                <TableRow>
                  <TableCell colSpan={4} role="alert" className="text-center text-destructive text-sm">
                    {t('adminProviders.panel.changeLogLoadFailed')}
                  </TableCell>
                </TableRow>
              )}
              {auditQ.data?.length === 0 && (
                <TableRow>
                  <TableCell colSpan={4} className="text-center text-muted-foreground text-sm">
                    {t('admin.observability.realtimeControl.audit.empty' as TranslationKey)}
                  </TableCell>
                </TableRow>
              )}
            </TableBody>
          </Table>
              </AdminPanel>
    </div>
  );
}
