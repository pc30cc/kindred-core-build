/**
 * SEO — Site Explorer. Unlike every other SEO tool, this one is NOT scoped
 * to a site the workspace registered: it's a domain search box (like
 * Ahrefs' real Site Explorer) — type any domain, including a competitor's,
 * and get its backlink profile and organic-keywords report.
 *
 * Two independent async lookups per domain (backlinks, organic keywords —
 * see server/services/seo/siteExplorerService.ts), each with its own
 * queued/running/completed lifecycle, sharing one workspace-wide
 * concurrency budget and a per-domain re-lookup cooldown.
 */
import { useMemo, useState } from 'react';
import { Link } from 'react-router-dom';
import {
  Search, Globe2, Link2, TrendingUp, ArrowUpRight, RefreshCw, ExternalLink, Sparkles,
} from 'lucide-react';
import { PieChart, Pie, Cell, ResponsiveContainer, Tooltip as ReTooltip } from 'recharts';
import { useArtCharts } from '@/themes/art/charts/useArtCharts';
import { ArtDonut } from '@/themes/art/charts/ArtDonut';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { SkeletonStats, SkeletonTable } from '@/components/common/Skeletons';
import { PlanLockedOverlay } from '@/components/plan/PlanLockedOverlay';
import { SeoRoadmapPlaceholder } from './SeoRoadmapPlaceholder';
import { toast } from '@/lib/toast';
import {
  useSeoSites,
  useLatestExplorerBacklinkScan, useStartExplorerBacklinkScan, useExplorerBacklinks,
  useExplorerReferringDomains, useExplorerTopPages,
  useLatestExplorerKeywordScan, useStartExplorerKeywordScan, useExplorerKeywords,
  useLatestExplorerCompetitorScan, useStartExplorerCompetitorScan, useExplorerCompetitors,
} from '@/hooks/useSeo';
import {
  SeoApiError, TERMINAL_SEO_STATUSES,
  type SeoExplorerBacklinkScan, type SeoExplorerCompetitorScan, type SeoExplorerKeywordScan, type SeoJobStatus,
} from '@/lib/seo-api';
import { GradientStatCard } from './SeoPage';
import { BacklinksCoverageNote, KeywordsCoverageNote, SearchMarketNote } from './SeoDataNotes';
import { runFailureText } from './runFailure';
import { NewerRunNote } from './RunNotice';
import { findSection, findLeaf } from './seoNavTree';
import { prettyUrl } from '@/lib/prettyUrl';
import { ADDRESS } from './address';
import { WebLink } from './WebLink';
import { ReadPending } from '@/components/common/ReadPending';
import { unread } from './unread';

function explorerErrorMessage(err: unknown, t: (k: TranslationKey, params?: Record<string, string>) => string): string {
  if (err instanceof SeoApiError) {
    if (err.upgradeRequired) return t('seo.explorer.errors.module_not_available');
    if (err.code === 'frequency_limit') {
      const hours = Math.max(1, Math.round((err.retryAfterSeconds ?? 0) / 3600));
      return `${t('seo.explorer.errors.frequency_limit')} ${t('seo.backlinks.limits.retryAfter', { hours: String(hours) })}`;
    }
    const key = `seo.explorer.errors.${err.code}`;
    const translated = t(key as TranslationKey);
    if (translated !== key) return translated;
  }
  return t('seo.explorer.errors.generic');
}

function formatCompact(v: number): string {
  return new Intl.NumberFormat(undefined, { notation: 'compact', maximumFractionDigits: 1 }).format(v);
}

// ─── Entry point ──────────────────────────────────────────────────────────

export function SiteExplorerSection({ workspaceId, subsectionKey }: { workspaceId: string; subsectionKey: string }) {
  return (
    <PlanLockedOverlay moduleKey="seo_site_explorer">
      <SiteExplorerInner workspaceId={workspaceId} subsectionKey={subsectionKey} />
    </PlanLockedOverlay>
  );
}

/** The host a typed address names, by the server's rule (siteResolver.ts normalizeExplorerDomain); null when it names none. */
function typedHost(text: string): string | null {
  const address = text.trim();
  try {
    const { hostname } = new URL(/^[a-z][a-z\d+.-]*:\/\//i.test(address) ? address : `https://${address}`);
    const host = hostname.replace(/^www\./, '');
    return host.includes('.') && !/^\d{1,3}(\.\d{1,3}){3}$/.test(host) ? host : null;
  } catch {
    return null;
  }
}

function SiteExplorerInner({ workspaceId, subsectionKey }: { workspaceId: string; subsectionKey: string }) {
  const { t } = useTranslation();
  const [activeDomain, setActiveDomain] = useState<string | undefined>(undefined);
  const { data: sitesData } = useSeoSites(workspaceId);
  const ownDomain = (sitesData?.sites || []).find((s) => s.is_primary)?.domain || sitesData?.sites?.[0]?.domain;
  // The box starts with the workspace's own site and takes any other domain.
  const [typed, setTyped] = useState<string | undefined>(undefined);
  const search = typed ?? ownDomain ?? '';

  const explore = () => {
    const host = typedHost(search);
    if (host) setActiveDomain(host);
    else toast.error(t('seo.explorer.errors.invalid_domain'));
  };

  return (
    <div className="flex flex-col gap-4">
      <Card>
        <CardContent className="flex flex-col gap-3 p-4">
          <form
            className="flex items-center gap-2"
            onSubmit={(e) => { e.preventDefault(); explore(); }}
          >
            <div className="relative flex-1">
              <Globe2 className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                value={search}
                onChange={(e) => setTyped(e.target.value)}
                dir="ltr"
                aria-label={t('seo.explorer.search.placeholder')}
                placeholder={t('seo.explorer.search.placeholder')}
                className="ps-9 text-start"
              />
            </div>
            <Button type="submit" className="gap-2" disabled={!search.trim()}>
              <Search className="h-4 w-4" />{t('seo.explorer.search.cta')}
            </Button>
          </form>
        </CardContent>
      </Card>


      {!activeDomain ? (
        <Card className="overflow-hidden">
          <CardContent className="relative flex flex-col items-center justify-center gap-3 py-16 text-center">
            <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-primary/5 to-transparent" />
            <span className="relative flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-600 text-white shadow-lg">
              <Globe2 className="h-6 w-6" />
            </span>
            <h3 className="relative text-lg font-semibold">{t('seo.explorer.empty.title')}</h3>
            <p className="relative max-w-md text-sm text-muted-foreground">{t('seo.explorer.empty.description')}</p>
          </CardContent>
        </Card>
      ) : (
        <SiteExplorerDataView workspaceId={workspaceId} domain={activeDomain} subsectionKey={subsectionKey} />
      )}
    </div>
  );
}

// ─── Data views ────────────────────────────────────────────────────────────

function SiteExplorerDataView({ workspaceId, domain, subsectionKey }: { workspaceId: string; domain: string; subsectionKey: string }) {
  const { t } = useTranslation();
  switch (subsectionKey) {
    case 'overview':
      return <ExplorerOverview workspaceId={workspaceId} domain={domain} />;
    case 'backlinks':
      return <ExplorerBacklinksView workspaceId={workspaceId} domain={domain} />;
    case 'referringDomains':
      return <ExplorerReferringDomainsView workspaceId={workspaceId} domain={domain} />;
    case 'topPages':
      return <ExplorerTopPagesView workspaceId={workspaceId} domain={domain} />;
    case 'organicKeywords':
      return <ExplorerKeywordsView workspaceId={workspaceId} domain={domain} />;
    case 'competingDomains':
      return <ExplorerCompetingDomainsView workspaceId={workspaceId} domain={domain} />;
    default: {
      const leaf = findLeaf(findSection('site-explorer'), subsectionKey);
      return <SeoRoadmapPlaceholder label={t((leaf?.labelKey || 'seo.nav.section.siteExplorer') as TranslationKey)} />;
    }
  }
}

function DomainHeading({ domain }: { domain: string }) {
  return (
    <div className="flex items-center gap-2">
      <Globe2 className="h-4 w-4 text-muted-foreground" />
      <h2 {...ADDRESS} className="truncate text-base font-semibold">{domain}</h2>
      <a
        href={`https://${domain}`}
        target="_blank"
        rel="noreferrer"
        aria-label={domain}
        className="text-muted-foreground transition-colors hover:text-foreground"
      >
        <ExternalLink className="h-3.5 w-3.5" />
      </a>
    </div>
  );
}

/** Shared "not analyzed yet / run it" card used by both scan kinds when there's no scan for this domain yet. */
function ExplorerScanCta({
  titleKey, descriptionKey, ctaKey, onStart, pending,
}: { titleKey: string; descriptionKey: string; ctaKey: string; onStart: () => void; pending: boolean }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-3 py-10 text-center">
        <h4 className="text-sm font-semibold">{t(titleKey as TranslationKey)}</h4>
        <p className="max-w-sm text-xs text-muted-foreground">{t(descriptionKey as TranslationKey)}</p>
        <Button size="sm" onClick={onStart} disabled={pending} className="gap-1.5">
          <RefreshCw className={pending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          {t(ctaKey as TranslationKey)}
        </Button>
      </CardContent>
    </Card>
  );
}

function ExplorerScanProgress({ progressStage }: { progressStage: string | null }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardContent className="flex items-center gap-3 py-6">
        <RefreshCw className="h-4 w-4 shrink-0 animate-spin text-primary" />
        <p className="text-sm text-muted-foreground">
          {progressStage === 'fetching' ? t('seo.explorer.progress.fetching') : t('seo.explorer.progress.working')}
        </p>
      </CardContent>
    </Card>
  );
}

/**
 * A domain's newest lookup, and the one whose figures the page draws: the last
 * that completed, which stays while a newer one runs or has failed.
 */
function lookups<Scan extends { status: SeoJobStatus }>(data: { scan: Scan | null; completed?: Scan | null } | undefined) {
  const scan = data?.scan ?? null;
  return {
    scan,
    shown: scan?.status === 'completed' ? scan : data?.completed ?? null,
    running: !!scan && !TERMINAL_SEO_STATUSES.has(scan.status),
  };
}

/** The words above the figures while the newest lookup is not the one they are of. */
const NOTE_KEYS = {
  backlinks: ['seo.backlinks.empty.runningTitle', 'seo.backlinks.empty.failedTitle'],
  keywords: ['seo.keywords.empty.runningTitle', 'seo.keywords.empty.failedTitle'],
  competitors: ['seo.explorer.competitors.runningTitle', 'seo.explorer.competitors.failedTitle'],
} as const;

type LookupKind = keyof typeof NOTE_KEYS;
type ScanRow = SeoExplorerBacklinkScan | SeoExplorerKeywordScan | SeoExplorerCompetitorScan;

function LookupNote({ kind, scan, shown }: { kind: LookupKind; scan: ScanRow | null; shown: ScanRow | null }) {
  const { t } = useTranslation();
  if (!scan || !shown || scan.status === 'completed') return null;
  const [runningTitle, failedTitle] = NOTE_KEYS[kind];
  return <NewerRunNote run={scan} runningTitle={t(runningTitle)} failedTitle={t(failedTitle)} />;
}

function ExplorerOverview({ workspaceId, domain }: { workspaceId: string; domain: string }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();

  const backlinkScanQuery = useLatestExplorerBacklinkScan(workspaceId, domain);
  const keywordScanQuery = useLatestExplorerKeywordScan(workspaceId, domain);
  const startBacklinkScan = useStartExplorerBacklinkScan(workspaceId);
  const startKeywordScan = useStartExplorerKeywordScan(workspaceId);

  const handleStartBacklinks = async () => {
    try { await startBacklinkScan.mutateAsync(domain); } catch (err) { toast.error(explorerErrorMessage(err, t)); }
  };
  const handleStartKeywords = async () => {
    try { await startKeywordScan.mutateAsync(domain); } catch (err) { toast.error(explorerErrorMessage(err, t)); }
  };

  const notRead = unread([backlinkScanQuery, keywordScanQuery], t('seo.errors.loadFailed'), <SkeletonStats count={4} />);
  if (notRead) return notRead;

  const { scan: backlinkScan, shown: backlinks, running: backlinksRunning } = lookups(backlinkScanQuery.data);
  const { scan: keywordScan, shown: keywords, running: keywordsRunning } = lookups(keywordScanQuery.data);

  return (
    <div className="flex flex-col gap-4">
      <DomainHeading domain={domain} />
      <LookupNote kind="backlinks" scan={backlinkScan} shown={backlinks} />
      <LookupNote kind="keywords" scan={keywordScan} shown={keywords} />

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={Link2} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={backlinks ? formatCompact(backlinks.total_backlinks ?? 0) : '—'} label={t('seo.explorer.stat.backlinks')} />
        <GradientStatCard icon={Globe2} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={backlinks ? formatCompact(backlinks.referring_domains ?? 0) : '—'} label={t('seo.explorer.stat.referringDomains')} />
        <GradientStatCard icon={Search} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={keywords ? formatCompact(keywords.total_keywords ?? 0) : '—'} label={t('seo.explorer.stat.organicKeywords')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={keywords ? formatCompact(keywords.total_traffic_estimate ?? 0) : '—'} label={t('seo.explorer.stat.trafficEstimate')} />
      </div>
      {backlinks && <BacklinksCoverageNote scan={backlinks} />}
      {keywords && <><KeywordsCoverageNote scan={keywords} /><SearchMarketNote /></>}

      <div className="grid gap-4 lg:grid-cols-2">
        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-base">{t('seo.nav.item.backlinks')}</CardTitle>
            {backlinks && (
              <Button asChild variant="ghost" size="sm" className="h-7 gap-1 text-xs text-muted-foreground">
                <Link to={wsPath('/seo/site-explorer/backlinks')}>{t('seo.gsc.overview.viewAll')}<ArrowUpRight className="h-3 w-3" /></Link>
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {!backlinkScan ? (
              <ExplorerScanCta
                titleKey="seo.explorer.cta.backlinksTitle"
                descriptionKey="seo.explorer.cta.backlinksDescription"
                ctaKey="seo.explorer.cta.analyze"
                onStart={handleStartBacklinks}
                pending={startBacklinkScan.isPending}
              />
            ) : backlinks ? (
              <div className="space-y-1.5 text-sm">
                <Row label={t('seo.explorer.stat.dofollow')} value={formatCompact(backlinks.dofollow_count ?? 0)} />
                <Row label={t('seo.explorer.stat.new')} value={formatCompact(backlinks.new_backlinks ?? 0)} />
              </div>
            ) : backlinksRunning ? (
              <ExplorerScanProgress progressStage={backlinkScan.progress_stage} />
            ) : (
              <p className="text-sm text-destructive">{runFailureText(t, backlinkScan)}</p>
            )}
          </CardContent>
        </Card>

        <Card>
          <CardHeader className="flex flex-row items-center justify-between space-y-0 pb-2">
            <CardTitle className="text-base">{t('seo.nav.item.organicKeywords')}</CardTitle>
            {keywords && (
              <Button asChild variant="ghost" size="sm" className="h-7 gap-1 text-xs text-muted-foreground">
                <Link to={wsPath('/seo/site-explorer/organicKeywords')}>{t('seo.gsc.overview.viewAll')}<ArrowUpRight className="h-3 w-3" /></Link>
              </Button>
            )}
          </CardHeader>
          <CardContent>
            {!keywordScan ? (
              <ExplorerScanCta
                titleKey="seo.explorer.cta.keywordsTitle"
                descriptionKey="seo.explorer.cta.keywordsDescription"
                ctaKey="seo.explorer.cta.analyze"
                onStart={handleStartKeywords}
                pending={startKeywordScan.isPending}
              />
            ) : keywords ? (
              <div className="space-y-1.5 text-sm">
                <Row label={t('seo.explorer.stat.organicKeywords')} value={formatCompact(keywords.total_keywords ?? 0)} />
                <Row label={t('seo.explorer.stat.trafficEstimate')} value={formatCompact(keywords.total_traffic_estimate ?? 0)} />
              </div>
            ) : keywordsRunning ? (
              <ExplorerScanProgress progressStage={keywordScan.progress_stage} />
            ) : (
              <p className="text-sm text-destructive">{runFailureText(t, keywordScan)}</p>
            )}
          </CardContent>
        </Card>
      </div>
    </div>
  );
}

function Row({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex items-center justify-between">
      <span className="text-muted-foreground">{label}</span>
      <span className="font-medium tabular-nums">{value}</span>
    </div>
  );
}

// Nofollow is slate-400 through the palette variable, so a panel theme can repaint it.
const LINK_TYPE_COLORS = { dofollow: 'hsl(var(--primary))', nofollow: 'rgb(var(--palette-slate-400))' };

function LinkTypeDonut({ dofollow, nofollow }: { dofollow: number; nofollow: number }) {
  const { t } = useTranslation();
  // Art draws its own donut, with the slices listed beside it (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const total = dofollow + nofollow;
  const data = useMemo(
    () => [
      { key: 'dofollow', value: dofollow, label: t('seo.backlinks.dofollow') },
      { key: 'nofollow', value: nofollow, label: t('seo.backlinks.nofollow') },
    ].filter((d) => d.value > 0),
    [t, dofollow, nofollow],
  );
  const dofollowPct = total > 0 ? Math.round((dofollow / total) * 100) : 0;

  return (
    <Card>
      <CardHeader className="pb-2">
        <CardTitle className="text-sm">{t('seo.explorer.linkTypes')}</CardTitle>
      </CardHeader>
      <CardContent>
        {total === 0 ? (
          <p className="py-8 text-center text-xs text-muted-foreground">{t('seo.explorer.noData')}</p>
        ) : art ? (
          <ArtDonut
            className="py-2"
            kit={art}
            size={136}
            centerValue={art.percent(dofollow / total)}
            centerLabel={t('seo.explorer.stat.dofollow')}
            slices={[
              { key: 'dofollow', label: t('seo.explorer.stat.dofollow'), value: dofollow, n: 1 },
              { key: 'nofollow', label: t('seo.backlinks.nofollow'), value: nofollow, color: 'hsl(var(--muted-foreground) / 0.45)' },
            ]}
          />
        ) : (
          <div className="relative">
            <div className="h-40">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={data} dataKey="value" nameKey="label" innerRadius={44} outerRadius={64} paddingAngle={2} stroke="none">
                    {data.map((d) => <Cell key={d.key} fill={LINK_TYPE_COLORS[d.key as keyof typeof LINK_TYPE_COLORS]} />)}
                  </Pie>
                  <ReTooltip
                    formatter={(value: number, _name, entry) => [formatCompact(value), (entry?.payload as { label?: string } | undefined)?.label]}
                    contentStyle={{ fontSize: 12, borderRadius: 8 }}
                  />
                </PieChart>
              </ResponsiveContainer>
            </div>
            <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center">
              <span className="text-xl font-bold tabular-nums">{dofollowPct}%</span>
              <span className="text-[10px] text-muted-foreground">{t('seo.backlinks.dofollow')}</span>
            </div>
          </div>
        )}
        {!art && (
        <div className="mt-2 flex items-center justify-center gap-4 text-xs text-muted-foreground">
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-primary" />{t('seo.explorer.stat.dofollow')}</span>
          <span className="flex items-center gap-1.5"><span className="h-2 w-2 rounded-full bg-slate-400" />{t('seo.backlinks.nofollow')}</span>
        </div>
        )}
      </CardContent>
    </Card>
  );
}

function ExplorerBacklinksView({ workspaceId, domain }: { workspaceId: string; domain: string }) {
  const { t } = useTranslation();
  const scanQuery = useLatestExplorerBacklinkScan(workspaceId, domain);
  const startScan = useStartExplorerBacklinkScan(workspaceId);
  const { scan, shown, running } = lookups(scanQuery.data);
  const resultsQuery = useExplorerBacklinks(workspaceId, shown?.id, { limit: 100 });

  const handleStart = async () => {
    try { await startScan.mutateAsync(domain); } catch (err) { toast.error(explorerErrorMessage(err, t)); }
  };

  const notRead = unread([scanQuery], t('seo.errors.loadFailed'), <SkeletonTable rows={8} columns={5} />);
  if (notRead) return notRead;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <DomainHeading domain={domain} />
        <Button size="sm" variant="outline" className="gap-1.5" onClick={handleStart} disabled={startScan.isPending || running}>
          <RefreshCw className={startScan.isPending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          {scan ? t('seo.explorer.cta.refresh') : t('seo.explorer.cta.analyze')}
        </Button>
      </div>

      {!scan ? (
        <ExplorerScanCta
          titleKey="seo.explorer.cta.backlinksTitle"
          descriptionKey="seo.explorer.cta.backlinksDescription"
          ctaKey="seo.explorer.cta.analyze"
          onStart={handleStart}
          pending={startScan.isPending}
        />
      ) : !shown ? (
        running ? <ExplorerScanProgress progressStage={scan.progress_stage} /> : <p className="text-sm text-destructive">{runFailureText(t, scan)}</p>
      ) : (
        <>
          <LookupNote kind="backlinks" scan={scan} shown={shown} />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <GradientStatCard icon={Link2} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={formatCompact(shown.total_backlinks ?? 0)} label={t('seo.explorer.stat.backlinks')} />
            <GradientStatCard icon={Globe2} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={formatCompact(shown.referring_domains ?? 0)} label={t('seo.explorer.stat.referringDomains')} />
            <GradientStatCard icon={TrendingUp} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={formatCompact(shown.dofollow_count ?? 0)} label={t('seo.explorer.stat.dofollow')} />
            <GradientStatCard icon={Sparkles} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={formatCompact(shown.new_backlinks ?? 0)} label={t('seo.explorer.stat.new')} />
          </div>
          <BacklinksCoverageNote scan={shown} />

          <div className="grid gap-4 lg:grid-cols-[220px_1fr]">
            <LinkTypeDonut dofollow={shown.dofollow_count ?? 0} nofollow={shown.nofollow_count ?? 0} />
            <Card className="lg:col-span-1">
              <CardHeader className="pb-2">
                <CardTitle className="text-sm">{t('seo.explorer.linkChanges')}</CardTitle>
              </CardHeader>
              <CardContent className="grid grid-cols-2 gap-4">
                <div className="flex items-center gap-3">
                  <span className="flex h-9 w-9 items-center justify-center rounded-xl bg-emerald-500/10 text-emerald-500">
                    <Sparkles className="h-4 w-4" />
                  </span>
                  <div>
                    <p className="text-lg font-bold tabular-nums leading-tight">{formatCompact(shown.new_backlinks ?? 0)}</p>
                    <p className="text-xs text-muted-foreground">{t('seo.explorer.stat.new')}</p>
                  </div>
                </div>
              </CardContent>
            </Card>
          </div>

          <Card>
            <CardContent className="pt-6">
              {!resultsQuery.data ? (
                <ReadPending query={resultsQuery} skeleton={<SkeletonTable rows={8} columns={4} />} />
              ) : resultsQuery.data.backlinks.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.explorer.noData')}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('seo.explorer.column.sourceDomain')}</TableHead>
                      <TableHead>{t('seo.explorer.column.anchorText')}</TableHead>
                      <TableHead className="text-end">{t('seo.explorer.column.domainRank')}</TableHead>
                      <TableHead className="text-end">{t('seo.explorer.column.type')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {resultsQuery.data.backlinks.map((b) => (
                      <TableRow key={b.id}>
                        <TableCell {...ADDRESS} className="max-w-[280px] truncate font-medium rtl:text-end" title={prettyUrl(b.source_url)}>
                          <WebLink href={b.source_url}>{b.source_domain}</WebLink>
                        </TableCell>
                        <TableCell className="max-w-[240px] truncate text-muted-foreground">{b.anchor_text || '—'}</TableCell>
                        <TableCell className="text-end tabular-nums">{b.domain_rank ?? '—'}</TableCell>
                        <TableCell className="text-end">
                          <Badge variant={b.is_dofollow ? 'default' : 'outline'} className="text-[10px]">
                            {t(b.is_dofollow ? 'seo.backlinks.dofollow' : 'seo.backlinks.nofollow')}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

/** Shared shell for Referring Domains / Top Pages — both are rollups of the SAME backlink scan (no separate scan type), so they reuse its lifecycle. */
function ExplorerBacklinkRollupShell({
  workspaceId, domain, children,
}: { workspaceId: string; domain: string; children: (scan: SeoExplorerBacklinkScan) => React.ReactNode }) {
  const { t } = useTranslation();
  const scanQuery = useLatestExplorerBacklinkScan(workspaceId, domain);
  const startScan = useStartExplorerBacklinkScan(workspaceId);
  const { scan, shown, running } = lookups(scanQuery.data);

  const handleStart = async () => {
    try { await startScan.mutateAsync(domain); } catch (err) { toast.error(explorerErrorMessage(err, t)); }
  };

  const notRead = unread([scanQuery], t('seo.errors.loadFailed'), <SkeletonTable rows={8} columns={4} />);
  if (notRead) return notRead;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <DomainHeading domain={domain} />
        <Button size="sm" variant="outline" className="gap-1.5" onClick={handleStart} disabled={startScan.isPending || running}>
          <RefreshCw className={startScan.isPending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          {scan ? t('seo.explorer.cta.refresh') : t('seo.explorer.cta.analyze')}
        </Button>
      </div>

      {!scan ? (
        <ExplorerScanCta
          titleKey="seo.explorer.cta.backlinksTitle"
          descriptionKey="seo.explorer.cta.backlinksDescription"
          ctaKey="seo.explorer.cta.analyze"
          onStart={handleStart}
          pending={startScan.isPending}
        />
      ) : !shown ? (
        running ? <ExplorerScanProgress progressStage={scan.progress_stage} /> : <p className="text-sm text-destructive">{runFailureText(t, scan)}</p>
      ) : (
        <>
          <LookupNote kind="backlinks" scan={scan} shown={shown} />
          <BacklinksCoverageNote scan={shown} />
          {children(shown)}
        </>
      )}
    </div>
  );
}

function ExplorerReferringDomainsView({ workspaceId, domain }: { workspaceId: string; domain: string }) {
  return (
    <ExplorerBacklinkRollupShell workspaceId={workspaceId} domain={domain}>
      {(scan) => <ExplorerReferringDomainsTable workspaceId={workspaceId} scanId={scan.id} />}
    </ExplorerBacklinkRollupShell>
  );
}

function ExplorerReferringDomainsTable({ workspaceId, scanId }: { workspaceId: string; scanId: string }) {
  const { t } = useTranslation();
  const query = useExplorerReferringDomains(workspaceId, scanId, { limit: 100 });
  return (
    <Card>
      <CardContent className="pt-6">
        {!query.data ? (
          <ReadPending query={query} skeleton={<SkeletonTable rows={8} columns={3} />} />
        ) : query.data.rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.explorer.noData')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('seo.explorer.column.sourceDomain')}</TableHead>
                <TableHead className="text-end">{t('seo.explorer.column.backlinks')}</TableHead>
                <TableHead className="text-end">{t('seo.explorer.column.dofollow')}</TableHead>
                <TableHead className="text-end">{t('seo.explorer.column.domainRank')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.rows.map((r) => (
                <TableRow key={r.domain}>
                  <TableCell {...ADDRESS} className="max-w-[280px] truncate font-medium rtl:text-end">
                    <a href={`https://${r.domain}`} target="_blank" rel="noreferrer" className="hover:underline">{r.domain}</a>
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{formatCompact(r.backlinkCount)}</TableCell>
                  <TableCell className="text-end tabular-nums text-muted-foreground">{formatCompact(r.dofollowCount)}</TableCell>
                  <TableCell className="text-end tabular-nums">{r.topDomainRank ?? '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function ExplorerTopPagesView({ workspaceId, domain }: { workspaceId: string; domain: string }) {
  return (
    <ExplorerBacklinkRollupShell workspaceId={workspaceId} domain={domain}>
      {(scan) => <ExplorerTopPagesTable workspaceId={workspaceId} scanId={scan.id} />}
    </ExplorerBacklinkRollupShell>
  );
}

function ExplorerTopPagesTable({ workspaceId, scanId }: { workspaceId: string; scanId: string }) {
  const { t } = useTranslation();
  const query = useExplorerTopPages(workspaceId, scanId, { limit: 100 });
  return (
    <Card>
      <CardContent className="pt-6">
        {!query.data ? (
          <ReadPending query={query} skeleton={<SkeletonTable rows={8} columns={3} />} />
        ) : query.data.rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.explorer.noData')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('seo.explorer.column.page')}</TableHead>
                <TableHead className="text-end">{t('seo.explorer.column.backlinks')}</TableHead>
                <TableHead className="text-end">{t('seo.explorer.stat.referringDomains')}</TableHead>
                <TableHead className="text-end">{t('seo.explorer.column.pageRank')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {query.data.rows.map((r) => (
                <TableRow key={r.url}>
                  <TableCell {...ADDRESS} className="max-w-[320px] truncate font-medium rtl:text-end" title={prettyUrl(r.url)}>
                    <WebLink href={r.url}>{prettyUrl(r.url)}</WebLink>
                  </TableCell>
                  <TableCell className="text-end tabular-nums">{formatCompact(r.backlinkCount)}</TableCell>
                  <TableCell className="text-end tabular-nums text-muted-foreground">{formatCompact(r.referringDomainCount)}</TableCell>
                  <TableCell className="text-end tabular-nums">{r.topPageRank ?? '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </CardContent>
    </Card>
  );
}

function ExplorerKeywordsView({ workspaceId, domain }: { workspaceId: string; domain: string }) {
  const { t } = useTranslation();
  const scanQuery = useLatestExplorerKeywordScan(workspaceId, domain);
  const startScan = useStartExplorerKeywordScan(workspaceId);
  const { scan, shown, running } = lookups(scanQuery.data);
  const resultsQuery = useExplorerKeywords(workspaceId, shown?.id, { limit: 100 });

  const handleStart = async () => {
    try { await startScan.mutateAsync(domain); } catch (err) { toast.error(explorerErrorMessage(err, t)); }
  };

  const notRead = unread([scanQuery], t('seo.errors.loadFailed'), <SkeletonTable rows={8} columns={5} />);
  if (notRead) return notRead;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <DomainHeading domain={domain} />
        <Button size="sm" variant="outline" className="gap-1.5" onClick={handleStart} disabled={startScan.isPending || running}>
          <RefreshCw className={startScan.isPending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          {scan ? t('seo.explorer.cta.refresh') : t('seo.explorer.cta.analyze')}
        </Button>
      </div>

      {!scan ? (
        <ExplorerScanCta
          titleKey="seo.explorer.cta.keywordsTitle"
          descriptionKey="seo.explorer.cta.keywordsDescription"
          ctaKey="seo.explorer.cta.analyze"
          onStart={handleStart}
          pending={startScan.isPending}
        />
      ) : !shown ? (
        running ? <ExplorerScanProgress progressStage={scan.progress_stage} /> : <p className="text-sm text-destructive">{runFailureText(t, scan)}</p>
      ) : (
        <>
          <LookupNote kind="keywords" scan={scan} shown={shown} />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <GradientStatCard icon={Search} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={formatCompact(shown.total_keywords ?? 0)} label={t('seo.explorer.stat.organicKeywords')} />
            <GradientStatCard icon={TrendingUp} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={formatCompact(shown.total_traffic_estimate ?? 0)} label={t('seo.explorer.stat.trafficEstimate')} />
          </div>
          <KeywordsCoverageNote scan={shown} />
          <SearchMarketNote />
          <Card>
            <CardContent className="pt-6">
              {!resultsQuery.data ? (
                <ReadPending query={resultsQuery} skeleton={<SkeletonTable rows={8} columns={5} />} />
              ) : resultsQuery.data.results.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.explorer.noData')}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('seo.gsc.column.query')}</TableHead>
                      <TableHead className="text-end">{t('seo.explorer.column.volume')}</TableHead>
                      <TableHead className="text-end">{t('seo.explorer.column.position')}</TableHead>
                      <TableHead className="text-end">{t('seo.explorer.column.traffic')}</TableHead>
                      <TableHead>{t('seo.gsc.column.page')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {resultsQuery.data.results.map((k) => (
                      <TableRow key={k.id}>
                        <TableCell data-latin-digits="" className="max-w-[260px] truncate font-medium" title={k.keyword}>{k.keyword}</TableCell>
                        <TableCell className="text-end tabular-nums">{k.search_volume ?? '—'}</TableCell>
                        <TableCell className="text-end tabular-nums">
                          <Badge variant="outline" className="tabular-nums">{k.position ?? '—'}</Badge>
                        </TableCell>
                        <TableCell className="text-end tabular-nums">{k.traffic_estimate ?? '—'}</TableCell>
                        <TableCell {...ADDRESS} className="max-w-[220px] truncate text-muted-foreground rtl:text-end" title={prettyUrl(k.ranking_url) || undefined}>
                          {k.ranking_url ? <WebLink href={k.ranking_url}>{prettyUrl(k.ranking_url)}</WebLink> : '—'}
                        </TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}

function ExplorerCompetingDomainsView({ workspaceId, domain }: { workspaceId: string; domain: string }) {
  const { t } = useTranslation();
  const scanQuery = useLatestExplorerCompetitorScan(workspaceId, domain);
  const startScan = useStartExplorerCompetitorScan(workspaceId);
  const { scan, shown, running } = lookups(scanQuery.data);
  const resultsQuery = useExplorerCompetitors(workspaceId, shown?.id, { limit: 100 });

  const handleStart = async () => {
    try { await startScan.mutateAsync(domain); } catch (err) { toast.error(explorerErrorMessage(err, t)); }
  };

  const notRead = unread([scanQuery], t('seo.errors.loadFailed'), <SkeletonTable rows={8} columns={4} />);
  if (notRead) return notRead;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-center justify-between">
        <DomainHeading domain={domain} />
        <Button size="sm" variant="outline" className="gap-1.5" onClick={handleStart} disabled={startScan.isPending || running}>
          <RefreshCw className={startScan.isPending ? 'h-3.5 w-3.5 animate-spin' : 'h-3.5 w-3.5'} />
          {scan ? t('seo.explorer.cta.refresh') : t('seo.explorer.cta.analyze')}
        </Button>
      </div>

      {!scan ? (
        <ExplorerScanCta
          titleKey="seo.explorer.cta.competitorsTitle"
          descriptionKey="seo.explorer.cta.competitorsDescription"
          ctaKey="seo.explorer.cta.analyze"
          onStart={handleStart}
          pending={startScan.isPending}
        />
      ) : !shown ? (
        running ? <ExplorerScanProgress progressStage={scan.progress_stage} /> : <p className="text-sm text-destructive">{runFailureText(t, scan)}</p>
      ) : (
        <>
          <LookupNote kind="competitors" scan={scan} shown={shown} />
          <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
            <GradientStatCard icon={Globe2} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={formatCompact(shown.total_domains ?? 0)} label={t('seo.explorer.stat.competingDomains')} />
          </div>
          <SearchMarketNote />
          <Card>
            <CardContent className="pt-6">
              {!resultsQuery.data ? (
                <ReadPending query={resultsQuery} skeleton={<SkeletonTable rows={8} columns={3} />} />
              ) : resultsQuery.data.results.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.explorer.noData')}</p>
              ) : (
                <Table>
                  <TableHeader>
                    <TableRow>
                      <TableHead>{t('seo.explorer.column.competingDomain')}</TableHead>
                      <TableHead className="text-end">{t('seo.explorer.column.intersections')}</TableHead>
                      <TableHead className="text-end">{t('seo.explorer.column.avgPosition')}</TableHead>
                    </TableRow>
                  </TableHeader>
                  <TableBody>
                    {resultsQuery.data.results.map((c) => (
                      <TableRow key={c.id}>
                        <TableCell {...ADDRESS} className="max-w-[280px] truncate font-medium rtl:text-end">
                          <a href={`https://${c.domain}`} target="_blank" rel="noreferrer" className="hover:underline">{c.domain}</a>
                        </TableCell>
                        <TableCell className="text-end tabular-nums">{c.intersections ?? '—'}</TableCell>
                        <TableCell className="text-end tabular-nums">{c.avg_position ?? '—'}</TableCell>
                      </TableRow>
                    ))}
                  </TableBody>
                </Table>
              )}
            </CardContent>
          </Card>
        </>
      )}
    </div>
  );
}
