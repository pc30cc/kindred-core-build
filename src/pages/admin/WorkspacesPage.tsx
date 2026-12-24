/**
 * Super Admin → Workspaces.
 *
 * The list: summary cards that are also the owner-phone filter, one search
 * ("/" focuses it), the server's sorts, a table with each workspace's logo,
 * its owner (photo, name, email), owner phone, activity and age, and real
 * pagination. Its state lives in the address, so going back from a
 * workspace or reloading keeps it.
 *
 * A workspace (?id=<uuid>, as Finance links it): one header (logo, name,
 * slug, status, owner, the everyday actions, the rest in "More"), key
 * figures, then tabs: Overview (owner, branding, widget, identifiers),
 * Members (with their photos; a member opens their details), Billing and
 * Owner phone. Deleting asks for the slug.
 */
import { useState, useDeferredValue, useCallback, useEffect, useRef } from 'react';
import type { ElementType, ReactNode } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { useSearchParams, Link } from 'react-router-dom';
import { useTranslation, type TranslationKey } from '@/i18n';
import { Card, CardContent } from '@/components/ui/card';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  useAdminWorkspaces, useAdminWorkspaceCount,
  useAdminWorkspaceDetail, useAdminDeleteWorkspace, useAdminUserDetail,
  useAdminWorkspaceDeletion, useAdminRetryWorkspaceDeletion,
} from '@/hooks/useAdmin';
import { useRoleLabel } from '@/hooks/useRoleLabel';
import type { AdminPhoneStatusFilter, AdminWorkspaceRow } from '@/hooks/useAdmin';
import { PhoneStatusCell } from '@/features/phone-verification/PhoneStatusCell';
import { AdminPhoneVerificationCard } from '@/features/phone-verification/AdminPhoneVerificationCard';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { copyText } from '@/lib/clipboard';
import { formatRelative } from '@/lib/date';
import WorkspaceBillingSummary from '@/components/admin/WorkspaceBillingSummary';
import { LoadFailed } from '@/components/admin/LoadFailed';
import { Field, HeaderFigure, Section, StatusPill, SummaryCard, type Tone } from '@/components/admin/AdminUi';
import { OperatorAvatar } from '@/components/ui/operator-avatar';
import { WorkspaceMark } from '@/components/ui/workspace-mark';
import {
  Building2, Users, MessageSquare, BookUser, Trash2,
  Globe, Palette, Bot, Loader2, ArrowLeft, Mail, Calendar, MapPin, Copy, Search, X,
  ChevronLeft, ChevronRight, ArrowUpDown, SearchX, MoreHorizontal, ShieldCheck, AlertTriangle,
  PhoneOff, Fingerprint, ExternalLink, UserRound, Network, CheckCircle2, XCircle,
} from 'lucide-react';

type AdminWorkspaceDetail = NonNullable<ReturnType<typeof useAdminWorkspaceDetail>['data']>;
type WorkspaceMember = AdminWorkspaceDetail['members'][number];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZES = [10, 20, 30, 50, 100];
/** The sorts the server accepts (server/routes/adminManagement.ts). */
const SORTS = ['newest', 'oldest', 'name_asc'] as const;
const PHONE_FILTERS: { value: AdminPhoneStatusFilter; key: TranslationKey; icon: ElementType; tone: Tone }[] = [
  { value: 'all', key: 'admin.workspacesPage.ui.statAll', icon: Building2, tone: 'info' },
  { value: 'verified', key: 'admin.workspacesPage.ui.statOwnerVerified', icon: ShieldCheck, tone: 'success' },
  { value: 'unverified', key: 'admin.workspacesPage.ui.statOwnerUnverified', icon: AlertTriangle, tone: 'warning' },
  { value: 'no_phone', key: 'admin.workspacesPage.ui.statOwnerNoPhone', icon: PhoneOff, tone: 'neutral' },
];

/** The language's own name, as the panel's switcher shows it. */
function localeName(loc: string | null | undefined): string | null {
  if (!loc) return null;
  return loc === 'fa' ? 'فارسی' : loc === 'tr' ? 'Türkçe' : loc === 'en' ? 'English' : loc;
}

function useCopy() {
  const { t } = useTranslation();
  return async (text: string) => {
    if (await copyText(text)) toast.success(t('admin.workspacesPage.member.copied'));
    else toast.error(t('common.copyFailed'));
  };
}

/** A date in the admin's language (Persian digits and calendar in fa). */
function formatDate(value: string | Date, locale: string, includeTime = false) {
  const dateLocale = locale === 'fa' ? 'fa-IR' : locale === 'tr' ? 'tr-TR' : 'en-US';
  return new Intl.DateTimeFormat(dateLocale, includeTime
    ? { year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' }
    : { year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(value));
}

export default function AdminWorkspacesPage() {
  const { t, dir } = useTranslation();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchRef = useRef<HTMLInputElement>(null);

  // The list's state lives in the address (q, phone, sort, page, size).
  const search = searchParams.get('q') ?? '';
  const phoneParam = searchParams.get('phone');
  const phoneFilter: AdminPhoneStatusFilter = PHONE_FILTERS.some(f => f.value === phoneParam)
    ? (phoneParam as AdminPhoneStatusFilter) : 'all';
  const sortParam = searchParams.get('sort');
  const sort = (SORTS as readonly string[]).includes(sortParam ?? '') ? (sortParam as string) : 'newest';
  const sizeParam = Number(searchParams.get('size'));
  const limit = PAGE_SIZES.includes(sizeParam) ? sizeParam : 30;
  const page = Math.max(0, Math.floor(Number(searchParams.get('page')) || 1) - 1);
  const deferredSearch = useDeferredValue(search);

  /** Change the list's state; anything but the page goes back to page 1. */
  const update = useCallback((patch: Record<string, string | null>) => {
    setSearchParams(prev => {
      const next = new URLSearchParams(prev);
      for (const [k, v] of Object.entries(patch)) {
        if (v === null || v === '') next.delete(k);
        else next.set(k, v);
      }
      if (!('page' in patch)) next.delete('page');
      return next;
    }, { replace: true });
  }, [setSearchParams]);
  const setPage = (n: number) => update({ page: n > 0 ? String(n + 1) : null });

  // Deep link: /admin/workspaces?id=<uuid> opens a workspace (Finance links
  // it). An invalid value is ignored and never triggers a fetch.
  const rawIdParam = searchParams.get('id');
  const selectedId = rawIdParam && UUID_RE.test(rawIdParam) ? rawIdParam : null;
  const setSelectedId = useCallback((id: string | null) => {
    const next = new URLSearchParams(searchParams);
    if (id) next.set('id', id);
    else next.delete('id');
    setSearchParams(next);
  }, [searchParams, setSearchParams]);

  // "/" jumps to the search.
  useEffect(() => {
    if (selectedId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedId]);

  // Server-side filtering — filtering after pagination would silently drop rows.
  const { data: workspaces, isLoading, isFetching, isError: listFailed, refetch: readList } = useAdminWorkspaces(limit, page * limit, deferredSearch, sort, phoneFilter);
  const allCount = useAdminWorkspaceCount(deferredSearch, 'all');
  const verifiedCount = useAdminWorkspaceCount(deferredSearch, 'verified');
  const unverifiedCount = useAdminWorkspaceCount(deferredSearch, 'unverified');
  const noPhoneCount = useAdminWorkspaceCount(deferredSearch, 'no_phone');
  /** Not here yet is `undefined`; could not be read is `null`, a dash. */
  const figure = (q: { data?: number; isError: boolean }) => q.data ?? (q.isError ? null : undefined);
  const countAll = allCount.data;
  const counts: Record<AdminPhoneStatusFilter, number | null | undefined> = {
    all: figure(allCount), verified: figure(verifiedCount), unverified: figure(unverifiedCount), no_phone: figure(noPhoneCount),
  };
  // Without the total the rows still page: a full page may have a next one.
  const total = counts[phoneFilter] ?? null;
  const rowCount = workspaces?.length;
  const totalPages = total === null ? '—' : Math.max(1, Math.ceil(total / limit));
  const hasNextPage = total === null ? rowCount === limit : (page + 1) * limit < total;
  const from = total === 0 || rowCount === 0 ? 0 : total === null && !rowCount ? '—' : page * limit + 1;
  const to = total === null ? (rowCount === undefined ? '—' : page * limit + rowCount) : Math.min(total, (page + 1) * limit);
  const filtered = search.trim() !== '' || phoneFilter !== 'all';
  const clearFilters = () => update({ q: null, phone: null });

  const [deleteTarget, setDeleteTarget] = useState<{ id: string; name: string; slug: string } | null>(null);
  const { data: detail, isLoading: detailLoading, isError: detailFailed, refetch: readDetail } = useAdminWorkspaceDetail(selectedId);
  const deleteMutation = useAdminDeleteWorkspace();

  const handleDelete = async () => {
    if (!deleteTarget) return;
    try {
      await deleteMutation.mutateAsync(deleteTarget.id);
      // Only queued: the workspace's page follows it to its end.
      toast.success(t('admin.workspacesPage.ui.deletionStarted'));
      setDeleteTarget(null);
    } catch (err) {
      // An earlier deletion failed for good: its page has the reason and the retry.
      if ((err as { body?: { retry_endpoint?: string } } | null)?.body?.retry_endpoint) {
        toast.error(t('admin.workspacesPage.ui.deletionFailed'));
        setSelectedId(deleteTarget.id);
        setDeleteTarget(null);
        return;
      }
      toast.error((err instanceof Error && err.message) || t('admin.workspacesPage.deleteFailed'));
    }
  };

  const deleteDialog = (
    <DeleteDialog
      target={deleteTarget}
      onClose={() => setDeleteTarget(null)}
      onDelete={handleDelete}
      isPending={deleteMutation.isPending}
    />
  );

  if (selectedId) {
    return (
      <>
        <WorkspaceDetailView
          detail={detail}
          loading={detailLoading}
          failed={detailFailed}
          onRetry={() => void readDetail()}
          onBack={() => setSelectedId(null)}
          onDelete={(w) => setDeleteTarget(w)}
        />
        {deleteDialog}
      </>
    );
  }

  return (
    <div className="space-y-6" dir={dir}>
      {/* Page header */}
      <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
        <div className="flex items-center gap-3">
          <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-primary/70 text-primary-foreground shadow-sm shadow-primary/30">
            <Building2 className="h-5 w-5" />
          </div>
          <div className="min-w-0">
            <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('admin.workspacesPage.title')}</h1>
            <p className="text-sm text-muted-foreground">{t('admin.workspacesPage.ui.subtitle')}</p>
          </div>
        </div>
        <Button variant="outline" size="sm" className="gap-2 self-start sm:self-auto" asChild>
          <Link to="/admin/widget-bridge"><Network className="h-4 w-4" />{t('widgetBridge.title')}</Link>
        </Button>
      </div>

      {/* Summary: each card is also the owner-phone filter */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="radiogroup" aria-label={t('admin.users.phoneFilter')}>
        {PHONE_FILTERS.map(f => (
          <SummaryCard
            key={f.value}
            label={t(f.key)}
            icon={f.icon}
            tone={f.tone}
            value={counts[f.value]}
            share={f.value === 'all' || !countAll ? null : (counts[f.value] ?? 0) / countAll}
            selected={phoneFilter === f.value}
            onSelect={() => update({ phone: f.value === 'all' ? null : f.value })}
          />
        ))}
      </div>

      <Card className="overflow-hidden shadow-sm">
        {/* Toolbar */}
        <div className="flex flex-col gap-3 border-b bg-muted/20 p-4 sm:flex-row sm:items-center">
          <div className="relative flex-1">
            <Search className="pointer-events-none absolute start-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground" />
            <Input
              ref={searchRef}
              placeholder={t('admin.workspacesPage.search')}
              aria-label={t('admin.workspacesPage.search')}
              value={search}
              onChange={e => update({ q: e.target.value })}
              onKeyDown={e => { if (e.key === 'Escape' && search) { e.preventDefault(); update({ q: null }); } }}
              className="bg-background ps-9 pe-12"
            />
            {search ? (
              <button
                type="button"
                onClick={() => { update({ q: null }); searchRef.current?.focus(); }}
                aria-label={t('admin.workspacesPage.ui.clearSearch')}
                title={t('admin.workspacesPage.ui.clearSearch')}
                className="absolute end-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute end-2.5 top-1/2 hidden h-5 -translate-y-1/2 items-center rounded border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground sm:flex">/</kbd>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isFetching && !isLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />}
            {filtered && (
              <Button variant="ghost" size="sm" className="h-9 gap-1.5 text-muted-foreground" onClick={clearFilters}>
                <X className="h-3.5 w-3.5" /> {t('admin.workspacesPage.ui.clearFilters')}
              </Button>
            )}
            <Select value={sort} onValueChange={v => update({ sort: v === 'newest' ? null : v })}>
              <SelectTrigger className="w-full bg-background sm:w-[170px]" aria-label={t('admin.workspacesPage.sort.label')}>
                <ArrowUpDown className="me-1.5 h-3.5 w-3.5 text-muted-foreground" />
                <SelectValue placeholder={t('admin.workspacesPage.sort.label')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newest">{t('admin.workspacesPage.sort.newest')}</SelectItem>
                <SelectItem value="oldest">{t('admin.workspacesPage.sort.oldest')}</SelectItem>
                <SelectItem value="name_asc">{t('admin.workspacesPage.ui.sortName')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30 hover:bg-muted/30">
                <TableHead>{t('admin.workspacesPage.ui.colWorkspace')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('admin.workspacesPage.columns.owner')}</TableHead>
                <TableHead className="hidden lg:table-cell">{t('admin.users.colOwnerPhone')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('admin.workspacesPage.ui.colActivity')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('admin.workspacesPage.columns.created')}</TableHead>
                <TableHead className="w-10" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {!workspaces && !listFailed && Array.from({ length: 6 }).map((_, i) => (
                <TableRow key={`sk${i}`} className="hover:bg-transparent">
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-10 w-10 rounded-xl" />
                      <div className="space-y-1.5"><Skeleton className="h-3.5 w-32" /><Skeleton className="h-3 w-20" /></div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell"><Skeleton className="h-3.5 w-40" /></TableCell>
                  <TableCell className="hidden lg:table-cell"><Skeleton className="h-5 w-20 rounded-full" /></TableCell>
                  <TableCell className="hidden sm:table-cell"><Skeleton className="h-3.5 w-28" /></TableCell>
                  <TableCell className="hidden md:table-cell"><Skeleton className="h-3.5 w-20" /></TableCell>
                  <TableCell />
                </TableRow>
              ))}
              {listFailed && !workspaces && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6}><LoadFailed onRetry={() => void readList()} /></TableCell>
                </TableRow>
              )}
              {workspaces?.length === 0 && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6}>
                    <div className="flex flex-col items-center gap-2 py-12 text-center">
                      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                        <SearchX className="h-5 w-5 text-muted-foreground" />
                      </div>
                      <p className="text-sm font-medium">{t('admin.workspacesPage.empty')}</p>
                      {filtered && (
                        <>
                          <p className="text-xs text-muted-foreground">{t('admin.workspacesPage.ui.noResultsHint')}</p>
                          <Button variant="outline" size="sm" className="mt-1" onClick={clearFilters}>
                            {t('admin.workspacesPage.ui.clearFilters')}
                          </Button>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              )}
              {workspaces?.map(w => (
                <WorkspaceRow
                  key={w.id}
                  w={w}
                  onOpen={() => setSelectedId(w.id)}
                  onDelete={() => setDeleteTarget({ id: w.id, name: w.name, slug: w.slug })}
                />
              ))}
            </TableBody>
          </Table>
        </CardContent>

        {/* Pagination — driven by the server-side total, not the page length. */}
        <div className="flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {t('admin.workspacesPage.ui.showing', { from: String(from), to: String(to), total: total === null ? '—' : String(total) })}
            </span>
            <Select value={String(limit)} onValueChange={v => update({ size: v === '30' ? null : v })}>
              <SelectTrigger className="h-8 w-[120px] text-xs"><SelectValue /></SelectTrigger>
              <SelectContent>
                {PAGE_SIZES.map((size) => (
                  <SelectItem key={size} value={String(size)}>{t('admin.workspacesPage.perPage', { count: size })}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 gap-1" disabled={page === 0} onClick={() => setPage(page - 1)}>
              <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
              {t('admin.workspacesPage.previous')}
            </Button>
            <span className="min-w-[90px] text-center text-xs text-muted-foreground tabular-nums">
              {t('admin.workspacesPage.page', { current: page + 1, total: totalPages })}
            </span>
            <Button variant="outline" size="sm" className="h-8 gap-1" disabled={!hasNextPage} onClick={() => setPage(page + 1)}>
              {t('admin.workspacesPage.next')}
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            </Button>
          </div>
        </div>
      </Card>

      {deleteDialog}
    </div>
  );
}

/* ─── One row of the list ─── */
function WorkspaceRow({ w, onOpen, onDelete }: { w: AdminWorkspaceRow; onOpen: () => void; onDelete: () => void }) {
  const { t, dir, locale } = useTranslation();
  const copy = useCopy();
  return (
    <TableRow
      tabIndex={0}
      className="group cursor-pointer focus-visible:bg-muted/50 focus-visible:outline-none"
      onClick={onOpen}
      onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); onOpen(); } }}
    >
      <TableCell className="py-3">
        <div className="flex items-center gap-3">
          <WorkspaceMark
            logoUrl={w.logo_url}
            className="h-10 w-10 rounded-xl bg-primary/10 text-primary ring-1 ring-border"
            imageClassName="h-full w-full object-cover"
          />
          <div className="min-w-0">
            <div className="flex min-w-0 items-center gap-2">
              <p className="truncate text-sm font-semibold">{w.name}</p>
              {w.status === 'deleting' && <StatusPill tone="danger" icon={Loader2}>{t('admin.workspacesPage.ui.deleting')}</StatusPill>}
            </div>
            <code className="text-[11px] text-muted-foreground" dir="ltr" data-latin-digits="">{w.slug}</code>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <div className="flex min-w-0 items-center gap-2.5">
          <OperatorAvatar src={w.owner_avatar_url} alt={w.owner_full_name || w.owner_email || ''} className="h-7 w-7" tone="tint" />
          <div className="min-w-0">
            {w.owner_full_name && <p className="truncate text-sm">{w.owner_full_name}</p>}
            <p className="truncate text-xs text-muted-foreground" dir="ltr" data-latin-digits="" style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}>
              {w.owner_email || '—'}
            </p>
          </div>
        </div>
      </TableCell>
      <TableCell className="hidden lg:table-cell">
        <PhoneStatusCell masked={w.owner_phone_masked} verified={w.owner_phone_verified} />
      </TableCell>
      <TableCell className="hidden sm:table-cell">
        <div className="flex items-center gap-3 text-xs text-muted-foreground tabular-nums">
          <Metric icon={Users} value={w.member_count} label={t('admin.workspacesPage.stats.members')} />
          <Metric icon={BookUser} value={w.contact_count} label={t('admin.workspacesPage.stats.contacts')} />
          <Metric icon={MessageSquare} value={w.conversation_count} label={t('admin.workspacesPage.stats.conversations')} />
        </div>
      </TableCell>
      <TableCell className="hidden md:table-cell">
        <div className="leading-tight" title={formatDate(w.created_at, locale, true)}>
          <p className="text-sm">{formatRelative(w.created_at)}</p>
          <p className="text-[11px] text-muted-foreground tabular-nums">{formatDate(w.created_at, locale)}</p>
        </div>
      </TableCell>
      <TableCell className="w-10 pe-2" onClick={e => e.stopPropagation()}>
        <DropdownMenu modal={false} dir={dir}>
          <DropdownMenuTrigger asChild>
            <Button variant="ghost" size="icon" className="h-8 w-8 text-muted-foreground" aria-label={t('admin.workspacesPage.ui.moreActions')}>
              <MoreHorizontal className="h-4 w-4" />
            </Button>
          </DropdownMenuTrigger>
          <DropdownMenuContent align="end" className="w-52">
            <DropdownMenuItem className="gap-2" onSelect={onOpen}>
              <ExternalLink className="h-4 w-4" /> {t('admin.workspacesPage.ui.open')}
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2" asChild>
              <Link to={`/admin/users?user=${w.owner_id}`}><UserRound className="h-4 w-4" /> {t('admin.workspacesPage.ui.openOwner')}</Link>
            </DropdownMenuItem>
            <DropdownMenuItem className="gap-2" onSelect={() => copy(w.id)}>
              <Fingerprint className="h-4 w-4" /> {t('admin.workspacesPage.ui.copyId')}
            </DropdownMenuItem>
            <DropdownMenuSeparator />
            <DropdownMenuItem className="gap-2 text-destructive focus:text-destructive" onSelect={onDelete}>
              <Trash2 className="h-4 w-4" /> {t('admin.workspacesPage.delete')}
            </DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </TableCell>
    </TableRow>
  );
}

function Metric({ icon: Icon, value, label }: { icon: ElementType; value: number | null | undefined; label: string }) {
  const n = Number(value ?? 0);
  return (
    <span className={cn('inline-flex items-center gap-1', n === 0 && 'opacity-50')} title={label} aria-label={`${label}: ${n}`}>
      <Icon className="h-3.5 w-3.5" />
      <span className="text-foreground">{n.toLocaleString()}</span>
    </span>
  );
}

/* ─── Workspace Detail (inline view) ─── */
function WorkspaceDetailView({
  detail, loading, failed, onRetry, onBack, onDelete,
}: {
  detail: AdminWorkspaceDetail | undefined;
  loading: boolean;
  /** The read failed: whether the workspace exists is not known. */
  failed: boolean;
  onRetry: () => void;
  onBack: () => void;
  onDelete: (w: { id: string; name: string; slug: string }) => void;
}) {
  const { t, dir, locale } = useTranslation();
  const roleLabel = useRoleLabel();
  const copy = useCopy();
  const [selectedMember, setSelectedMember] = useState<WorkspaceMember | null>(null);

  const ws = detail?.workspace;
  const qc = useQueryClient();
  const { data: deletionJob } = useAdminWorkspaceDeletion(ws?.status === 'deleting' ? ws.id : null);
  const retryDeletion = useAdminRetryWorkspaceDeletion();
  const deletionFailed = ws?.status === 'deleting' && deletionJob?.status === 'failed';
  const deletionDone = ws?.status === 'deleting' && deletionJob?.status === 'completed';
  useEffect(() => {
    if (!deletionDone) return;
    toast.success(t('admin.workspacesPage.deleted'));
    qc.invalidateQueries({ queryKey: ['admin-workspaces'] });
    qc.invalidateQueries({ queryKey: ['admin-workspace-count'] });
    qc.removeQueries({ queryKey: ['admin-workspace-detail', ws?.id] });
    onBack();
    // Once, when the deletion ends.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [deletionDone]);
  const handleRetryDeletion = async () => {
    if (!ws) return;
    try {
      await retryDeletion.mutateAsync(ws.id);
      toast.success(t('admin.workspacesPage.ui.deletionStarted'));
    } catch (err) {
      toast.error((err instanceof Error && err.message) || t('admin.workspacesPage.deleteFailed'));
    }
  };
  const backButton = (
    <nav className="flex items-center gap-1.5 text-sm text-muted-foreground">
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 -ms-1.5 hover:bg-muted hover:text-foreground">
        <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
        {t('admin.workspacesPage.title')}
      </button>
      {ws?.name && (
        <>
          <ChevronRight className="h-3.5 w-3.5 opacity-50 rtl:rotate-180" />
          <span className="truncate text-foreground">{ws.name}</span>
        </>
      )}
    </nav>
  );

  if (loading) {
    return (
      <div className="space-y-6" dir={dir}>
        {backButton}
        <Card>
          <CardContent className="flex items-center gap-4 p-6">
            <Skeleton className="h-16 w-16 rounded-2xl" />
            <div className="flex-1 space-y-2"><Skeleton className="h-5 w-48" /><Skeleton className="h-4 w-64" /></div>
          </CardContent>
        </Card>
        <Skeleton className="h-10 w-full max-w-xl" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!detail && failed) {
    return <div className="space-y-6" dir={dir}>{backButton}<LoadFailed onRetry={onRetry} /></div>;
  }

  if (!detail || !ws) {
    return (
      <div className="space-y-6" dir={dir}>
        {backButton}
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <SearchX className="h-5 w-5 text-muted-foreground" />
            </div>
            <p className="text-sm font-medium">{t('admin.workspacesPage.notFound')}</p>
            <Button variant="outline" size="sm" onClick={onBack}>{t('admin.workspacesPage.back')}</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const members = detail.members ?? [];
  const ownerMember = members.find(m => m.user_id === ws.owner_id);
  const owner = ws.owner_id && (detail.owner || ownerMember)
    ? {
      id: ws.owner_id as string,
      email: detail.owner?.email ?? ownerMember?.email ?? null,
      full_name: detail.owner?.full_name ?? ownerMember?.full_name ?? null,
      avatar_url: detail.owner?.avatar_url ?? ownerMember?.avatar_url ?? null,
    }
    : null;
  const deleting = ws.status === 'deleting';
  const branding = detail.branding;
  const widget = detail.widget_settings;

  return (
    <div className="space-y-6" dir={dir}>
      {backButton}

      {/* Header */}
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-5 p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <WorkspaceMark
              logoUrl={detail.logo_url}
              className="h-16 w-16 rounded-2xl bg-primary/10 text-primary ring-4 ring-primary/10"
              imageClassName="h-full w-full object-cover"
              glyphClassName="h-8 w-8"
            />
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-xl font-bold tracking-tight">{ws.name}</h1>
                {deletionFailed
                  ? <StatusPill tone="danger" icon={XCircle}>{t('admin.workspacesPage.ui.deletionFailedShort')}</StatusPill>
                  : deleting
                  ? <StatusPill tone="danger" icon={Loader2}>{t('admin.workspacesPage.ui.deleting')}</StatusPill>
                  : <StatusPill tone="success" icon={CheckCircle2}>{t('admin.workspacesPage.ui.active')}</StatusPill>}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                <button type="button" onClick={() => copy(ws.slug)} className="inline-flex items-center gap-1.5 hover:text-foreground" title={t('admin.users.copy')}>
                  <code className="text-xs" dir="ltr" data-latin-digits="">{ws.slug}</code>
                  <Copy className="h-3 w-3" />
                </button>
                {ws.created_at && (
                  <span className="inline-flex items-center gap-1.5" title={formatDate(ws.created_at, locale, true)}>
                    <Calendar className="h-3.5 w-3.5" />
                    {t('admin.workspacesPage.ui.createdOn', { date: formatDate(ws.created_at, locale) })}
                  </span>
                )}
                {owner && (
                  <Link to={`/admin/users?user=${owner.id}`} className="inline-flex min-w-0 items-center gap-1.5 hover:text-foreground">
                    <OperatorAvatar src={owner.avatar_url} alt={owner.full_name || owner.email || ''} className="h-5 w-5" tone="tint" />
                    <span className="truncate">{owner.full_name || owner.email}</span>
                  </Link>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            {owner && (
              <Button size="sm" variant="outline" className="gap-2" asChild>
                <Link to={`/admin/users?user=${owner.id}`}><UserRound className="h-4 w-4" />{t('admin.workspacesPage.ui.openOwner')}</Link>
              </Button>
            )}
            <DropdownMenu modal={false} dir={dir}>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="h-9 w-9" aria-label={t('admin.workspacesPage.ui.moreActions')} title={t('admin.workspacesPage.ui.moreActions')}>
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-52">
                <DropdownMenuItem className="gap-2" onSelect={() => copy(ws.id)}>
                  <Fingerprint className="h-4 w-4" /> {t('admin.workspacesPage.ui.copyId')}
                </DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className="gap-2 text-destructive focus:text-destructive"
                  disabled={deleting}
                  onSelect={() => onDelete({ id: ws.id, name: ws.name, slug: ws.slug })}
                >
                  <Trash2 className="h-4 w-4" /> {t('admin.workspacesPage.delete')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Key figures */}
        <div className="grid grid-cols-2 divide-x divide-y border-t bg-muted/20 rtl:divide-x-reverse sm:grid-cols-4 sm:divide-y-0">
          <HeaderFigure label={t('admin.workspacesPage.stats.members')} value={<span className="tabular-nums">{members.length.toLocaleString()}</span>} />
          <HeaderFigure label={t('admin.workspacesPage.stats.contacts')} value={<span className="tabular-nums">{Number(detail.contact_count ?? 0).toLocaleString()}</span>} />
          <HeaderFigure label={t('admin.workspacesPage.stats.conversations')} value={<span className="tabular-nums">{Number(detail.conversation_count ?? 0).toLocaleString()}</span>} />
          <HeaderFigure label={t('admin.workspacesPage.stats.locale')} value={localeName(ws.default_locale) || '—'} />
        </div>
      </Card>

      {deletionFailed && (
        <div role="alert" className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm sm:flex-row sm:items-start">
          <XCircle className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="text-destructive">{t('admin.workspacesPage.ui.deletionFailed')}</p>
            {deletionJob?.error_message && (
              <p className="break-words font-mono text-xs text-muted-foreground" dir="ltr">{deletionJob.error_message}</p>
            )}
          </div>
          <Button size="sm" variant="outline" onClick={handleRetryDeletion} disabled={retryDeletion.isPending}>
            {retryDeletion.isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {t('admin.workspacesPage.ui.retryDeletion')}
          </Button>
        </div>
      )}
      {deleting && !deletionFailed && (
        <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-destructive" />
          <p className="text-destructive">{t('admin.workspacesPage.ui.deletingBanner')}</p>
        </div>
      )}

      <Tabs defaultValue="overview" dir={dir} className="space-y-4">
        <TabsList className="h-auto w-full flex-wrap justify-start">
          <TabsTrigger value="overview">{t('admin.workspacesPage.ui.tabOverview')}</TabsTrigger>
          <TabsTrigger value="members" className="gap-1.5">
            {t('admin.workspacesPage.stats.members')}
            <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">{members.length}</span>
          </TabsTrigger>
          <TabsTrigger value="billing">{t('admin.workspacesPage.ui.tabBilling')}</TabsTrigger>
          <TabsTrigger value="phone">{t('admin.users.ownerPhoneVerification')}</TabsTrigger>
        </TabsList>

        {/* Overview */}
        <TabsContent value="overview" className="mt-0">
          <div className="grid items-start gap-4 lg:grid-cols-3">
            <div className="space-y-4 lg:col-span-2">
              <div className="grid items-start gap-4 md:grid-cols-2">
                <Section icon={Palette} title={t('admin.workspacesPage.branding.title')}>
                  {branding ? (
                    <dl>
                      <Field label={t('admin.workspacesPage.branding.platformName')} value={branding.platform_name} />
                      <ColorField label={t('admin.workspacesPage.branding.primaryColor')} value={branding.primary_color} />
                      <ColorField label={t('admin.workspacesPage.branding.accentColor')} value={branding.accent_color} />
                      <Field label={t('admin.workspacesPage.branding.supportEmail')} value={branding.support_email} ltr />
                      <Field label={t('admin.workspacesPage.branding.legalName')} value={branding.legal_name} />
                    </dl>
                  ) : <p className="text-sm text-muted-foreground">{t('admin.workspacesPage.ui.noBranding')}</p>}
                </Section>

                <Section icon={Bot} title={t('admin.workspacesPage.widget.title')}>
                  {widget ? (
                    <div className="space-y-3">
                      <div className="flex flex-wrap gap-2">
                        <Toggle on={!!widget.enabled} label={t('admin.workspacesPage.widget.enabled')} />
                        <Toggle on={!!widget.chat_enabled} label={t('admin.workspacesPage.widget.chat')} />
                        <Toggle on={!!widget.kb_enabled} label={t('admin.workspacesPage.widget.knowledgeBase')} />
                        <Toggle on={!!widget.visitor_tracking_enabled} label={t('admin.workspacesPage.widget.tracking')} />
                      </div>
                      <dl>
                        <Field label={t('admin.workspacesPage.widget.position')} value={widget.position} />
                        <ColorField label={t('admin.workspacesPage.widget.color')} value={widget.primary_color} />
                      </dl>
                    </div>
                  ) : <p className="text-sm text-muted-foreground">{t('admin.workspacesPage.ui.noWidget')}</p>}
                </Section>
              </div>
            </div>

            <div className="space-y-4">
              {owner && (
                <Section icon={UserRound} title={t('admin.workspacesPage.columns.owner')}>
                  <Link to={`/admin/users?user=${owner.id}`} className="-m-2 flex items-center gap-3 rounded-lg p-2 hover:bg-muted/60">
                    <OperatorAvatar src={owner.avatar_url} alt={owner.full_name || owner.email || ''} className="h-11 w-11" tone="tint" />
                    <div className="min-w-0 flex-1">
                      <p className="truncate text-sm font-medium">{owner.full_name || '—'}</p>
                      <p className="truncate text-xs text-muted-foreground" dir="ltr" data-latin-digits="" style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}>{owner.email}</p>
                    </div>
                    <ChevronRight className="h-4 w-4 text-muted-foreground rtl:rotate-180" />
                  </Link>
                </Section>
              )}
              <Section icon={Fingerprint} title={t('admin.workspacesPage.technical.title')}>
                <dl>
                  <Field label={t('admin.workspacesPage.technical.workspaceId')} value={ws.id} ltr mono onCopy={() => copy(ws.id)} />
                  <Field label={t('admin.workspacesPage.technical.ownerId')} value={ws.owner_id} ltr mono onCopy={ws.owner_id ? () => copy(ws.owner_id) : undefined} />
                  <Field label={t('admin.workspacesPage.technical.accountId')} value={ws.account_id} ltr mono onCopy={ws.account_id ? () => copy(ws.account_id) : undefined} />
                  <Field icon={Calendar} label={t('admin.workspacesPage.columns.created')} value={ws.created_at ? formatDate(ws.created_at, locale, true) : null} />
                </dl>
              </Section>
            </div>
          </div>
        </TabsContent>

        {/* Members */}
        <TabsContent value="members" className="mt-0">
          <Card className="overflow-hidden">
            <Table>
              <TableHeader>
                <TableRow className="bg-muted/30 hover:bg-muted/30">
                  <TableHead>{t('admin.workspacesPage.ui.colMember')}</TableHead>
                  <TableHead>{t('admin.workspacesPage.ui.colRole')}</TableHead>
                  <TableHead className="hidden sm:table-cell">{t('admin.workspacesPage.member.memberSince')}</TableHead>
                  <TableHead className="w-8" />
                </TableRow>
              </TableHeader>
              <TableBody>
                {members.length === 0 && (
                  <TableRow className="hover:bg-transparent">
                    <TableCell colSpan={4} className="py-10 text-center text-sm text-muted-foreground">—</TableCell>
                  </TableRow>
                )}
                {members.map((m) => (
                  <TableRow
                    key={m.id}
                    tabIndex={0}
                    className="group cursor-pointer focus-visible:bg-muted/50 focus-visible:outline-none"
                    onClick={() => setSelectedMember(m)}
                    onKeyDown={e => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setSelectedMember(m); } }}
                  >
                    <TableCell className="py-3">
                      <div className="flex items-center gap-3">
                        <OperatorAvatar src={m.avatar_url} alt={m.full_name || m.email || ''} className="h-9 w-9" tone="tint" />
                        <div className="min-w-0">
                          <p className="truncate text-sm font-medium">{m.full_name || '—'}</p>
                          <p className="truncate text-xs text-muted-foreground" dir="ltr" data-latin-digits="" style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}>{m.email}</p>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell>
                      <Badge variant={m.role === 'owner' ? 'default' : 'secondary'} className="text-[11px]">{roleLabel(m.role)}</Badge>
                    </TableCell>
                    <TableCell className="hidden sm:table-cell text-sm text-muted-foreground tabular-nums">
                      {m.created_at ? formatDate(m.created_at, locale) : '—'}
                    </TableCell>
                    <TableCell className="w-8 pe-3">
                      <ChevronRight className="h-4 w-4 text-muted-foreground/50 group-hover:text-foreground rtl:rotate-180" />
                    </TableCell>
                  </TableRow>
                ))}
              </TableBody>
            </Table>
          </Card>
        </TabsContent>

        {/* The workspace's billing account (simple billing; read only, D25). */}
        <TabsContent value="billing" className="mt-0">
          <WorkspaceBillingSummary workspaceId={ws.id} />
        </TabsContent>

        {/* Owner phone verification — the workspace has no own phone state. */}
        <TabsContent value="phone" className="mt-0">
          {ws.owner_id && (
            <AdminPhoneVerificationCard
              userId={ws.owner_id}
              readOnly
              ownerLink
              title={t('admin.users.ownerPhoneVerification')}
              note={t('admin.users.ownerPhoneNote')}
            />
          )}
        </TabsContent>
      </Tabs>

      <MemberDetailDialog member={selectedMember} onClose={() => setSelectedMember(null)} />
    </div>
  );
}

function ColorField({ label, value }: { label: string; value: string | null | undefined }) {
  return (
    <div className="min-w-0 border-b py-2.5">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="mt-0.5 flex items-center gap-2 text-sm font-medium">
        {value && <span className="h-4 w-4 shrink-0 rounded-md border shadow-sm" style={{ backgroundColor: value }} />}
        <span className={cn('font-mono text-xs', !value && 'font-sans font-normal text-muted-foreground')} dir="ltr" data-latin-digits="">{value || '—'}</span>
      </dd>
    </div>
  );
}

function Toggle({ on, label }: { on: boolean; label: string }): ReactNode {
  return (
    <StatusPill tone={on ? 'success' : 'neutral'} icon={on ? CheckCircle2 : XCircle}>{label}</StatusPill>
  );
}

/* ─── Delete Confirmation Dialog ─── */
function DeleteDialog({
  target, onClose, onDelete, isPending,
}: {
  target: { id: string; name: string; slug: string } | null;
  onClose: () => void;
  onDelete: () => void;
  isPending: boolean;
}) {
  const { t, dir } = useTranslation();
  const [typed, setTyped] = useState('');
  useEffect(() => { if (!target) setTyped(''); }, [target]);
  return (
    <Dialog open={!!target} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md" dir={dir}>
        <DialogHeader className={dir === 'rtl' ? 'text-right sm:text-right' : undefined}>
          <DialogTitle className="flex items-center gap-2 text-destructive">
            <Trash2 className="h-5 w-5" />
            {t('admin.workspacesPage.deleteDialog.title')}
          </DialogTitle>
          <DialogDescription>
            {t('admin.workspacesPage.deleteDialog.description', { name: target?.name ?? '' })}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-2 pt-1">
          <p className="text-sm text-muted-foreground">
            {t('admin.workspacesPage.deleteDialog.typeBefore')} <code className="rounded bg-muted px-1.5 py-0.5 font-semibold text-destructive" dir="ltr">{target?.slug}</code> {t('admin.workspacesPage.deleteDialog.typeAfter')}
          </p>
          <Input
            dir="ltr"
            placeholder={target?.slug}
            value={typed}
            onChange={e => setTyped(e.target.value)}
            autoComplete="off"
            autoFocus
          />
        </div>

        <DialogFooter className="gap-2">
          <Button variant="outline" onClick={onClose}>{t('admin.workspacesPage.deleteDialog.cancel')}</Button>
          <Button variant="destructive" disabled={!target || typed.trim() !== target.slug || isPending} onClick={onDelete}>
            {isPending && <Loader2 className="me-2 h-4 w-4 animate-spin" />}
            {t('admin.workspacesPage.deleteDialog.confirm')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/* ─── Member Detail Dialog ─── */
function MemberDetailDialog({ member, onClose }: { member: WorkspaceMember | null; onClose: () => void }) {
  // Admin profile reads go through the backend admin API (service-role only).
  // The admin_* RPCs are no longer callable from the browser.
  const { data: detail, isError, refetch } = useAdminUserDetail(member?.user_id ?? null);
  const { t, dir, locale } = useTranslation();
  const roleLabel = useRoleLabel();
  const copy = useCopy();
  const p = detail?.profile;

  return (
    <Dialog open={!!member} onOpenChange={(open) => { if (!open) onClose(); }}>
      <DialogContent className="sm:max-w-md" dir={dir}>
        <DialogHeader className={dir === 'rtl' ? 'text-right sm:text-right' : undefined}>
          <DialogTitle className="flex items-center gap-2">
            <Users className="h-5 w-5 text-primary" />
            {t('admin.workspacesPage.member.title')}
          </DialogTitle>
        </DialogHeader>

        {isError && !p ? <LoadFailed onRetry={() => void refetch()} /> : !p ? (
          <div className="flex items-center gap-4 py-2">
            <Skeleton className="h-14 w-14 rounded-full" />
            <div className="flex-1 space-y-2"><Skeleton className="h-4 w-40" /><Skeleton className="h-3 w-52" /></div>
          </div>
        ) : (
          <div className="space-y-4">
            <div className="flex items-center gap-4">
              <OperatorAvatar src={p.avatar_url} alt={p.full_name || p.email || ''} className="h-14 w-14" tone="tint" />
              <div className="min-w-0 flex-1">
                <p className="truncate text-lg font-semibold">{p.full_name || '—'}</p>
                <p className="truncate text-sm text-muted-foreground" dir="ltr" data-latin-digits="" style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}>{p.email}</p>
                <Badge variant={member?.role === 'owner' ? 'default' : 'secondary'} className="mt-1">{roleLabel(member?.role)}</Badge>
              </div>
            </div>

            <dl className="grid gap-x-6 sm:grid-cols-2">
              <Field icon={Mail} label={t('admin.workspacesPage.member.email')} value={p.email} ltr onCopy={() => copy(p.email)} />
              <Field icon={Building2} label={t('admin.workspacesPage.member.company')} value={p.company_name} />
              <Field icon={Globe} label={t('admin.workspacesPage.member.website')} value={p.website_domain} ltr />
              <Field icon={Globe} label={t('admin.workspacesPage.member.preferredLocale')} value={localeName(p.preferred_locale)} />
              <Field icon={Bot} label={t('admin.workspacesPage.member.aiMode')} value={p.ai_mode} />
              <Field icon={MapPin} label={t('admin.workspacesPage.member.signupIp')} value={p.signup_ip} ltr mono />
              <Field icon={Calendar} label={t('admin.workspacesPage.member.joined')} value={p.created_at ? formatDate(p.created_at, locale, true) : null} />
              <Field icon={Calendar} label={t('admin.workspacesPage.member.memberSince')} value={member?.created_at ? formatDate(member.created_at, locale, true) : null} />
            </dl>
            <dl>
              <Field label={t('admin.workspacesPage.member.userId')} value={p.id} ltr mono onCopy={() => copy(p.id)} />
            </dl>
          </div>
        )}

        <DialogFooter className="gap-2">
          {member && (
            <Button variant="outline" className="gap-2" asChild>
              <Link to={`/admin/users?user=${member.user_id}`}><ExternalLink className="h-4 w-4" />{t('admin.workspacesPage.ui.openInUsers')}</Link>
            </Button>
          )}
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
