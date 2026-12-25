/**
 * Phase 7.5 — Admin Enforcement panel.
 * Read/write surface for SLO breaches, enforcement rules, active actions,
 * and the safety flags (kill switch, dry-run, max concurrent).
 */
import { useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AdminPanel, AdminTabsList, AdminTabsTrigger } from '@/components/admin/AdminUi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Switch } from '@/components/ui/switch';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { useToast } from '@/hooks/use-toast';
import {
  fetchEnforcementRules,
  fetchEnforcementFlags,
  updateEnforcementFlags,
  updateEnforcementRule,
  fetchSloBreaches,
  fetchEnforcementActions,
  fetchActiveEnforcementActions,
  evaluateEnforcementNow,
  overrideEnforcementAction,
  fetchEnforcementNormalizations,
  type EnforcementFlags,
} from '@/lib/admin-enforcement-api';
import { AlertTriangle, GitMerge, History, ListChecks, Play, Power, ShieldAlert, ShieldCheck, ShieldOff } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { ReadPending } from '@/components/common/ReadPending';
import { pollState } from '@/lib/queryRetry';
import { refusalText } from '@/lib/refusedFields';

function fmtTime(iso: string, locale: string): string {
  return new Date(iso).toLocaleString(locale);
}

export default function EnforcementPanel() {
  const qc = useQueryClient();
  const { toast } = useToast();
  const { t, locale } = useTranslation();
  const [tab, setTab] = useState<'overview' | 'rules' | 'breaches' | 'history' | 'normalizations'>('overview');

  const flagsQ = useQuery({
    queryKey: ['enforcement-flags'],
    queryFn: fetchEnforcementFlags,
    refetchInterval: 15_000,
  });
  const rulesQ = useQuery({
    queryKey: ['enforcement-rules'],
    queryFn: fetchEnforcementRules,
    refetchInterval: 30_000,
  });
  const activeQ = useQuery({
    queryKey: ['enforcement-active'],
    queryFn: fetchActiveEnforcementActions,
    refetchInterval: 10_000,
  });
  const breachesQ = useQuery({
    queryKey: ['enforcement-breaches'],
    queryFn: () => fetchSloBreaches(),
    refetchInterval: 30_000,
  });
  const actionsQ = useQuery({
    queryKey: ['enforcement-actions'],
    queryFn: () => fetchEnforcementActions(50),
    refetchInterval: 30_000,
  });
  const normsQ = useQuery({
    queryKey: ['enforcement-normalizations'],
    queryFn: () => fetchEnforcementNormalizations(50),
    refetchInterval: 30_000,
  });

  const flagsMut = useMutation({
    mutationFn: (patch: Partial<EnforcementFlags>) => updateEnforcementFlags(patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['enforcement-flags'] });
      toast({ title: t('admin.observability.enforcement.flagsUpdated' as TranslationKey) });
    },
    onError: (e: Error) =>
      toast({
        title: t('admin.observability.enforcement.updateFailed' as TranslationKey),
        description: refusalText(e, t, t('settings.errors.generic'), {
          max_concurrent: t('admin.observability.enforcement.safety.maxConcurrent' as TranslationKey),
        }),
        variant: 'destructive',
      }),
  });

  const ruleMut = useMutation({
    mutationFn: ({ id, patch }: { id: string; patch: Parameters<typeof updateEnforcementRule>[1] }) => updateEnforcementRule(id, patch),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['enforcement-rules'] });
      toast({ title: t('admin.observability.enforcement.ruleUpdated' as TranslationKey) });
    },
    onError: (e: Error) =>
      toast({
        title: t('admin.observability.enforcement.ruleUpdateFailed' as TranslationKey),
        description: refusalText(e, t, t('settings.errors.generic'), {
          cooldown_seconds: t('admin.observability.enforcement.rules.cooldown' as TranslationKey),
          ttl_seconds: t('admin.observability.enforcement.rules.ttl' as TranslationKey),
          priority: t('admin.observability.enforcement.rules.priority' as TranslationKey),
        }),
        variant: 'destructive',
      }),
  });

  const evalMut = useMutation({
    mutationFn: evaluateEnforcementNow,
    onSuccess: (data) => {
      qc.invalidateQueries({ queryKey: ['enforcement-active'] });
      qc.invalidateQueries({ queryKey: ['enforcement-breaches'] });
      qc.invalidateQueries({ queryKey: ['enforcement-actions'] });
      toast({
        title: t('admin.observability.enforcement.cycleComplete' as TranslationKey),
        description: t('admin.observability.enforcement.cycleSummary' as TranslationKey, {
          triggered: data.enforcement?.triggered ?? 0,
          opened: data.slo?.opened ?? 0,
        }),
      });
    },
    onError: (e: Error) =>
      toast({
        title: t('admin.observability.enforcement.cycleFailed' as TranslationKey),
        description: e.message,
        variant: 'destructive',
      }),
  });

  const overrideMut = useMutation({
    mutationFn: overrideEnforcementAction,
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['enforcement-active'] });
      toast({ title: t('admin.observability.enforcement.actionOverridden' as TranslationKey) });
    },
    onError: (e: Error) =>
      toast({
        title: t('admin.observability.enforcement.overrideFailed' as TranslationKey),
        description: e.message,
        variant: 'destructive',
      }),
  });

  const flags = flagsQ.data?.flags;
  const active = activeQ.data?.active || [];
  const rules = rulesQ.data?.rules || [];
  const breaches = breachesQ.data?.breaches || [];
  const actions = actionsQ.data?.actions || [];
  const norms = normsQ.data?.normalizations || [];

  const openBreaches = breaches.filter((b) => b.state === 'open');

  return (
    <div className="space-y-6">
      {/* Safety flags */}
      <AdminPanel icon={ShieldAlert} title={t('admin.observability.enforcement.safety.title' as TranslationKey)} description={t('admin.observability.enforcement.safety.description' as TranslationKey)}>
        <div className="space-y-4">
          {flagsQ.isLoading && <p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>}
          {flagsQ.isError && !flags && (
            <p role="alert" className="text-destructive text-sm">{t('admin.observability.metrics.loadFailed' as TranslationKey)}</p>
          )}
          {flags && (
            <div className="grid gap-4 sm:grid-cols-3">
              <div className="flex items-center justify-between rounded-md border border-border p-3">
                <div>
                  <Label className="text-foreground flex items-center gap-2 text-sm">
                    <Power className="h-3.5 w-3.5" /> {t('admin.observability.enforcement.safety.killSwitch' as TranslationKey)}
                  </Label>
                  <p className="text-muted-foreground text-xs">
                    {t('admin.observability.enforcement.safety.killSwitchHint' as TranslationKey)}
                  </p>
                </div>
                <Switch checked={flags.kill_switch} onCheckedChange={(v) => flagsMut.mutate({ kill_switch: v })} />
              </div>
              <div className="flex items-center justify-between rounded-md border border-border p-3">
                <div>
                  <Label className="text-foreground text-sm">
                    {t('admin.observability.enforcement.safety.dryRun' as TranslationKey)}
                  </Label>
                  <p className="text-muted-foreground text-xs">
                    {t('admin.observability.enforcement.safety.dryRunHint' as TranslationKey)}
                  </p>
                </div>
                <Switch checked={flags.dry_run} onCheckedChange={(v) => flagsMut.mutate({ dry_run: v })} />
              </div>
              <div className="rounded-md border border-border p-3">
                <Label className="text-foreground text-sm">
                  {t('admin.observability.enforcement.safety.maxConcurrent' as TranslationKey)}
                </Label>
                <Input
                  type="number"
                  min={1}
                  max={50}
                  defaultValue={flags.max_concurrent}
                  className="mt-2"
                  onBlur={(e) => {
                    const field = e.currentTarget;
                    const v = parseInt(field.value, 10);
                    if (Number.isFinite(v) && v !== flags.max_concurrent) {
                      // What was not saved does not stay in the field.
                      flagsMut.mutate({ max_concurrent: v }, { onError: () => { field.value = String(flags.max_concurrent); } });
                    }
                  }}
                />
                <p className="text-muted-foreground mt-1 text-xs">
                  {t('admin.observability.enforcement.safety.maxConcurrentHint' as TranslationKey)}
                </p>
              </div>
            </div>
          )}
          <div className="flex items-center justify-between border-t border-border pt-3">
            <div className="flex items-center gap-2">
              {!flags ? null : flags.kill_switch ? (
                <Badge className="bg-destructive/15 text-destructive">
                  <ShieldOff className="me-1 h-3 w-3" /> {t('admin.observability.enforcement.disabled' as TranslationKey)}
                </Badge>
              ) : (
                <Badge className="bg-success/15 text-success">
                  <ShieldCheck className="me-1 h-3 w-3" /> {t('admin.observability.enforcement.live' as TranslationKey)}
                </Badge>
              )}
              {flags?.dry_run && (
                <Badge variant="outline">{t('admin.observability.enforcement.dryRunBadge' as TranslationKey)}</Badge>
              )}
            </div>
            <Button size="sm" variant="outline" onClick={() => evalMut.mutate()} disabled={evalMut.isPending}>
              <Play className="me-1 h-3 w-3" />
              {evalMut.isPending
                ? t('admin.observability.enforcement.running' as TranslationKey)
                : t('admin.observability.enforcement.evaluateNow' as TranslationKey)}
            </Button>
          </div>
                </div>
      </AdminPanel>

      <Tabs value={tab} onValueChange={(v) => setTab(v as typeof tab)} className="space-y-4">
        <AdminTabsList>
          <AdminTabsTrigger value="overview">
            {t('admin.observability.enforcement.tabs.active' as TranslationKey, { count: activeQ.data ? active.length : '—' })}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="rules">
            {t('admin.observability.enforcement.tabs.rules' as TranslationKey, { count: rulesQ.data ? rules.length : '—' })}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="breaches">
            {t('admin.observability.enforcement.tabs.breaches' as TranslationKey, { count: breachesQ.data ? openBreaches.length : '—' })}
          </AdminTabsTrigger>
          <AdminTabsTrigger value="history">{t('admin.observability.enforcement.tabs.history' as TranslationKey)}</AdminTabsTrigger>
          <AdminTabsTrigger value="normalizations">
            {t('admin.observability.enforcement.tabs.normalizations' as TranslationKey, { count: normsQ.data ? norms.length : '—' })}
          </AdminTabsTrigger>
        </AdminTabsList>

        {/* Active enforcement actions */}
        <TabsContent value="overview" className="mt-0">
          <AdminPanel icon={ShieldCheck} tone="warning" title={t('admin.observability.enforcement.active.title' as TranslationKey)} description={t('admin.observability.enforcement.active.description' as TranslationKey)}>
              {!activeQ.data ? <ReadPending query={pollState(activeQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} /> : active.length === 0 ? (
                <p className="text-muted-foreground text-sm">
                  {t('admin.observability.enforcement.active.empty' as TranslationKey)}
                </p>
              ) : (
                <Table className="admin-table-cards">
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('admin.observability.enforcement.action' as TranslationKey)}</TableHead>
                      <TableHead>{t('admin.observability.enforcement.rule' as TranslationKey)}</TableHead>
                      <TableHead>{t('admin.observability.enforcement.scope' as TranslationKey)}</TableHead>
                      <TableHead>{t('admin.observability.enforcement.started' as TranslationKey)}</TableHead>
                      <TableHead>{t('admin.observability.enforcement.expires' as TranslationKey)}</TableHead>
                      <TableHead></TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {active.map((a) => (
                      <TableRow key={a.id}>
                        <TableCell data-primary className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{a.action_type}</TableCell>
                        <TableCell data-label={t('admin.observability.enforcement.rule' as TranslationKey)} className="text-xs">{a.trigger_rule_slug || '—'}</TableCell>
                        <TableCell data-label={t('admin.observability.enforcement.scope' as TranslationKey)} className="text-xs">
                          {String(a.details?.scope_type ?? 'platform')}:{String(a.details?.scope_key ?? 'platform').slice(0, 12)}
                        </TableCell>
                        <TableCell data-label={t('admin.observability.enforcement.started' as TranslationKey)} className="text-xs">{fmtTime(a.started_at, locale)}</TableCell>
                        <TableCell data-label={t('admin.observability.enforcement.expires' as TranslationKey)} className="text-xs">{fmtTime(a.expires_at, locale)}</TableCell>
                        <TableCell>
                          <Button
                            size="sm"
                            variant="ghost"
                            onClick={() => overrideMut.mutate(a.id)}
                            disabled={overrideMut.isPending}
                          >
                            {t('admin.observability.enforcement.endNow' as TranslationKey)}
                          </Button>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
                      </AdminPanel>
        </TabsContent>

        {/* Rules */}
        <TabsContent value="rules" className="mt-0">
          <AdminPanel icon={ListChecks} title={t('admin.observability.enforcement.rules.title' as TranslationKey)} description={t('admin.observability.enforcement.rules.description' as TranslationKey)}>
            <div className="space-y-3">
              {rules.map((r) => (
                <div key={r.id} className="rounded-md border border-border p-3 space-y-2">
                  <div className="flex items-start justify-between gap-2">
                    <div className="min-w-0">
                      <p className="text-foreground font-medium text-sm flex items-center gap-2">
                        {r.title}
                        {r.is_builtin && (
                          <Badge variant="outline" className="text-[10px]">
                            {t('admin.observability.enforcement.rules.builtin' as TranslationKey)}
                          </Badge>
                        )}
                        <Badge variant="outline" className="text-[10px] font-mono">
                          {t('admin.observability.enforcement.rules.priorityShort' as TranslationKey)}{' '}
                          {r.priority.toLocaleString(locale)}
                        </Badge>
                      </p>
                      <p className="text-muted-foreground text-xs">{r.description}</p>
                      <p className="text-muted-foreground mt-1 text-xs">
                        {t('admin.observability.enforcement.trigger' as TranslationKey)}:{' '}
                        <span className="font-mono">
                          {t(`admin.observability.enforcement.triggerTypes.${r.trigger_type}` as TranslationKey)}
                        </span>
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {r.actions_json.map((a) => (
                          <Badge key={a} variant="outline" className="text-[10px] font-mono">
                            {a}
                          </Badge>
                        ))}
                      </div>
                    </div>
                    <Switch
                      checked={r.enabled}
                      onCheckedChange={(v) => ruleMut.mutate({ id: r.id, patch: { enabled: v } })}
                    />
                  </div>
                  <div className="grid grid-cols-3 gap-3">
                    <div>
                      <Label className="text-muted-foreground text-xs">
                        {t('admin.observability.enforcement.rules.cooldown' as TranslationKey)}
                      </Label>
                      <Input
                        type="number"
                        min={60}
                        max={86_400}
                        defaultValue={r.cooldown_seconds}
                        onBlur={(e) => {
                          const field = e.currentTarget;
                          const v = parseInt(field.value, 10);
                          if (Number.isFinite(v) && v !== r.cooldown_seconds) {
                            ruleMut.mutate({ id: r.id, patch: { cooldown_seconds: v } }, { onError: () => { field.value = String(r.cooldown_seconds); } });
                          }
                        }}
                      />
                    </div>
                    <div>
                      <Label className="text-muted-foreground text-xs">
                        {t('admin.observability.enforcement.rules.ttl' as TranslationKey)}
                      </Label>
                      <Input
                        type="number"
                        min={60}
                        max={86_400}
                        defaultValue={r.ttl_seconds}
                        onBlur={(e) => {
                          const field = e.currentTarget;
                          const v = parseInt(field.value, 10);
                          if (Number.isFinite(v) && v !== r.ttl_seconds) {
                            ruleMut.mutate({ id: r.id, patch: { ttl_seconds: v } }, { onError: () => { field.value = String(r.ttl_seconds); } });
                          }
                        }}
                      />
                    </div>
                    <div>
                      <Label className="text-muted-foreground text-xs">
                        {t('admin.observability.enforcement.rules.priority' as TranslationKey)}
                      </Label>
                      <Input
                        type="number"
                        min={0}
                        max={1000}
                        defaultValue={r.priority}
                        onBlur={(e) => {
                          const field = e.currentTarget;
                          const v = parseInt(field.value, 10);
                          if (Number.isFinite(v) && v !== r.priority) {
                            ruleMut.mutate({ id: r.id, patch: { priority: v } }, { onError: () => { field.value = String(r.priority); } });
                          }
                        }}
                      />
                    </div>
                  </div>
                </div>
              ))}
              {!rulesQ.data && <ReadPending query={pollState(rulesQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} />}
              {rulesQ.data && rules.length === 0 && (
                <p className="text-muted-foreground text-sm">
                  {t('admin.observability.enforcement.rules.empty' as TranslationKey)}
                </p>
              )}
                        </div>
          </AdminPanel>
        </TabsContent>

        {/* Open breaches */}
        <TabsContent value="breaches" className="mt-0">
          <AdminPanel icon={AlertTriangle} title={t('admin.observability.enforcement.breaches.title' as TranslationKey)} description={t('admin.observability.enforcement.breaches.description' as TranslationKey)} flush>
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow>
                    <TableHead>SLO</TableHead>
                    <TableHead>{t('admin.observability.enforcement.scope' as TranslationKey)}</TableHead>
                    <TableHead>{t('admin.observability.enforcement.breaches.observedTarget' as TranslationKey)}</TableHead>
                    <TableHead>{t('admin.observability.enforcement.state' as TranslationKey)}</TableHead>
                    <TableHead>{t('admin.observability.enforcement.breaches.lastBreach' as TranslationKey)}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {breaches.map((b) => (
                    <TableRow key={b.id}>
                      <TableCell data-primary className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{b.slo_slug}</TableCell>
                      <TableCell data-label={t('admin.observability.enforcement.scope' as TranslationKey)} className="text-xs">
                        {b.scope_type}:{b.scope_key.slice(0, 12)}
                      </TableCell>
                      <TableCell data-label={t('admin.observability.enforcement.breaches.observedTarget' as TranslationKey)} className="text-xs font-mono">
                        {b.observed_value ?? '—'} / {b.target_value} ({b.target_type})
                      </TableCell>
                      <TableCell data-label={t('admin.observability.enforcement.state' as TranslationKey)}>
                        {b.state === 'open' ? (
                          <Badge className="bg-destructive/15 text-destructive">
                            {t('admin.observability.enforcement.breaches.openCount' as TranslationKey, {
                              count: b.consecutive_breaches,
                            })}
                          </Badge>
                        ) : (
                          <Badge variant="outline">{t('admin.observability.enforcement.resolved' as TranslationKey)}</Badge>
                        )}
                      </TableCell>
                      <TableCell data-label={t('admin.observability.enforcement.breaches.lastBreach' as TranslationKey)} className="text-xs">{fmtTime(b.last_breach_at, locale)}</TableCell>
                    </TableRow>
                  ))}
                  {!breachesQ.data && (
                    <TableRow>
                      <TableCell colSpan={5}><ReadPending query={pollState(breachesQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} /></TableCell>
                    </TableRow>
                  )}
                  {breachesQ.data && breaches.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-muted-foreground text-center text-sm">
                        {t('admin.observability.enforcement.breaches.empty' as TranslationKey)}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
                      </AdminPanel>
        </TabsContent>

        {/* History */}
        <TabsContent value="history" className="mt-0">
          <AdminPanel icon={History} tone="violet" title={t('admin.observability.enforcement.history.title' as TranslationKey)} description={t('admin.observability.enforcement.history.description' as TranslationKey)} flush>
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow>
                    <TableHead>{t('admin.observability.enforcement.time' as TranslationKey)}</TableHead>
                    <TableHead>{t('admin.observability.enforcement.rule' as TranslationKey)}</TableHead>
                    <TableHead>{t('admin.observability.enforcement.trigger' as TranslationKey)}</TableHead>
                    <TableHead>{t('admin.observability.enforcement.scope' as TranslationKey)}</TableHead>
                    <TableHead>{t('admin.observability.enforcement.mode' as TranslationKey)}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {actions.map((a) => (
                    <TableRow key={a.id}>
                      <TableCell data-label={t('admin.observability.enforcement.time' as TranslationKey)} className="text-xs whitespace-nowrap">{fmtTime(a.created_at, locale)}</TableCell>
                      <TableCell data-primary className="font-mono text-xs max-md:[overflow-wrap:anywhere]">{a.rule_slug}</TableCell>
                      <TableCell data-label={t('admin.observability.enforcement.trigger' as TranslationKey)} className="text-xs">
                        {t(`admin.observability.enforcement.triggerTypes.${a.trigger_type}` as TranslationKey)}
                      </TableCell>
                      <TableCell data-label={t('admin.observability.enforcement.scope' as TranslationKey)} className="text-xs">
                        {a.scope_type}:{a.scope_key.slice(0, 12)}
                      </TableCell>
                      <TableCell data-label={t('admin.observability.enforcement.mode' as TranslationKey)}>
                        {a.dry_run ? (
                          <Badge variant="outline">{t('admin.observability.enforcement.dryRunBadge' as TranslationKey)}</Badge>
                        ) : (
                          <Badge className="bg-primary/15 text-primary">
                            {t('admin.observability.enforcement.applied' as TranslationKey)}
                          </Badge>
                        )}
                      </TableCell>
                    </TableRow>
                  ))}
                  {!actionsQ.data && (
                    <TableRow>
                      <TableCell colSpan={5}><ReadPending query={pollState(actionsQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} /></TableCell>
                    </TableRow>
                  )}
                  {actionsQ.data && actions.length === 0 && (
                    <TableRow>
                      <TableCell colSpan={5} className="text-muted-foreground text-center text-sm">
                        {t('admin.observability.enforcement.history.empty' as TranslationKey)}
                      </TableCell>
                    </TableRow>
                  )}
                </TableBody>
              </Table>
                      </AdminPanel>
        </TabsContent>

        {/* Normalizations */}
        <TabsContent value="normalizations" className="mt-0">
          <AdminPanel icon={GitMerge} title={t('admin.observability.enforcement.normalizations.title' as TranslationKey)} description={t('admin.observability.enforcement.normalizations.description' as TranslationKey)}>
            <div className="space-y-3">
              {!normsQ.data && <ReadPending query={pollState(normsQ)} skeleton={<p className="text-muted-foreground text-sm">{t('admin.common.loading' as TranslationKey)}</p>} />}
              {normsQ.data && norms.length === 0 && (
                <p className="text-muted-foreground text-sm">
                  {t('admin.observability.enforcement.normalizations.empty' as TranslationKey)}
                </p>
              )}
              {norms.map((n) => (
                <div key={n.id} className="rounded-md border border-border p-3 space-y-2">
                  <div className="flex items-center justify-between">
                    <p className="text-foreground text-sm font-medium">{fmtTime(n.created_at, locale)}</p>
                    <Badge variant="outline" className="text-[10px]">
                      {t('admin.observability.enforcement.normalizations.changes' as TranslationKey, { count: n.reasons.length })}
                    </Badge>
                  </div>
                  <div className="grid gap-2 sm:grid-cols-2">
                    <div>
                      <p className="text-muted-foreground text-[11px] uppercase">
                        {t('admin.observability.enforcement.normalizations.raw' as TranslationKey)}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {n.raw_actions.map((r, i) => (
                          <Badge key={i} variant="outline" className="text-[10px] font-mono">
                            {r.action_type} · {r.rule_slug} · p{r.rule_priority}
                          </Badge>
                        ))}
                      </div>
                    </div>
                    <div>
                      <p className="text-muted-foreground text-[11px] uppercase">
                        {t('admin.observability.enforcement.normalizations.normalized' as TranslationKey)}
                      </p>
                      <div className="mt-1 flex flex-wrap gap-1">
                        {n.normalized_actions.map((r, i) => (
                          <Badge key={i} className="bg-primary/15 text-primary text-[10px] font-mono">
                            {r.action_type} · {r.rule_slug} · p{r.rule_priority}
                          </Badge>
                        ))}
                      </div>
                    </div>
                  </div>
                  <ul className="text-muted-foreground space-y-1 text-xs">
                    {n.reasons.map((r, i) => (
                      <li key={i}>
                        <span className="font-mono text-foreground/70">[{r.kind}]</span>{' '}
                        <span className="font-mono">{r.action_type}</span> ({r.rule_slug}) — {r.detail}
                      </li>
                    ))}
                  </ul>
                </div>
              ))}
                        </div>
          </AdminPanel>
        </TabsContent>
      </Tabs>
    </div>
  );
}
