import { useEffect, useRef, useState } from 'react';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { aiAgentApi, type DataSource, type SourceSyncLog } from '@/lib/ai-agent-api';
import { limitLabel } from '@/lib/planLimitLabel';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Card, CardContent } from '@/components/ui/card';
import {
  Select, SelectContent, SelectItem, SelectTrigger, SelectValue,
} from '@/components/ui/select';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle,
} from '@/components/ui/dialog';
import { toast } from '@/hooks/use-toast';
import { useOneAtATime } from '@/hooks/useOneAtATime';
import { apiErrorCode } from './apiErrorCode';
import { lastSyncFailure } from './syncErrorText';
import { syncMessageText, syncStatusText } from './syncLogText';
import { Globe, Plus, RefreshCw, Trash2, Loader2, AlertCircle, Info, ChevronDown, ChevronRight } from 'lucide-react';

type TFn = ReturnType<typeof useTranslation>['t'];
type DataSourceLimits = Awaited<ReturnType<typeof aiAgentApi.getDataSourceLimits>>;
type RefreshInterval = DataSource['refresh_interval'];

const REFRESH_LABEL: Record<RefreshInterval, TranslationKey> = {
  manual: 'aiAgent.webPages.dialog.refreshManual',
  daily: 'aiAgent.webPages.dialog.refreshDaily',
  weekly: 'aiAgent.webPages.dialog.refreshWeekly',
  monthly: 'aiAgent.webPages.dialog.refreshMonthly',
};

function errorText(e: unknown): string | undefined {
  return e instanceof Error ? e.message : undefined;
}

/** Why a website was not added, in words. */
function addErrorText(t: TFn, e: unknown, registeredDomain: string | null): string | undefined {
  const details = (e as { body?: { details?: Record<string, unknown> } } | null)?.body?.details;
  switch (apiErrorCode(e)) {
    case 'domain_not_allowed':
      return registeredDomain
        ? t('aiAgent.webPages.addErrors.otherDomain', { domain: registeredDomain })
        : t('aiAgent.webPages.dialog.baseUrlHintNoDomain');
    case 'source_exists': return t('aiAgent.webPages.addErrors.exists');
    case 'invalid_params': return details && !details.base_url ? errorText(e) : t('aiAgent.webPages.addErrors.invalidUrl');
    case 'invalid_base_url':
    case 'unsupported_protocol': return t('aiAgent.webPages.addErrors.invalidUrl');
    case 'no_workspace_domain': return t('aiAgent.webPages.noDomainBody');
    default: return errorText(e);
  }
}

type LatestJob = { status: string; last_error: string | null } | null;

/** How often a running sync is read again until it ends. */
const SYNC_POLL_MS = 5000;

async function readLatestJob(sourceId: string): Promise<LatestJob> {
  const { items } = await aiAgentApi.getDataSourceJobs(sourceId);
  return items?.[0] ? { status: items[0].status, last_error: items[0].last_error } : null;
}

function isSyncing(source: DataSource, job: LatestJob | undefined): boolean {
  return source.status === 'syncing' || job?.status === 'queued' || job?.status === 'running';
}

/**
 * The workspace site's pages the assistant crawls (website sources under the
 * registered domain). `embedded`: inside the Knowledge Base's web tab, whose
 * hero and tab name the page, so only its one-line description stays.
 */
export default function WebPagesPage({ embedded = false }: { embedded?: boolean }) {
  const { t, dir } = useTranslation();
  const wsId = useCurrentWorkspace()?.id;
  const [items, setItems] = useState<DataSource[]>([]);
  const [domains, setDomains] = useState<Array<{ domain: string; is_primary: boolean; verified: boolean }>>([]);
  const [loading, setLoading] = useState(false);
  const [open, setOpen] = useState(false);
  const [expanded, setExpanded] = useState<string | null>(null);
  const [logs, setLogs] = useState<Record<string, SourceSyncLog[]>>({});
  const [logsFailed, setLogsFailed] = useState<Record<string, boolean>>({});
  const [limits, setLimits] = useState<DataSourceLimits | null>(null);
  const [latestJobs, setLatestJobs] = useState<Record<string, LatestJob>>({});
  // The newest full read: an answer that started before it and comes late is dropped.
  const newestRead = useRef(0);

  async function refresh() {
    if (!wsId) return;
    const read = ++newestRead.current;
    setLoading(true);
    try {
      const [srcs, dom, lim] = await Promise.all([
        aiAgentApi.listDataSources(wsId, 'website'),
        aiAgentApi.getWorkspaceDomains(wsId),
        aiAgentApi.getDataSourceLimits(wsId).catch(() => null),
      ]);
      if (read !== newestRead.current) return;
      setItems(srcs.items || []);
      setDomains(dom.domains || []);
      setLimits(lim);
      // Fetch latest job per source (for retry affordance).
      const sources = srcs.items || [];
      const jobs = await Promise.all(sources.map(async (s) => {
        try { return [s.id, await readLatestJob(s.id)] as const; }
        catch { return [s.id, null] as const; }
      }));
      if (read === newestRead.current) setLatestJobs(Object.fromEntries(jobs));
    } catch (e: unknown) {
      if (read === newestRead.current) toast({ title: t('aiAgent.webPages.loadFailed'), description: errorText(e), variant: 'destructive' });
    } finally { if (read === newestRead.current) setLoading(false); }
  }
  useEffect(() => {
    refresh();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- refresh reads wsId
  }, [wsId]);

  async function readLogs(id: string) {
    try {
      const r = await aiAgentApi.getDataSourceLogs(id);
      setLogs((l) => ({ ...l, [id]: r.items || [] }));
      setLogsFailed((f) => ({ ...f, [id]: false }));
    } catch {
      setLogsFailed((f) => ({ ...f, [id]: true }));
    }
  }

  function expand(id: string) {
    if (expanded === id) { setExpanded(null); return; }
    setExpanded(id);
    void readLogs(id);
  }

  /** The state of the syncs under way, read quietly. A read that fails is made again at the next turn. */
  async function followSyncs() {
    if (!wsId) return;
    const read = newestRead.current;
    const running = items.filter((s) => isSyncing(s, latestJobs[s.id]));
    try {
      // The jobs first: a source read after its job ended carries the outcome.
      const jobs = await Promise.all(running.map(async (s) => [s.id, await readLatestJob(s.id).catch(() => latestJobs[s.id] ?? null)] as const));
      const srcs = await aiAgentApi.listDataSources(wsId, 'website');
      if (read !== newestRead.current) return;
      setLatestJobs((all) => ({ ...all, ...Object.fromEntries(jobs) }));
      setItems(srcs.items || []);
      if (expanded && running.some((s) => s.id === expanded)) await readLogs(expanded);
    } catch { /* the next turn */ }
  }
  const follow = useRef(followSyncs);
  follow.current = followSyncs;
  const syncing = !loading && items.some((s) => isSyncing(s, latestJobs[s.id]));
  useEffect(() => {
    if (!syncing) return;
    let timer: ReturnType<typeof setTimeout>;
    let left = false;
    const next = () => {
      timer = setTimeout(async () => {
        await follow.current();
        if (!left) next();
      }, SYNC_POLL_MS);
    };
    next();
    return () => { left = true; clearTimeout(timer); };
  }, [syncing]);

  /** A crawl the server did not start: over the plan's month, or with the server's own reason. */
  function crawlNotStarted(e: unknown, title: string) {
    const msg = errorText(e) ?? '';
    if (msg.includes('plan_limit_reached')) {
      toast({ title: t('aiAgent.webPages.planLimitReached'), description: t('aiAgent.webPages.planLimitReachedDesc'), variant: 'destructive' });
    } else {
      toast({ title, description: msg, variant: 'destructive' });
    }
  }
  async function sync(s: DataSource) {
    try {
      const r = await aiAgentApi.syncDataSource(s.id);
      toast({ title: r.bypass ? t('aiAgent.webPages.syncQueuedBypass') : t('aiAgent.webPages.syncQueued') });
      refresh();
      if (expanded === s.id) void readLogs(s.id);
    } catch (e: unknown) {
      crawlNotStarted(e, t('aiAgent.webPages.syncFailed'));
    }
  }
  async function retry(s: DataSource) {
    try {
      const r = await aiAgentApi.retryFailedSourceJob(s.id);
      toast({ title: r.reused ? t('aiAgent.webPages.existingJobQueued') : t('aiAgent.webPages.retryQueued') });
      refresh();
      if (expanded === s.id) void readLogs(s.id);
    } catch (e: unknown) {
      // The latest job no longer failed (someone synced meanwhile): show it as it is now.
      if ((errorText(e) ?? '').includes('no_failed_job')) refresh();
      else crawlNotStarted(e, t('aiAgent.webPages.retryFailed'));
    }
  }
  async function setRefreshInterval(s: DataSource, refresh_interval: RefreshInterval) {
    try {
      const { item } = await aiAgentApi.updateDataSource(s.id, { refresh_interval });
      setItems((all) => all.map((other) => (other.id === s.id ? { ...other, refresh_interval: item.refresh_interval } : other)));
      toast({ title: t('aiAgent.webPages.refreshChanged'), description: refresh_interval === 'manual' ? undefined : t('aiAgent.webPages.refreshHint') });
    } catch (e: unknown) {
      toast({ title: t('aiAgent.webPages.refreshChangeFailed'), description: errorText(e), variant: 'destructive' });
    }
  }
  async function remove(s: DataSource) {
    if (!confirm(t('aiAgent.webPages.deleteConfirm', { name: s.name }))) return;
    try { await aiAgentApi.deleteDataSource(s.id); refresh(); }
    catch (e: unknown) { toast({ title: t('aiAgent.webPages.deleteFailed'), description: errorText(e), variant: 'destructive' }); }
  }

  if (!wsId) return null;

  const primaryDomain = domains[0]?.domain || null;

  return (
    <div className="space-y-6" dir={dir}>
      <div className="flex flex-col gap-3 sm:flex-row sm:items-start sm:justify-between sm:gap-4">
        {embedded ? (
          <p className="text-sm text-muted-foreground max-w-2xl">{t('aiAgent.webPages.subtitle')}</p>
        ) : (
          <div>
            <h1 className="text-2xl font-semibold tracking-tight flex items-center gap-2.5">
              <Globe className="h-5 w-5 text-primary" /> {t('aiAgent.webPages.title')}
            </h1>
            <p className="text-sm text-muted-foreground mt-1.5 max-w-2xl">
              {t('aiAgent.webPages.subtitle')}
            </p>
          </div>
        )}
        <Button className="shrink-0 self-start" onClick={() => setOpen(true)} disabled={!primaryDomain}>
          <Plus className="h-4 w-4 me-1.5" /> {t('aiAgent.webPages.addSource')}
        </Button>
      </div>

      <Card className="border-primary/20 bg-primary/5">
        <CardContent className="p-4 flex items-start gap-3 text-sm">
          <Info className="h-5 w-5 text-primary shrink-0 mt-0.5" />
          <p className="text-muted-foreground">{t('aiAgent.webPages.explainer')}</p>
        </CardContent>
      </Card>

      {!primaryDomain && (
        <Card className="border-amber-500/30 bg-amber-500/5">
          <CardContent className="p-4 flex items-start gap-3 text-sm">
            <AlertCircle className="h-5 w-5 text-amber-600 dark:text-amber-400 shrink-0 mt-0.5" />
            <div>
              <p className="font-medium">{t('aiAgent.webPages.noDomainTitle')}</p>
              <p className="text-muted-foreground mt-1">
                {t('aiAgent.webPages.noDomainBody')}
              </p>
            </div>
          </CardContent>
        </Card>
      )}

      {primaryDomain && (
        <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-muted-foreground">
          <span>{t('aiAgent.webPages.registeredDomain')} <span className="font-mono text-foreground" dir="ltr">{primaryDomain}</span></span>
          {limits && (
            <>
              <span>{t('aiAgent.webPages.plan')} <span className="text-foreground">{limits.planName || limits.planSlug || t('aiAgent.webPages.planFree')}</span></span>
              <span>{t('aiAgent.webPages.maxPagesPerSource')} <span className="text-foreground">{limitLabel(limits, 'ai_kb_max_pages', t('aiAgent.kbBuilder.plan.unlimited'))}</span></span>
              <span>{t('aiAgent.webPages.maxDepth')} <span className="text-foreground">{limitLabel(limits, 'ai_kb_max_depth', t('aiAgent.kbBuilder.plan.unlimited'))}</span></span>
              <span>{t('aiAgent.webPages.syncJobsThisMonth')} <span className="text-foreground">{limits.jobs_used_this_month}/{limitLabel(limits, 'ai_kb_jobs_per_month', t('aiAgent.kbBuilder.plan.unlimited'))}</span></span>
              {limits.bypass && (
                <Badge variant="outline" className="text-[10px] border-primary/40 text-primary">{t('aiAgent.webPages.adminBypassActive')}</Badge>
              )}
              {limits.bypass && limits.worker && (
                <span>{t('aiAgent.webPages.worker')} <span className="text-foreground">{limits.worker.inProcess ? t('aiAgent.webPages.workerInProcess') : t('aiAgent.webPages.workerExternal')}{limits.worker.started ? ` · ${t('aiAgent.webPages.workerRunning')}` : ''}</span></span>
              )}
            </>
          )}
        </div>
      )}

      {loading ? (
        <div className="flex justify-center py-10"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
      ) : items.length === 0 ? (
        <Card>
          <CardContent className="p-8 text-center space-y-3">
            <div className="mx-auto h-14 w-14 rounded-full bg-primary/10 text-primary flex items-center justify-center">
              <Globe className="h-7 w-7" />
            </div>
            <h2 className="text-lg font-medium">{t('aiAgent.webPages.emptyTitle')}</h2>
            <p className="text-sm text-muted-foreground max-w-md mx-auto">
              {t('aiAgent.webPages.emptyBody')}
            </p>
          </CardContent>
        </Card>
      ) : (
        <div className="space-y-2">
          {items.map((s) => (
            <Card key={s.id}>
              <CardContent className="p-4">
                <div className="flex items-start gap-3">
                  <button onClick={() => expand(s.id)} aria-expanded={expanded === s.id}
                    aria-label={t('aiAgent.webPages.recentSyncLogs')} title={t('aiAgent.webPages.recentSyncLogs')}
                    className="text-muted-foreground hover:text-foreground mt-1">
                    {expanded === s.id ? <ChevronDown className="h-4 w-4" /> : <ChevronRight className="h-4 w-4" />}
                  </button>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center gap-2 flex-wrap">
                      <span className="font-medium text-sm" data-latin-digits>{s.name}</span>
                      <StatusBadge status={isSyncing(s, latestJobs[s.id]) ? 'syncing' : s.status} t={t} />
                      <RefreshSelect value={s.refresh_interval} onChange={(v) => setRefreshInterval(s, v)}
                        className="h-6 w-auto gap-1 rounded-full px-2 text-[10px] font-semibold" />
                    </div>
                    {s.base_url && (
                      <a href={s.base_url} target="_blank" rel="noreferrer" dir="ltr"
                         className="text-xs text-muted-foreground hover:text-foreground font-mono break-all">
                        {s.base_url}
                      </a>
                    )}
                    <div className="text-[11px] text-muted-foreground mt-1.5 flex gap-3 flex-wrap">
                      <span>{t('aiAgent.webPages.depthLabel', { n: s.crawl_depth })}</span>
                      <span>{t('aiAgent.webPages.maxPagesLabel', { n: s.max_pages })}</span>
                      <span>{s.last_synced_at ? t('aiAgent.webPages.lastSynced', { date: new Date(s.last_synced_at).toLocaleString() }) : t('aiAgent.webPages.neverSynced')}</span>
                    </div>
                    {lastSyncFailure(t, s) && (
                      <p className="text-xs text-destructive mt-1 break-words">⚠ {lastSyncFailure(t, s)}</p>
                    )}
                  </div>
                  <div className="flex items-center gap-1 shrink-0">
                    {latestJobs[s.id]?.status === 'failed' && (
                      <Button variant="outline" size="sm" onClick={() => retry(s)}>
                        {t('aiAgent.webPages.retrySync')}
                      </Button>
                    )}
                    <Button variant="ghost" size="sm" onClick={() => sync(s)} disabled={isSyncing(s, latestJobs[s.id])}
                      aria-label={t('aiAgent.webPages.syncNow')} title={t('aiAgent.webPages.syncNow')}>
                      <RefreshCw className={`h-4 w-4 ${isSyncing(s, latestJobs[s.id]) ? 'animate-spin' : ''}`} />
                    </Button>
                    <Button variant="ghost" size="icon" onClick={() => remove(s)}
                      aria-label={t('aiAgent.webPages.deleteSource')} title={t('aiAgent.webPages.deleteSource')}>
                      <Trash2 className="h-4 w-4 text-destructive" />
                    </Button>
                  </div>
                </div>

                {expanded === s.id && (
                  <div className="mt-4 ms-7 border-t pt-3">
                    <p className="text-xs font-medium text-muted-foreground mb-2">{t('aiAgent.webPages.recentSyncLogs')}</p>
                    {logsFailed[s.id] ? (
                      <div role="alert" className="flex items-center gap-2 text-xs text-destructive">
                        {t('aiAgent.webPages.logsFailed')}
                        <Button variant="outline" size="sm" className="h-6 text-xs" onClick={() => readLogs(s.id)}>{t('common.retry')}</Button>
                      </div>
                    ) : !logs[s.id] ? (
                      <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" />
                    ) : logs[s.id].length === 0 ? (
                      <p className="text-xs text-muted-foreground">{t('aiAgent.webPages.noLogsYet')}</p>
                    ) : (
                      <div className="space-y-1.5">
                        {logs[s.id].map((l) => (
                          <div key={l.id} className="text-xs flex flex-wrap gap-x-3 gap-y-1 items-start">
                            <Badge variant="outline" className="text-[10px]">{syncStatusText(t, l.status)}</Badge>
                            <span className="text-muted-foreground tabular-nums">
                              {new Date(l.created_at).toLocaleString()}
                            </span>
                            <span className="flex-1 min-w-0 break-words">{syncMessageText(t, l.message)}</span>
                            {l.pages_found > 0 && <span className="text-muted-foreground">{t('aiAgent.webPages.pagesFound', { n: l.pages_found })}</span>}
                            {l.chunks_created > 0 && <span className="text-muted-foreground">{t('aiAgent.webPages.chunksCreated', { n: l.chunks_created })}</span>}
                            {l.errors > 0 && <span className="text-destructive">{t('aiAgent.webPages.errorsCount', { n: l.errors })}</span>}
                          </div>
                        ))}
                      </div>
                    )}
                  </div>
                )}
              </CardContent>
            </Card>
          ))}
        </div>
      )}

      <NewWebsiteDialog open={open} onOpenChange={setOpen} workspaceId={wsId}
        registeredDomain={primaryDomain} onCreated={() => { setOpen(false); refresh(); }} />
    </div>
  );
}

/** When a website source is synced again: by hand only, or on its own every day, week or month. */
function RefreshSelect({ value, onChange, className }: {
  value: RefreshInterval; onChange: (v: RefreshInterval) => void; className?: string;
}) {
  const { t } = useTranslation();
  return (
    <Select value={value} onValueChange={(v) => onChange(v as RefreshInterval)}>
      <SelectTrigger className={className} aria-label={t('aiAgent.webPages.dialog.refresh')}><SelectValue /></SelectTrigger>
      <SelectContent>
        {(Object.keys(REFRESH_LABEL) as RefreshInterval[]).map((v) => (
          <SelectItem key={v} value={v}>{t(REFRESH_LABEL[v])}</SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

function StatusBadge({ status, t }: { status: DataSource['status']; t: TFn }) {
  const cls = status === 'active' ? 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-400 border-emerald-500/20'
    : status === 'syncing' ? 'bg-primary/10 text-primary border-primary/20'
    : status === 'failed' ? 'bg-destructive/10 text-destructive border-destructive/20'
    : status === 'paused' ? 'bg-muted text-muted-foreground' : 'bg-muted text-muted-foreground';
  const label = t(`aiAgent.webPages.status.${status}` as TranslationKey);
  return <Badge variant="outline" className={`text-[10px] ${cls}`}>{label}</Badge>;
}

function NewWebsiteDialog({
  open, onOpenChange, workspaceId, registeredDomain, onCreated,
}: {
  open: boolean; onOpenChange: (b: boolean) => void; workspaceId: string;
  registeredDomain: string | null; onCreated: () => void;
}) {
  const { t } = useTranslation();
  const [form, setForm] = useState({
    base_url: '', crawl_depth: 2, max_pages: 50,
    refresh_interval: 'manual' as RefreshInterval,
  });
  const { busy: saving, run } = useOneAtATime();

  useEffect(() => {
    if (registeredDomain) {
      const clean = registeredDomain.replace(/^https?:\/\//, '');
      setForm((f) => ({ ...f, base_url: `https://${clean}` }));
    }
  }, [registeredDomain, open]);

  const save = () => run(async () => {
    try {
      const { sync } = await aiAgentApi.createWebsiteSource({ workspaceId, ...form });
      if (!sync || sync.ok) {
        toast({ title: t('aiAgent.webPages.added'), description: sync ? t('aiAgent.webPages.addedReading') : undefined });
      } else {
        toast({
          title: t('aiAgent.webPages.addedNotRead'),
          description: sync.error === 'plan_limit_reached' ? t('aiAgent.webPages.planLimitReachedDesc') : t('aiAgent.webPages.addedNotReadDesc'),
          variant: 'destructive',
        });
      }
      onCreated();
    } catch (e: unknown) {
      toast({ title: t('aiAgent.webPages.addFailed'), description: addErrorText(t, e, registeredDomain), variant: 'destructive' });
    }
  });

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{t('aiAgent.webPages.dialog.title')}</DialogTitle>
        </DialogHeader>
        <div className="space-y-4">
          <div className="space-y-1.5">
            <Label>{t('aiAgent.webPages.dialog.baseUrlLabel')}</Label>
            <Input value={form.base_url} onChange={(e) => setForm((f) => ({ ...f, base_url: e.target.value }))}
              placeholder="https://yourdomain.com" dir="ltr" />
            <p className="text-[11px] text-muted-foreground">
              {registeredDomain
                ? t('aiAgent.webPages.dialog.baseUrlHintWithDomain', { domain: registeredDomain })
                : t('aiAgent.webPages.dialog.baseUrlHintNoDomain')}
            </p>
          </div>
          <div className="grid grid-cols-3 gap-3">
            <div className="space-y-1.5">
              <Label>{t('aiAgent.webPages.dialog.crawlDepth')}</Label>
              <Input type="number" min={1} max={5} value={form.crawl_depth}
                onChange={(e) => setForm((f) => ({ ...f, crawl_depth: parseInt(e.target.value || '2', 10) }))} />
            </div>
            <div className="space-y-1.5">
              <Label>{t('aiAgent.webPages.dialog.maxPages')}</Label>
              <Input type="number" min={1} max={500} value={form.max_pages}
                onChange={(e) => setForm((f) => ({ ...f, max_pages: parseInt(e.target.value || '50', 10) }))} />
            </div>
            <div className="space-y-1.5">
              <Label>{t('aiAgent.webPages.dialog.refresh')}</Label>
              <RefreshSelect value={form.refresh_interval} onChange={(v) => setForm((f) => ({ ...f, refresh_interval: v }))} />
            </div>
          </div>
          {form.refresh_interval !== 'manual' && (
            <p className="text-[11px] text-muted-foreground">{t('aiAgent.webPages.refreshHint')}</p>
          )}
        </div>
        <DialogFooter>
          <Button variant="ghost" onClick={() => onOpenChange(false)}>{t('aiAgent.webPages.dialog.cancel')}</Button>
          <Button onClick={save} disabled={saving}>
            {saving && <Loader2 className="h-4 w-4 me-1.5 animate-spin" />} {t('aiAgent.webPages.dialog.addSource')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
