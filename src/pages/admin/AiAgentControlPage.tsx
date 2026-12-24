/**
 * E12 — Super Admin AI Agent Control Center.
 * Single source of truth for the platform-wide AI Agent kill switch and
 * per-feature toggles. The Advanced tools are not switched here: they are
 * the plan feature `ai_advanced_tools` (Super Admin → Plans; owner,
 * 2026-11-03), and the card says so. Backend access to this page's
 * endpoints is enforced by the advanced-tools guard in
 * server/routes/ai-agent/index.ts (Super Admin only).
 */
import { useMemo, useState } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { Loader2, Save, Power, ShieldAlert, Sparkles, Wrench, Rocket, Bot, ToggleRight, Building2, AlertTriangle, BarChart3, ArrowUpRight } from 'lucide-react';
import { AdminPageHeader, AdminPanel, StatTile as FigureTile, StatusPill } from '@/components/admin/AdminUi';
import { Card } from '@/components/ui/card';
import { Switch } from '@/components/ui/switch';
import { Label } from '@/components/ui/label';
import { NumberInput } from '@/components/admin/settings/NumberInput';
import { Textarea } from '@/components/ui/textarea';
import { Button } from '@/components/ui/button';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { toast } from '@/hooks/use-toast';
import { aiAgentApi, type PlatformAiAgentSettings } from '@/lib/ai-agent-api';
import { sameInput, useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { useTranslation } from '@/i18n';
import { useEdition } from '@/hooks/useEdition';
import { formatToman } from '@/lib/money';

type Patch = Partial<PlatformAiAgentSettings>;

function Toggle({
  label, description, checked, onChange, disabled,
}: { label: string; description?: string; checked: boolean; onChange: (v: boolean) => void; disabled?: boolean }) {
  return (
    <div className="flex items-start justify-between gap-4 py-3 first:pt-0 last:pb-0">
      <div className="min-w-0">
        <Label className="text-sm font-medium">{label}</Label>
        {description && <p className="mt-0.5 text-xs text-muted-foreground">{description}</p>}
      </div>
      <Switch checked={checked} onCheckedChange={onChange} disabled={disabled} className="mt-0.5 shrink-0" />
    </div>
  );
}

function NumberField({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="min-w-0 space-y-1.5">
      <Label className="text-sm font-medium">{label}</Label>
      {children}
    </div>
  );
}

export default function AiAgentControlPage() {
  const { t, locale } = useTranslation();
  const edition = useEdition();
  const qc = useQueryClient();
  const { data, isLoading, error } = useQuery({
    queryKey: ['admin-ai-agent-platform-settings'],
    queryFn: () => aiAgentApi.getPlatformSettings(),
    staleTime: 10_000,
  });
  const [draft, setDraft] = useState<Patch>({});
  const { data: proactiveStats } = useQuery({
    queryKey: ['admin-ai-proactive-stats'],
    queryFn: () => aiAgentApi.getAiProactiveStats(),
    staleTime: 30_000,
  });

  const merged: PlatformAiAgentSettings | null = useMemo(() => {
    if (!data?.settings) return null;
    return { ...data.settings, ...draft } as PlatformAiAgentSettings;
  }, [data?.settings, draft]);
  useUnsavedChanges(!!data?.settings
    && (Object.keys(draft) as (keyof PlatformAiAgentSettings)[]).some((k) => !sameInput(draft[k], data.settings[k])));

  const update = useMutation({
    mutationFn: (patch: Patch) => aiAgentApi.updatePlatformSettings(patch),
    onSuccess: (saved, sent) => {
      qc.setQueryData(['admin-ai-agent-platform-settings'], { settings: saved.settings });
      qc.invalidateQueries({ queryKey: ['admin-ai-agent-platform-settings'] });
      qc.invalidateQueries({ queryKey: ['ai-agent-capabilities'] });
      // Only what was sent is saved: a change made meanwhile waits for its own save.
      setDraft((d) => Object.fromEntries(Object.entries(d).filter(([k, v]) => v !== sent[k as keyof Patch])) as Patch);
      toast({ title: t('admin.aiAgentControl.saved'), description: t('admin.aiAgentControl.savedDescription') });
    },
    onError: (e: unknown) => {
      toast({ title: t('admin.aiAgentControl.saveFailed'), description: (e as { message?: string } | null)?.message || t('admin.aiAgentControl.unableToSave'), variant: 'destructive' });
    },
  });

  if (isLoading) {
    return (
      <div className="flex items-center justify-center py-20">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  if (error || !merged) {
    return (
      <div className="mx-auto max-w-5xl">
        <Card className="flex flex-col gap-1 border-destructive/40 p-6">
          <p className="text-sm text-destructive">{t('admin.aiAgentControl.loadFailed')}</p>
          <p className="text-xs text-muted-foreground [overflow-wrap:anywhere]">{(error as { message?: string } | null)?.message}</p>
        </Card>
      </div>
    );
  }

  const set = <K extends keyof PlatformAiAgentSettings>(k: K, v: PlatformAiAgentSettings[K]) =>
    setDraft(prev => ({ ...prev, [k]: v }));

  const dirty = Object.keys(draft).length > 0;
  const killSwitchOff = !merged.ai_agent_enabled;
  const featureKeys = ['operator_assist_enabled', 'auto_answer_enabled', 'learning_enabled', 'files_enabled', 'websites_enabled', 'qna_enabled', 'kb_enabled'] as const;
  const featuresOn = featureKeys.filter((k) => merged[k]).length;

  return (
    <div className="mx-auto max-w-5xl space-y-6">
      <AdminPageHeader
        icon={Bot}
        title={t('admin.aiAgentControl.title')}
        description={t('admin.aiAgentControl.subtitle')}
        meta={killSwitchOff
          ? <StatusPill tone="danger" icon={Power}>{t('adminPages.aiMapSeo.ai.off')}</StatusPill>
          : <StatusPill tone="success" icon={Power}>{t('adminPages.aiMapSeo.ai.on')}</StatusPill>}
        actions={(
          <Button
            onClick={() => update.mutate(draft)}
            disabled={!dirty || update.isPending}
          >
            {update.isPending ? <Loader2 className="h-4 w-4 me-2 animate-spin" /> : <Save className="h-4 w-4 me-2" />}
            {t('admin.aiAgentControl.saveChanges')}
          </Button>
        )}
      />

      {dirty && (
        <div className="flex items-center gap-2 rounded-xl border border-warning/40 bg-warning/10 px-4 py-2.5 text-sm text-warning">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span className="min-w-0">{t('adminPages.aiMapSeo.ai.unsaved')}</span>
        </div>
      )}

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <FigureTile icon={Power} tone={killSwitchOff ? 'danger' : 'success'} label={t('adminPages.aiMapSeo.ai.tileStatus')} value={killSwitchOff ? t('adminPages.aiMapSeo.ai.off') : t('adminPages.aiMapSeo.ai.on')} />
        <FigureTile icon={ToggleRight} tone="violet" label={t('adminPages.aiMapSeo.ai.tileFeatures')} value={`${featuresOn} / ${featureKeys.length}`} />
        <FigureTile icon={Rocket} tone={merged.ai_proactive_nudge_enabled ? 'info' : 'neutral'} label={t('adminPages.aiMapSeo.ai.tileProactive')} value={t(`admin.aiAgentControl.proactive.mode.${merged.ai_proactive_nudge_enabled ? merged.ai_proactive_default_mode : 'off'}`)} />
        <FigureTile icon={Building2} tone="sky" label={t('adminPages.aiMapSeo.ai.tileWorkspaces')} value={proactiveStats ? proactiveStats.workspacesUsing : '—'} />
      </div>

      <div className="grid gap-6 lg:grid-cols-2">
      <AdminPanel icon={Power} tone={killSwitchOff ? 'danger' : 'success'} title={t('admin.aiAgentControl.killSwitch.title')} description={t('admin.aiAgentControl.killSwitch.description')}>
        <div className="divide-y">
        <Toggle
          label={t('admin.aiAgentControl.killSwitch.enabled')}
          description={t('admin.aiAgentControl.killSwitch.enabledHint')}
          checked={merged.ai_agent_enabled}
          onChange={(v) => set('ai_agent_enabled', v)}
        />
        <Toggle
          label={t('admin.aiAgentControl.killSwitch.navigation')}
          description={t('admin.aiAgentControl.killSwitch.navigationHint')}
          checked={merged.customer_ai_agent_visible}
          onChange={(v) => set('customer_ai_agent_visible', v)}
          disabled={killSwitchOff}
        />
        </div>
        <div className="mt-4 space-y-1.5">
          <Label className="text-sm font-medium">{t('admin.aiAgentControl.killSwitch.disabledMessage')}</Label>
          <Textarea
            value={merged.disabled_message ?? ''}
            onChange={(e) => set('disabled_message', e.target.value || null)}
            placeholder={t('admin.aiAgentControl.killSwitch.disabledMessagePlaceholder')}
            rows={3}
          />
        </div>
      </AdminPanel>

      <AdminPanel icon={Sparkles} tone="violet" title={t('admin.aiAgentControl.customer.title')} description={t('admin.aiAgentControl.customer.description')}>
        <div className="divide-y">
        <Toggle
          label={t('admin.aiAgentControl.customer.operatorAssist')}
          checked={merged.operator_assist_enabled}
          onChange={(v) => set('operator_assist_enabled', v)}
          disabled={killSwitchOff}
        />
        <Toggle
          label={t('admin.aiAgentControl.customer.autoAnswer')}
          checked={merged.auto_answer_enabled}
          onChange={(v) => set('auto_answer_enabled', v)}
          disabled={killSwitchOff}
        />
        <Toggle
          label={t('admin.aiAgentControl.customer.learning')}
          checked={merged.learning_enabled}
          onChange={(v) => set('learning_enabled', v)}
          disabled={killSwitchOff}
        />
        <Toggle label={t('admin.aiAgentControl.customer.files')} checked={merged.files_enabled} onChange={(v) => set('files_enabled', v)} disabled={killSwitchOff} />
        <Toggle label={t('admin.aiAgentControl.customer.websites')} checked={merged.websites_enabled} onChange={(v) => set('websites_enabled', v)} disabled={killSwitchOff} />
        <Toggle label={t('admin.aiAgentControl.customer.qna')} checked={merged.qna_enabled} onChange={(v) => set('qna_enabled', v)} disabled={killSwitchOff} />
        <Toggle label={t('admin.aiAgentControl.customer.knowledgeBase')} checked={merged.kb_enabled} onChange={(v) => set('kb_enabled', v)} disabled={killSwitchOff} />
        </div>
        <div className="mt-4 space-y-1.5">
          <Label className="text-sm font-medium">{t('admin.aiAgentControl.customer.maxNavItems')}</Label>
          <NumberInput
            className="sm:w-40"
            min={1} max={20}
            value={merged.max_customer_visible_nav_items}
            onNumber={(n) => set('max_customer_visible_nav_items', n)}
          />
        </div>
      </AdminPanel>

      {/* The Advanced tools are a plan feature (ai_advanced_tools, owner,
          2026-11-03): turned on per plan in Super Admin → Plans, not here.
          The old platform switches (advanced_tools_enabled and the three
          *_visible_to_customers / regression_runner_enabled) no longer
          decide anything, so they are not offered. */}
      <AdminPanel icon={Wrench} tone="neutral" className="lg:col-span-2" title={t('admin.aiAgentControl.advanced.title')} description={t('admin.aiAgentControl.advanced.description')}>
        <div data-ai-advanced-plan-note className="flex flex-wrap items-center justify-between gap-3 rounded-lg border bg-muted/30 p-3">
          <p className="min-w-0 text-xs text-muted-foreground">{t('admin.aiAgentControl.advanced.planNote')}</p>
          <Button asChild variant="outline" size="sm">
            <Link to="/admin/plans">{t('admin.aiAgentControl.advanced.openPlans')}<ArrowUpRight className="ms-1 h-3.5 w-3.5 rtl:-scale-x-100" /></Link>
          </Button>
        </div>
      </AdminPanel>

      </div>

      <AdminPanel
        icon={Rocket}
        tone="sky"
        title={t('admin.aiAgentControl.proactive.title')}
        description={t('admin.aiAgentControl.proactive.description')}
      >
        <div className="space-y-5">
        <Toggle
          label={t('admin.aiAgentControl.proactive.enabled')}
          description={t('admin.aiAgentControl.proactive.enabledHint')}
          checked={merged.ai_proactive_nudge_enabled}
          onChange={(v) => set('ai_proactive_nudge_enabled', v)}
        />
        <div className="space-y-1.5">
          <Label className="text-sm font-medium">{t('admin.aiAgentControl.proactive.defaultMode')}</Label>
          <Select
            value={merged.ai_proactive_default_mode}
            onValueChange={(v) => set('ai_proactive_default_mode', v as PlatformAiAgentSettings['ai_proactive_default_mode'])}
            disabled={!merged.ai_proactive_nudge_enabled}
          >
            <SelectTrigger className="w-full sm:w-64"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="off">{t('admin.aiAgentControl.proactive.mode.off')}</SelectItem>
              <SelectItem value="conservative">{t('admin.aiAgentControl.proactive.mode.conservative')}</SelectItem>
              <SelectItem value="balanced">{t('admin.aiAgentControl.proactive.mode.balanced')}</SelectItem>
              <SelectItem value="active">{t('admin.aiAgentControl.proactive.mode.active')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
        <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-3">
          <NumberField label={t('admin.aiAgentControl.proactive.maxPerSessionCeiling')}>
            <NumberInput
              min={0} max={20}
              value={merged.ai_proactive_max_per_session_ceiling}
              onNumber={(n) => set('ai_proactive_max_per_session_ceiling', n)}
              disabled={!merged.ai_proactive_nudge_enabled}
            />
          </NumberField>
          <NumberField label={t('admin.aiAgentControl.proactive.minCooldownCeiling')}>
            <NumberInput
              min={0}
              value={merged.ai_proactive_min_cooldown_seconds_ceiling}
              onNumber={(n) => set('ai_proactive_min_cooldown_seconds_ceiling', n)}
              disabled={!merged.ai_proactive_nudge_enabled}
            />
          </NumberField>
          <NumberField label={t('admin.aiAgentControl.proactive.maxEvalsPerSessionCeiling')}>
            <NumberInput
              min={0}
              value={merged.ai_proactive_max_evaluations_per_session_ceiling}
              onNumber={(n) => set('ai_proactive_max_evaluations_per_session_ceiling', n)}
              disabled={!merged.ai_proactive_nudge_enabled}
            />
          </NumberField>
          <NumberField label={t('admin.aiAgentControl.proactive.maxEvalsPerDayCeiling')}>
            <NumberInput
              min={0}
              value={merged.ai_proactive_max_evaluations_per_day_ceiling}
              onNumber={(n) => set('ai_proactive_max_evaluations_per_day_ceiling', n)}
              disabled={!merged.ai_proactive_nudge_enabled}
            />
          </NumberField>
          <NumberField label={t('admin.aiAgentControl.proactive.maxMessageLength')}>
            <NumberInput
              min={40} max={600}
              value={merged.ai_proactive_max_message_length}
              onNumber={(n) => set('ai_proactive_max_message_length', n)}
              disabled={!merged.ai_proactive_nudge_enabled}
            />
          </NumberField>
          <NumberField label={t('admin.aiAgentControl.proactive.minConfidenceFloor')}>
            <NumberInput
              min={0} max={1} step={0.05}
              value={merged.ai_proactive_min_confidence_floor}
              onNumber={(n) => set('ai_proactive_min_confidence_floor', n)}
              disabled={!merged.ai_proactive_nudge_enabled}
            />
          </NumberField>
        </div>

        {proactiveStats && (
          <div className="border-t pt-4">
              <p className="mb-3 flex items-center gap-1.5 text-xs font-semibold text-muted-foreground"><BarChart3 className="h-3.5 w-3.5" />{t('admin.aiAgentControl.proactive.analytics')}</p>
              <div className="grid grid-cols-2 gap-2 sm:grid-cols-4">
                <StatTile label={t('admin.aiAgentControl.proactive.stats.workspacesUsing')} value={proactiveStats.workspacesUsing} />
                <StatTile label={t('admin.aiAgentControl.proactive.stats.shown')} value={proactiveStats.counters.shown} />
                <StatTile label={t('admin.aiAgentControl.proactive.stats.ctaClicked')} value={proactiveStats.counters.cta_clicked} />
                <StatTile label={t('admin.aiAgentControl.proactive.stats.conversations')} value={proactiveStats.counters.conversation_started} />
                <StatTile label={t('admin.aiAgentControl.proactive.stats.cost')} value={`$${proactiveStats.aiUsage.costUsd.toFixed(2)}`} />
                <StatTile label={t('admin.aiAgentControl.proactive.stats.charge')} value={edition.isIran
                    // Stored Rial, read as Toman; one decimal so a few Rial do not read as 0.
                    ? formatToman(proactiveStats.aiUsage.chargeIrr, locale, { maximumFractionDigits: 1 })
                    : typeof proactiveStats.aiUsage.chargeUsd === 'number'
                      ? `$${proactiveStats.aiUsage.chargeUsd.toFixed(2)}`
                      : edition.formatAmount(proactiveStats.aiUsage.chargeIrr, 'IRR')} />
                <StatTile label={t('admin.aiAgentControl.proactive.stats.evaluated24h')} value={proactiveStats.last24h.evaluated} />
                <StatTile label={t('admin.aiAgentControl.proactive.stats.suppressed24h')} value={proactiveStats.last24h.suppressed} />
              </div>
          </div>
        )}
        </div>
      </AdminPanel>

      <Card className="flex items-start gap-3 border-warning/40 bg-warning/5 p-4 shadow-sm">
        <ShieldAlert className="mt-0.5 h-4 w-4 shrink-0 text-warning" />
        <div className="text-xs text-muted-foreground">
          {t('admin.aiAgentControl.adminNotice')}
        </div>
      </Card>
    </div>
  );
}

function StatTile({ label, value }: { label: string; value: number | string }) {
  return (
    <div className="min-w-0 rounded-lg border bg-muted/30 px-3 py-2.5">
      <p className="text-base font-bold tabular-nums [overflow-wrap:anywhere]">{value}</p>
      <p className="mt-0.5 text-[11px] text-muted-foreground">{label}</p>
    </div>
  );
}
