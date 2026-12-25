/**
 * Super Admin — platform audit trail.
 *
 * The previous version dumped raw UUIDs and unfiltered rows. This surface is
 * the change trail an operator actually investigates with: filters (free text,
 * action, entity, date range), server-side pagination, resolved actor identity
 * and workspace name, and an expandable before/after diff per row.
 */
import { Fragment, useMemo, useState } from 'react';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Input } from '@/components/ui/input';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { useAdminAuditLogs, type AdminAuditLogRow } from '@/hooks/useAdmin';
import { formatDateTime } from '@/lib/date';
import { useTranslation } from '@/i18n';
import { toAsciiDigits } from '@/lib/asciiDigits';
import { trailActionWords, trailCodesFor, trailEntityWords, trailOptions, trailRequest } from '@/lib/adminTrailWords';
import { ChevronDown, ChevronLeft, ChevronRight, RotateCcw, Search, FileText, History, Filter, ListChecks, Activity } from 'lucide-react';
import { AdminPageHeader, AdminPanel, StatTile, StatusPill } from '@/components/admin/AdminUi';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { SkeletonTable } from '@/components/common/Skeletons';

const PAGE_SIZE = 25;
const ALL = '__all__';
const NO_SEARCH = { search: '', searchActions: '', searchEntityTypes: '' };

/** create/update/delete/other → semantic badge tone. Never a raw enum. */
function actionTone(action: string): string {
  const a = action.toLowerCase();
  if (/(create|insert|add|grant|bootstrap|invite)/.test(a)) return 'bg-emerald-500/10 text-emerald-600 border-emerald-500/20';
  if (/(delete|remove|purge|revoke|block|reset)/.test(a)) return 'bg-destructive/10 text-destructive border-destructive/20';
  if (/(update|change|edit|set|assign|restore)/.test(a)) return 'bg-blue-500/10 text-blue-600 border-blue-500/20';
  return 'bg-muted text-muted-foreground border-border';
}

function DiffBlock({ label, value }: { label: string; value: unknown }) {
  if (value === null || value === undefined) return null;
  return (
    <div className="min-w-0 flex-1">
      <p className="text-xs font-medium text-muted-foreground mb-1">{label}</p>
      <pre className="text-xs bg-muted/50 rounded-md p-3 overflow-x-auto max-h-56 text-foreground/90" dir="ltr">
        {JSON.stringify(value, null, 2)}
      </pre>
    </div>
  );
}

/** A row that only says what was sent: the names of the fields, and the request for whoever looks closer. */
function RequestBlock({ sent }: { sent: NonNullable<ReturnType<typeof trailRequest>> }) {
  const { t } = useTranslation();
  return (
    <div className="min-w-0 flex-1 space-y-3 text-xs">
      {sent.fields.length > 0 && (
        <div>
          <p className="mb-1 font-medium text-muted-foreground">{t('adminPages.auditSupport.audit.trail.fields')}</p>
          <div className="flex flex-wrap gap-1" dir="ltr">
            {sent.fields.map((f) => <Badge key={f} variant="outline" className="font-mono text-[11px] font-normal">{f}</Badge>)}
          </div>
        </div>
      )}
      <div>
        <p className="mb-1 font-medium text-muted-foreground">{t('adminPages.auditSupport.audit.trail.request')}</p>
        <p className="font-mono text-[11px] text-muted-foreground [overflow-wrap:anywhere]" dir="ltr">
          {[sent.request, ...sent.ids.map(([k, id]) => `${k}: ${id}`)].join(' · ')}
        </p>
      </div>
    </div>
  );
}

/** The instant a chosen day starts here, `addDays` days later ('' stays ''). */
function dayStart(day: string, addDays = 0): string {
  if (!day) return '';
  const [y, m, d] = day.split('-').map(Number);
  const at = new Date(y, m - 1, d + addDays);
  return Number.isNaN(at.getTime()) ? '' : at.toISOString();
}

export default function AdminAuditLogsPage() {
  const { t } = useTranslation();
  const [page, setPage] = useState(0);
  // What was typed, and the rows' own names whose words here hold it.
  const [{ search, searchActions, searchEntityTypes }, setSearch] = useState(NO_SEARCH);
  const [searchInput, setSearchInput] = useState('');
  const [action, setAction] = useState('');
  const [entityType, setEntityType] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [expanded, setExpanded] = useState<string | null>(null);

  const { data, isLoading, isFetching, isError, refetch } = useAdminAuditLogs({
    limit: PAGE_SIZE, offset: page * PAGE_SIZE, search, searchActions, searchEntityTypes, action, entityType,
    // Both chosen days are part of the range, in this browser's time zone.
    from: dayStart(from), to: dayStart(to, 1),
  });

  // Rows that were not read are not an empty trail.
  const failed = isError && !data;
  const logs = useMemo(() => data?.logs ?? [], [data?.logs]);
  const total = data?.total ?? 0;
  const actionOptions = useMemo(() => trailOptions(data?.facets.actions ?? [], (a) => trailActionWords(t, a)), [data?.facets.actions, t]);
  const entityOptions = useMemo(() => trailOptions(data?.facets.entityTypes ?? [], (e) => trailEntityWords(t, e)), [data?.facets.entityTypes, t]);
  const pageCount = Math.max(1, Math.ceil(total / PAGE_SIZE));
  const hasFilters = !!(search || action || entityType || from || to);

  const summary = useMemo(() => {
    const byAction = new Map<string, number>();
    for (const l of logs) byAction.set(l.action, (byAction.get(l.action) || 0) + 1);
    return [...byAction.entries()].sort((a, b) => b[1] - a[1]).slice(0, 4);
  }, [logs]);

  // Leaving the box with the search it already shows keeps the page.
  const applySearch = () => {
    const next = toAsciiDigits(searchInput).trim();
    if (next === search) return;
    setSearch({
      search: next,
      searchActions: trailCodesFor(next, actionOptions).join(','),
      searchEntityTypes: trailCodesFor(next, entityOptions).join(','),
    });
    setPage(0);
  };
  const reset = () => {
    setSearch(NO_SEARCH); setSearchInput(''); setAction(''); setEntityType(''); setFrom(''); setTo(''); setPage(0);
  };

  const pageLabel = t('admin.audit.pageOf', { current: page + 1, total: pageCount });

  return (
    <div className="space-y-6">
      <AdminPageHeader
        icon={History}
        title={t('admin.audit.title')}
        description={t('admin.audit.subtitle')}
        meta={failed ? undefined : <StatusPill tone="neutral">{t('admin.audit.resultCount', { count: total })}</StatusPill>}
      />

      <div className="grid grid-cols-2 gap-3 xl:grid-cols-4">
        <StatTile icon={ListChecks} label={t('admin.audit.title')} value={failed ? '—' : total.toLocaleString()} loading={isLoading} />
        <StatTile icon={FileText} tone="sky" label={t('adminPages.auditSupport.audit.onPage')} value={failed ? '—' : logs.length.toLocaleString()} loading={isLoading} />
        <StatTile icon={Activity} tone="violet" label={t('adminPages.auditSupport.audit.page')} value={failed ? '—' : `${page + 1} / ${pageCount}`} loading={isLoading} />
        <StatTile
          icon={Filter}
          tone={hasFilters ? 'warning' : 'neutral'}
          label={t('adminPages.auditSupport.audit.filtersTitle')}
          value={[search, action, entityType, from, to].filter(Boolean).length}
        />
      </div>

      <AdminPanel
        icon={Filter}
        title={t('adminPages.auditSupport.audit.filtersTitle')}
        description={t('adminPages.auditSupport.audit.filtersHint')}
        action={(
          <Button variant="outline" size="sm" onClick={reset} disabled={!hasFilters} title={t('admin.audit.filters.reset')}>
            <RotateCcw className="me-1.5 h-4 w-4" />
            {t('admin.audit.filters.reset')}
          </Button>
        )}
      >
        <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-6">
          <div className="flex gap-2 sm:col-span-2" role="search">
            <Input
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              onKeyDown={(e) => e.key === 'Enter' && applySearch()}
              onBlur={applySearch}
              placeholder={t('admin.audit.searchPlaceholder')}
              className="min-w-0 flex-1"
            />
            <Button variant="outline" size="icon" className="h-10 w-10 shrink-0" onClick={applySearch} aria-label={t('admin.audit.searchGo')} title={t('admin.audit.searchGo')}>
              <Search className="h-4 w-4" />
            </Button>
          </div>

          <Select value={action || ALL} onValueChange={(v) => { setAction(v === ALL ? '' : v); setPage(0); }}>
            <SelectTrigger aria-label={t('admin.audit.filters.action')}><SelectValue placeholder={t('admin.audit.filters.action')} /></SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={ALL}>{t('admin.audit.filters.allActions')}</SelectItem>
              {actionOptions.map(({ words, codes }) => (
                <SelectItem key={words} value={codes.join(',')}>{words}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <Select value={entityType || ALL} onValueChange={(v) => { setEntityType(v === ALL ? '' : v); setPage(0); }}>
            <SelectTrigger aria-label={t('admin.audit.filters.entity')}><SelectValue placeholder={t('admin.audit.filters.entity')} /></SelectTrigger>
            <SelectContent className="max-h-72">
              <SelectItem value={ALL}>{t('admin.audit.filters.allEntities')}</SelectItem>
              {entityOptions.map(({ words, codes }) => (
                <SelectItem key={words} value={codes.join(',')}>{words}</SelectItem>
              ))}
            </SelectContent>
          </Select>

          <label className="grid min-w-0 gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t('admin.audit.filters.from')}</span>
            <Input type="date" value={from} onChange={(e) => { setFrom(e.target.value); setPage(0); }} aria-label={t('admin.audit.filters.from')} />
          </label>
          <label className="grid min-w-0 gap-1">
            <span className="text-[11px] font-medium text-muted-foreground">{t('admin.audit.filters.to')}</span>
            <Input type="date" value={to} onChange={(e) => { setTo(e.target.value); setPage(0); }} aria-label={t('admin.audit.filters.to')} />
          </label>
        </div>
        {summary.length > 0 && (
          <div className="mt-4 flex flex-wrap items-center gap-1.5 border-t pt-3">
            {summary.map(([a, n]) => (
              <Badge key={a} variant="outline" className={`text-xs ${actionTone(a)}`}>
                {trailActionWords(t, a)} · {n}
              </Badge>
            ))}
          </div>
        )}
      </AdminPanel>

      <AdminPanel
        flush
        icon={History}
        tone="violet"
        title={t('adminPages.auditSupport.audit.listTitle')}
        description={t('adminPages.auditSupport.audit.listHint')}
        action={isFetching && !isLoading ? <span className="text-xs text-muted-foreground">…</span> : undefined}
        footer={failed ? undefined : (
          <div className="flex flex-wrap items-center justify-between gap-2 text-sm">
            <span className="text-muted-foreground">{t('admin.audit.resultCount', { count: total })}</span>
            <div className="flex items-center gap-2">
              <Button variant="outline" size="sm" disabled={page === 0} aria-label={t('admin.simpleBilling.common.prev')} onClick={() => setPage((p) => Math.max(0, p - 1))}>
                <ChevronRight className="hidden h-4 w-4 rtl:block" /><ChevronLeft className="h-4 w-4 rtl:hidden" />
              </Button>
              <span className="whitespace-nowrap text-muted-foreground">{pageLabel}</span>
              <Button variant="outline" size="sm" disabled={page + 1 >= pageCount} aria-label={t('common.next')} onClick={() => setPage((p) => p + 1)}>
                <ChevronLeft className="hidden h-4 w-4 rtl:block" /><ChevronRight className="h-4 w-4 rtl:hidden" />
              </Button>
            </div>
          </div>
        )}
      >
        {isLoading ? (
          <div className="p-4"><SkeletonTable rows={8} columns={6} /></div>
        ) : failed ? (
          <div className="p-4"><LoadFailed onRetry={() => void refetch()} /></div>
        ) : (
          <Table className="admin-table-cards">
            <TableHeader>
              <TableRow>
                <TableHead className="w-[170px]">{t('admin.common.time')}</TableHead>
                <TableHead>{t('admin.common.action')}</TableHead>
                <TableHead>{t('admin.audit.entity')}</TableHead>
                <TableHead>{t('admin.common.user')}</TableHead>
                <TableHead>{t('admin.audit.columns.workspace')}</TableHead>
                <TableHead className="w-[120px]">{t('admin.audit.columns.ip')}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.length === 0 && (
                <TableRow>
                  <TableCell colSpan={7} className="py-12 text-center text-muted-foreground">
                    <FileText className="mx-auto mb-2 h-6 w-6 opacity-60" />
                    {t('admin.audit.empty')}
                  </TableCell>
                </TableRow>
              )}
              {logs.map((l: AdminAuditLogRow) => {
                const open = expanded === l.id;
                const hasDiff = !!(l.old_value || l.new_value);
                const sent = trailRequest(l.new_value);
                return (
                  <Fragment key={l.id}>
                    <TableRow
                      className="cursor-pointer hover:bg-muted/50"
                      aria-expanded={hasDiff ? open : undefined}
                      onClick={() => setExpanded(open ? null : l.id)}
                    >
                      <TableCell data-label={t('admin.common.time')} className="whitespace-nowrap text-xs text-muted-foreground">
                        {formatDateTime(l.created_at, { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                      </TableCell>
                      <TableCell data-primary>
                        <span className="flex w-full items-center justify-between gap-2">
                          <Badge variant="outline" className={`whitespace-nowrap text-xs ${actionTone(l.action)}`}>{trailActionWords(t, l.action)}</Badge>
                          {hasDiff && <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform md:hidden ${open ? 'rotate-180' : ''}`} />}
                        </span>
                      </TableCell>
                      <TableCell data-label={t('admin.audit.entity')} className="text-sm text-foreground/90">
                        <span className="flex flex-col items-end md:items-start">
                          <span>{trailEntityWords(t, l.entity_type)}</span>
                          {l.entity_id && <span className="font-mono text-[11px] text-muted-foreground" dir="ltr">{l.entity_id.slice(0, 8)}</span>}
                        </span>
                      </TableCell>
                      <TableCell data-label={t('admin.common.user')} className="text-sm">
                        <span className="flex min-w-0 flex-col items-end md:items-start">
                          {l.actor_email ? (
                            <span className="text-foreground max-md:[overflow-wrap:anywhere]" dir="ltr">{l.actor_email}</span>
                          ) : (
                            <span className="font-mono text-xs text-muted-foreground" dir="ltr">{l.user_id?.slice(0, 8) ?? '—'}</span>
                          )}
                          {l.actor_name && <span className="text-[11px] text-muted-foreground">{l.actor_name}</span>}
                        </span>
                      </TableCell>
                      <TableCell data-label={t('admin.audit.columns.workspace')} className="text-sm text-foreground/80">
                        {l.workspace_name || (l.workspace_id ? <span className="font-mono text-xs text-muted-foreground" dir="ltr">{l.workspace_id.slice(0, 8)}</span> : '—')}
                      </TableCell>
                      <TableCell data-label={t('admin.audit.columns.ip')} className="text-xs text-muted-foreground">
                        <bdi dir="ltr" className="font-mono">{l.ip_address || '—'}</bdi>
                      </TableCell>
                      <TableCell data-card-hidden>
                        {hasDiff && <ChevronDown className={`h-4 w-4 text-muted-foreground transition-transform ${open ? 'rotate-180' : ''}`} />}
                      </TableCell>
                    </TableRow>
                    {open && hasDiff && (
                      <TableRow className="bg-muted/20 hover:bg-muted/20">
                        <TableCell colSpan={7}>
                          <div className="flex min-w-0 flex-col gap-4 py-2 md:flex-row">
                            {sent ? <RequestBlock sent={sent} /> : (
                              <>
                                <DiffBlock label={t('admin.audit.before')} value={l.old_value} />
                                <DiffBlock label={t('admin.audit.after')} value={l.new_value} />
                              </>
                            )}
                          </div>
                        </TableCell>
                      </TableRow>
                    )}
                  </Fragment>
                );
              })}
            </TableBody>
          </Table>
        )}
      </AdminPanel>
    </div>
  );
}
