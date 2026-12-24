/**
 * SEO — Bot Analytics. Unlike Web Analytics, this is NOT a JS-beacon
 * pipeline: the chat widget's snippet can only see visitors whose browser
 * executes it, and essentially no search or AI/LLM crawler does (GPTBot,
 * ClaudeBot, PerplexityBot, CCBot, Googlebot's initial fetch, ... all just
 * request raw HTML). The only real source for "which bots crawled my site"
 * is the site's own web-server/CDN access log, which the workspace exports
 * and uploads here — see database/migrations/146_bot_analytics.sql's header
 * comment. Every row shown across all four leaves (Overview, Categories,
 * Crawled Pages, AI Bots) comes from a real, uploaded log line matched
 * against a maintained bot signature table
 * (server/services/botAnalytics/signatures.ts) — nothing is simulated.
 */
import { useRef, useState } from 'react';
import {
  Bot, Sparkles, Search, Wrench, Share2, HelpCircle, UploadCloud, FileText, Trash2,
  AlertTriangle, Globe2, Layers,
} from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Card, CardContent, CardHeader, CardTitle, CardDescription } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogTrigger, DialogFooter } from '@/components/ui/dialog';
import {
  AlertDialog, AlertDialogTrigger, AlertDialogContent, AlertDialogHeader, AlertDialogTitle,
  AlertDialogDescription, AlertDialogFooter, AlertDialogCancel, AlertDialogAction,
} from '@/components/ui/alert-dialog';
import { SkeletonStats, SkeletonTable } from '@/components/common/Skeletons';
import { ReadPending } from '@/components/common/ReadPending';
import { PlanLockedOverlay } from '@/components/plan/PlanLockedOverlay';
import { toast } from '@/lib/toast';
import {
  useBotOverview, useBotCategories, useCrawledPages, useAiBots,
  useBotImports, useUploadBotLog, useDeleteBotImport, useBotAnalyticsLimits,
} from '@/hooks/useBotAnalytics';
import { useAnalyticsRange, type RangePreset } from '@/hooks/useAnalyticsRange';
import { BotAnalyticsApiError, type BotImportSummary } from '@/lib/botAnalytics-api';
import { GradientStatCard } from './SeoPage';
import { useArtCharts } from '@/themes/art/charts/useArtCharts';
import { ArtTrend } from '@/themes/art/charts/ArtTrend';
import { ArtBarList } from '@/themes/art/charts/ArtBarList';
import { prettyUrl } from '@/lib/prettyUrl';
import { useReportFormat } from './reportFormat';
import { limitIsUnlimited } from '@/lib/planLimitLabel';
import {
  ResponsiveContainer, AreaChart, Area, XAxis, YAxis, CartesianGrid, Tooltip as ReTooltip,
} from 'recharts';

// ─── Formatting ─────────────────────────────────────────────────────────

function formatDateTime(iso: string): string {
  try { return new Date(iso).toLocaleString(); } catch { return iso; }
}

function botAnalyticsErrorMessage(err: unknown, t: (k: TranslationKey, params?: Record<string, string>) => string): string {
  if (err instanceof BotAnalyticsApiError) {
    if (err.uploadedAt) return t('seo.botAnalytics.errors.bot_import_duplicate_on', { date: new Date(err.uploadedAt).toLocaleDateString() });
    const key = `seo.botAnalytics.errors.${err.code}`;
    const translated = t(key as TranslationKey);
    if (translated !== key) return translated;
    if (err.upgradeRequired) return t('seo.botAnalytics.errors.bot_import_not_in_plan');
  }
  return t('seo.botAnalytics.errors.generic');
}

const CATEGORY_ICON: Record<string, React.ComponentType<{ className?: string }>> = {
  ai_assistant: Sparkles,
  search_engine: Search,
  seo_tool: Wrench,
  social: Share2,
  other: HelpCircle,
};

// ─── Entry point ──────────────────────────────────────────────────────

export function BotAnalyticsSection({ workspaceId, subsectionKey }: { workspaceId: string; subsectionKey: string }) {
  return (
    <PlanLockedOverlay moduleKey="bot_analytics">
      <BotAnalyticsInner workspaceId={workspaceId} subsectionKey={subsectionKey} />
    </PlanLockedOverlay>
  );
}

function BotAnalyticsInner({ workspaceId, subsectionKey }: { workspaceId: string; subsectionKey: string }) {
  const { t } = useTranslation();
  const [preset, setPreset] = useState<RangePreset>('28d');
  const range = useAnalyticsRange(preset);

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <p className="text-xs text-muted-foreground">{t('seo.botAnalytics.dataSourceNote')}</p>
        <div className="flex items-center gap-2">
          <ImportLogButton workspaceId={workspaceId} />
          <Select value={preset} onValueChange={(v) => setPreset(v as RangePreset)}>
            <SelectTrigger className="h-8 w-[160px] text-xs"><SelectValue /></SelectTrigger>
            <SelectContent>
              <SelectItem value="7d">{t('seo.webAnalytics.range.last7')}</SelectItem>
              <SelectItem value="28d">{t('seo.webAnalytics.range.last28')}</SelectItem>
              <SelectItem value="90d">{t('seo.webAnalytics.range.last90')}</SelectItem>
            </SelectContent>
          </Select>
        </div>
      </div>

      <BotAnalyticsDataView workspaceId={workspaceId} subsectionKey={subsectionKey} range={range} />
    </div>
  );
}

function BotAnalyticsDataView({ workspaceId, subsectionKey, range }: { workspaceId: string; subsectionKey: string; range: { startDate: string; endDate: string } }) {
  switch (subsectionKey) {
    case 'overview': return <OverviewView workspaceId={workspaceId} range={range} />;
    case 'categories': return <CategoriesView workspaceId={workspaceId} range={range} />;
    case 'crawledPages': return <CrawledPagesView workspaceId={workspaceId} range={range} />;
    case 'aiBots': return <AiBotsView workspaceId={workspaceId} range={range} />;
    default: return null;
  }
}

// ─── Shared: empty state when no log has ever been uploaded ───────────

function NoImportsEmptyState({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  return (
    <Card className="overflow-hidden">
      <CardContent className="flex flex-col items-center justify-center gap-3 py-16 text-center">
        <span className="flex h-12 w-12 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <Bot className="h-5 w-5" />
        </span>
        <h3 className="text-base font-semibold">{t('seo.botAnalytics.empty.noImportsTitle')}</h3>
        <p className="max-w-md text-sm text-muted-foreground">{t('seo.botAnalytics.empty.noImportsDescription')}</p>
        <ImportLogButton workspaceId={workspaceId} />
      </CardContent>
    </Card>
  );
}

/** Until a report has its answer: a skeleton, or a retry when it could not be read. */
function ReportPending({ query, skeleton }: { query: { isError: boolean; refetch: () => unknown }; skeleton: React.ReactNode }) {
  const { t } = useTranslation();
  return <ReadPending query={query} skeleton={skeleton} title={t('seo.webAnalytics.errors.generic')} />;
}

function ReportCard({ title, description, truncated, children }: { title: string; description?: string; truncated?: boolean; children: React.ReactNode }) {
  const { t } = useTranslation();
  return (
    <Card>
      <CardHeader>
        <CardTitle className="text-base">{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
        {truncated && <Badge variant="outline" className="mt-1 w-fit gap-1 text-[10px] text-amber-600"><AlertTriangle className="h-3 w-3" />{t('seo.webAnalytics.truncatedLatest')}</Badge>}
      </CardHeader>
      <CardContent>{children}</CardContent>
    </Card>
  );
}

// ─── Overview ───────────────────────────────────────────────────────────

/** What Recharts hands a custom tooltip (only the fields read here). */
type ChartTooltipProps = {
  active?: boolean;
  label?: string;
  payload?: Array<{ color?: string; value?: number }>;
};

function OverviewChartTooltip({ active, payload, label }: ChartTooltipProps) {
  const { t } = useTranslation();
  const f = useReportFormat();
  if (!active || !payload?.length) return null;
  return (
    <div className="rounded-lg border border-border/60 bg-popover px-3 py-2 shadow-lg">
      <p className="mb-1 text-xs font-medium text-foreground">{f.day(label, 'tooltip')}</p>
      <div className="flex items-center gap-2 text-xs">
        <span className="h-2 w-2 rounded-full" style={{ backgroundColor: payload[0]?.color }} />
        <span className="text-muted-foreground">{t('seo.botAnalytics.column.visits')}</span>
        <span className="ms-auto font-semibold tabular-nums text-foreground">{f.compact(payload[0]?.value ?? 0)}</span>
      </div>
    </div>
  );
}

function OverviewView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t, locale } = useTranslation();
  const f = useReportFormat();
  const query = useBotOverview(workspaceId, range);
  const { data } = query;
  // Art draws the trend and the two top lists with its chart kit (src/themes/art/charts); null in Classic.
  const art = useArtCharts();

  if (!data) return <ReportPending query={query} skeleton={<SkeletonStats count={4} />} />;
  if (!data.hasImports) return <NoImportsEmptyState workspaceId={workspaceId} />;

  const aiVisits = data.topCategories.find((c) => c.key === 'ai_assistant')?.visits || 0;
  const aiShare = data.totalVisits > 0 ? Math.round((aiVisits / data.totalVisits) * 100) : 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
        <GradientStatCard icon={Bot} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={f.compact(data.totalVisits)} label={t('seo.botAnalytics.stat.totalVisits')} />
        <GradientStatCard icon={Layers} iconGradient="from-sky-500 to-cyan-500" blobColor="bg-sky-500/15" value={f.compact(data.uniqueBots)} label={t('seo.botAnalytics.stat.uniqueBots')} />
        <GradientStatCard icon={Globe2} iconGradient="from-emerald-500 to-teal-500" blobColor="bg-emerald-500/15" value={f.compact(data.uniquePaths)} label={t('seo.botAnalytics.stat.uniquePaths')} />
        <GradientStatCard icon={Sparkles} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={f.percent(aiShare)} label={t('seo.botAnalytics.stat.aiShare')} />
      </div>

      {data.totalVisits === 0 ? (
        <Card>
          <CardContent className="py-14 text-center text-sm text-muted-foreground">{t('seo.botAnalytics.empty.noVisitsInRange')}</CardContent>
        </Card>
      ) : (
        <>
          <Card>
            <CardHeader>
              <CardTitle className="text-base">{t('seo.botAnalytics.overview.trendTitle')}</CardTitle>
              {data.truncated && <Badge variant="outline" className="mt-1 w-fit gap-1 text-[10px] text-amber-600"><AlertTriangle className="h-3 w-3" />{t('seo.webAnalytics.truncatedLatest')}</Badge>}
            </CardHeader>
            <CardContent>
              {art ? (
                <div className="h-64" dir="ltr">
                  <ArtTrend kit={art} data={data.trend} xKey="date" series={[{ key: 'visits', n: 1, label: t('seo.botAnalytics.column.visits') }]} />
                </div>
              ) : (
              <div className="h-64">
                <ResponsiveContainer width="100%" height="100%">
                  <AreaChart data={data.trend} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                    <defs>
                      <linearGradient id="botVisitsFill" x1="0" y1="0" x2="0" y2="1">
                        <stop offset="0%" stopColor="hsl(var(--primary))" stopOpacity={0.32} />
                        <stop offset="100%" stopColor="hsl(var(--primary))" stopOpacity={0} />
                      </linearGradient>
                    </defs>
                    <CartesianGrid strokeDasharray="3 3" vertical={false} className="stroke-border/40" />
                    <XAxis dataKey="date" tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} tickFormatter={(d: string) => f.day(d)} />
                    <YAxis tick={{ fontSize: 11, fill: 'hsl(var(--muted-foreground))' }} tickLine={false} axisLine={false} width={40} />
                    <ReTooltip content={<OverviewChartTooltip />} />
                    <Area type="monotone" dataKey="visits" stroke="hsl(var(--primary))" strokeWidth={2.5} fill="url(#botVisitsFill)" />
                  </AreaChart>
                </ResponsiveContainer>
              </div>
              )}
            </CardContent>
          </Card>

          <div className="grid gap-4 lg:grid-cols-2">
            <Card>
              <CardHeader><CardTitle className="text-base">{t('seo.botAnalytics.overview.topBots')}</CardTitle></CardHeader>
              <CardContent>
                {art ? (
                  <ArtBarList
                    locale={locale}
                    n={1}
                    items={data.topBots.map((b) => ({ key: b.key, label: b.label, value: b.visits, display: art.compact(b.visits), labelDir: 'auto' as const }))}
                  />
                ) : (
                <div className="space-y-1.5">
                  {data.topBots.map((b) => (
                    <div key={b.key} className="flex items-center justify-between text-sm">
                      <span className="truncate text-foreground">{b.label}</span>
                      <span className="tabular-nums text-muted-foreground">{f.compact(b.visits)}</span>
                    </div>
                  ))}
                </div>
                )}
              </CardContent>
            </Card>
            <Card>
              <CardHeader><CardTitle className="text-base">{t('seo.nav.section.botAnalytics')} — {t('seo.botAnalytics.column.category')}</CardTitle></CardHeader>
              <CardContent>
                {art ? (
                  <ArtBarList
                    locale={locale}
                    n={2}
                    items={data.topCategories.map((c) => {
                      const Icon = CATEGORY_ICON[c.key] || HelpCircle;
                      return {
                        key: c.key,
                        label: <span className="inline-flex items-center gap-2"><Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />{f.botCategory(c)}</span>,
                        value: c.visits,
                        display: art.compact(c.visits),
                      };
                    })}
                  />
                ) : (
                <div className="space-y-1.5">
                  {data.topCategories.map((c) => {
                    const Icon = CATEGORY_ICON[c.key] || HelpCircle;
                    return (
                      <div key={c.key} className="flex items-center justify-between text-sm">
                        <span className="flex items-center gap-2 truncate text-foreground"><Icon className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />{f.botCategory(c)}</span>
                        <span className="tabular-nums text-muted-foreground">{f.compact(c.visits)}</span>
                      </div>
                    );
                  })}
                </div>
                )}
              </CardContent>
            </Card>
          </div>
        </>
      )}
    </div>
  );
}

// ─── Categories ─────────────────────────────────────────────────────────

function CategoriesView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const { data: overview } = useBotOverview(workspaceId, range);
  const query = useBotCategories(workspaceId, range);
  const { data } = query;

  if (overview && !overview.hasImports) return <NoImportsEmptyState workspaceId={workspaceId} />;

  return (
    <ReportCard title={t('seo.nav.item.categories')} description={t('seo.botAnalytics.categories.description')} truncated={data?.truncated}>
      {!data ? (
        <ReportPending query={query} skeleton={<SkeletonTable rows={5} columns={3} />} />
      ) : data.rows.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.empty.noData')}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('seo.botAnalytics.column.category')}</TableHead>
              <TableHead className="text-end">{t('seo.botAnalytics.column.uniqueBots')}</TableHead>
              <TableHead className="text-end">{t('seo.botAnalytics.column.visits')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((r) => {
              const Icon = CATEGORY_ICON[r.key] || HelpCircle;
              return (
                <TableRow key={r.key}>
                  <TableCell className="font-medium"><span className="flex items-center gap-2"><Icon className="h-3.5 w-3.5 text-muted-foreground" />{f.botCategory(r)}</span></TableCell>
                  <TableCell className="text-end tabular-nums text-muted-foreground">{f.compact(r.uniqueBots)}</TableCell>
                  <TableCell className="text-end tabular-nums">{f.compact(r.visits)}</TableCell>
                </TableRow>
              );
            })}
          </TableBody>
        </Table>
      )}
    </ReportCard>
  );
}

// ─── Crawled pages ────────────────────────────────────────────────────

function CrawledPagesView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const { data: overview } = useBotOverview(workspaceId, range);
  const query = useCrawledPages(workspaceId, range);
  const { data } = query;

  if (overview && !overview.hasImports) return <NoImportsEmptyState workspaceId={workspaceId} />;

  return (
    <ReportCard title={t('seo.nav.item.crawledPages')} truncated={data?.truncated}>
      {!data ? (
        <ReportPending query={query} skeleton={<SkeletonTable rows={8} columns={3} />} />
      ) : data.rows.length === 0 ? (
        <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.webAnalytics.empty.noData')}</p>
      ) : (
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead>{t('seo.webAnalytics.column.page')}</TableHead>
              <TableHead>{t('seo.botAnalytics.column.topBot')}</TableHead>
              <TableHead className="text-end">{t('seo.botAnalytics.column.uniqueBots')}</TableHead>
              <TableHead className="text-end">{t('seo.botAnalytics.column.visits')}</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {data.rows.map((r) => (
              <TableRow key={r.path}>
                <TableCell className="max-w-[320px] truncate font-medium" dir="ltr" data-latin-digits title={prettyUrl(r.path)}>{prettyUrl(r.path)}</TableCell>
                <TableCell className="text-muted-foreground">{r.topBot}</TableCell>
                <TableCell className="text-end tabular-nums text-muted-foreground">{f.compact(r.uniqueBots)}</TableCell>
                <TableCell className="text-end tabular-nums">{f.compact(r.visits)}</TableCell>
              </TableRow>
            ))}
          </TableBody>
        </Table>
      )}
    </ReportCard>
  );
}

// ─── AI bots (the headline view) ───────────────────────────────────────

function AiBotsView({ workspaceId, range }: { workspaceId: string; range: { startDate: string; endDate: string } }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const { data: overview } = useBotOverview(workspaceId, range);
  const query = useAiBots(workspaceId, range);
  const { data } = query;

  if (overview && !overview.hasImports) return <NoImportsEmptyState workspaceId={workspaceId} />;

  const share = data && data.totalVisits > 0 ? Math.round((data.totalAiVisits / data.totalVisits) * 100) : 0;

  return (
    <div className="flex flex-col gap-4">
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-3">
        <GradientStatCard icon={Sparkles} iconGradient="from-fuchsia-500 to-purple-500" blobColor="bg-fuchsia-500/15" value={data ? f.compact(data.totalAiVisits) : '—'} label={t('seo.botAnalytics.aiBots.totalAiVisits')} />
        <GradientStatCard icon={Bot} iconGradient="from-indigo-500 to-violet-500" blobColor="bg-indigo-500/15" value={data ? f.number(data.rows.length) : '—'} label={t('seo.botAnalytics.aiBots.distinctBots')} />
        <GradientStatCard icon={Layers} iconGradient="from-amber-500 to-orange-500" blobColor="bg-amber-500/15" value={data ? f.percent(share) : '—'} label={t('seo.botAnalytics.stat.aiShare')} />
      </div>

      <ReportCard title={t('seo.nav.item.aiBots')} description={t('seo.botAnalytics.aiBots.description')} truncated={data?.truncated}>
        {!data ? (
          <ReportPending query={query} skeleton={<SkeletonTable rows={6} columns={4} />} />
        ) : data.rows.length === 0 ? (
          <p className="py-10 text-center text-sm text-muted-foreground">{t('seo.botAnalytics.aiBots.empty')}</p>
        ) : (
          <Table>
            <TableHeader>
              <TableRow>
                <TableHead>{t('seo.botAnalytics.column.bot')}</TableHead>
                <TableHead className="text-end">{t('seo.botAnalytics.column.visits')}</TableHead>
                <TableHead className="text-end">{t('seo.botAnalytics.column.uniquePaths')}</TableHead>
                <TableHead className="text-end">{t('seo.botAnalytics.column.lastSeen')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {data.rows.map((r) => (
                <TableRow key={r.botName}>
                  <TableCell className="font-medium"><span className="flex items-center gap-2"><Sparkles className="h-3.5 w-3.5 text-fuchsia-500" />{r.botName}</span></TableCell>
                  <TableCell className="text-end tabular-nums">{f.compact(r.visits)}</TableCell>
                  <TableCell className="text-end tabular-nums text-muted-foreground">{f.compact(r.uniquePaths)}</TableCell>
                  <TableCell className="text-end text-xs text-muted-foreground">{formatDateTime(r.lastSeen)}</TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        )}
      </ReportCard>
    </div>
  );
}

// ─── Import log dialog (upload + history), shared across all leaves ───

function readFileAsBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => {
      const result = reader.result as string;
      const base64 = result.includes(',') ? result.slice(result.indexOf(',') + 1) : result;
      resolve(base64);
    };
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(file);
  });
}

function ImportLogButton({ workspaceId }: { workspaceId: string }) {
  const { t } = useTranslation();
  const f = useReportFormat();
  const [open, setOpen] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const { data: limitsData } = useBotAnalyticsLimits(workspaceId);
  const importsQuery = useBotImports(workspaceId);
  const uploadLog = useUploadBotLog(workspaceId);
  const deleteImport = useDeleteBotImport(workspaceId);
  const [selectedFile, setSelectedFile] = useState<File | null>(null);

  const maxLines = limitsData?.limits.bot_analytics_max_log_lines ?? 0;
  const imports = importsQuery.data?.imports || [];

  /** What of the file is not in the reports: nothing here means all of it was read. */
  const leftOutNotes = (imp: BotImportSummary): string[] => [
    ...(imp.truncated ? [t('seo.botAnalytics.import.cutAtLimit', { count: f.number(imp.totalLines) })] : []),
    ...(imp.unparsedLines > 0 ? [t('seo.botAnalytics.import.unreadableLines', { count: f.number(imp.unparsedLines) })] : []),
  ];

  const handleUpload = async () => {
    if (!selectedFile) return;
    try {
      const base64Data = await readFileAsBase64(selectedFile);
      const result = await uploadLog.mutateAsync({ filename: selectedFile.name, base64Data });
      const done = t('seo.botAnalytics.import.uploaded', { count: f.number(result.import.matchedBotLines) });
      const leftOut = leftOutNotes(result.import);
      if (leftOut.length > 0) toast.warning(done, { description: leftOut.join(' ') });
      else toast.success(done);
      setSelectedFile(null);
      if (fileInputRef.current) fileInputRef.current.value = '';
    } catch (err) {
      toast.error(botAnalyticsErrorMessage(err, t));
    }
  };

  const handleDelete = async (importId: string) => {
    try {
      await deleteImport.mutateAsync(importId);
    } catch {
      toast.error(t('common.deleteFailed'));
    }
  };

  return (
    <Dialog open={open} onOpenChange={setOpen}>
      <DialogTrigger asChild>
        <Button size="sm" variant="outline" className="h-8 gap-1.5 text-xs">
          <UploadCloud className="h-3.5 w-3.5" />{t('seo.botAnalytics.import.button')}
        </Button>
      </DialogTrigger>
      <DialogContent className="max-w-lg">
        <DialogHeader>
          <DialogTitle>{t('seo.botAnalytics.import.dialogTitle')}</DialogTitle>
        </DialogHeader>
        <div className="flex flex-col gap-4">
          <p className="text-sm text-muted-foreground">{t('seo.botAnalytics.import.dialogDescription')}</p>

          <div className="flex flex-col gap-2">
            <input
              ref={fileInputRef}
              type="file"
              accept=".log,.txt,.jsonl,.json,text/plain,application/json"
              onChange={(e) => setSelectedFile(e.target.files?.[0] || null)}
              className="text-xs file:me-3 file:rounded-md file:border-0 file:bg-muted file:px-3 file:py-1.5 file:text-xs file:font-medium"
            />
            {maxLines !== 0 && (
              <p className="text-[11px] text-muted-foreground">{limitIsUnlimited(limitsData, 'bot_analytics_max_log_lines') ? t('seo.limits.unlimitedHint') : t('seo.botAnalytics.import.maxLinesNote', { count: f.number(maxLines) })}</p>
            )}
          </div>

          <Button onClick={handleUpload} disabled={!selectedFile || uploadLog.isPending} className="self-start gap-1.5">
            <UploadCloud className="h-3.5 w-3.5" />
            {uploadLog.isPending ? t('seo.botAnalytics.import.uploading') : t('seo.botAnalytics.import.upload')}
          </Button>

          <div className="border-t border-border/60 pt-3">
            <h4 className="mb-2 text-xs font-semibold text-muted-foreground">{t('seo.botAnalytics.import.recentImports')}</h4>
            {!importsQuery.data ? (
              <ReadPending query={importsQuery} skeleton={<SkeletonTable rows={2} columns={2} />} />
            ) : imports.length === 0 ? (
              <p className="py-4 text-center text-xs text-muted-foreground">{t('seo.botAnalytics.import.noImports')}</p>
            ) : (
              <div className="flex flex-col gap-1.5">
                {imports.map((imp) => (
                  <div key={imp.id} className="flex items-center gap-2 rounded-lg border border-border/60 px-2.5 py-1.5 text-xs">
                    <FileText className="h-3.5 w-3.5 shrink-0 text-muted-foreground" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate font-medium" title={imp.filename}>{imp.filename}</p>
                      {leftOutNotes(imp).map((note) => <p key={note} className="text-[11px] text-amber-600">{note}</p>)}
                    </div>
                    <span className="shrink-0 tabular-nums text-muted-foreground">{f.compact(imp.matchedBotLines)}</span>
                    <AlertDialog>
                      <AlertDialogTrigger asChild>
                        <Button variant="ghost" size="sm" className="h-6 w-6 shrink-0 p-0 text-muted-foreground hover:text-destructive" aria-label={t('seo.botAnalytics.import.delete')}>
                          <Trash2 className="h-3 w-3" />
                        </Button>
                      </AlertDialogTrigger>
                      <AlertDialogContent>
                        <AlertDialogHeader>
                          <AlertDialogTitle>{t('seo.botAnalytics.import.deleteConfirmTitle')}</AlertDialogTitle>
                          <AlertDialogDescription>{t('seo.botAnalytics.import.deleteConfirmDescription')}</AlertDialogDescription>
                        </AlertDialogHeader>
                        <AlertDialogFooter>
                          <AlertDialogCancel>{t('seo.gsc.disconnectConfirm.cancel')}</AlertDialogCancel>
                          <AlertDialogAction onClick={() => { void handleDelete(imp.id); }}>{t('seo.botAnalytics.import.delete')}</AlertDialogAction>
                        </AlertDialogFooter>
                      </AlertDialogContent>
                    </AlertDialog>
                  </div>
                ))}
              </div>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={() => setOpen(false)}>{t('seo.botAnalytics.import.close')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
