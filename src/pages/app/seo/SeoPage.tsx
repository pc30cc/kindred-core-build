import { Fragment, useEffect, useMemo, useState } from 'react';
import { useParams, useNavigate } from 'react-router-dom';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useActiveWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { SEO_SECTIONS, findSection, firstLeafKey, findLeaf } from './seoNavTree';
import { SeoSectionNav } from './SeoSectionNav';
import { SeoRoadmapPlaceholder } from './SeoRoadmapPlaceholder';
import { GscInsightsSection } from './GscInsightsSection';
import { splitKeywords } from '@/lib/splitKeywords';
import { SiteExplorerSection } from './SiteExplorerSection';
import { BotAnalyticsSection } from './BotAnalyticsSection';
import { BrandRadarSection } from './BrandRadarSection';
import { BacklinksCoverageNote, SearchMarketNote } from './SeoDataNotes';
import { runFailureText } from './runFailure';
import {
  useSeoSites, useSeoLimits, useLatestCrawl, useCrawlHistory, useStartCrawl, useCancelCrawl,
  useCrawlPages, useCrawlIssues, useIssueAffectedUrls, useCrawlLinks, useCrawlSitemaps,
  useCrawlComparison,
  useBacklinksLimits, useLatestBacklinkScan, useStartBacklinkScan, useBacklinks,
  useKeywordsLimits, useLatestKeywordRun, useStartKeywordRun, useKeywordResults,
  useRankTrackingLimits, useTrackedKeywords, useAddTrackedKeyword, useRemoveTrackedKeyword, useRankChecks, useCheckTrackedKeywordNow,
  useRankTrackingOverview, useRankTrackingLandscape, useRankTrackingCompetitors,
  usePerformanceLimits, useLatestPerformanceAudit, useStartPerformanceAudit, usePerformanceResults,
} from '@/hooks/useSeo';
import { SeoApiError, TERMINAL_SEO_STATUSES, type SeoCrawl, type SeoIssue } from '@/lib/seo-api';
import { toast } from '@/lib/toast';
import { copyText } from '@/lib/clipboard';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Progress } from '@/components/ui/progress';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { unread } from './unread';
import { SkeletonStats, SkeletonTable } from '@/components/common/Skeletons';
import { PlanLockedOverlay } from '@/components/plan/PlanLockedOverlay';
import { prettyUrl } from '@/lib/prettyUrl';
import { ADDRESS } from './address';
import { limitIsUnlimited } from '@/lib/planLimitLabel';
import {
  Radar, RefreshCw, AlertTriangle, CheckCircle2, XCircle, ArrowLeft, ExternalLink, Link2, Lock,
  Globe2, TrendingUp, Sparkles, ShieldCheck, Copy,
  Search, LineChart, Gauge, Plus, Trash2, Target, ArrowUp, ArrowDown, Minus,
} from 'lucide-react';
import {
  PieChart, Pie, Cell, Legend, BarChart, Bar, XAxis, YAxis, CartesianGrid,
  Tooltip as ReTooltip, ResponsiveContainer, LineChart as ReLineChart, Line,
} from 'recharts';
import { useArtCharts } from '@/themes/art/charts/useArtCharts';
import { ArtBarList } from '@/themes/art/charts/ArtBarList';
import { ArtDonut } from '@/themes/art/charts/ArtDonut';
import { ArtTrend } from '@/themes/art/charts/ArtTrend';
import { ArtColumns } from '@/themes/art/charts/ArtColumns';
import { ArtSegmentBar } from '@/themes/art/charts/ArtSegmentBar';

const SEVERITY_CLASS: Record<string, string> = {
  critical: 'bg-destructive/15 text-destructive border-destructive/30',
  high: 'bg-orange-500/15 text-orange-600 dark:text-orange-400 border-orange-500/30',
  medium: 'bg-amber-500/15 text-amber-600 dark:text-amber-400 border-amber-500/30',
  low: 'bg-sky-500/15 text-sky-600 dark:text-sky-400 border-sky-500/30',
  info: 'bg-muted text-muted-foreground border-border',
};

// Numeric thresholds the rules engine (server/services/seo/rules/{policy,checks}.ts)
// bakes into the English title/description/recommendation it persists on
// seo_issues — mirrored here so the localized string can be re-interpolated
// in the active locale instead of showing the raw English number sentence.
const ISSUE_TEXT_PARAMS: Record<string, Record<string, number>> = {
  title_length: { min: 30, max: 60 },
  meta_description_length: { min: 70, max: 160 },
  low_content: { count: 100 },
  slow_response: { ms: 3000 },
};

/**
 * `seo_issues.{title,description,recommendation}` are persisted in English
 * by the rules engine (issue_type is the stable, language-neutral key).
 * These look up the matching `seo.issues.types.<issue_type>.*` translation
 * and fall back to the raw persisted English text for any issue_type that
 * doesn't have one yet (e.g. a rule added without its i18n keys).
 */
function localizedIssueTypeTitle(t: (key: string, opts?: Record<string, unknown>) => string, issueType: string, fallback: string): string {
  const key = `seo.issues.types.${issueType}.title`;
  const translated = t(key);
  return translated === key ? fallback : translated;
}

function localizedIssueTitle(t: (key: string, opts?: Record<string, unknown>) => string, issue: SeoIssue): string {
  return localizedIssueTypeTitle(t, issue.issue_type, issue.title);
}

/** Pages an issue is on. An older report kept the pages missing from the sitemap only in the issue's sentence. */
function affectedPages(issue: SeoIssue): number {
  if (issue.issue_type !== 'sitemap_coverage_gap' || issue.affected_count > 0) return issue.affected_count;
  return Number(/\d+/.exec(issue.description || '')?.[0] ?? 0);
}

function localizedIssueDescription(t: (key: string, opts?: Record<string, unknown>) => string, issue: SeoIssue): string {
  const key = `seo.issues.types.${issue.issue_type}.description`;
  const params: Record<string, number> = { ...(ISSUE_TEXT_PARAMS[issue.issue_type] || {}) };
  if (issue.issue_type === 'sitemap_coverage_gap') params.count = affectedPages(issue);
  const translated = t(key, params);
  return translated === key ? issue.description : translated;
}

function localizedIssueRecommendation(t: (key: string, opts?: Record<string, unknown>) => string, issue: SeoIssue): string {
  const key = `seo.issues.types.${issue.issue_type}.recommendation`;
  const translated = t(key, ISSUE_TEXT_PARAMS[issue.issue_type] || {});
  return translated === key ? issue.recommendation : translated;
}

/** Maps a failed start/cancel-crawl request to a translated, human-readable message. */
export function startCrawlErrorMessage(t: (key: string, opts?: Record<string, unknown>) => string, err: unknown): string {
  if (err instanceof SeoApiError) {
    switch (err.code) {
      case 'workspace_concurrency_limit':
      case 'site_concurrency_limit':
      case 'no_pages_in_plan':
        return t(`seo.limits.${err.code}`);
      case 'frequency_limit': {
        const minutes = Math.max(1, Math.round((err.retryAfterSeconds ?? 0) / 60));
        return `${t('seo.limits.frequency_limit')} ${t('seo.limits.retryAfter', { minutes })}`;
      }
      case 'site_not_found': return t('seo.errors.siteNotFound');
      default: return t('seo.errors.startFailed');
    }
  }
  return t('seo.errors.startFailed');
}

/** Why no page of the site could be read, in words; any other failure is one on our side, whose message is an internal one. */
function crawlFailureText(t: (key: string, opts?: Record<string, unknown>) => string, crawl: SeoCrawl): string {
  const reason = /^site_unreadable: (.*)$/.exec(crawl.error_message || '')?.[1];
  if (reason === undefined) return t('seo.empty.failedReason.internal');
  const key = `seo.empty.failedReason.${crawl.error_category}`;
  const text = t(key, { status: reason.replace('http_', '') });
  return text === key ? t('seo.empty.failedReason.other') : text;
}

/** The site last chosen in a workspace, kept in this browser. */
const siteKey = (workspaceId: string) => `seo-site:${workspaceId}`;
function rememberedSite(workspaceId: string): string | null {
  try { return localStorage.getItem(siteKey(workspaceId)); } catch { return null; }
}

function ScoreRing({ score }: { score: number | null }) {
  if (score === null) return <div className="text-3xl font-semibold text-muted-foreground">—</div>;
  const color = score >= 80 ? 'text-emerald-500' : score >= 50 ? 'text-amber-500' : 'text-destructive';
  return <div className={`text-4xl font-bold ${color}`}>{score}</div>;
}

export default function SeoPage() {
  const { t } = useTranslation();
  const { workspace } = useActiveWorkspace();
  const workspaceId = workspace?.id;
  const wsPath = useWorkspacePath();
  const navigate = useNavigate();
  const { section: sectionParam, subsection: subsectionParam } = useParams<{ section?: string; subsection?: string }>();

  const activeSection = findSection(sectionParam);

  // Canonicalize the URL: bare /seo, or a section with no subsection, redirect
  // to that section's first report so the nav's active state is always well-defined.
  useEffect(() => {
    if (!sectionParam) {
      navigate(wsPath(`/seo/${activeSection.key}/${firstLeafKey(activeSection)}`), { replace: true });
    } else if (!subsectionParam) {
      navigate(wsPath(`/seo/${activeSection.key}/${firstLeafKey(activeSection)}`), { replace: true });
    }
  }, [sectionParam, subsectionParam, activeSection, navigate, wsPath]);

  const sitesRead = useSeoSites(workspaceId);
  const { data: sitesData, isLoading: sitesLoading } = sitesRead;
  const sites = sitesData?.sites || [];
  const [picked, setPicked] = useState<Record<string, string>>({});
  const remembered = workspaceId ? picked[workspaceId] ?? rememberedSite(workspaceId) : null;
  // A site no longer in the workspace is not a choice.
  const siteId = (sites.find((s) => s.id === remembered) ?? (sites.length === 1 ? sites[0] : undefined))?.id;
  const chooseSite = (id: string) => {
    if (!workspaceId) return;
    setPicked((p) => ({ ...p, [workspaceId]: id }));
    try { localStorage.setItem(siteKey(workspaceId), id); } catch { /* kept for this visit only */ }
  };

  if (!workspaceId || sitesLoading) {
    return <div className="p-6"><SkeletonStats count={4} /></div>;
  }

  if (activeSection.needsSite && sites.length === 0) {
    return (
      <div className="p-6">
        <PageHeader section={activeSection} />

        {unread([sitesRead], t('seo.errors.loadFailed'), <SkeletonStats count={4} />) ?? <Card className="mt-6">
          <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
            <Radar className="h-10 w-10 text-muted-foreground" />
            <h3 className="text-lg font-semibold">{t('seo.empty.noSitesTitle')}</h3>
            <p className="max-w-md text-sm text-muted-foreground">{t('seo.empty.noSitesDescription')}</p>
          </CardContent>
        </Card>}
      </div>
    );
  }

  const subsectionKey = subsectionParam || firstLeafKey(activeSection);

  return (
    <div data-section-layout="seo" className="flex h-full min-h-0 flex-col items-stretch md:flex-row">
      <SeoSectionNav activeSectionKey={activeSection.key} activeSubsectionKey={subsectionKey} />
      <div data-section-content className="min-h-0 min-w-0 flex-1 overflow-y-auto bg-background p-4 md:p-6">
        <PageHeader section={activeSection} subsectionKey={subsectionKey} />

        {activeSection.needsSite ? (
          <SiteScopedSection
            workspaceId={workspaceId}
            sites={sites}
            siteId={siteId}
            onSiteChange={chooseSite}
            section={activeSection}
            subsectionKey={subsectionKey}
          />
        ) : activeSection.key === 'gsc-insights' ? (
          <GscInsightsSection workspaceId={workspaceId} subsectionKey={subsectionKey} />
        ) : activeSection.key === 'site-explorer' ? (
          <SiteExplorerSection workspaceId={workspaceId} subsectionKey={subsectionKey} />
        ) : activeSection.key === 'bot-analytics' ? (
          <BotAnalyticsSection workspaceId={workspaceId} subsectionKey={subsectionKey} />
        ) : activeSection.key === 'brand-radar' ? (
          <BrandRadarSection workspaceId={workspaceId} subsectionKey={subsectionKey} />
        ) : (
          <SeoRoadmapPlaceholder label={t((findLeaf(activeSection, subsectionKey)?.labelKey || activeSection.labelKey) as TranslationKey)} />
        )}
      </div>
    </div>
  );
}


/** Handles the three site-scoped tools (Site Audit, Rank Tracker, Site Explorer): site picker + per-tool content. */
function SiteScopedSection({
  workspaceId, sites, siteId, onSiteChange, section, subsectionKey,
}: {
  workspaceId: string;
  sites: { id: string; domain: string }[];
  siteId: string | undefined;
  onSiteChange: (id: string) => void;
  section: ReturnType<typeof findSection>;
  subsectionKey: string;
}) {
  const { t } = useTranslation();

  return (
    <div className="space-y-6">
      {sites.length > 1 && (
        <div className="max-w-xs">
          <Select value={siteId ?? ''} onValueChange={onSiteChange}>
            <SelectTrigger>
              <SelectValue placeholder={t('seo.sitePlaceholder')} />
            </SelectTrigger>
            <SelectContent>
              {sites.map((s) => (
                <SelectItem key={s.id} value={s.id}>{s.domain}</SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
      )}

      {!siteId ? (
        <p className="text-sm text-muted-foreground">{t('seo.sitePlaceholder')}</p>
      ) : section.key === 'site-audit' ? (
        <SiteAuditSection key={siteId} workspaceId={workspaceId} siteId={siteId} subsectionKey={subsectionKey} />
      ) : section.key === 'rank-tracker' ? (
        <RankTrackerSection key={siteId} workspaceId={workspaceId} siteId={siteId} subsectionKey={subsectionKey} />
      ) : null}
    </div>
  );
}

function RankTrackerSection({ workspaceId, siteId, subsectionKey }: { workspaceId: string; siteId: string; subsectionKey: string }) {
  const { t } = useTranslation();
  if (subsectionKey === 'overview') {
    return <PlanLockedOverlay moduleKey="seo_rank_tracking"><RankTrackingOverviewTab workspaceId={workspaceId} siteId={siteId} /></PlanLockedOverlay>;
  }
  if (subsectionKey === 'trackedKeywords') {
    return <PlanLockedOverlay moduleKey="seo_rank_tracking"><RankTrackingTab workspaceId={workspaceId} siteId={siteId} /></PlanLockedOverlay>;
  }
  if (subsectionKey === 'landscape') {
    return <PlanLockedOverlay moduleKey="seo_rank_tracking"><RankTrackingLandscapeTab workspaceId={workspaceId} siteId={siteId} /></PlanLockedOverlay>;
  }
  if (subsectionKey === 'competitors') {
    return <PlanLockedOverlay moduleKey="seo_rank_tracking"><RankTrackingCompetitorsTab workspaceId={workspaceId} siteId={siteId} /></PlanLockedOverlay>;
  }
  const leaf = findLeaf(findSection('rank-tracker'), subsectionKey);
  return <SeoRoadmapPlaceholder label={t((leaf?.labelKey || 'seo.nav.section.rankTracker') as TranslationKey)} />;
}


/** Tabs with data of their own: they are there whatever became of the site's audits. */
const AUDIT_FREE_TABS = new Set(['backlinks', 'keywords', 'history']);

/**
 * The Site Audit tool: the last audit that completed, or the one opened from
 * the history, under a line on the newest run when that one is still on its
 * way, failed or was cancelled. Without a report the run has the page.
 */
function SiteAuditSection({ workspaceId, siteId, subsectionKey }: { workspaceId: string; siteId: string; subsectionKey: string }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const wsPath = useWorkspacePath();
  const { data: limitsData } = useSeoLimits(workspaceId);
  const latestRead = useLatestCrawl(workspaceId, siteId);
  const historyRead = useCrawlHistory(workspaceId, siteId, 20, 0);
  const noAudits = limitsData?.limits.seo_max_pages_per_crawl === 0;
  const startCrawl = useStartCrawl(workspaceId);
  const cancelCrawl = useCancelCrawl(workspaceId);
  const [opened, setOpened] = useState<SeoCrawl | null>(null);

  const handleStart = () => {
    startCrawl.mutate(siteId, {
      onSuccess: () => setOpened(null),
      onError: (err) => toast.error(startCrawlErrorMessage(t, err)),
    });
  };
  const openReport = (crawl: SeoCrawl) => {
    setOpened(crawl);
    navigate(wsPath('/seo/site-audit/overview'));
  };

  const notRead = unread([latestRead], t('seo.errors.loadFailed'), <SkeletonStats count={4} />);
  if (notRead) return notRead;

  const crawl = latestRead.data?.crawl ?? null;
  const lastReport = crawl?.status === 'completed' ? crawl : latestRead.data?.completed ?? null;
  const report = opened ?? lastReport;
  const history = <HistoryTab workspaceId={workspaceId} crawlId={report?.id} read={historyRead} onOpen={openReport} />;

  const run = crawl && crawl.status !== 'completed' && (
    <CrawlRunNotice
      crawl={crawl}
      banner={!!report || AUDIT_FREE_TABS.has(subsectionKey)}
      reportBelow={!!report && !opened}
      onStart={handleStart}
      startPending={startCrawl.isPending}
      noAudits={noAudits}
      onCancel={() => cancelCrawl.mutate(crawl.id, { onError: (err) => toast.error(startCrawlErrorMessage(t, err)) })}
      cancelPending={cancelCrawl.isPending}
    />
  );

  if (report) {
    return (
      <div className="space-y-6">
        {run}
        {opened && opened.id !== lastReport?.id && (
          <div className="flex flex-wrap items-center gap-3 rounded-md border bg-muted/40 p-3 text-sm">
            <p className="min-w-0 flex-1">{t('seo.history.opened', { date: new Date(opened.created_at).toLocaleString() })}</p>
            {lastReport && <Button variant="outline" size="sm" onClick={() => setOpened(null)}>{t('seo.history.backToLatest')}</Button>}
          </div>
        )}
        <SeoDashboard
          workspaceId={workspaceId}
          siteId={siteId}
          crawl={report}
          onRunAgain={run ? undefined : handleStart}
          runPending={startCrawl.isPending}
          noAudits={noAudits}
          history={history}
          subsectionKey={subsectionKey}
        />
      </div>
    );
  }

  if (AUDIT_FREE_TABS.has(subsectionKey)) {
    return (
      <div className="space-y-6">
        {run}
        <SiteTab workspaceId={workspaceId} siteId={siteId} history={history} subsectionKey={subsectionKey} />
      </div>
    );
  }

  return run || (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <Radar className="h-10 w-10 text-muted-foreground" />
        <h3 className="text-lg font-semibold">{t('seo.empty.neverCrawledTitle')}</h3>
        <p className="max-w-md text-sm text-muted-foreground">{t('seo.empty.neverCrawledDescription')}</p>
        {limitsData && (
          <p className="text-xs text-muted-foreground">{noAudits ? t('seo.limits.no_pages_in_plan') : limitIsUnlimited(limitsData, 'seo_max_pages_per_crawl') ? t('seo.limits.unlimitedHint') : t('seo.limits.maxPages', { count: limitsData.limits.seo_max_pages_per_crawl })}</p>
        )}
        <Button onClick={handleStart} disabled={startCrawl.isPending || noAudits} className="gap-2">
          <Radar className="h-4 w-4" /> {t('seo.empty.neverCrawledCta')}
        </Button>
      </CardContent>
    </Card>
  );
}

/** How the newest audit stands while it is no report: queued or running, failed, cancelled. */
function CrawlRunNotice({
  crawl, banner, reportBelow, onStart, startPending, noAudits, onCancel, cancelPending,
}: {
  crawl: SeoCrawl;
  banner: boolean;
  /** The last completed report follows. */
  reportBelow: boolean;
  onStart: () => void;
  startPending: boolean;
  /** The plan includes no audit pages: no other run can be started. */
  noAudits: boolean;
  onCancel: () => void;
  cancelPending: boolean;
}) {
  const { t } = useTranslation();
  const below = reportBelow ? ` ${t('seo.empty.lastReport')}` : '';
  if (crawl.status === 'failed' || crawl.status === 'cancelled') {
    const failed = crawl.status === 'failed';
    return (
      <RunNotice
        banner={banner}
        icon={<XCircle className={failed ? 'text-destructive' : 'text-muted-foreground'} />}
        title={t(failed ? 'seo.empty.failedTitle' : 'seo.empty.cancelledTitle')}
        description={(failed ? crawlFailureText(t, crawl) : t('seo.empty.cancelledDescription')) + below + (noAudits ? ` ${t('seo.limits.no_pages_in_plan')}` : '')}
        action={(
          <Button onClick={onStart} disabled={startPending || noAudits} size={banner ? 'sm' : 'default'} className="gap-2">
            {failed ? <RefreshCw className="h-4 w-4" /> : <Radar className="h-4 w-4" />} {t(failed ? 'seo.empty.failedCta' : 'seo.empty.cancelledCta')}
          </Button>
        )}
      />
    );
  }
  return (
    <RunNotice
      banner={banner}
      icon={<Radar className="animate-pulse text-primary" />}
      title={t('seo.empty.runningTitle')}
      description={t('seo.empty.runningDescription') + below}
      progress={crawl.progress}
      progressText={(crawl.progress_stage ? (t(`seo.stage.${crawl.progress_stage.split(':')[0]}` as TranslationKey) || crawl.progress_stage) : t('seo.stage.preparing'))
        + (crawl.pages_crawled > 0 ? ` · ${crawl.pages_crawled}` : '')}
      action={<Button variant="outline" size="sm" onClick={onCancel} disabled={cancelPending}>{t('seo.cancelCrawl')}</Button>}
    />
  );
}

/** What is said of a run that is not a result: over the whole page, or as a line above the last result. */
function RunNotice({
  banner, icon, title, description, progress, progressText, action,
}: {
  banner: boolean;
  icon: React.ReactNode;
  title: string;
  description?: string;
  progress?: number;
  progressText?: string;
  action?: React.ReactNode;
}) {
  const bar = progress !== undefined && (
    <div className={banner ? 'max-w-sm space-y-1 pt-1' : 'w-full max-w-sm space-y-2'}>
      <Progress value={progress} />
      {progressText && <p className="text-xs text-muted-foreground">{progressText}</p>}
    </div>
  );
  if (banner) {
    return (
      <Card role="status">
        <CardContent className="flex flex-wrap items-center gap-3 p-4">
          <span className="shrink-0 [&_svg]:h-5 [&_svg]:w-5">{icon}</span>
          <div className="min-w-0 flex-1 basis-60 space-y-1">
            <h3 className="text-sm font-semibold">{title}</h3>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
            {bar}
          </div>
          {action}
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
        <span className="[&_svg]:h-10 [&_svg]:w-10">{icon}</span>
        <h3 className="text-lg font-semibold">{title}</h3>
        {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
        {bar}
        {action}
      </CardContent>
    </Card>
  );
}

/** The line above the last result of a lookup while a newer one runs, or after a newer one that failed or was cancelled. */
function NewerRunNote({ run, runningTitle, failedTitle }: { run: { status: SeoCrawl['status']; progress: number; error_category: string | null }; runningTitle: string; failedTitle: string }) {
  const { t } = useTranslation();
  const running = !TERMINAL_SEO_STATUSES.has(run.status);
  return (
    <RunNotice
      banner
      icon={running ? <RefreshCw className="animate-spin text-primary" /> : <XCircle className="text-destructive" />}
      title={running ? runningTitle : failedTitle}
      description={running ? t('seo.empty.lastResult') : `${runFailureText(t, run)} ${t('seo.empty.lastResult')}`}
      progress={running ? run.progress : undefined}
    />
  );
}

function PageHeader({ section, subsectionKey }: { section?: ReturnType<typeof findSection>; subsectionKey?: string }) {
  const { t } = useTranslation();
  if (!section) return null;
  const leaf = subsectionKey ? findLeaf(section, subsectionKey) : undefined;
  return (
    <div data-section-crumbs className="mb-4 flex items-center gap-2 text-sm">
      <span className="font-semibold text-foreground">{t('seo.title')}</span>
      <span className="text-muted-foreground">/</span>
      <span className="font-semibold text-foreground">{t(section.labelKey as TranslationKey)}</span>

      {leaf && (
        <>
          <span className="text-muted-foreground">/</span>
          <span className="text-muted-foreground">{t(leaf.labelKey as TranslationKey)}</span>
        </>
      )}
    </div>
  );
}


function SeoDashboard({
  workspaceId, siteId, crawl, onRunAgain, runPending, noAudits, history, subsectionKey,
}: {
  workspaceId: string;
  siteId: string;
  crawl: SeoCrawl;
  /** Absent while the line on the newest run above has the button. */
  onRunAgain?: () => void;
  runPending: boolean;
  /** The plan includes no audit pages: the button is off, with the reason under it. */
  noAudits: boolean;
  history: React.ReactNode;
  subsectionKey: string;
}) {
  const { t } = useTranslation();
  const { data: issuesData } = useCrawlIssues(workspaceId, crawl.id, { limit: 200 });
  const issues = issuesData?.issues || [];
  // Kinds of issue, as the severity box and the issue list count them; the pages are on each issue.
  const critical = issues.filter((i) => i.severity === 'critical' || i.severity === 'high').length;
  const warnings = issues.filter((i) => i.severity === 'medium' || i.severity === 'low').length;
  // Every kind of issue has one row and one check that looks for it.
  const checks = issuesData?.checks_total;
  const passed = checks === undefined ? '—' : Math.max(0, checks - new Set(issues.map((i) => i.issue_type)).size);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-6 flex-1">
          <StatCard label={t('seo.summary.seoScore')} value={<ScoreRing score={crawl.score} />} />
          <StatCard label={t('seo.summary.lastCrawl')} value={crawl.finished_at ? <span className="whitespace-nowrap text-base">{new Date(crawl.finished_at).toLocaleDateString()}</span> : t('seo.summary.never')} />
          <StatCard label={t('seo.summary.pagesCrawled')} value={crawl.pages_crawled} />
          <StatCard label={t('seo.summary.criticalIssues')} value={critical} accent="text-destructive" />
          <StatCard label={t('seo.summary.warnings')} value={warnings} accent="text-amber-500" />
          <StatCard label={t('seo.summary.passedChecks')} value={passed} accent="text-emerald-500" />
        </div>
        {onRunAgain && (
          <div className="space-y-1">
            <Button onClick={onRunAgain} disabled={runPending || noAudits} className="gap-2">
              <RefreshCw className="h-4 w-4" /> {t('seo.runAgain')}
            </Button>
            {noAudits && <p className="max-w-48 text-xs text-muted-foreground">{t('seo.limits.no_pages_in_plan')}</p>}
          </div>
        )}
      </div>
      {crawl.truncated_by && (
        <p role="note" className="flex items-start gap-2 rounded-md border border-amber-500/30 bg-amber-500/5 p-3 text-sm">
          <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0 text-amber-500" /> {t(`seo.partial.${crawl.truncated_by}`)}
        </p>
      )}

      {subsectionKey === 'overview' && <OverviewTab crawl={crawl} issues={issues} />}
      {subsectionKey === 'issues' && <IssuesTab workspaceId={workspaceId} crawlId={crawl.id} />}
      {subsectionKey === 'pages' && <PagesTab workspaceId={workspaceId} crawlId={crawl.id} />}
      {subsectionKey === 'links' && <LinksTab workspaceId={workspaceId} crawlId={crawl.id} />}
      {subsectionKey === 'sitemap' && <SitemapTab workspaceId={workspaceId} crawlId={crawl.id} crawl={crawl} />}
      {subsectionKey === 'performance' && (
        <PlanLockedOverlay moduleKey="seo_performance"><PerformanceTab workspaceId={workspaceId} crawlId={crawl.id} /></PlanLockedOverlay>
      )}
      <SiteTab workspaceId={workspaceId} siteId={siteId} history={history} subsectionKey={subsectionKey} />
    </div>
  );
}

/** The tabs of AUDIT_FREE_TABS; nothing for any other. */
function SiteTab({ workspaceId, siteId, history, subsectionKey }: { workspaceId: string; siteId: string; history: React.ReactNode; subsectionKey: string }) {
  if (subsectionKey === 'backlinks') return <PlanLockedOverlay moduleKey="seo_backlinks"><BacklinksTab workspaceId={workspaceId} siteId={siteId} /></PlanLockedOverlay>;
  if (subsectionKey === 'keywords') return <PlanLockedOverlay moduleKey="seo_keywords"><KeywordsTab workspaceId={workspaceId} siteId={siteId} /></PlanLockedOverlay>;
  return subsectionKey === 'history' ? <>{history}</> : null;
}

function StatCard({ label, value, accent }: { label: string; value: React.ReactNode; accent?: string }) {
  return (
    <Card>
      <CardContent className="p-4">
        <p className="text-xs text-muted-foreground">{label}</p>
        <div className={`mt-1 text-2xl font-semibold ${accent || ''}`}>{value}</div>
      </CardContent>
    </Card>
  );
}

function OverviewTab({ crawl, issues }: { crawl: SeoCrawl; issues: SeoIssue[] }) {
  const { t } = useTranslation();
  const bySeverity = useMemo(() => {
    const out: Record<string, number> = { critical: 0, high: 0, medium: 0, low: 0, info: 0 };
    for (const i of issues) out[i.severity] = (out[i.severity] || 0) + 1;
    return out;
  }, [issues]);
  const topIssues = useMemo(() => [...issues].sort((a, b) => affectedPages(b) - affectedPages(a)).slice(0, 5), [issues]);
  const breakdown = crawl.score_breakdown?.entries || [];

  return (
    <div className="grid grid-cols-1 gap-4 lg:grid-cols-2">
      <Card>
        <CardHeader><CardTitle className="text-sm">{t('seo.summary.seoScore')} — {t('seo.overview.scoreTrend')}</CardTitle></CardHeader>
        <CardContent className="space-y-2">
          {crawl.score !== null && crawl.score_version && (
            <p className="text-xs text-muted-foreground">{t('seo.overview.scoreVersionLabel')}: {crawl.score_version}</p>
          )}
          {breakdown.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('seo.overview.noIssues')}</p>
          ) : (
            <ul className="space-y-1.5 text-sm">
              {breakdown.slice(0, 8).map((e) => (
                <li key={e.issueType} className="flex items-center justify-between gap-2">
                  <span className="flex min-w-0 items-center gap-2">
                    <Badge className={`shrink-0 ${SEVERITY_CLASS[e.severity]}`}>{t(`seo.severity.${e.severity}` as TranslationKey)}</Badge>
                    <span className="min-w-0 break-words">{localizedIssueTypeTitle(t, e.issueType, e.label)}</span>
                  </span>
                  <span className="shrink-0 text-muted-foreground">{t('seo.overview.pointsDeducted', { points: e.penalty, count: e.affectedCount })}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">{t('seo.overview.topIssues')}</CardTitle></CardHeader>
        <CardContent>
          {topIssues.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t('seo.overview.noIssues')}</p>
          ) : (
            <ul className="space-y-2">
              {topIssues.map((i) => (
                <li key={i.id} className="flex items-center justify-between gap-2 text-sm">
                  <span className="flex min-w-0 items-center gap-2">
                    <Badge className={`shrink-0 ${SEVERITY_CLASS[i.severity]}`}>{t(`seo.severity.${i.severity}` as TranslationKey)}</Badge>
                    <span className="min-w-0 break-words">{localizedIssueTitle(t, i)}</span>
                  </span>
                  <span className="shrink-0 text-muted-foreground">{affectedPages(i)}</span>
                </li>
              ))}
            </ul>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">{t('seo.overview.httpBreakdown')}</CardTitle></CardHeader>
        <CardContent>
          <div className="grid grid-cols-4 gap-2 text-center text-sm">
            <div><div className="text-lg font-semibold">{bySeverity.critical}</div>{t('seo.severity.critical')}</div>
            <div><div className="text-lg font-semibold">{bySeverity.high}</div>{t('seo.severity.high')}</div>
            <div><div className="text-lg font-semibold">{bySeverity.medium}</div>{t('seo.severity.medium')}</div>
            <div><div className="text-lg font-semibold">{bySeverity.low}</div>{t('seo.severity.low')}</div>
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">{t('seo.overview.technicalOverview')}</CardTitle></CardHeader>
        <CardContent className="space-y-2 text-sm">
          <TechRow label={t('seo.overview.robotsStatus')} ok={!!crawl.robots_summary?.exists} />
          <TechRow label={t('seo.overview.sitemapStatus')} ok={(crawl.sitemap_summary?.validSitemapCount || 0) > 0} />
          <TechRow label={t('seo.overview.brokenLinksSummary')} ok={!issues.some((i) => i.issue_type === 'broken_internal_links')} />
          <TechRow label={t('seo.overview.metadataHealth')} ok={!issues.some((i) => i.issue_type === 'missing_title' || i.issue_type === 'missing_meta_description')} />
        </CardContent>
      </Card>
    </div>
  );
}

function TechRow({ label, ok }: { label: string; ok: boolean }) {
  return (
    <div className="flex items-center justify-between">
      <span>{label}</span>
      {ok ? <CheckCircle2 className="h-4 w-4 text-emerald-500" /> : <AlertTriangle className="h-4 w-4 text-amber-500" />}
    </div>
  );
}

/**
 * Affected-URL list for a single issue. URLs are always rendered LTR (they are
 * never RTL text, even on a Persian page), split into origin + path so long
 * paths stay readable, and read page after page. A search and Copy all are
 * about every address of the issue, so they read the pages left first.
 */
function AffectedUrlsPanel({
  workspaceId, crawlId, issue,
}: { workspaceId: string; crawlId: string; issue: SeoIssue }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [copying, setCopying] = useState(false);
  const query = useIssueAffectedUrls(workspaceId, crawlId, issue.id);
  const { data, isLoading, isError, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage } = query;

  const searched = search.trim().toLowerCase();
  const matching = (pages: typeof data) => {
    const urls = pages?.pages.flatMap((p) => p.urls) ?? [];
    return searched ? urls.filter((u) => u.url.toLowerCase().includes(searched)) : urls;
  };
  const total = data?.pages[data.pages.length - 1]?.total ?? issue.affected_count;
  const filtered = matching(data);

  // `read` is what moves the search on: a quick answer changes nothing else here.
  const read = data?.pages.length;
  useEffect(() => {
    if (read && searched && hasNextPage && !isFetchingNextPage && !isFetchNextPageError) fetchNextPage();
  }, [read, searched, hasNextPage, isFetchingNextPage, isFetchNextPageError, fetchNextPage]);

  function split(raw: string): { origin: string; path: string } {
    try {
      const u = new URL(raw);
      return { origin: u.origin, path: `${u.pathname}${u.search}${u.hash}` || '/' };
    } catch {
      return { origin: '', path: raw };
    }
  }

  async function copyAll() {
    setCopying(true);
    try {
      let last: Pick<typeof query, 'data' | 'hasNextPage'> = query;
      while (last.hasNextPage) {
        const next = await fetchNextPage();
        if (next.isError) throw next.error;
        last = next;
      }
      await navigator.clipboard.writeText(matching(last.data).map((u) => u.url).join('\n'));
      toast.success(t('seo.issues.urlsCopied'));
    } catch {
      toast.error(t('common.error'));
    } finally {
      setCopying(false);
    }
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="font-medium">
          {t('seo.issues.affectedUrls')}{' '}
          <span className="text-muted-foreground">
            ({t('seo.issues.urlsShown', { shown: filtered.length, total })})
          </span>
        </div>
        <div className="flex items-center gap-2">
          <div className="relative">
            <Search className="pointer-events-none absolute left-2 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder={t('seo.issues.searchUrls')}
              className="h-8 w-48 ps-7 text-xs"
              dir="ltr"
            />
          </div>
          <Button variant="outline" size="sm" className="h-8 gap-1" onClick={copyAll} disabled={filtered.length === 0 || copying}>
            <Copy className="h-3.5 w-3.5" /> {t('seo.issues.copyAll')}
          </Button>
        </div>
      </div>

      {isLoading || (filtered.length === 0 && isFetchingNextPage) ? (
        <SkeletonTable rows={5} />
      ) : isError && !data ? (
        <LoadFailed title={t('seo.errors.loadFailed')} onRetry={() => query.refetch()} />
      ) : filtered.length === 0 ? !isFetchNextPageError && (
        <p className="rounded-md border border-dashed p-4 text-center text-xs text-muted-foreground">
          {t('seo.issues.noUrls')}
        </p>
      ) : (
        <ul className="max-h-[26rem] divide-y overflow-auto rounded-md border">
          {filtered.map((u, idx) => {
            const { origin, path } = split(u.url);
            return (
              <li key={`${u.url}-${idx}`} className="flex items-center gap-2 px-3 py-2 hover:bg-muted/40">
                <span className="w-6 shrink-0 text-[11px] tabular-nums text-muted-foreground">{idx + 1}</span>
                <div {...ADDRESS} className="min-w-0 flex-1 rtl:text-end">
                  <div className="truncate font-mono text-xs" title={prettyUrl(u.url)}>{prettyUrl(path)}</div>
                  {origin && <div className="truncate text-[11px] text-muted-foreground">{prettyUrl(origin)}</div>}
                </div>
                <Button
                  variant="ghost" size="icon" className="h-7 w-7 shrink-0"
                  title={t('seo.issues.copyUrl')}
                  onClick={async () => {
                    if (await copyText(u.url)) toast.success(t('seo.issues.urlCopied'));
                    else toast.error(t('common.copyFailed'));
                  }}
                >
                  <Copy className="h-3.5 w-3.5" />
                </Button>
                <a
                  href={u.url} target="_blank" rel="noopener noreferrer"
                  className="shrink-0 rounded p-1.5 text-muted-foreground hover:bg-muted hover:text-foreground"
                  title={t('seo.issues.openUrl')}
                >
                  <ExternalLink className="h-3.5 w-3.5" />
                </a>
              </li>
            );
          })}
        </ul>
      )}

      {isFetchNextPageError ? (
        <LoadFailed title={t('seo.errors.loadFailed')} onRetry={() => fetchNextPage()} />
      ) : hasNextPage && (
        <Button variant="outline" size="sm" className="w-full" disabled={isFetchingNextPage} onClick={() => fetchNextPage()}>
          {t('seo.issues.loadMoreUrls')}
        </Button>
      )}
    </div>
  );
}

function IssuesTab({ workspaceId, crawlId }: { workspaceId: string; crawlId: string }) {
  const { t } = useTranslation();
  const [severity, setSeverity] = useState<string | undefined>(undefined);
  const [category, setCategory] = useState<string | undefined>(undefined);
  const [selected, setSelected] = useState<SeoIssue | null>(null);
  const { data } = useCrawlIssues(workspaceId, crawlId, { severity, category, limit: 100 });
  const issues = data?.issues || [];

  if (selected) {
    return (
      <Card className="mt-4">
        <CardHeader>
          <Button variant="ghost" size="sm" className="w-fit gap-1 px-0" onClick={() => setSelected(null)}>
            <ArrowLeft className="h-4 w-4" /> {t('seo.issues.backToList')}
          </Button>
          <CardTitle className="flex items-center gap-2">
            <Badge className={SEVERITY_CLASS[selected.severity]}>{t(`seo.severity.${selected.severity}` as TranslationKey)}</Badge>
            {localizedIssueTitle(t, selected)}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4 text-sm">
          <div><div className="font-medium">{t('seo.issues.whyItMatters')}</div><p className="text-muted-foreground">{localizedIssueDescription(t, selected)}</p></div>
          <div><div className="font-medium">{t('seo.issues.recommendedFix')}</div><p className="text-muted-foreground">{localizedIssueRecommendation(t, selected)}</p></div>
          <AffectedUrlsPanel workspaceId={workspaceId} crawlId={crawlId} issue={selected} />
        </CardContent>
      </Card>
    );
  }



  return (
    <div className="mt-4 space-y-3">
      <div className="flex flex-wrap gap-2">
        <Select value={severity} onValueChange={(v) => setSeverity(v === 'all' ? undefined : v)}>
          <SelectTrigger className="w-40"><SelectValue placeholder={t('seo.issues.filterSeverity')} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('seo.issues.allSeverities')}</SelectItem>
            {['critical', 'high', 'medium', 'low', 'info'].map((s) => (
              <SelectItem key={s} value={s}>{t(`seo.severity.${s}` as TranslationKey)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
        <Select value={category} onValueChange={(v) => setCategory(v === 'all' ? undefined : v)}>
          <SelectTrigger className="w-48"><SelectValue placeholder={t('seo.issues.filterCategory')} /></SelectTrigger>
          <SelectContent>
            <SelectItem value="all">{t('seo.issues.allCategories')}</SelectItem>
            {['crawlability', 'indexability', 'http', 'metadata', 'content', 'links', 'images', 'canonical', 'sitemap', 'robots', 'security', 'performance', 'structured_data', 'social'].map((c) => (
              <SelectItem key={c} value={c}>{t(`seo.category.${c}` as TranslationKey)}</SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>
      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('seo.issues.columnSeverity')}</TableHead>
              <TableHead>{t('seo.issues.columnIssue')}</TableHead>
              <TableHead>{t('seo.issues.columnCategory')}</TableHead>
              <TableHead>{t('seo.issues.columnAffected')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {issues.length === 0 && (
              <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">{t('seo.issues.empty')}</TableCell></TableRow>
            )}
            {issues.map((i) => (
              <TableRow key={i.id} className="cursor-pointer" onClick={() => setSelected(i)}>
                <TableCell><Badge className={SEVERITY_CLASS[i.severity]}>{t(`seo.severity.${i.severity}` as TranslationKey)}</Badge></TableCell>
                <TableCell className="font-medium">{localizedIssueTitle(t, i)}</TableCell>
                <TableCell className="text-muted-foreground">{t(`seo.category.${i.category}` as TranslationKey)}</TableCell>
                <TableCell>{affectedPages(i)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

function PagesTab({ workspaceId, crawlId }: { workspaceId: string; crawlId: string }) {
  const { t } = useTranslation();
  const [search, setSearch] = useState('');
  const [offset, setOffset] = useState(0);
  const limit = 50;
  const { data, isLoading } = useCrawlPages(workspaceId, crawlId, { search: search || undefined, limit, offset });
  const pages = data?.pages || [];

  return (
    <div className="mt-4 space-y-3">
      <Input placeholder={t('seo.pages.searchPlaceholder')} value={search} onChange={(e) => { setSearch(e.target.value); setOffset(0); }} className="max-w-sm" />
      {isLoading ? <SkeletonTable rows={6} /> : (
        <Card>
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('seo.pages.columnUrl')}</TableHead>
                <TableHead>{t('seo.pages.columnStatus')}</TableHead>
                <TableHead>{t('seo.pages.columnIndexability')}</TableHead>
                <TableHead>{t('seo.pages.columnTitle')}</TableHead>
                <TableHead>{t('seo.pages.columnDepth')}</TableHead>
                <TableHead>{t('seo.pages.columnResponseTime')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {pages.length === 0 && (
                <TableRow><TableCell colSpan={6} className="text-center text-muted-foreground">{t('seo.pages.empty')}</TableCell></TableRow>
              )}
              {pages.map((p) => (
                <TableRow key={p.id}>
                  <TableCell className="max-w-xs"><a {...ADDRESS} href={p.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 hover:underline rtl:justify-end"><span className="truncate">{prettyUrl(p.url)}</span><ExternalLink className="h-3 w-3 shrink-0" /></a></TableCell>
                  <TableCell>{p.http_status ?? '—'}</TableCell>
                  <TableCell>{p.is_indexable ? t('seo.pages.indexable') : t('seo.pages.nonIndexable')}</TableCell>
                  <TableCell className="max-w-xs truncate">{p.title || '—'}</TableCell>
                  <TableCell>{p.depth ?? '—'}</TableCell>
                  <TableCell>{p.response_time_ms ? `${p.response_time_ms}ms` : '—'}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </Card>
      )}
      <div className="flex justify-end gap-2">
        <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(Math.max(0, offset - limit))}>←</Button>
        <Button variant="outline" size="sm" disabled={pages.length < limit} onClick={() => setOffset(offset + limit)}>→</Button>
      </div>
    </div>
  );
}

function LinksTab({ workspaceId, crawlId }: { workspaceId: string; crawlId: string }) {
  const { t } = useTranslation();
  const [filter, setFilter] = useState<'broken' | 'external'>('broken');
  const [offset, setOffset] = useState(0);
  const limit = 100;
  const { data, isLoading } = useCrawlLinks(workspaceId, crawlId, { ...(filter === 'broken' ? { broken: true } : { external: true }), limit, offset });
  const links = data?.links || [];
  const total = data?.total ?? 0;
  const show = (next: 'broken' | 'external') => { setFilter(next); setOffset(0); };

  return (
    <div className="mt-4 space-y-3">
      <div className="flex gap-2">
        <Button size="sm" variant={filter === 'broken' ? 'default' : 'outline'} onClick={() => show('broken')}>{t('seo.links.broken')}</Button>
        <Button size="sm" variant={filter === 'external' ? 'default' : 'outline'} onClick={() => show('external')}>{t('seo.links.external')}</Button>
      </div>
      {isLoading ? <SkeletonTable rows={6} /> : <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('seo.links.target')}</TableHead>
              <TableHead>{t('seo.links.httpStatus')}</TableHead>
              <TableHead>{t('seo.links.sourcePages')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {links.length === 0 && (
              <TableRow><TableCell colSpan={3} className="text-center text-muted-foreground">{t('seo.links.empty')}</TableCell></TableRow>
            )}
            {links.map((l, i) => (
              <TableRow key={offset + i}>
                <TableCell {...ADDRESS} className="max-w-xs truncate rtl:text-end">{prettyUrl(l.target_url)}</TableCell>
                <TableCell>{l.http_status ?? '—'}</TableCell>
                <TableCell {...ADDRESS} className="max-w-xs truncate rtl:text-end">{prettyUrl(l.source_page?.url) || '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>}
      {links.length > 0 && (
        <div className="flex items-center justify-end gap-2">
          <span className="me-auto text-xs text-muted-foreground">{t('seo.links.range', { from: offset + 1, to: offset + links.length, total })}</span>
          {total > limit && (
            <>
              <Button variant="outline" size="sm" disabled={offset === 0} onClick={() => setOffset(offset - limit)}>{t('common.back')}</Button>
              <Button variant="outline" size="sm" disabled={offset + links.length >= total} onClick={() => setOffset(offset + limit)}>{t('common.next')}</Button>
            </>
          )}
        </div>
      )}
    </div>
  );
}

function SitemapTab({ workspaceId, crawlId, crawl }: { workspaceId: string; crawlId: string; crawl: SeoCrawl }) {
  const { t } = useTranslation();
  const { data } = useCrawlSitemaps(workspaceId, crawlId);
  const sitemaps = data?.sitemaps || [];

  return (
    <div className="mt-4 space-y-4">
      <div className="grid grid-cols-2 gap-4 sm:grid-cols-4">
        <StatCard label={t('seo.sitemap.discovered')} value={crawl.sitemap_summary?.sitemapCount ?? 0} />
        <StatCard label={t('seo.sitemap.valid')} value={crawl.sitemap_summary?.validSitemapCount ?? 0} accent="text-emerald-500" />
        <StatCard label={t('seo.sitemap.missingFromSitemap')} value={crawl.sitemap_summary?.crawledButMissingFromSitemap ?? 0} accent="text-amber-500" />
        <StatCard label={t('seo.sitemap.notCrawled')} value={crawl.sitemap_summary?.sitemapUrlsNotCrawled ?? 0} accent="text-amber-500" />
      </div>
      <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>URL</TableHead>
              <TableHead>{t('seo.pages.columnStatus')}</TableHead>
              <TableHead>{t('seo.sitemap.urlCount')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {sitemaps.length === 0 && (
              <TableRow><TableCell colSpan={3} className="text-center text-muted-foreground">{t('seo.sitemap.empty')}</TableCell></TableRow>
            )}
            {sitemaps.map((s) => (
              <TableRow key={s.id}>
                <TableCell {...ADDRESS} className="max-w-xs truncate rtl:text-end">{prettyUrl(s.url)}</TableCell>
                <TableCell>
                  <Badge className={s.status === 'valid' ? 'bg-emerald-500/15 text-emerald-600' : 'bg-destructive/15 text-destructive'}>
                    {s.status === 'valid' ? t('seo.sitemap.valid') : t('seo.sitemap.invalid')}
                  </Badge>
                </TableCell>
                <TableCell>{s.url_count}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

function startPerformanceAuditErrorMessage(t: (key: string, opts?: Record<string, unknown>) => string, err: unknown): string {
  if (err instanceof SeoApiError) {
    if (err.upgradeRequired) return t('seo.performance.limits.module_not_available');
    switch (err.code) {
      case 'module_not_available':
        return t('seo.performance.limits.module_not_available');
      case 'frequency_limit': {
        const hours = Math.max(1, Math.round((err.retryAfterSeconds ?? 0) / 3600));
        return `${t('seo.performance.limits.frequency_limit')} ${t('seo.performance.limits.retryAfter', { hours })}`;
      }
      case 'crawl_not_found':
        return t('seo.performance.errors.crawlNotFound');
      default:
        return t('seo.performance.errors.startFailed');
    }
  }
  return t('seo.performance.errors.startFailed');
}

function scoreBadgeClass(score: number | null): string {
  if (score === null) return 'border-border text-muted-foreground';
  if (score >= 90) return 'border-emerald-500/40 text-emerald-500 bg-emerald-500/10';
  if (score >= 50) return 'border-amber-500/40 text-amber-500 bg-amber-500/10';
  return 'border-destructive/40 text-destructive bg-destructive/10';
}

function PerformanceTab({ workspaceId, crawlId }: { workspaceId: string; crawlId: string }) {
  const { t } = useTranslation();
  // Art draws the scores as ranked bars in Lighthouse's bands (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const limitsRead = usePerformanceLimits(workspaceId);
  const limitsData = limitsRead.data;
  const dataRead = useLatestPerformanceAudit(workspaceId, crawlId);
  const latestData = dataRead.data;
  const startAudit = useStartPerformanceAudit(workspaceId);
  const audit = latestData?.audit || null;
  // The last audit that completed stays on the page while a newer one runs, or after one that failed.
  const shown = audit?.status === 'completed' ? audit : latestData?.completed ?? null;
  const isRunning = !!audit && !TERMINAL_SEO_STATUSES.has(audit.status);
  const { data: resultsData } = usePerformanceResults(workspaceId, shown?.id);
  const results = (resultsData?.results || []).filter((r) => r.status === 'completed');

  const maxPages = limitsData?.limits.seo_performance_max_pages_per_audit ?? 0;
  const moduleAvailable = maxPages !== 0;

  const stats = useMemo(() => {
    const avg = (key: 'performance_score' | 'accessibility_score' | 'best_practices_score' | 'seo_score') => {
      const withScore = results.filter((r) => r[key] !== null);
      return withScore.length ? Math.round(withScore.reduce((s, r) => s + (r[key] || 0), 0) / withScore.length) : null;
    };
    return {
      performance: avg('performance_score'),
      accessibility: avg('accessibility_score'),
      bestPractices: avg('best_practices_score'),
      seo: avg('seo_score'),
    };
  }, [results]);

  const pageScores = useMemo(
    () => [...results]
      .filter((r) => r.performance_score !== null)
      .sort((a, b) => (a.performance_score || 0) - (b.performance_score || 0))
      .slice(0, 8)
      .map((r) => ({ url: (() => { try { return new URL(r.url).pathname || '/'; } catch { return r.url; } })(), score: r.performance_score || 0 })),
    [results],
  );

  const handleStart = () => {
    startAudit.mutate(crawlId, {
      onError: (err) => toast.error(startPerformanceAuditErrorMessage(t, err)),
    });
  };

  const tooltipStyle = {
    contentStyle: { background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 12, fontSize: 12, color: 'hsl(var(--popover-foreground))' },
    labelStyle: { color: 'hsl(var(--muted-foreground))' },
  };

  const notRead = unread([limitsRead, dataRead], t('seo.errors.loadFailed'), <div className="mt-4"><SkeletonStats count={4} /></div>);
  if (notRead) return notRead;

  if (!moduleAvailable) {
    return (
      <BacklinksEmptyState
        icon={Lock} iconGradient="from-slate-500 to-slate-700"
        title={t('seo.performance.empty.notAvailableTitle')}
        description={t('seo.performance.empty.notAvailableDescription')}
      />
    );
  }

  if (!audit) {
    return (
      <BacklinksEmptyState
        icon={Gauge} iconGradient="from-indigo-500 to-violet-500"
        title={t('seo.performance.empty.neverRunTitle')}
        description={t('seo.performance.empty.neverRunDescription')}
        action={(
          <Button onClick={handleStart} disabled={startAudit.isPending} className="gap-2">
            <Gauge className="h-4 w-4" /> {t('seo.performance.runAudit')}
          </Button>
        )}
      />
    );
  }

  if (isRunning && !shown) {
    return (
      <Card className="mt-4 overflow-hidden">
        <CardContent className="relative flex flex-col items-center justify-center gap-4 py-16 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-lg">
            <RefreshCw className="h-6 w-6 animate-spin" />
          </span>
          <h3 className="text-lg font-semibold">{t('seo.performance.empty.runningTitle')}</h3>
          <Progress value={audit.progress} className="w-full max-w-xs" />
        </CardContent>
      </Card>
    );
  }

  if (!shown) {
    return (
      <BacklinksEmptyState
        icon={XCircle} iconGradient="from-rose-500 to-red-600"
        title={t('seo.performance.empty.failedTitle')}
        description={runFailureText(t, audit)}
        action={(
          <Button onClick={handleStart} disabled={startAudit.isPending} className="gap-2">
            <RefreshCw className="h-4 w-4" /> {t('seo.performance.runAudit')}
          </Button>
        )}
      />
    );
  }

  return (
    <div className="mt-4 space-y-4">
      {audit.id !== shown.id && (
        <NewerRunNote run={audit} runningTitle={t('seo.performance.empty.runningTitle')} failedTitle={t('seo.performance.empty.failedTitle')} />
      )}
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-md shadow-indigo-500/25">
            <Gauge className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-foreground">{t('seo.performance.resultsTitle')}</h3>
            {shown.finished_at && (
              <p className="text-xs text-muted-foreground">
                {t('seo.performance.lastAudited')}: {new Date(shown.finished_at).toLocaleString()}
              </p>
            )}
          </div>
        </div>
        <Button onClick={handleStart} disabled={startAudit.isPending || isRunning} variant="outline" className="gap-2">
          <RefreshCw className={`h-4 w-4 ${startAudit.isPending ? 'animate-spin' : ''}`} /> {t('seo.performance.newAudit')}
        </Button>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={Gauge} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={stats.performance ?? '—'} label={t('seo.performance.avgPerformance')} />
        <GradientStatCard icon={CheckCircle2} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={stats.accessibility ?? '—'} label={t('seo.performance.avgAccessibility')} />
        <GradientStatCard icon={ShieldCheck} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={stats.bestPractices ?? '—'} label={t('seo.performance.avgBestPractices')} />
        <GradientStatCard icon={Search} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={stats.seo ?? '—'} label={t('seo.performance.avgSeoScore')} />
      </div>

      {/* Chart */}
      <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-card p-5 shadow-sm">
        <h4 className="mb-2 text-sm font-semibold text-foreground">{t('seo.performance.chartTitle')}</h4>
        {pageScores.length === 0 ? (
          <p className="flex h-[200px] items-center justify-center text-xs text-muted-foreground">{t('seo.performance.empty.noResults')}</p>
        ) : art ? (
          <ArtBarList
            className="mt-3"
            locale={art.locale}
            max={100}
            items={pageScores.map((p, i) => ({
              key: `${p.url}-${i}`,
              label: p.url,
              title: p.url,
              labelDir: 'ltr' as const,
              value: p.score,
              display: art.number(p.score, 0),
              tone: p.score >= 90 ? 'good' as const : p.score >= 50 ? 'warn' as const : 'bad' as const,
            }))}
          />
        ) : (
          <div className="h-[240px] w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={pageScores} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }}>
                <defs>
                  {/* Red-500 to amber-500 through the palette variables, so a panel theme can repaint them. */}
                  <linearGradient id="perfScoreGrad" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" style={{ stopColor: 'rgb(var(--palette-red-500))' }} />
                    <stop offset="100%" style={{ stopColor: 'rgb(var(--palette-amber-500))' }} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                <XAxis type="number" domain={[0, 100]} tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                <YAxis type="category" dataKey="url" tickLine={false} axisLine={false} width={140} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                <ReTooltip {...tooltipStyle} cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }} />
                <Bar dataKey="score" name={t('seo.performance.avgPerformance')} fill="url(#perfScoreGrad)" radius={[0, 4, 4, 0]} maxBarSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </div>
        )}
      </div>

      {/* Table */}
      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>URL</TableHead>
              <TableHead>{t('seo.performance.columnPerformance')}</TableHead>
              <TableHead>{t('seo.performance.columnAccessibility')}</TableHead>
              <TableHead>{t('seo.performance.columnBestPractices')}</TableHead>
              <TableHead>{t('seo.performance.columnSeo')}</TableHead>
              <TableHead>{t('seo.performance.columnLcp')}</TableHead>
              <TableHead>{t('seo.performance.columnCls')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {results.length === 0 && (
              <TableRow><TableCell colSpan={7} className="text-center text-muted-foreground">{t('seo.performance.empty.noResults')}</TableCell></TableRow>
            )}
            {results.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="max-w-xs">
                  <a {...ADDRESS} href={r.url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-primary hover:underline rtl:justify-end">
                    <span className="truncate">{prettyUrl(r.url)}</span> <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                </TableCell>
                <TableCell><Badge variant="outline" className={`text-[10px] ${scoreBadgeClass(r.performance_score)}`}>{r.performance_score ?? '—'}</Badge></TableCell>
                <TableCell><Badge variant="outline" className={`text-[10px] ${scoreBadgeClass(r.accessibility_score)}`}>{r.accessibility_score ?? '—'}</Badge></TableCell>
                <TableCell><Badge variant="outline" className={`text-[10px] ${scoreBadgeClass(r.best_practices_score)}`}>{r.best_practices_score ?? '—'}</Badge></TableCell>
                <TableCell><Badge variant="outline" className={`text-[10px] ${scoreBadgeClass(r.seo_score)}`}>{r.seo_score ?? '—'}</Badge></TableCell>
                <TableCell className="text-muted-foreground">{r.lcp_ms !== null ? `${(r.lcp_ms / 1000).toFixed(1)}s` : '—'}</TableCell>
                <TableCell className="text-muted-foreground">{r.cls ?? '—'}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

export function GradientStatCard({
  icon: Icon, iconGradient, blobColor, value, label,
}: {
  icon: React.ComponentType<{ className?: string }>;
  iconGradient: string;
  blobColor: string;
  value: React.ReactNode;
  label: string;
}) {
  return (
    <div data-figure="stat" className="relative overflow-hidden rounded-2xl border border-border/60 bg-card p-4 shadow-sm">
      <div className={`pointer-events-none absolute -top-10 -end-8 h-24 w-24 rounded-full ${blobColor} blur-2xl`} />
      <div className="relative flex items-center gap-3">
        <span data-figure-icon className={`flex h-10 w-10 shrink-0 items-center justify-center rounded-xl bg-gradient-to-br ${iconGradient} text-white shadow-md`}>
          <Icon className="h-4.5 w-4.5" />
        </span>
        <div className="min-w-0">
          <div className="text-2xl font-bold leading-tight text-foreground">{value}</div>
          <p className="text-xs leading-snug text-muted-foreground">{label}</p>
        </div>
      </div>
    </div>
  );
}

function BacklinksEmptyState({
  icon: Icon, iconGradient, title, description, action,
}: {
  icon: React.ComponentType<{ className?: string }>;
  iconGradient: string;
  title: string;
  description?: string;
  action?: React.ReactNode;
}) {
  return (
    <Card className="mt-4 overflow-hidden">
      <CardContent className="relative flex flex-col items-center justify-center gap-3 py-16 text-center">
        <div className="pointer-events-none absolute inset-x-0 top-0 h-32 bg-gradient-to-b from-primary/5 to-transparent" />
        <span className={`relative flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br ${iconGradient} text-white shadow-lg`}>
          <Icon className="h-6 w-6" />
        </span>
        <h3 className="relative text-lg font-semibold">{title}</h3>
        {description && <p className="relative max-w-md text-sm text-muted-foreground">{description}</p>}
        {action && <div className="relative">{action}</div>}
      </CardContent>
    </Card>
  );
}

function startBacklinkScanErrorMessage(t: (key: string, opts?: Record<string, unknown>) => string, err: unknown): string {
  if (err instanceof SeoApiError) {
    if (err.upgradeRequired) return t('seo.backlinks.limits.module_not_available');
    switch (err.code) {
      case 'workspace_concurrency_limit':
        return t('seo.backlinks.limits.workspace_concurrency_limit');
      case 'module_not_available':
        return t('seo.backlinks.limits.module_not_available');
      case 'frequency_limit': {
        const hours = Math.max(1, Math.round((err.retryAfterSeconds ?? 0) / 3600));
        return `${t('seo.backlinks.limits.frequency_limit')} ${t('seo.backlinks.limits.retryAfter', { hours })}`;
      }
      case 'site_not_found':
        return t('seo.errors.siteNotFound');
      default:
        return t('seo.backlinks.errors.startFailed');
    }
  }
  return t('seo.backlinks.errors.startFailed');
}

// Emerald-500 through the palette variable, so a panel theme can repaint it.
const DOFOLLOW_COLOR = 'rgb(var(--palette-emerald-500))';
const NOFOLLOW_COLOR = 'hsl(var(--muted-foreground))';

function rankTierClass(rank: number | null): string {
  if (rank === null) return 'border-border text-muted-foreground';
  if (rank >= 50) return 'border-emerald-500/40 text-emerald-500 bg-emerald-500/10';
  if (rank >= 20) return 'border-sky-500/40 text-sky-500 bg-sky-500/10';
  return 'border-border text-muted-foreground';
}

/** Own-site backlink profile (continuous monitoring of a registered site) — distinct from Site Explorer's arbitrary/competitor-domain lookup. */
function BacklinksTab({ workspaceId, siteId }: { workspaceId: string; siteId: string }) {
  const { t } = useTranslation();
  // Art draws the link types as its donut and the domains as ranked bars (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const limitsRead = useBacklinksLimits(workspaceId);
  const limitsData = limitsRead.data;
  const dataRead = useLatestBacklinkScan(workspaceId, siteId);
  const latestData = dataRead.data;
  const startScan = useStartBacklinkScan(workspaceId);
  const scan = latestData?.scan || null;
  // The last scan that completed stays on the page while a newer one runs, or after one that failed.
  const shown = scan?.status === 'completed' ? scan : latestData?.completed ?? null;
  const isRunning = !!scan && !TERMINAL_SEO_STATUSES.has(scan.status);
  const { data: backlinksData } = useBacklinks(workspaceId, shown?.id, { limit: 100 });
  const backlinks = backlinksData?.backlinks || [];

  const maxPerScan = limitsData?.limits.seo_backlinks_max_per_scan ?? 0;
  const moduleAvailable = maxPerScan !== 0;

  const dofollowCount = shown?.dofollow_count ?? 0;
  const nofollowCount = shown?.nofollow_count ?? 0;
  const linkTypeTotal = dofollowCount + nofollowCount;
  const dofollowPct = linkTypeTotal > 0 ? Math.round((dofollowCount / linkTypeTotal) * 100) : 0;
  const linkTypeData = useMemo(() => [
    { name: t('seo.backlinks.dofollow'), value: dofollowCount, color: DOFOLLOW_COLOR },
    { name: t('seo.backlinks.nofollow'), value: nofollowCount, color: NOFOLLOW_COLOR },
  ], [t, dofollowCount, nofollowCount]);

  const topDomains = useMemo(() => {
    const byDomain = new Map<string, number>();
    for (const b of backlinks) {
      const rank = b.domain_rank ?? 0;
      if (rank > (byDomain.get(b.source_domain) ?? -1)) byDomain.set(b.source_domain, rank);
    }
    return Array.from(byDomain.entries())
      .map(([domain, rank]) => ({ domain, rank }))
      .sort((a, b) => b.rank - a.rank)
      .slice(0, 6);
  }, [backlinks]);

  const handleStart = () => {
    startScan.mutate(siteId, {
      onError: (err) => toast.error(startBacklinkScanErrorMessage(t, err)),
    });
  };

  const tooltipStyle = {
    contentStyle: { background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 12, fontSize: 12, color: 'hsl(var(--popover-foreground))' },
    labelStyle: { color: 'hsl(var(--muted-foreground))' },
  };

  const notRead = unread([limitsRead, dataRead], t('seo.errors.loadFailed'), <div className="mt-4"><SkeletonStats count={4} /></div>);
  if (notRead) return notRead;

  if (!moduleAvailable) {
    return (
      <BacklinksEmptyState
        icon={Lock} iconGradient="from-slate-500 to-slate-700"
        title={t('seo.backlinks.empty.notAvailableTitle')}
        description={t('seo.backlinks.empty.notAvailableDescription')}
      />
    );
  }

  if (!scan) {
    return (
      <BacklinksEmptyState
        icon={Link2} iconGradient="from-indigo-500 to-violet-500"
        title={t('seo.backlinks.empty.neverScannedTitle')}
        description={t('seo.backlinks.empty.neverScannedDescription')}
        action={(
          <Button onClick={handleStart} disabled={startScan.isPending} className="gap-2">
            <Link2 className="h-4 w-4" /> {t('seo.backlinks.runScan')}
          </Button>
        )}
      />
    );
  }

  if (isRunning && !shown) {
    return (
      <Card className="mt-4 overflow-hidden">
        <CardContent className="relative flex flex-col items-center justify-center gap-4 py-16 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-lg">
            <RefreshCw className="h-6 w-6 animate-spin" />
          </span>
          <h3 className="text-lg font-semibold">{t('seo.backlinks.empty.runningTitle')}</h3>
          <Progress value={scan.progress} className="w-full max-w-xs" />
        </CardContent>
      </Card>
    );
  }

  if (!shown) {
    return (
      <BacklinksEmptyState
        icon={XCircle} iconGradient="from-rose-500 to-red-600"
        title={t('seo.backlinks.empty.failedTitle')}
        description={runFailureText(t, scan)}
        action={(
          <Button onClick={handleStart} disabled={startScan.isPending} className="gap-2">
            <RefreshCw className="h-4 w-4" /> {t('seo.backlinks.runScan')}
          </Button>
        )}
      />
    );
  }

  return (
    <div className="mt-4 space-y-4">
      {scan.id !== shown.id && (
        <NewerRunNote run={scan} runningTitle={t('seo.backlinks.empty.runningTitle')} failedTitle={t('seo.backlinks.empty.failedTitle')} />
      )}
      {/* Header */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-md shadow-indigo-500/25">
            <Link2 className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-foreground">{t('seo.backlinks.profileTitle')}</h3>
            {shown.finished_at && (
              <p className="text-xs text-muted-foreground">
                {t('seo.backlinks.lastScanned')}: {new Date(shown.finished_at).toLocaleString()}
              </p>
            )}
          </div>
        </div>
        <Button onClick={handleStart} disabled={startScan.isPending || isRunning} variant="outline" className="gap-2">
          <RefreshCw className={`h-4 w-4 ${startScan.isPending ? 'animate-spin' : ''}`} /> {t('seo.backlinks.rescan')}
        </Button>
      </div>

      {/* Stat cards */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={Link2} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={shown.total_backlinks ?? 0} label={t('seo.backlinks.totalBacklinks')} />
        <GradientStatCard icon={Globe2} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={shown.referring_domains ?? 0} label={t('seo.backlinks.referringDomains')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={`${dofollowPct}%`} label={t('seo.backlinks.dofollowShare')} />
        <GradientStatCard icon={Sparkles} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={shown.new_backlinks ?? 0} label={t('seo.backlinks.newBacklinks')} />
      </div>
      <BacklinksCoverageNote scan={shown} />

      {/* Charts */}
      <div className="grid gap-4 lg:grid-cols-5">
        <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-card p-5 shadow-sm lg:col-span-2">
          <h4 className="mb-2 text-sm font-semibold text-foreground">{t('seo.backlinks.linkTypeChartTitle')}</h4>
          {linkTypeTotal === 0 ? (
            <p className="flex h-[200px] items-center justify-center text-xs text-muted-foreground">{t('seo.backlinks.empty.noBacklinks')}</p>
          ) : art ? (
            <ArtDonut
              className="min-h-[200px] pt-2"
              kit={art}
              centerValue={art.percent(dofollowCount / linkTypeTotal)}
              centerLabel={t('seo.backlinks.dofollow')}
              slices={[
                { key: 'dofollow', label: t('seo.backlinks.dofollow'), value: dofollowCount, n: 1 },
                { key: 'nofollow', label: t('seo.backlinks.nofollow'), value: nofollowCount, color: 'hsl(var(--muted-foreground) / 0.45)' },
              ]}
            />
          ) : (
            <div className="relative h-[200px] w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <PieChart>
                  <Pie data={linkTypeData} dataKey="value" nameKey="name" innerRadius={52} outerRadius={78} paddingAngle={2} strokeWidth={2} stroke="hsl(var(--card))">
                    {linkTypeData.map((entry) => <Cell key={entry.name} fill={entry.color} />)}
                  </Pie>
                  <ReTooltip {...tooltipStyle} />
                  <Legend iconType="circle" wrapperStyle={{ fontSize: 11, color: 'hsl(var(--muted-foreground))' }} />
                </PieChart>
              </ResponsiveContainer>
              <div className="pointer-events-none absolute inset-0 flex flex-col items-center justify-center pb-6">
                <span className="text-2xl font-bold text-foreground">{dofollowPct}%</span>
                <span className="text-[10px] text-muted-foreground">{t('seo.backlinks.dofollow')}</span>
              </div>
            </div>
          )}
        </div>

        <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-card p-5 shadow-sm lg:col-span-3">
          <h4 className="mb-2 text-sm font-semibold text-foreground">{t('seo.backlinks.topDomainsChartTitle')}</h4>
          {topDomains.length === 0 ? (
            <p className="flex h-[200px] items-center justify-center text-xs text-muted-foreground">{t('seo.backlinks.empty.noBacklinks')}</p>
          ) : art ? (
            <ArtBarList
              className="mt-3"
              locale={art.locale}
              n={1}
              max={100}
              items={topDomains.map((d) => ({ key: d.domain, label: d.domain, title: d.domain, labelDir: 'ltr' as const, value: d.rank, display: art.number(d.rank, 0) }))}
            />
          ) : (
            <div className="h-[200px] w-full" dir="ltr">
              <ResponsiveContainer width="100%" height="100%">
                <BarChart data={topDomains} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }}>
                  <defs>
                    {/* Indigo-500 to violet-500 through the palette variables, so a panel theme can repaint them. */}
                    <linearGradient id="domainRankGrad" x1="0" y1="0" x2="1" y2="0">
                      <stop offset="0%" style={{ stopColor: 'rgb(var(--palette-indigo-500))' }} />
                      <stop offset="100%" style={{ stopColor: 'rgb(var(--palette-violet-500))' }} />
                    </linearGradient>
                  </defs>
                  <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                  <XAxis type="number" tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                  <YAxis type="category" dataKey="domain" tickLine={false} axisLine={false} width={110} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                  <ReTooltip {...tooltipStyle} cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }} />
                  <Bar dataKey="rank" name={t('seo.backlinks.columnDomainRank')} fill="url(#domainRankGrad)" radius={[0, 4, 4, 0]} maxBarSize={18} />
                </BarChart>
              </ResponsiveContainer>
            </div>
          )}
        </div>
      </div>

      {/* Table */}
      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('seo.backlinks.columnSource')}</TableHead>
              <TableHead>{t('seo.backlinks.columnAnchor')}</TableHead>
              <TableHead>{t('seo.backlinks.columnType')}</TableHead>
              <TableHead>{t('seo.backlinks.columnDomainRank')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {backlinks.length === 0 && (
              <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">{t('seo.backlinks.empty.noBacklinks')}</TableCell></TableRow>
            )}
            {backlinks.map((b) => (
              <TableRow key={b.id}>
                <TableCell className="max-w-xs">
                  <a {...ADDRESS} href={b.source_url} target="_blank" rel="noreferrer" className="flex items-center gap-1 text-primary hover:underline rtl:justify-end">
                    <span className="truncate">{b.source_domain}</span> <ExternalLink className="h-3 w-3 shrink-0" />
                  </a>
                  {b.is_new && <Badge variant="outline" className="ms-2 border-emerald-500/40 text-[9px] text-emerald-500">{t('seo.backlinks.newBadge')}</Badge>}
                </TableCell>
                <TableCell className="max-w-xs truncate text-muted-foreground">{b.anchor_text || '—'}</TableCell>
                <TableCell>
                  <Badge variant="outline" className={`gap-1 text-[10px] ${b.is_dofollow ? 'border-emerald-500/40 text-emerald-500' : 'border-border text-muted-foreground'}`}>
                    {b.is_dofollow ? <ShieldCheck className="h-3 w-3" /> : null}
                    {t(b.is_dofollow ? 'seo.backlinks.dofollow' : 'seo.backlinks.nofollow')}
                  </Badge>
                </TableCell>
                <TableCell>
                  <Badge variant="outline" className={`text-[10px] ${rankTierClass(b.domain_rank)}`}>{b.domain_rank ?? '—'}</Badge>
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

function startKeywordRunErrorMessage(t: (key: string, opts?: Record<string, unknown>) => string, err: unknown): string {
  if (err instanceof SeoApiError) {
    if (err.upgradeRequired) return t('seo.keywords.limits.module_not_available');
    switch (err.code) {
      case 'workspace_concurrency_limit':
        return t('seo.keywords.limits.workspace_concurrency_limit');
      case 'module_not_available':
        return t('seo.keywords.limits.module_not_available');
      case 'too_many_keywords':
        return t('seo.keywords.limits.too_many_keywords');
      case 'frequency_limit': {
        const hours = Math.max(1, Math.round((err.retryAfterSeconds ?? 0) / 3600));
        return `${t('seo.keywords.limits.frequency_limit')} ${t('seo.keywords.limits.retryAfter', { hours })}`;
      }
      case 'site_not_found':
        return t('seo.errors.siteNotFound');
      default:
        return t('seo.keywords.errors.startFailed');
    }
  }
  return t('seo.keywords.errors.startFailed');
}

function competitionBadgeClass(level: string | null): string {
  if (level === 'low') return 'border-emerald-500/40 text-emerald-500 bg-emerald-500/10';
  if (level === 'medium') return 'border-amber-500/40 text-amber-500 bg-amber-500/10';
  if (level === 'high') return 'border-destructive/40 text-destructive bg-destructive/10';
  return 'border-border text-muted-foreground';
}

const COMPETITION_LEVELS = ['low', 'medium', 'high'] as const;

/** Own-site keyword research (continuous monitoring of a registered site) — distinct from Site Explorer's arbitrary/competitor-domain lookup. */
function KeywordsTab({ workspaceId, siteId }: { workspaceId: string; siteId: string }) {
  const { t } = useTranslation();
  // Art draws the top keywords as ranked bars (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const limitsRead = useKeywordsLimits(workspaceId);
  const limitsData = limitsRead.data;
  const dataRead = useLatestKeywordRun(workspaceId, siteId);
  const latestData = dataRead.data;
  const startRun = useStartKeywordRun(workspaceId);
  const run = latestData?.run || null;
  // The last lookup that completed stays on the page while a newer one runs, or after one that failed.
  const shown = run?.status === 'completed' ? run : latestData?.completed ?? null;
  const isRunning = !!run && !TERMINAL_SEO_STATUSES.has(run.status);
  const { data: resultsData } = useKeywordResults(workspaceId, shown?.id, { limit: 200 });
  const results = resultsData?.results || [];

  const maxPerLookup = limitsData?.limits.seo_keywords_max_per_lookup ?? 0;
  const moduleAvailable = maxPerLookup !== 0;

  const [seedInput, setSeedInput] = useState('');
  const [showForm, setShowForm] = useState(false);

  const stats = useMemo(() => {
    const withVolume = results.filter((r) => r.search_volume !== null);
    const avgVolume = withVolume.length ? Math.round(withVolume.reduce((s, r) => s + (r.search_volume || 0), 0) / withVolume.length) : 0;
    const withCpc = results.filter((r) => r.cpc !== null);
    const avgCpc = withCpc.length ? withCpc.reduce((s, r) => s + (r.cpc || 0), 0) / withCpc.length : 0;
    const highCompetition = results.filter((r) => r.competition_level === 'high').length;
    return { avgVolume, avgCpc, highCompetition };
  }, [results]);

  const topKeywords = useMemo(
    () => [...results].filter((r) => r.search_volume !== null).sort((a, b) => (b.search_volume || 0) - (a.search_volume || 0)).slice(0, 8)
      .map((r) => ({ keyword: r.keyword, volume: r.search_volume || 0 })),
    [results],
  );

  const handleRun = () => {
    const seeds = Array.from(new Set(splitKeywords(seedInput)));
    if (seeds.length === 0) return;
    startRun.mutate({ siteId, seedKeywords: seeds }, {
      onSuccess: () => { setShowForm(false); setSeedInput(''); },
      onError: (err) => toast.error(startKeywordRunErrorMessage(t, err)),
    });
  };

  const tooltipStyle = {
    contentStyle: { background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 12, fontSize: 12, color: 'hsl(var(--popover-foreground))' },
    labelStyle: { color: 'hsl(var(--muted-foreground))' },
  };

  const notRead = unread([limitsRead, dataRead], t('seo.errors.loadFailed'), <div className="mt-4"><SkeletonStats count={4} /></div>);
  if (notRead) return notRead;

  if (!moduleAvailable) {
    return (
      <BacklinksEmptyState
        icon={Lock} iconGradient="from-slate-500 to-slate-700"
        title={t('seo.keywords.empty.notAvailableTitle')}
        description={t('seo.keywords.empty.notAvailableDescription')}
      />
    );
  }

  const seedForm = (
    <Card className="mt-4">
      <CardContent className="space-y-3 py-5">
        <p className="text-sm font-medium text-foreground">{t('seo.keywords.seedInputLabel')}</p>
        <Textarea
          value={seedInput}
          onChange={(e) => setSeedInput(e.target.value)}
          placeholder={t('seo.keywords.seedInputPlaceholder')}
          className="min-h-[100px]"
        />
        <p className="text-xs text-muted-foreground">{limitIsUnlimited(limitsData, 'seo_keywords_max_per_lookup') ? t('seo.limits.unlimitedHint') : t('seo.keywords.seedInputHint', { max: maxPerLookup })}</p>
        <div className="flex gap-2">
          <Button onClick={handleRun} disabled={startRun.isPending || !seedInput.trim()} className="gap-2">
            <Search className="h-4 w-4" /> {t('seo.keywords.runLookup')}
          </Button>
          {run && <Button variant="ghost" onClick={() => setShowForm(false)}>{t('seo.keywords.cancel')}</Button>}
        </div>
      </CardContent>
    </Card>
  );

  if (!run || showForm) {
    if (!run) {
      return (
        <div className="mt-4">
          <BacklinksEmptyState
            icon={Search} iconGradient="from-indigo-500 to-violet-500"
            title={t('seo.keywords.empty.neverRunTitle')}
            description={t('seo.keywords.empty.neverRunDescription')}
          />
          {seedForm}
        </div>
      );
    }
    return seedForm;
  }

  if (isRunning && !shown) {
    return (
      <Card className="mt-4 overflow-hidden">
        <CardContent className="relative flex flex-col items-center justify-center gap-4 py-16 text-center">
          <span className="flex h-14 w-14 items-center justify-center rounded-2xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-lg">
            <RefreshCw className="h-6 w-6 animate-spin" />
          </span>
          <h3 className="text-lg font-semibold">{t('seo.keywords.empty.runningTitle')}</h3>
          <Progress value={run.progress} className="w-full max-w-xs" />
        </CardContent>
      </Card>
    );
  }

  if (!shown) {
    return (
      <BacklinksEmptyState
        icon={XCircle} iconGradient="from-rose-500 to-red-600"
        title={t('seo.keywords.empty.failedTitle')}
        description={runFailureText(t, run)}
        action={<Button onClick={() => setShowForm(true)} className="gap-2"><RefreshCw className="h-4 w-4" /> {t('seo.keywords.runLookup')}</Button>}
      />
    );
  }

  return (
    <div className="mt-4 space-y-4">
      {run.id !== shown.id && (
        <NewerRunNote run={run} runningTitle={t('seo.keywords.empty.runningTitle')} failedTitle={t('seo.keywords.empty.failedTitle')} />
      )}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="flex items-center gap-3">
          <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-md shadow-indigo-500/25">
            <Search className="h-4.5 w-4.5" />
          </span>
          <div>
            <h3 className="text-sm font-semibold text-foreground">{t('seo.keywords.resultsTitle')}</h3>
            {shown.finished_at && <p className="text-xs text-muted-foreground">{t('seo.backlinks.lastScanned')}: {new Date(shown.finished_at).toLocaleString()}</p>}
          </div>
        </div>
        <Button onClick={() => setShowForm(true)} disabled={isRunning} variant="outline" className="gap-2">
          <Plus className="h-4 w-4" /> {t('seo.keywords.newLookup')}
        </Button>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={Search} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={shown.total_keywords ?? 0} label={t('seo.keywords.totalKeywords')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={stats.avgVolume.toLocaleString()} label={t('seo.keywords.avgVolume')} />
        <GradientStatCard icon={Sparkles} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={`$${stats.avgCpc.toFixed(2)}`} label={t('seo.keywords.avgCpc')} />
        <GradientStatCard icon={AlertTriangle} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={stats.highCompetition} label={t('seo.keywords.highCompetition')} />
      </div>
      <SearchMarketNote />

      {topKeywords.length > 0 && (
        <div className="relative overflow-hidden rounded-2xl border border-border/60 bg-card p-5 shadow-sm">
          <h4 className="mb-2 text-sm font-semibold text-foreground">{t('seo.keywords.topKeywordsChartTitle')}</h4>
          {art ? (
            <ArtBarList
              className="mt-3"
              locale={art.locale}
              n={1}
              items={topKeywords.map((k) => ({ key: k.keyword, label: k.keyword, title: k.keyword, labelDir: 'auto' as const, value: k.volume, display: art.compact(k.volume) }))}
            />
          ) : (
          <div className="h-[220px] w-full" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={topKeywords} layout="vertical" margin={{ top: 0, right: 16, left: 0, bottom: 0 }}>
                <defs>
                  {/* Indigo-500 to violet-500 through the palette variables, so a panel theme can repaint them. */}
                  <linearGradient id="keywordVolumeGrad" x1="0" y1="0" x2="1" y2="0">
                    <stop offset="0%" style={{ stopColor: 'rgb(var(--palette-indigo-500))' }} />
                    <stop offset="100%" style={{ stopColor: 'rgb(var(--palette-violet-500))' }} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" horizontal={false} />
                <XAxis type="number" tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                <YAxis type="category" dataKey="keyword" tickLine={false} axisLine={false} width={130} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
                <ReTooltip {...tooltipStyle} cursor={{ fill: 'hsl(var(--muted))', opacity: 0.4 }} />
                <Bar dataKey="volume" name={t('seo.keywords.columnVolume')} fill="url(#keywordVolumeGrad)" radius={[0, 4, 4, 0]} maxBarSize={18} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          )}
        </div>
      )}

      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('seo.keywords.columnKeyword')}</TableHead>
              <TableHead>{t('seo.keywords.columnVolume')}</TableHead>
              <TableHead>{t('seo.keywords.columnCpc')}</TableHead>
              <TableHead>{t('seo.keywords.columnCompetition')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {results.length === 0 && (
              <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">{t('seo.keywords.empty.noResults')}</TableCell></TableRow>
            )}
            {results.map((r) => (
              <TableRow key={r.id}>
                <TableCell className="max-w-xs truncate font-medium">
                  {r.keyword}
                  {r.is_seed && <Badge variant="outline" className="ms-2 text-[9px]">{t('seo.keywords.seedBadge')}</Badge>}
                </TableCell>
                <TableCell>{r.search_volume?.toLocaleString() ?? '—'}</TableCell>
                <TableCell>{r.cpc !== null ? `$${r.cpc.toFixed(2)}` : '—'}</TableCell>
                <TableCell>
                  {r.competition_level ? (
                    <Badge variant="outline" className={`text-[10px] ${competitionBadgeClass(r.competition_level)}`}>
                      {COMPETITION_LEVELS.some((l) => l === r.competition_level) ? t(`seo.keywords.competition.${r.competition_level}` as TranslationKey) : r.competition_level}
                    </Badge>
                  ) : '—'}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>
    </div>
  );
}

function addTrackedKeywordErrorMessage(t: (key: string, opts?: Record<string, unknown>) => string, err: unknown): string {
  if (err instanceof SeoApiError) {
    if (err.upgradeRequired) return t('seo.rankTracking.limits.module_not_available');
    switch (err.code) {
      case 'module_not_available': return t('seo.rankTracking.limits.module_not_available');
      case 'max_keywords_reached': return t('seo.rankTracking.limits.max_keywords_reached');
      case 'duplicate_keyword': return t('seo.rankTracking.limits.duplicate_keyword');
      case 'site_not_found': return t('seo.errors.siteNotFound');
      default: return t('seo.rankTracking.errors.addFailed');
    }
  }
  return t('seo.rankTracking.errors.addFailed');
}

function checkTrackedKeywordErrorMessage(t: (key: string, opts?: Record<string, unknown>) => string, err: unknown): string {
  if (err instanceof SeoApiError) {
    if (err.upgradeRequired) return t('seo.rankTracking.limits.module_not_available');
    switch (err.code) {
      case 'max_keywords_reached': return t('seo.rankTracking.limits.max_keywords_reached');
      case 'site_checks_used': return t('seo.rankTracking.errors.siteChecksUsed', { minutes: Math.max(1, Math.round((err.retryAfterSeconds ?? 0) / 60)) });
      case 'frequency_limit': return t('seo.rankTracking.errors.checkTooSoon', { minutes: Math.max(1, Math.round((err.retryAfterSeconds ?? 0) / 60)) });
    }
  }
  return t('seo.rankTracking.errors.checkFailed');
}

function positionBadgeClass(position: number | null): string {
  if (position === null) return 'border-border text-muted-foreground';
  if (position <= 3) return 'border-emerald-500/40 text-emerald-500 bg-emerald-500/10';
  if (position <= 10) return 'border-sky-500/40 text-sky-500 bg-sky-500/10';
  if (position <= 30) return 'border-amber-500/40 text-amber-500 bg-amber-500/10';
  return 'border-border text-muted-foreground';
}

function RankHistoryChart({ workspaceId, keywordId }: { workspaceId: string; keywordId: string }) {
  const { t } = useTranslation();
  const { data } = useRankChecks(workspaceId, keywordId);
  // Art draws the history with its chart kit (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const checks = data?.checks || [];
  const points = checks.map((c) => ({ date: new Date(c.checked_at).toLocaleDateString(), position: c.position }));

  if (points.length === 0) {
    return <p className="p-6 text-center text-xs text-muted-foreground">{t('seo.rankTracking.empty.noHistory')}</p>;
  }

  if (art) {
    return (
      <div className="h-[180px] w-full p-4" dir="ltr">
        <ArtTrend
          kit={art}
          data={checks.map((c) => ({ date: c.checked_at, position: c.position }))}
          xKey="date"
          series={[{ key: 'position', n: 1, kind: 'line', label: t('seo.rankTracking.columnPosition') }]}
          reversed
          yFormat="number"
          dots
        />
      </div>
    );
  }

  return (
    <div className="h-[180px] w-full p-4" dir="ltr">
      <ResponsiveContainer width="100%" height="100%">
        <ReLineChart data={points} margin={{ top: 6, right: 16, left: 0, bottom: 0 }}>
          <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
          <XAxis dataKey="date" tickLine={false} axisLine={false} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
          <YAxis reversed allowDecimals={false} tickLine={false} axisLine={false} width={28} tick={{ fontSize: 10, fill: 'hsl(var(--muted-foreground))' }} />
          <ReTooltip
            contentStyle={{ background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 12, fontSize: 12, color: 'hsl(var(--popover-foreground))' }}
            labelStyle={{ color: 'hsl(var(--muted-foreground))' }}
          />
          <Line type="monotone" dataKey="position" name={t('seo.rankTracking.columnPosition')} stroke="rgb(var(--palette-indigo-500))" strokeWidth={2.5} dot={{ r: 3 }} connectNulls />
        </ReLineChart>
      </ResponsiveContainer>
    </div>
  );
}

function RankTrackingTab({ workspaceId, siteId }: { workspaceId: string; siteId: string }) {
  const { t } = useTranslation();
  const limitsRead = useRankTrackingLimits(workspaceId);
  const limitsData = limitsRead.data;
  const dataRead = useTrackedKeywords(workspaceId, siteId);
  const keywordsData = dataRead.data;
  const addKeyword = useAddTrackedKeyword(workspaceId);
  const removeKeyword = useRemoveTrackedKeyword(workspaceId);
  const checkNow = useCheckTrackedKeywordNow(workspaceId);
  const keywords = keywordsData?.keywords || [];

  const [newKeyword, setNewKeyword] = useState('');
  const [expandedId, setExpandedId] = useState<string | null>(null);
  /** The keyword whose removal is being asked about. */
  const [removing, setRemoving] = useState<{ id: string; keyword: string } | null>(null);

  const maxKeywords = limitsData?.limits.seo_rank_tracking_max_keywords ?? 0;
  const moduleAvailable = maxKeywords !== 0;

  const stats = useMemo(() => {
    const withPosition = keywords.filter((k) => k.last_position !== null);
    const avgPosition = withPosition.length ? Math.round(withPosition.reduce((s, k) => s + (k.last_position || 0), 0) / withPosition.length) : null;
    const inTop10 = keywords.filter((k) => k.last_position !== null && k.last_position <= 10).length;
    return { avgPosition, inTop10 };
  }, [keywords]);

  const handleAdd = () => {
    const keyword = newKeyword.trim();
    if (!keyword) return;
    addKeyword.mutate({ siteId, keyword }, {
      onSuccess: () => setNewKeyword(''),
      onError: (err) => toast.error(addTrackedKeywordErrorMessage(t, err)),
    });
  };

  const notRead = unread([limitsRead, dataRead], t('seo.errors.loadFailed'), <div className="mt-4"><SkeletonStats count={4} /></div>);
  if (notRead) return notRead;

  if (!moduleAvailable) {
    return (
      <BacklinksEmptyState
        icon={Lock} iconGradient="from-slate-500 to-slate-700"
        title={t('seo.rankTracking.empty.notAvailableTitle')}
        description={t('seo.rankTracking.empty.notAvailableDescription')}
      />
    );
  }

  return (
    <div className="mt-4 space-y-4">
      <div className="flex items-center gap-3">
        <span className="flex h-10 w-10 items-center justify-center rounded-xl bg-gradient-to-br from-indigo-500 to-violet-500 text-white shadow-md shadow-indigo-500/25">
          <Target className="h-4.5 w-4.5" />
        </span>
        <div>
          <h3 className="text-sm font-semibold text-foreground">{t('seo.rankTracking.watchlistTitle')}</h3>
          <p className="text-xs text-muted-foreground">{t('seo.rankTracking.watchlistCount', { count: keywords.length, max: maxKeywords })}</p>
        </div>
      </div>

      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <GradientStatCard icon={Target} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={keywords.length} label={t('seo.rankTracking.trackedKeywords')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={stats.avgPosition ?? '—'} label={t('seo.rankTracking.avgPosition')} />
        <GradientStatCard icon={Sparkles} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={stats.inTop10} label={t('seo.rankTracking.inTop10')} />
      </div>

      <Card>
        <CardContent className="flex flex-wrap items-center gap-2 py-4">
          <Input
            value={newKeyword}
            onChange={(e) => setNewKeyword(e.target.value)}
            placeholder={t('seo.rankTracking.addKeywordPlaceholder')}
            className="max-w-xs"
            onKeyDown={(e) => { if (e.key === 'Enter') handleAdd(); }}
          />
          <Button onClick={handleAdd} disabled={addKeyword.isPending || !newKeyword.trim()} className="gap-2">
            <Plus className="h-4 w-4" /> {t('seo.rankTracking.addKeyword')}
          </Button>
        </CardContent>
      </Card>

      <Card className="overflow-hidden">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('seo.rankTracking.columnKeyword')}</TableHead>
              <TableHead>{t('seo.rankTracking.columnPosition')}</TableHead>
              <TableHead>{t('seo.rankTracking.columnLastChecked')}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {keywords.length === 0 && (
              <TableRow><TableCell colSpan={4} className="text-center text-muted-foreground">{t('seo.rankTracking.empty.noKeywords')}</TableCell></TableRow>
            )}
            {keywords.map((k) => (
              <Fragment key={k.id}>
                <TableRow className="cursor-pointer" onClick={() => setExpandedId(expandedId === k.id ? null : k.id)}>
                  <TableCell className="font-medium">{k.keyword}</TableCell>
                  <TableCell>
                    <Badge variant="outline" className={`text-[10px] ${positionBadgeClass(k.last_position)}`}>
                      {k.last_position ?? (k.last_checked_at ? t('seo.rankTracking.notRanked') : '—')}
                    </Badge>
                  </TableCell>
                  <TableCell className="text-muted-foreground">{k.last_checked_at ? new Date(k.last_checked_at).toLocaleDateString() : t('seo.rankTracking.pendingFirstCheck')}</TableCell>
                  <TableCell className="text-end">
                    <Button
                      size="sm" variant="ghost"
                      disabled={checkNow.isPending}
                      onClick={(e) => {
                        e.stopPropagation();
                        checkNow.mutate(k.id, {
                          onError: (err) => toast.error(checkTrackedKeywordErrorMessage(t, err)),
                        });
                      }}
                    >
                      <RefreshCw className={`h-3.5 w-3.5 ${checkNow.isPending ? 'animate-spin' : ''}`} />
                    </Button>
                    <Button
                      size="sm" variant="ghost" className="text-destructive"
                      aria-label={`${t('seo.rankTracking.removeConfirm')}: ${k.keyword}`}
                      onClick={(e) => {
                        e.stopPropagation();
                        setRemoving(k);
                      }}
                    >
                      <Trash2 className="h-3.5 w-3.5" />
                    </Button>
                  </TableCell>
                </TableRow>
                {expandedId === k.id && (
                  <TableRow>
                    <TableCell colSpan={4} className="p-0">
                      <RankHistoryChart workspaceId={workspaceId} keywordId={k.id} />
                    </TableCell>
                  </TableRow>
                )}
              </Fragment>
            ))}
          </TableBody>
        </Table>
      </Card>

      <AlertDialog open={!!removing} onOpenChange={(open) => { if (!open) setRemoving(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('seo.rankTracking.removeTitle')}</AlertDialogTitle>
            <AlertDialogDescription asChild>
              <div className="space-y-2">
                <p dir="auto" className="break-words font-medium text-foreground">{removing?.keyword}</p>
                <p>{t('seo.rankTracking.removeDescription')}</p>
              </div>
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('common.cancel')}</AlertDialogCancel>
            <AlertDialogAction
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={() => { if (removing) removeKeyword.mutate(removing.id, { onError: () => toast.error(t('seo.rankTracking.errors.removeFailed')) }); }}
            >
              {t('seo.rankTracking.removeConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

function moverDeltaIcon(delta: number | null) {
  if (delta === null || delta === 0) return Minus;
  return delta > 0 ? ArrowUp : ArrowDown;
}

function moverDeltaClass(delta: number | null): string {
  if (delta === null || delta === 0) return 'text-muted-foreground';
  return delta > 0 ? 'text-emerald-500' : 'text-destructive';
}

function RankTrackingOverviewTab({ workspaceId, siteId }: { workspaceId: string; siteId: string }) {
  const { t } = useTranslation();
  // Art draws the distribution as one bar of its parts (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const limitsRead = useRankTrackingLimits(workspaceId);
  const limitsData = limitsRead.data;
  const dataRead = useRankTrackingOverview(workspaceId, siteId);
  const data = dataRead.data;
  const maxKeywords = limitsData?.limits.seo_rank_tracking_max_keywords ?? 0;
  const moduleAvailable = maxKeywords !== 0;

  const notRead = unread([limitsRead, dataRead], t('seo.errors.loadFailed'), <div className="mt-4"><SkeletonStats count={4} /></div>);
  if (notRead) return notRead;

  if (!moduleAvailable) {
    return (
      <BacklinksEmptyState
        icon={Lock} iconGradient="from-slate-500 to-slate-700"
        title={t('seo.rankTracking.empty.notAvailableTitle')}
        description={t('seo.rankTracking.empty.notAvailableDescription')}
      />
    );
  }

  if (!data || data.totalKeywords === 0) {
    return (
      <BacklinksEmptyState
        icon={Target} iconGradient="from-indigo-500 to-violet-500"
        title={t('seo.rankTracking.empty.noKeywords')}
      />
    );
  }

  const distributionEntries: Array<{ key: keyof typeof data.distribution; labelKey: string; color: string }> = [
    { key: 'top3', labelKey: 'seo.rankTracking.overview.top3', color: 'text-emerald-500' },
    { key: 'top10', labelKey: 'seo.rankTracking.overview.top10', color: 'text-sky-500' },
    { key: 'top50', labelKey: 'seo.rankTracking.overview.top50', color: 'text-amber-500' },
    { key: 'top100', labelKey: 'seo.rankTracking.overview.top100', color: 'text-orange-500' },
    { key: 'notRanked', labelKey: 'seo.rankTracking.overview.notRanked', color: 'text-muted-foreground' },
    ...(data.distribution.notChecked ? [{ key: 'notChecked' as const, labelKey: 'seo.rankTracking.overview.notChecked', color: 'text-muted-foreground' }] : []),
  ];

  return (
    <div className="mt-4 space-y-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={Target} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={data.totalKeywords} label={t('seo.rankTracking.overview.totalKeywords')} />
        <GradientStatCard icon={TrendingUp} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={data.avgPosition ?? '—'} label={t('seo.rankTracking.overview.avgPosition')} />
        <GradientStatCard icon={ArrowUp} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={data.improved} label={t('seo.rankTracking.overview.improved')} />
        <GradientStatCard icon={ArrowDown} iconGradient="from-rose-500 to-red-600" blobColor="bg-rose-500/15" value={data.declined} label={t('seo.rankTracking.overview.declined')} />
      </div>

      <Card>
        <CardHeader><CardTitle className="text-sm">{t('seo.rankTracking.overview.distributionTitle')}</CardTitle></CardHeader>
        <CardContent>
          {art ? (
            <ArtSegmentBar
              kit={art}
              segments={distributionEntries.map((e, i) => ({
                key: e.key,
                label: t(e.labelKey as TranslationKey),
                value: data.distribution[e.key] ?? 0,
                // Best to worst: the scheme's main colour in solid, lighter tints; not ranked is a quiet grey.
                ...(e.key === 'notRanked' || e.key === 'notChecked' ? { color: `color-mix(in oklab, hsl(var(--muted-foreground)) ${e.key === 'notRanked' ? 40 : 20}%, hsl(var(--card)))` } : { strength: [1, 0.72, 0.5, 0.34][i] }),
              }))}
            />
          ) : (
          <div className={`grid grid-cols-2 gap-3 text-center text-sm ${distributionEntries.length > 5 ? 'sm:grid-cols-6' : 'sm:grid-cols-5'}`}>
            {distributionEntries.map((e) => (
              <div key={e.key}>
                <div className={`text-lg font-semibold ${e.color}`}>{data.distribution[e.key]}</div>
                <div className="text-xs text-muted-foreground">{t(e.labelKey as TranslationKey)}</div>
              </div>
            ))}
          </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader><CardTitle className="text-sm">{t('seo.rankTracking.overview.topMoversTitle')}</CardTitle></CardHeader>
        <CardContent className="p-0">
          {data.topMovers.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.rankTracking.overview.empty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('seo.rankTracking.overview.columnKeyword')}</TableHead>
                  <TableHead className="text-end">{t('seo.rankTracking.overview.columnPrevious')}</TableHead>
                  <TableHead className="text-end">{t('seo.rankTracking.overview.columnCurrent')}</TableHead>
                  <TableHead className="text-end">{t('seo.rankTracking.overview.columnChange')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {data.topMovers.map((m) => {
                  const DeltaIcon = moverDeltaIcon(m.delta);
                  return (
                    <TableRow key={m.keywordId}>
                      <TableCell className="font-medium">{m.keyword}</TableCell>
                      <TableCell className="text-end tabular-nums text-muted-foreground">{m.previousPosition ?? '—'}</TableCell>
                      <TableCell className="text-end tabular-nums">{m.currentPosition ?? '—'}</TableCell>
                      <TableCell className={`text-end tabular-nums ${moverDeltaClass(m.delta)}`}>
                        <span className="inline-flex items-center justify-end gap-1">
                          <DeltaIcon className="h-3 w-3" />
                          {m.delta !== null ? Math.abs(m.delta) : '—'}
                        </span>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function RankTrackingLandscapeTab({ workspaceId, siteId }: { workspaceId: string; siteId: string }) {
  const { t } = useTranslation();
  // Art draws both trends with its chart kit (src/themes/art/charts); null in Classic.
  const art = useArtCharts();
  const limitsRead = useRankTrackingLimits(workspaceId);
  const limitsData = limitsRead.data;
  const dataRead = useRankTrackingLandscape(workspaceId, siteId, 90);
  const data = dataRead.data;
  const maxKeywords = limitsData?.limits.seo_rank_tracking_max_keywords ?? 0;
  const moduleAvailable = maxKeywords !== 0;
  const points = data?.points || [];

  const notRead = unread([limitsRead, dataRead], t('seo.errors.loadFailed'), <div className="mt-4"><SkeletonStats count={2} /></div>);
  if (notRead) return notRead;

  if (!moduleAvailable) {
    return (
      <BacklinksEmptyState
        icon={Lock} iconGradient="from-slate-500 to-slate-700"
        title={t('seo.rankTracking.empty.notAvailableTitle')}
        description={t('seo.rankTracking.empty.notAvailableDescription')}
      />
    );
  }

  if (points.length === 0) {
    return (
      <BacklinksEmptyState
        icon={LineChart} iconGradient="from-indigo-500 to-violet-500"
        title={t('seo.rankTracking.landscape.empty')}
      />
    );
  }

  // A bare day (YYYY-MM-DD) is that day whatever the reader's zone.
  const chartPoints = points.map((p) => ({ date: new Date(p.date).toLocaleDateString(undefined, { timeZone: 'UTC' }), avgPosition: p.avgPosition, top10Count: p.top10Count }));
  const tooltipStyle = {
    contentStyle: { background: 'hsl(var(--popover))', border: '1px solid hsl(var(--border))', borderRadius: 12, fontSize: 12, color: 'hsl(var(--popover-foreground))' },
    labelStyle: { color: 'hsl(var(--muted-foreground))' },
  };

  return (
    <div className="mt-4 space-y-4">
      <p className="text-xs text-muted-foreground">{t('seo.rankTracking.landscape.description')}</p>
      <Card>
        <CardHeader><CardTitle className="text-sm">{t('seo.rankTracking.landscape.avgPositionTrend')}</CardTitle></CardHeader>
        <CardContent>
          {art ? (
            <div className="h-64" dir="ltr">
              <ArtTrend
                kit={art}
                data={points}
                xKey="date"
                series={[{ key: 'avgPosition', n: 1, label: t('seo.rankTracking.avgPosition'), kind: 'line' }]}
                reversed
                yFormat="number"
              />
            </div>
          ) : (
          <div className="h-64" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <ReLineChart data={chartPoints} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
                <YAxis reversed allowDecimals={false} tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={32} />
                <ReTooltip {...tooltipStyle} />
                <Line type="monotone" dataKey="avgPosition" name={t('seo.rankTracking.avgPosition')} stroke="rgb(var(--palette-indigo-500))" strokeWidth={2.5} dot={false} connectNulls />
              </ReLineChart>
            </ResponsiveContainer>
          </div>
          )}
        </CardContent>
      </Card>
      <Card>
        <CardHeader><CardTitle className="text-sm">{t('seo.rankTracking.landscape.top10Trend')}</CardTitle></CardHeader>
        <CardContent>
          {art ? (
            <div className="h-52" dir="ltr">
              <ArtColumns kit={art} data={points} xKey="date" valueKey="top10Count" n={2} name={t('seo.rankTracking.inTop10')} />
            </div>
          ) : (
          <div className="h-52" dir="ltr">
            <ResponsiveContainer width="100%" height="100%">
              <BarChart data={chartPoints} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <CartesianGrid strokeDasharray="3 3" stroke="hsl(var(--border))" vertical={false} />
                <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} />
                <YAxis allowDecimals={false} tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={28} />
                <ReTooltip {...tooltipStyle} />
                <Bar dataKey="top10Count" name={t('seo.rankTracking.inTop10')} fill="rgb(var(--palette-emerald-500))" radius={[4, 4, 0, 0]} maxBarSize={24} />
              </BarChart>
            </ResponsiveContainer>
          </div>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function RankTrackingCompetitorsTab({ workspaceId, siteId }: { workspaceId: string; siteId: string }) {
  const { t } = useTranslation();
  const limitsRead = useRankTrackingLimits(workspaceId);
  const limitsData = limitsRead.data;
  const dataRead = useRankTrackingCompetitors(workspaceId, siteId);
  const data = dataRead.data;
  const maxKeywords = limitsData?.limits.seo_rank_tracking_max_keywords ?? 0;
  const moduleAvailable = maxKeywords !== 0;
  const rows = data?.rows || [];

  const notRead = unread([limitsRead, dataRead], t('seo.errors.loadFailed'), <div className="mt-4"><SkeletonStats count={4} /></div>);
  if (notRead) return notRead;

  if (!moduleAvailable) {
    return (
      <BacklinksEmptyState
        icon={Lock} iconGradient="from-slate-500 to-slate-700"
        title={t('seo.rankTracking.empty.notAvailableTitle')}
        description={t('seo.rankTracking.empty.notAvailableDescription')}
      />
    );
  }

  return (
    <div className="mt-4 space-y-4">
      <p className="text-xs text-muted-foreground">{t('seo.rankTracking.competitors.description')}</p>
      <Card>
        <CardContent className="p-0">
          {rows.length === 0 ? (
            <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.rankTracking.competitors.empty')}</p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>{t('seo.rankTracking.competitors.columnDomain')}</TableHead>
                  <TableHead className="text-end">{t('seo.rankTracking.competitors.columnSharedKeywords')}</TableHead>
                  <TableHead className="text-end">{t('seo.rankTracking.competitors.columnAvgPosition')}</TableHead>
                  <TableHead className="text-end">{t('seo.rankTracking.competitors.columnBestPosition')}</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {rows.map((r) => (
                  <TableRow key={r.domain}>
                    <TableCell {...ADDRESS} className="max-w-[280px] truncate font-medium rtl:text-end">
                      <a href={`https://${r.domain}`} target="_blank" rel="noreferrer" className="hover:underline">{r.domain}</a>
                    </TableCell>
                    <TableCell className="text-end tabular-nums">{r.sharedKeywordCount}</TableCell>
                    <TableCell className="text-end tabular-nums">
                      <Badge variant="outline" className={`text-[10px] ${positionBadgeClass(r.avgPosition)}`}>{r.avgPosition}</Badge>
                    </TableCell>
                    <TableCell className="text-end tabular-nums">
                      <Badge variant="outline" className={`text-[10px] ${positionBadgeClass(r.bestPosition)}`}>{r.bestPosition}</Badge>
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          )}
        </CardContent>
      </Card>
    </div>
  );
}

function HistoryTab({ workspaceId, crawlId, read, onOpen }: {
  workspaceId: string;
  /** The report the issue counts are about; without one there are none. */
  crawlId: string | undefined;
  read: ReturnType<typeof useCrawlHistory>;
  onOpen: (crawl: SeoCrawl) => void;
}) {
  const { t } = useTranslation();
  const { data: comparison } = useCrawlComparison(workspaceId, crawlId);
  const notRead = unread([read], t('seo.errors.loadFailed'), <SkeletonTable rows={5} />);
  const history = read.data?.crawls ?? [];

  return (
    <div className="mt-4 space-y-4">
      {crawlId && (
        <div className="grid grid-cols-3 gap-4">
          <StatCard label={t('seo.history.newIssues')} value={comparison?.newIssues.length ?? 0} accent="text-amber-500" />
          <StatCard label={t('seo.history.resolvedIssues')} value={comparison?.resolvedIssues.length ?? 0} accent="text-emerald-500" />
          <StatCard label={t('seo.history.persistentIssues')} value={comparison?.persistentIssues.length ?? 0} />
        </div>
      )}
      {comparison && !comparison.hasPrevious && (
        <p className="text-sm text-muted-foreground">{t('seo.history.noPrevious')}</p>
      )}
      {notRead ?? <Card>
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('seo.history.date')}</TableHead>
              <TableHead>{t('seo.history.score')}</TableHead>
              <TableHead>{t('seo.history.pagesCrawled')}</TableHead>
              <TableHead>{t('seo.history.status')}</TableHead>
              <TableHead />
            </TableRow>
          </TableHeader>
          <TableBody>
            {history.length === 0 && (
              <TableRow><TableCell colSpan={5} className="text-center text-muted-foreground">{t('seo.history.empty')}</TableCell></TableRow>
            )}
            {history.map((h) => (
              <TableRow key={h.id}>
                <TableCell>{new Date(h.created_at).toLocaleString()}</TableCell>
                <TableCell>{h.score ?? '—'}</TableCell>
                <TableCell>{h.pages_crawled}</TableCell>
                <TableCell>{t(`seo.status.${h.status}` as TranslationKey)}</TableCell>
                <TableCell className="text-end">
                  {h.status === 'completed' && (
                    <Button variant="ghost" size="sm" className="h-7" onClick={() => onOpen(h)}>{t('seo.viewReport')}</Button>
                  )}
                </TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      </Card>}
    </div>
  );
}
