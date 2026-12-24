/**
 * Super Admin — AI Usage Billing.
 *
 * Cost, margin, pricing (rate cards / FX / sell policy), run explorer and
 * billing health. Everything here is platform-internal: workspaces never see
 * provider cost, FX or the margin multiplier.
 *
 * Presentation rules:
 *  - money is STORED in Rial and SHOWN in Toman (conversion only in money())
 *    in the Iranian edition. The International edition shows no Toman: its
 *    ledger amounts are plain numbers until the AI ledger is denominated in
 *    USD, and its exchange-rate card takes the plain USD→IRR rate the credit
 *    is counted with (no Iranian market quotes);
 *  - every label goes through i18n and the page follows the document direction;
 *  - health is rendered as explained tables, never raw JSON.
 */
// The AI billing API answers with free-form JSON (health reports, rate-card
// components, run rows) that this page renders field by field through txt(),
// nf() and money(); it has no typed contract yet, so `any` is allowed here.
/* eslint-disable @typescript-eslint/no-explicit-any */
import { useContext, useEffect, useState, useCallback } from 'react';
import { QueryClientContext } from '@tanstack/react-query';
import { API_BASE } from '@/lib/apiBase';
import { formatToman, tomanLabel } from '@/lib/money';
import { amountFromText, rialFromTomanText, tomanTextFromRial } from '@/lib/planPrice';
import { decimalText } from '@/lib/asciiDigits';
import { modelKindOf } from '../../../shared/ai/modelCatalog';
import { useEdition } from '@/hooks/useEdition';
import { adminSimpleBillingKeys } from '@/lib/adminSimpleBillingApi';
import { useTranslation, type TranslationKey } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { Tabs, TabsContent } from '@/components/ui/tabs';
import { AdminPageHeader, AdminPanel, AdminTabsList, AdminTabsTrigger, ConfirmDialog, SettingRow, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Switch } from '@/components/ui/switch';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { toast } from '@/lib/toast';
import {
  Loader2,
  RefreshCw,
  ShieldAlert,
  DownloadCloud,
  Activity,
  CircleDollarSign,
  TrendingUp,
  Wallet,
  AlertTriangle,
  CheckCircle2,
  Clock,
  Cpu,
  ExternalLink,
  Fingerprint,
  GitMerge,
  HeartPulse,
  Landmark,
  Layers,
  ListChecks,
  Percent,
  Tags,
  Timer,
} from 'lucide-react';

/** What was refused, and the fields it was refused for (server/routes/aiBilling.ts). */
class RefusedError extends Error {
  constructor(message: string, readonly fields: string[]) { super(message); }
}
const FIELDS_OF_CODE: Record<string, string[]> = { invalid_price: ['components'], invalid_rate: ['rate'], invalid_multiplier: ['multiplier'] };

async function api<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`${API_BASE}/api/ai-billing${path}`, {
    credentials: 'include',
    headers: { 'Content-Type': 'application/json' },
    ...init,
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new RefusedError(body.error || body.message || `HTTP ${res.status}`, FIELDS_OF_CODE[body.error] ?? Object.keys(body.fields ?? {}));
  }
  return body as T;
}

export default function AiBillingPage() {
  const { t, locale, dir } = useTranslation();
  const edition = useEdition();
  const queryClient = useContext(QueryClientContext);

  /** Plain counts (runs, tokens). */
  const nf = (n: unknown) => new Intl.NumberFormat(locale).format(Math.round(Number(n) || 0));
  /**
   * Money — stored IRR, displayed Toman (Iranian edition) with one decimal, so
   * an AI charge of a few Rial does not read as 0 Toman; a plain number elsewhere.
   */
  const money = (irr: unknown) =>
    edition.isIran
      ? formatToman(Number(irr ?? 0), locale, { maximumFractionDigits: 1 })
      : new Intl.NumberFormat(locale, { maximumFractionDigits: 2 }).format(Number(irr ?? 0) || 0);
  const usd = (n: unknown, digits = 4) => `$${(Number(n) || 0).toFixed(digits)}`;
  const when = (v?: string | null) => (v ? formatDateTime(v) : '—');
  /** Renders any API value safely — some columns can return JSON objects. */
  const txt = (v: unknown, fallback = '—'): string => {
    if (v == null || v === '') return fallback;
    if (typeof v === 'string') return v;
    if (typeof v === 'number' || typeof v === 'boolean') return String(v);
    const o = v as Record<string, unknown>;
    if (typeof o.message === 'string') return o.message;
    try { return JSON.stringify(v); } catch { return fallback; }
  };

  /** What the exchange rate is typed in: Toman in the Iranian edition, else Rial, the AI credit's own unit. */
  const fxUnit = edition.isIran ? tomanLabel(locale) : 'IRR';
  /** A publish that was refused, said with the names its fields have on this page. */
  const refusal = (err: unknown): string => {
    const names: Record<string, string> = {
      provider: t('aiBilling.provider'),
      modelKey: t('aiBilling.model'),
      components: `${t('aiBilling.inputPerMillion')}, ${t('aiBilling.outputPerMillion')}`,
      rate: t('aiBilling.fxManual', { unit: fxUnit }),
      multiplier: t('aiBilling.sellPolicy'),
    };
    if (err instanceof RefusedError && err.fields.length) {
      return t('aiBilling.checkFields', { fields: err.fields.map((f) => names[f] ?? f).join(', ') });
    }
    return (err as Error).message;
  };
  /** An entry point no text names yet is shown as it is stored. */
  const entryPoint = (value: unknown): string => {
    const key = `aiBilling.entryPoints.${txt(value)}`;
    const label = t(key as TranslationKey);
    return label === key ? txt(value) : label;
  };

  const [loading, setLoading] = useState(true);
  const [overview, setOverview] = useState<any>(null);
  const [pricing, setPricing] = useState<any>({ rateCards: [], exchangeRates: [], sellPolicies: [] });
  const [coverage, setCoverage] = useState<any>(null);
  const [runs, setRuns] = useState<any[]>([]);
  const [health, setHealth] = useState<any>(null);
  const [saving, setSaving] = useState(false);
  /** The question the switch asks before it moves; `enforce` stays while it closes. */
  const [question, setQuestion] = useState({ open: false, enforce: true });
  const [fxLoading, setFxLoading] = useState(false);
  const [quotes, setQuotes] = useState<any[] | null>(null);

  const [fxRate, setFxRate] = useState('');
  const [multiplier, setMultiplier] = useState('');
  const [card, setCard] = useState({ provider: '', modelKey: '', input: '', output: '' });

  const [updatedAt, setUpdatedAt] = useState<Date | null>(null);

  /** `silent` = background live tick: refresh data without flashing the spinner. */
  const load = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      const [o, p, c, r, h] = await Promise.all([
        api<any>('/admin/overview'),
        api<any>('/admin/pricing'),
        api<any>('/admin/pricing/coverage').catch(() => null),
        api<any>('/admin/runs?limit=50'),
        api<any>('/admin/health'),
      ]);
      setOverview(o);
      setPricing(p);
      setCoverage(c);
      setRuns(r.runs || []);
      setHealth(h);
      setUpdatedAt(new Date());
    } catch (err: unknown) {
      if (!silent) toast.error((err as Error).message);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    void load();
  }, [load]);

  // Live stats: poll every 10s while the tab is visible, and immediately on focus.
  useEffect(() => {
    const tick = () => {
      if (document.visibilityState === 'visible') void load(true);
    };
    const id = window.setInterval(tick, 10_000);
    window.addEventListener('focus', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      window.clearInterval(id);
      window.removeEventListener('focus', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }, [load]);


  const toggleMode = async (enforced: boolean) => {
    setSaving(true);
    try {
      await api('/admin/mode', { method: 'POST', body: JSON.stringify({ mode: enforced ? 'ENFORCED' : 'METER_ONLY' }) });
      toast.success(t('aiBilling.modeSaved'));
      void load();
    } catch (err: unknown) {
      toast.error((err as Error).message);
    } finally {
      setSaving(false);
    }
  };

  const fetchQuotes = async () => {
    setFxLoading(true);
    try {
      const res = await api<any>('/admin/pricing/fx-quotes');
      setQuotes(res.quotes || []);
      const ok = (res.quotes || []).filter((q: any) => q.ok);
      if (!ok.length) toast.error(t('aiBilling.fxFetchFailed'));
      else toast.success(t('aiBilling.fxFetched'));
    } catch (err: unknown) {
      toast.error((err as Error).message);
    } finally {
      setFxLoading(false);
    }
  };

  /** The manual field is typed in Toman per dollar (in Rial outside Iran); the rate is stored in Rial. */
  const fxRateRial = fxRate.trim() ? (edition.isIran ? rialFromTomanText : amountFromText)(fxRate) : null;
  const fxText = (rial: unknown) => `${money(rial)}${edition.isIran ? '' : ' IRR'} / $1`;
  /** Publishes a USD→IRR rate: `rialRate` (a fetched quote) as is, else the manual Toman field × 10. */
  const publishFx = async (rialRate?: number) => {
    const value = rialRate ?? fxRateRial;
    if (value == null || !(value > 0)) return;
    const rate = String(value);
    try {
      await api('/admin/pricing/exchange-rates', { method: 'POST', body: JSON.stringify({ from: 'USD', to: 'IRR', rate }) });
      toast.success(t('aiBilling.published'));
      setFxRate('');
      // The plan editor reads the monthly AI credit through this rate.
      void queryClient?.invalidateQueries({ queryKey: adminSimpleBillingKeys.settings() });
      void load();
    } catch (err: unknown) {
      toast.error(refusal(err));
    }
  };

  const publishPolicy = async () => {
    try {
      await api('/admin/pricing/sell-policies', { method: 'POST', body: JSON.stringify({ scope: 'GLOBAL', multiplier: decimalText(multiplier) }) });
      toast.success(t('aiBilling.published'));
      setMultiplier('');
      void load();
    } catch (err: unknown) {
      toast.error(refusal(err));
    }
  };

  /** An embedding model is billed on one component, its input. */
  const embeddingCard = modelKindOf(card.provider, card.modelKey) === 'embedding';
  const publishCard = async () => {
    const [input, output] = [decimalText(card.input), decimalText(card.output)];
    try {
      await api('/admin/pricing/rate-cards', {
        method: 'POST',
        body: JSON.stringify({
          provider: card.provider,
          modelKey: card.modelKey,
          currency: 'USD',
          components: embeddingCard ? [
            { component_type: 'EMBEDDING_TOKENS', unit: 'TOKEN', unit_amount: input, per_units: 1_000_000 },
          ] : [
            { component_type: 'INPUT_TOKENS', unit: 'TOKEN', unit_amount: input, per_units: 1_000_000 },
            { component_type: 'OUTPUT_TOKENS', unit: 'TOKEN', unit_amount: output, per_units: 1_000_000 },
          ],
        }),
      });
      toast.success(t('aiBilling.published'));
      setCard({ provider: '', modelKey: '', input: '', output: '' });
      void load();
    } catch (err: unknown) {
      toast.error(refusal(err));
    }
  };

  const runRecovery = async () => {
    try {
      await api<any>('/admin/recovery/run', { method: 'POST' });
      toast.success(t('aiBilling.recoveryDone'));
      void load();
    } catch (err: unknown) {
      toast.error((err as Error).message);
    }
  };

  if (loading) {
    return (
      <div className="flex h-64 items-center justify-center">
        <Loader2 className="h-6 w-6 animate-spin text-muted-foreground" />
      </div>
    );
  }

  // Nothing was read yet: the mode, the prices and the tables below are not known.
  if (!updatedAt) return <LoadFailed title={t('common.loadFailed')} onRetry={load} />;

  const enforced = overview?.mode === 'ENFORCED';
  const checklist = health?.validationChecklist || {};
  const issues =
    (checklist.ingestionConflictsOpen || 0) +
    (checklist.unresolvedRuns || 0) +
    (checklist.staleReservations || 0) +
    (checklist.settlementPendingRuns || 0) +
    (checklist.reconciliationMismatchWallets || 0) +
    (checklist.orphanUsageEvents || 0);

  const activeFx = pricing.exchangeRates?.find((r: any) => r.from_currency === 'USD' && r.to_currency === 'IRR' && !r.effective_to);
  const activePolicy = pricing.sellPolicies?.find((p: any) => p.scope === 'GLOBAL' && !p.effective_to);
  /** What enforced billing needs and does not have: without it the AI answers nobody. */
  const missingForEnforced = [
    ...(activeFx ? [] : [t('aiBilling.enforceNoFx')]),
    ...(activePolicy ? [] : [t('aiBilling.enforceNoPolicy')]),
    ...(pricing.rateCards?.some((c: any) => !c.effective_to)
      ? coverage?.missingRates?.length ? [t('aiBilling.missingRatesHint', { count: String(coverage.missingRates.length) })] : []
      : [t('aiBilling.enforceNoCards')]),
  ];

  const kpis = [
    {
      icon: CircleDollarSign,
      tone: 'sky' as const,
      label: t('aiBilling.providerCostAllTime'),
      hint: `${t('aiBilling.providerCostAllTimeHint')} · ${t('aiBilling.cycle')}: ${usd(overview?.totals?.providerCostUsd)}`,
      value: <bdi dir="ltr">{usd(overview?.providerCostUsdAllTime, 2)}</bdi>,
    },
    {
      icon: Wallet,
      tone: 'violet' as const,
      label: t('aiBilling.internalCost'),
      hint: t('aiBilling.internalCostHint'),
      value: money(overview?.totals?.internalCostIrr),
    },
    {
      icon: TrendingUp,
      tone: 'info' as const,
      label: t('aiBilling.customerCharge'),
      hint: t('aiBilling.customerChargeHint'),
      value: money(overview?.totals?.customerChargeIrr),
    },
    {
      icon: Activity,
      tone: 'success' as const,
      label: t('aiBilling.margin'),
      hint: t('aiBilling.marginHint'),
      value: `${money(overview?.margin)} · ${nf(overview?.marginPct)}%`,
    },
  ];

  const empty = (cols: number, text = t('aiBilling.noRows')) => (
    <TableRow>
      <TableCell colSpan={cols} className="py-8 text-center text-sm text-muted-foreground">{text}</TableCell>
    </TableRow>
  );
  const head = 'font-semibold text-foreground';
  const shortId = (v: unknown, n = 8) => (
    <bdi dir="ltr" className="font-mono text-xs text-muted-foreground">{String(v || '').slice(0, n) || '—'}</bdi>
  );
  const countPill = (n: number) => (
    <StatusPill tone={n ? 'danger' : 'success'} icon={n ? AlertTriangle : CheckCircle2}>{nf(n)}</StatusPill>
  );

  return (
    <div dir={dir} className="space-y-5 p-4 text-[15px] leading-relaxed sm:space-y-6 sm:p-6">
      <AdminPageHeader
        icon={CircleDollarSign}
        title={t('aiBilling.title')}
        description={t('aiBilling.subtitle')}
        meta={
          <StatusPill tone={enforced ? 'danger' : 'info'} icon={ShieldAlert}>
            {enforced ? t('adminPages.aiBilling.modeEnforced') : t('adminPages.aiBilling.modeMeter')}
          </StatusPill>
        }
        actions={
          <>
            <div className="flex items-center gap-2 rounded-lg border bg-card px-3 py-1.5 shadow-sm">
              <Label htmlFor="mode" className="text-sm">{t('aiBilling.enforced')}</Label>
              <Switch id="mode" disabled={saving} checked={enforced} onCheckedChange={(enforce) => setQuestion({ open: true, enforce })} />
            </div>
            <Button variant="outline" size="sm" onClick={() => void load()}>
              <RefreshCw className="me-2 h-4 w-4" /> {t('aiBilling.refresh')}
            </Button>
          </>
        }
      />

      <div className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-xl border bg-card px-4 py-2.5 text-xs text-muted-foreground shadow-sm">
        <span>
          {t('aiBilling.cycle')}: <bdi dir="ltr" className="font-semibold text-foreground">{overview?.cycleId ?? '—'}</bdi>
        </span>
        <span>
          {t('aiBilling.totalRuns')}: <span className="font-semibold tabular-nums text-foreground">{nf(overview?.runs)}</span>
        </span>
        {updatedAt && (
          <span className="inline-flex items-center gap-1.5">
            <span className="relative flex h-2 w-2">
              <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-emerald-400 opacity-60" />
              <span className="relative inline-flex h-2 w-2 rounded-full bg-emerald-500" />
            </span>
            {t('aiBilling.liveUpdated')}: <span className="tabular-nums">{updatedAt.toLocaleTimeString(locale)}</span>
          </span>
        )}
        {/* Models, their prices and the routing chain live on Super Admin → Providers → AI. */}
        <a href="/admin/providers?type=ai" className="inline-flex items-center gap-1 font-medium text-primary underline-offset-2 hover:underline sm:ms-auto">
          {t('adminAiModels.financeLink')}
          <ExternalLink className="h-3 w-3 rtl:-scale-x-100" />
        </a>
      </div>

      <Alert variant={enforced ? 'destructive' : 'default'} className={enforced ? '' : 'border-primary/30 bg-primary/5'}>
        <ShieldAlert className="h-4 w-4" />
        <AlertTitle>{enforced ? t('aiBilling.modeEnforcedTitle') : t('aiBilling.modeMeterTitle')}</AlertTitle>
        <AlertDescription>{enforced ? t('aiBilling.modeEnforcedHint') : t('aiBilling.modeMeterHint')}</AlertDescription>
      </Alert>

      <div className="grid grid-cols-2 gap-3 sm:gap-4 xl:grid-cols-4">
        {kpis.map((k) => (
          <StatTile key={k.label} icon={k.icon} tone={k.tone} label={k.label} value={k.value} hint={k.hint} />
        ))}
      </div>

      <Tabs defaultValue="pricing" className="space-y-4">
        <AdminTabsList>
          <AdminTabsTrigger value="pricing"><Tags className="h-4 w-4" />{t('aiBilling.pricing')}</AdminTabsTrigger>
          <AdminTabsTrigger value="coverage"><ListChecks className="h-4 w-4" />{t('aiBilling.coverage')}</AdminTabsTrigger>
          <AdminTabsTrigger value="runs"><Cpu className="h-4 w-4" />{t('aiBilling.runs')}</AdminTabsTrigger>
          <AdminTabsTrigger value="health">
            <HeartPulse className="h-4 w-4" />
            {t('aiBilling.health')}
            {issues > 0 && <Badge variant="destructive" className="ms-1 px-1.5 py-0 text-[10px]">{nf(issues)}</Badge>}
          </AdminTabsTrigger>
        </AdminTabsList>

        {/* ───────── Pricing ───────── */}
        <TabsContent value="pricing" className="mt-0 space-y-4">
          <div className="grid gap-4 lg:grid-cols-2">
            {/* USD→Rial exchange rate: both editions need one; the Iranian market sources belong to the Iranian edition only. */}
            <AdminPanel icon={Landmark} tone="sky" title={t('aiBilling.fx')} description={edition.isIran ? t('aiBilling.fxDescription') : 'USD → IRR'}>
              <div className="space-y-4">
                <div className="rounded-xl border bg-gradient-to-br from-sky-500/5 to-transparent p-3.5">
                  <div className="text-xs font-medium text-muted-foreground">{t('aiBilling.fxActive')}</div>
                  <div className="mt-0.5 text-xl font-bold tabular-nums tracking-tight">
                    {activeFx ? fxText(activeFx.rate) : t('aiBilling.fxNone')}
                  </div>
                  {activeFx && (
                    <div className="mt-0.5 text-xs text-muted-foreground">
                      {t('aiBilling.effectiveFrom')}: {when(activeFx.effective_from)} · {t('aiBilling.version')} {nf(activeFx.version)}
                    </div>
                  )}
                </div>

                {!edition.isIran && <p className="text-xs text-muted-foreground">{t('aiBilling.fxWalletUnit')}</p>}

                {edition.isIran && <div className="space-y-2">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <Label className="text-sm font-medium">{t('aiBilling.fxAuto')}</Label>
                    <Button variant="outline" size="sm" onClick={fetchQuotes} disabled={fxLoading}>
                      {fxLoading ? <Loader2 className="me-2 h-4 w-4 animate-spin" /> : <DownloadCloud className="me-2 h-4 w-4" />}
                      {t('aiBilling.fxFetch')}
                    </Button>
                  </div>
                  <p className="text-xs text-muted-foreground">{t('aiBilling.fxAutoHint')}</p>
                  {quotes && (
                    <div className="divide-y rounded-xl border">
                      {quotes.map((q: any) => (
                        <div key={q.source} className="flex flex-wrap items-center justify-between gap-2 p-2.5 text-sm">
                          <div className="min-w-0">
                            <div className="font-medium">
                              {q.kind === 'market' ? t('aiBilling.fxKindMarket') : t('aiBilling.fxKindOfficial')}{' '}
                              <bdi dir="ltr" className="text-xs text-muted-foreground">({q.source})</bdi>
                            </div>
                            {q.ok ? (
                              <div className="text-xs tabular-nums text-muted-foreground">
                                {money(q.rateIrr)} · {when(q.fetchedAt)}
                              </div>
                            ) : (
                              <div className="text-xs text-destructive">{t('aiBilling.fxSourceFailed')}</div>
                            )}
                          </div>
                          {q.ok && (
                            <div className="flex gap-2">
                              <Button size="sm" variant="ghost" onClick={() => setFxRate(tomanTextFromRial(q.rateIrr))}>
                                {t('aiBilling.fxUseValue')}
                              </Button>
                              <Button size="sm" onClick={() => void publishFx(Number(q.rateIrr))}>
                                {t('aiBilling.publish')}
                              </Button>
                            </div>
                          )}
                        </div>
                      ))}
                    </div>
                  )}
                </div>}

                <div className="space-y-2 border-t pt-4">
                  <Label htmlFor="ai-billing-fx-manual" className="text-sm font-medium">{t('aiBilling.fxManual', { unit: fxUnit })}</Label>
                  <div className="flex gap-2">
                    <Input
                      id="ai-billing-fx-manual"
                      inputMode="decimal"
                      dir="ltr"
                      className="min-w-0"
                      value={fxRate}
                      aria-invalid={(!!fxRate.trim() && !(fxRateRial != null && fxRateRial > 0)) || undefined}
                      onChange={(e) => setFxRate(e.target.value)}
                      placeholder={edition.isIran ? t('aiBilling.fxPlaceholder') : undefined}
                    />
                    <Button className="shrink-0" onClick={() => void publishFx()} disabled={!(fxRateRial != null && fxRateRial > 0)}>{t('aiBilling.publish')}</Button>
                  </div>
                  <p className="text-xs text-muted-foreground" data-testid="ai-billing-fx-manual-hint">
                    {t('aiBilling.fxManualHint', { unit: fxUnit })}
                    {fxRateRial != null && fxRateRial > 0 && ` — ${fxText(fxRateRial)}`}
                  </p>
                </div>
              </div>
            </AdminPanel>

            <AdminPanel icon={Percent} tone="success" title={t('aiBilling.sellPolicy')} description={t('aiBilling.sellPolicyHint')}>
              <div className="space-y-4">
                <div className="rounded-xl border bg-gradient-to-br from-emerald-500/5 to-transparent p-3.5">
                  <div className="text-xs font-medium text-muted-foreground">{t('aiBilling.multiplierActive')}</div>
                  <div className="mt-0.5 text-xl font-bold tabular-nums tracking-tight"><bdi dir="ltr">×{activePolicy?.multiplier ?? '1'}</bdi></div>
                  <div className="mt-0.5 text-xs text-muted-foreground">
                    {t('aiBilling.overagePolicy')}: {activePolicy?.overage_policy === 'HALT_BILLABLE_EXECUTION'
                      ? t('aiBilling.overageHalt')
                      : t('aiBilling.overageAbsorb')}
                  </div>
                </div>
                <div className="flex gap-2">
                  <Input inputMode="decimal" dir="ltr" className="min-w-0" value={multiplier} onChange={(e) => setMultiplier(e.target.value)} placeholder="1.5" aria-label={t('aiBilling.sellPolicy')} />
                  <Button className="shrink-0" onClick={publishPolicy} disabled={!multiplier}>{t('aiBilling.publish')}</Button>
                </div>
                <p className="text-xs text-muted-foreground">{t('aiBilling.multiplierHint')}</p>
              </div>
            </AdminPanel>
          </div>

          <AdminPanel
            icon={Layers}
            tone="violet"
            title={t('aiBilling.rateCards')}
            description={t('aiBilling.rateCardsHint')}
            flush
          >
            <div className="grid gap-2 border-b bg-muted/20 p-4 sm:grid-cols-2 sm:px-5 lg:grid-cols-[1fr_1.3fr_1fr_1fr_auto]">
              <Input aria-label={t('aiBilling.provider')} placeholder={t('aiBilling.provider')} value={card.provider} onChange={(e) => setCard({ ...card, provider: e.target.value })} />
              <Input aria-label={t('aiBilling.model')} placeholder={t('aiBilling.model')} value={card.modelKey} onChange={(e) => setCard({ ...card, modelKey: e.target.value })} />
              <Input aria-label={t('aiBilling.inputPerMillion')} inputMode="decimal" placeholder={t('aiBilling.inputPerMillion')} value={card.input} onChange={(e) => setCard({ ...card, input: e.target.value })} />
              <Input aria-label={t('aiBilling.outputPerMillion')} inputMode="decimal" placeholder={t('aiBilling.outputPerMillion')} value={embeddingCard ? '' : card.output} disabled={embeddingCard} onChange={(e) => setCard({ ...card, output: e.target.value })} />
              <Button className="sm:col-span-2 lg:col-span-1" onClick={publishCard} disabled={!card.provider || !card.modelKey}>{t('aiBilling.publish')}</Button>
            </div>
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead className={head}>{t('aiBilling.provider')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.model')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.version')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.components')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.effectiveFrom')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.state')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(pricing.rateCards || []).slice(0, 40).map((c: any) => (
                  <TableRow key={c.id}>
                    <TableCell data-label={t('aiBilling.provider')} className="font-medium"><bdi dir="ltr">{c.provider}</bdi></TableCell>
                    <TableCell data-primary data-label={t('aiBilling.model')} className="text-sm max-md:[overflow-wrap:anywhere]"><bdi dir="ltr" data-latin-digits="" className="font-mono">{c.model_key}</bdi></TableCell>
                    <TableCell data-label={t('aiBilling.version')} className="tabular-nums">{nf(c.version)}</TableCell>
                    <TableCell data-label={t('aiBilling.components')} className="text-sm md:min-w-[260px] max-md:!flex-col max-md:!items-stretch max-md:!gap-1.5">
                      <div className="flex w-full flex-col gap-1.5">
                        {(c.ai_rate_card_components || []).map((k: any, i: number) => {
                          const per = Number(k.per_units) || 1;
                          const providerUsd = ((Number(k.unit_amount) || 0) / per) * 1_000_000;
                          const fxRate = Number(activeFx?.rate) || 0;
                          const mult = Number(activePolicy?.multiplier) || 1;
                          const internalIrr = providerUsd * fxRate;
                          const customerIrr = internalIrr * mult;
                          const profitIrr = customerIrr - internalIrr;
                          return (
                            <div key={i} className="rounded-lg border bg-muted/30 px-2.5 py-1.5 text-start">
                              <div className="mb-1 flex flex-wrap items-center gap-2">
                                <Badge variant="outline" className="text-xs">
                                  {k.component_type === 'INPUT_TOKENS'
                                    ? t('aiBilling.componentInput')
                                    : k.component_type === 'OUTPUT_TOKENS'
                                      ? t('aiBilling.componentOutput')
                                      : k.component_type === 'CACHED_INPUT_TOKENS'
                                        ? t('aiBilling.componentCachedInput')
                                        : k.component_type === 'EMBEDDING_TOKENS'
                                          ? t('aiBilling.componentEmbedding')
                                          : k.component_type}
                                </Badge>
                                <span className="text-xs text-muted-foreground">{t('aiBilling.perMillionTitle')}</span>
                              </div>
                              <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-xs">
                                <dt className="text-muted-foreground">{t('aiBilling.colProviderPay')}</dt>
                                <dd className="tabular-nums">{usd(providerUsd, 2)}{fxRate ? ` · ${money(internalIrr)}` : ''}</dd>
                                <dt className="text-muted-foreground">{t('aiBilling.colCustomerPay')}</dt>
                                <dd className="tabular-nums">{fxRate ? money(customerIrr) : '—'}</dd>
                                <dt className="text-muted-foreground">{t('aiBilling.colProfit')}</dt>
                                <dd className="tabular-nums text-emerald-600 dark:text-emerald-400">{fxRate ? money(profitIrr) : '—'}</dd>
                              </dl>
                            </div>
                          );
                        })}
                      </div>
                    </TableCell>
                    <TableCell data-label={t('aiBilling.effectiveFrom')} className="whitespace-nowrap text-sm text-muted-foreground">{when(c.effective_from)}</TableCell>
                    <TableCell data-label={t('aiBilling.state')}>
                      <StatusPill tone={c.effective_to ? 'neutral' : 'success'}>
                        {c.effective_to ? t('aiBilling.stateArchived') : t('aiBilling.stateActive')}
                      </StatusPill>
                    </TableCell>
                  </TableRow>
                ))}
                {!(pricing.rateCards || []).length && empty(6)}
              </TableBody>
            </Table>
          </AdminPanel>
        </TabsContent>

        {/* ───────── Coverage ───────── */}
        <TabsContent value="coverage" className="mt-0 space-y-4">
          {!coverage ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('aiBilling.coverageUnread')}</AlertTitle>
              <AlertDescription>{t('aiBilling.coverageUnreadHint')}</AlertDescription>
            </Alert>
          ) : coverage.missingRates?.length ? (
            <Alert variant="destructive">
              <AlertTriangle className="h-4 w-4" />
              <AlertTitle>{t('aiBilling.missingRates')}</AlertTitle>
              <AlertDescription>{t('aiBilling.missingRatesHint', { count: String(coverage.missingRates.length) })}</AlertDescription>
            </Alert>
          ) : (
            <Alert className="border-success/30 bg-success/5">
              <CheckCircle2 className="h-4 w-4 !text-success" />
              <AlertTitle>{t('aiBilling.coverageComplete')}</AlertTitle>
              <AlertDescription>{t('aiBilling.coverageCompleteHint')}</AlertDescription>
            </Alert>
          )}
          <AdminPanel icon={ListChecks} title={t('aiBilling.coverage')} description={t('aiBilling.coverageHint')} flush>
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead className={head}>{t('aiBilling.provider')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.model')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.discoverySource')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.priced')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {(coverage?.runtimePaths || []).map((p: any) => (
                  <TableRow key={`${p.provider}/${p.model}`}>
                    <TableCell data-label={t('aiBilling.provider')} className="font-medium"><bdi dir="ltr">{p.provider}</bdi></TableCell>
                    <TableCell data-primary data-label={t('aiBilling.model')} className="text-sm max-md:[overflow-wrap:anywhere]"><bdi dir="ltr" data-latin-digits="" className="font-mono">{p.model}</bdi></TableCell>
                    <TableCell data-label={t('aiBilling.discoverySource')} className="text-sm text-muted-foreground"><bdi dir="ltr">{p.source}</bdi></TableCell>
                    <TableCell data-label={t('aiBilling.priced')}>
                      <StatusPill tone={p.priced ? 'success' : 'danger'} icon={p.priced ? CheckCircle2 : AlertTriangle}>
                        {p.priced ? t('aiBilling.pricedYes') : t('aiBilling.pricedNo')}
                      </StatusPill>
                    </TableCell>
                  </TableRow>
                ))}
                {!(coverage?.runtimePaths || []).length && empty(4)}
              </TableBody>
            </Table>
          </AdminPanel>
        </TabsContent>

        {/* ───────── Runs ───────── */}
        <TabsContent value="runs" className="mt-0">
          <AdminPanel icon={Cpu} title={t('aiBilling.runs')} description={t('aiBilling.runsHint')} flush>
            <Table className="admin-table-cards">
              <TableHeader>
                <TableRow className="bg-muted/40">
                  <TableHead className={head}>{t('aiBilling.time')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.workspace')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.entryPoint')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.model')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.status')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.quality')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.providerCost')}</TableHead>
                  <TableHead className={head}>{t('aiBilling.customerCharge')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {runs.map((r) => (
                  <TableRow key={r.id}>
                    <TableCell data-label={t('aiBilling.time')} className="whitespace-nowrap text-sm text-muted-foreground">{when(r.created_at)}</TableCell>
                    <TableCell data-primary data-label={t('aiBilling.workspace')} className="text-sm font-medium">
                      {txt(r.workspace_name, '') || shortId(r.workspace_id)}
                    </TableCell>
                    <TableCell data-label={t('aiBilling.entryPoint')} className="text-sm">
                      {entryPoint(r.entry_point)}
                    </TableCell>
                    <TableCell data-label={t('aiBilling.model')} className="text-sm max-md:[overflow-wrap:anywhere]"><bdi dir="ltr" data-latin-digits="" className="font-mono">{txt(r.primary_model)}</bdi></TableCell>
                    <TableCell data-label={t('aiBilling.status')}><Badge variant="outline" className="font-mono text-[11px]">{txt(r.status)}</Badge></TableCell>
                    <TableCell data-label={t('aiBilling.quality')}>
                      <StatusPill tone={r.billing_quality === 'UNRESOLVED' ? 'danger' : r.billing_quality === 'ESTIMATED' ? 'warning' : 'success'}>
                        {r.billing_quality === 'UNRESOLVED'
                          ? t('aiBilling.qualityUnresolved')
                          : r.billing_quality === 'ESTIMATED'
                            ? t('aiBilling.qualityEstimated')
                            : t('aiBilling.qualityMetered')}
                      </StatusPill>
                    </TableCell>
                    <TableCell data-label={t('aiBilling.providerCost')} className="tabular-nums text-sm"><bdi dir="ltr">{usd(r.provider_cost_usd, 5)}</bdi></TableCell>
                    <TableCell data-label={t('aiBilling.customerCharge')} className="tabular-nums text-sm font-semibold">{money(r.customer_charge_irr)}</TableCell>
                  </TableRow>
                ))}
                {!runs.length && empty(8)}
              </TableBody>
            </Table>
          </AdminPanel>
        </TabsContent>

        {/* ───────── Health ───────── */}
        <TabsContent value="health" className="mt-0 space-y-4">
          <div className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm sm:flex-row sm:items-center sm:justify-between">
            <div className="flex min-w-0 items-start gap-3">
              <span className={`flex h-8 w-8 shrink-0 items-center justify-center rounded-lg ${issues ? 'bg-destructive/10 text-destructive' : 'bg-success/10 text-success'}`}>
                {issues ? <AlertTriangle className="h-4 w-4" /> : <CheckCircle2 className="h-4 w-4" />}
              </span>
              <div className="min-w-0">
                <div className="text-sm font-semibold">
                  {issues ? t('adminPages.aiBilling.issuesOpen', { count: nf(issues) }) : t('adminPages.aiBilling.healthy')}
                </div>
                <p className="text-xs text-muted-foreground">{t('aiBilling.healthHint')}</p>
              </div>
            </div>
            <Button variant="outline" size="sm" className="shrink-0 self-start sm:self-auto" onClick={runRecovery}>
              <ShieldAlert className="me-2 h-4 w-4" /> {t('aiBilling.runRecovery')}
            </Button>
          </div>

          <AdminPanel icon={ListChecks} title={t('aiBilling.checklist')} description={t('aiBilling.checklistHint')}>
            <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
              {[
                { k: 'orphanUsage', v: checklist.orphanUsageEvents, bad: (checklist.orphanUsageEvents || 0) > 0 },
                { k: 'ingestionConflicts', v: checklist.ingestionConflictsOpen, bad: (checklist.ingestionConflictsOpen || 0) > 0 },
                { k: 'unresolvedRuns', v: checklist.unresolvedRuns, bad: (checklist.unresolvedRuns || 0) > 0 },
                { k: 'staleReservations', v: checklist.staleReservations, bad: (checklist.staleReservations || 0) > 0 },
                { k: 'settlementPending', v: checklist.settlementPendingRuns, bad: (checklist.settlementPendingRuns || 0) > 0 },
                { k: 'walletMismatch', v: checklist.reconciliationMismatchWallets, bad: (checklist.reconciliationMismatchWallets || 0) > 0 },
                { k: 'walletsTracked', v: checklist.walletsTracked, bad: false },
                { k: 'coverageRate', v: `${nf((health?.meterOnlyMetrics?.settlementCoverage ?? 1) * 100)}%`, bad: false },
              ].map((m) => (
                <div key={m.k} className={`min-w-0 rounded-xl border p-3 ${m.bad ? 'border-destructive/40 bg-destructive/5' : 'bg-muted/20'}`}>
                  <div className="text-xs text-muted-foreground">{t(`aiBilling.metric.${m.k}` as TranslationKey)}</div>
                  <div className={`mt-1 text-xl font-bold tabular-nums ${m.bad ? 'text-destructive' : ''}`}>
                    {typeof m.v === 'string' ? m.v : nf(m.v)}
                  </div>
                </div>
              ))}
            </div>
          </AdminPanel>

          <div className="grid gap-4 xl:grid-cols-2">
            <AdminPanel
              icon={AlertTriangle}
              tone={health?.unresolvedRuns?.length ? 'danger' : 'neutral'}
              title={t('aiBilling.unresolvedRuns')}
              description={t('aiBilling.unresolvedRunsHint')}
              action={countPill(health?.unresolvedRuns?.length || 0)}
              flush
            >
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow className="bg-muted/40">
                    <TableHead className={head}>{t('aiBilling.time')}</TableHead>
                    <TableHead className={head}>{t('aiBilling.workspace')}</TableHead>
                    <TableHead className={head}>{t('aiBilling.reason')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(health?.unresolvedRuns || []).slice(0, 20).map((r: any) => (
                    <TableRow key={r.id}>
                      <TableCell data-label={t('aiBilling.time')} className="whitespace-nowrap text-sm">{when(r.created_at)}</TableCell>
                      <TableCell data-primary data-label={t('aiBilling.workspace')}>{shortId(r.workspace_id)}</TableCell>
                      <TableCell data-label={t('aiBilling.reason')} className="text-sm max-md:[overflow-wrap:anywhere]">{txt(r.unresolved_reason)}</TableCell>
                    </TableRow>
                  ))}
                  {!health?.unresolvedRuns?.length && empty(3, t('aiBilling.allClear'))}
                </TableBody>
              </Table>
            </AdminPanel>

            <AdminPanel
              icon={Clock}
              tone={health?.staleReservations?.length ? 'danger' : 'neutral'}
              title={t('aiBilling.staleReservations')}
              description={t('aiBilling.staleReservationsHint')}
              action={countPill(health?.staleReservations?.length || 0)}
              flush
            >
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow className="bg-muted/40">
                    <TableHead className={head}>{t('aiBilling.workspace')}</TableHead>
                    <TableHead className={head}>{t('aiBilling.amount')}</TableHead>
                    <TableHead className={head}>{t('aiBilling.expiredAt')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(health?.staleReservations || []).slice(0, 20).map((r: any) => (
                    <TableRow key={r.id}>
                      <TableCell data-primary data-label={t('aiBilling.workspace')}>{shortId(r.workspace_id)}</TableCell>
                      <TableCell data-label={t('aiBilling.amount')} className="tabular-nums text-sm">{money(r.amount)}</TableCell>
                      <TableCell data-label={t('aiBilling.expiredAt')} className="whitespace-nowrap text-sm">{when(r.expires_at)}</TableCell>
                    </TableRow>
                  ))}
                  {!health?.staleReservations?.length && empty(3, t('aiBilling.allClear'))}
                </TableBody>
              </Table>
            </AdminPanel>

            <AdminPanel
              icon={GitMerge}
              tone={health?.ingestionConflicts?.length ? 'danger' : 'neutral'}
              title={t('aiBilling.ingestionConflicts')}
              description={t('aiBilling.ingestionConflictsHint')}
              action={countPill(health?.ingestionConflicts?.length || 0)}
              flush
            >
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow className="bg-muted/40">
                    <TableHead className={head}>{t('aiBilling.time')}</TableHead>
                    <TableHead className={head}>{t('aiBilling.usageKey')}</TableHead>
                    <TableHead className={head}>{t('aiBilling.reason')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(health?.ingestionConflicts || []).slice(0, 20).map((c: any) => (
                    <TableRow key={c.id}>
                      <TableCell data-label={t('aiBilling.time')} className="whitespace-nowrap text-sm">{when(c.created_at)}</TableCell>
                      <TableCell data-primary data-label={t('aiBilling.usageKey')} className="max-md:[overflow-wrap:anywhere]">{shortId(c.usage_event_key, 24)}</TableCell>
                      <TableCell data-label={t('aiBilling.reason')} className="text-sm max-md:[overflow-wrap:anywhere]">{txt(c.conflict_reason ?? c.reason)}</TableCell>
                    </TableRow>
                  ))}
                  {!health?.ingestionConflicts?.length && empty(3, t('aiBilling.allClear'))}
                </TableBody>
              </Table>
            </AdminPanel>

            <AdminPanel
              icon={Fingerprint}
              tone={health?.idempotencyConflicts?.length ? 'danger' : 'neutral'}
              title={t('aiBilling.idempotencyConflicts')}
              description={t('aiBilling.idempotencyConflictsHint')}
              action={countPill(health?.idempotencyConflicts?.length || 0)}
              flush
            >
              <Table className="admin-table-cards">
                <TableHeader>
                  <TableRow className="bg-muted/40">
                    <TableHead className={head}>{t('aiBilling.time')}</TableHead>
                    <TableHead className={head}>{t('aiBilling.details')}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {(health?.idempotencyConflicts || []).slice(0, 20).map((a: any) => (
                    <TableRow key={a.id}>
                      <TableCell data-primary data-label={t('aiBilling.time')} className="whitespace-nowrap text-sm">{when(a.created_at)}</TableCell>
                      <TableCell data-label={t('aiBilling.details')} className="break-all font-mono text-xs" dir="ltr">{JSON.stringify(a.details ?? {})}</TableCell>
                    </TableRow>
                  ))}
                  {!health?.idempotencyConflicts?.length && empty(2, t('aiBilling.allClear'))}
                </TableBody>
              </Table>
            </AdminPanel>
          </div>

          <AdminPanel icon={Timer} title={t('aiBilling.scheduler')} description={t('aiBilling.schedulerHint')}>
            <div className="divide-y rounded-xl border">
              <SettingRow label={t('aiBilling.schedulerLastRun')} value={when(health?.recoveryScheduler?.lastRunAt)} />
              <SettingRow
                label={t('aiBilling.schedulerRunning')}
                value={
                  <StatusPill tone={health?.recoveryScheduler?.running ? 'success' : 'neutral'}>
                    {health?.recoveryScheduler?.running ? t('aiBilling.yes') : t('aiBilling.no')}
                  </StatusPill>
                }
              />
              <SettingRow
                label={t('aiBilling.schedulerLastError')}
                value={
                  <span className={`[overflow-wrap:anywhere] ${health?.recoveryScheduler?.lastError ? 'text-destructive' : ''}`}>
                    {health?.recoveryScheduler?.lastError
                      ? txt(health.recoveryScheduler.lastError)
                      : t('aiBilling.allClear')}
                  </span>
                }
              />
            </div>
          </AdminPanel>
        </TabsContent>
      </Tabs>
      <ConfirmDialog
        open={question.open}
        onOpenChange={(open) => setQuestion((q) => ({ ...q, open }))}
        title={question.enforce ? t('aiBilling.enforceConfirmTitle') : t('aiBilling.meterConfirmTitle')}
        description={question.enforce ? t('aiBilling.enforceConfirm') : t('aiBilling.meterConfirm')}
        warnings={question.enforce ? missingForEnforced : []}
        destructive={question.enforce}
        onConfirm={() => void toggleMode(question.enforce)}
      />
    </div>
  );
}
