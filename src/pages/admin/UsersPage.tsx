/**
 * Super Admin → Users.
 *
 * The list: one search, the phone filter as chips, a calm table (user,
 * company, workspaces, phone, joined) and real pagination ("1–30 of 230").
 * A row opens the user (deep link /admin/users?user=<uuid>, also ?id=).
 *
 * The user: one header (photo, name, status, email, the two everyday
 * actions, everything else in "More"), then tabs: Overview, Workspaces &
 * plans (one card per workspace with its plan), Sign-in & security (status,
 * email, password, phone, platform roles, recent sign-ins), Messages and
 * Financial. Every destructive action asks first.
 */
import { useState, useDeferredValue, useCallback, useEffect, useRef } from 'react';
import type { ElementType, ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Card, CardContent } from '@/components/ui/card';
import { canonicalPassword } from '@/lib/latinKeyboard';
import { AdminPhoneVerificationCard } from '@/features/phone-verification/AdminPhoneVerificationCard';
import { AdminPhoneField } from '@/features/phone-verification/AdminPhoneField';
import { WHOLE_NUMBER, phoneSaveError } from '@/features/phone-verification/status';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import { PhoneStatusCell } from '@/features/phone-verification/PhoneStatusCell';
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@/components/ui/table';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { Input } from '@/components/ui/input';
import { Skeleton } from '@/components/ui/skeleton';
import { Dialog, DialogContent, DialogHeader, DialogTitle, DialogFooter, DialogDescription } from '@/components/ui/dialog';
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@/components/ui/select';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  useAdminProfiles, useAdminProfileCount, useAdminUserDetail,
  useAdminUserRoles, useAssignRole, useRemoveRole, adminFetch } from '@/hooks/useAdmin';
import type { AdminPhoneStatusFilter } from '@/hooks/useAdmin';
import {
  isSubscriptionChanged, useAdminPlans, useAdminSubscriptions, useAssignPlan, useRevokePlan, useWorkspacePlan, type SubscriptionRow,
} from '@/hooks/usePlans';
import { usePanelLanguages } from '@/hooks/usePlatformRegion';
import {
  adminSendResetLink, adminChangePassword, adminBlockUser, adminGetUserStatus, adminImpersonateUser,
  adminDeleteUserAvatar, adminGetUserMessages,
  adminUpdateUserProfile, adminSetUserEmailVerified,
  adminGetUserPhoneVerification, adminSetUserPhone, adminRemoveUserPhone,
  adminDeleteUser,
} from '@/lib/api';
import { adminGetUserDeletionStatus, waitForUserDeletion } from '@/lib/adminUserDeletion';
import { countryFromE164, defaultPhoneCountry } from '@/lib/phone-countries';
import { useEdition } from '@/hooks/useEdition';
import { Avatar, AvatarImage } from '@/components/ui/avatar';
import { OperatorAvatarFallback } from '@/components/ui/operator-avatar-fallback';
import { WorkspaceMark } from '@/components/ui/workspace-mark';
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@/components/ui/tabs';
import { formatPattern as format, formatRelative } from '@/lib/date';
import { toast } from '@/lib/toast';
import { cn } from '@/lib/utils';
import { copyText } from '@/lib/clipboard';
import { useTranslation, type TranslationKey } from '@/i18n';
import { isolateLtr } from '@/lib/bidi';
import { LoadFailed } from '@/components/admin/LoadFailed';
import UserBillingAccountsCard from '@/components/admin/UserBillingAccountsCard';
import {
  assignExpiresAt, assignExpiryPrefill, assignmentQuestion, paidPeriodWarnings, planName, runningPeriod, runningPeriodText, type ExpiryPrefill,
} from './assignPlanExpiry';
import { adminAssignmentEnd, subscriptionMark } from '../../../shared/planAssignment';
import {
  ConfirmDialog, Field, HeaderFigure, PlanFigure, Section, SettingRow, StatusPill, SummaryCard,
  WorkspaceBadge, type Tone,
} from '@/components/admin/AdminUi';
import {
  Users, Loader2, ArrowLeft, Mail, Calendar, MapPin,
  Globe, Bot, Building2, Copy, Search, Shield, Link2,
  KeyRound, Send, Ban, ScrollText, CheckCircle2, XCircle, Clock, LogIn, CreditCard,
  MessageSquare, Trash2, Pencil, X, ChevronRight, ChevronLeft, MoreHorizontal,
  ShieldCheck, UserX, ImageOff, Fingerprint, Plus, SearchX, AlertTriangle, ArrowUpDown, PhoneOff,
} from 'lucide-react';
import { refusedFieldsText } from '@/lib/refusedFields';

type AppRole = 'admin' | 'moderator' | 'user';

/** What is never done to one's own account, or to the last platform admin, in words. */
const ACCOUNT_REFUSALS: Record<string, TranslationKey> = {
  cannot_block_self: 'admin.users.cannotBlockSelf',
  cannot_delete_self: 'admin.users.cannotDeleteSelf',
  cannot_remove_own_admin: 'admin.users.cannotRemoveOwnAdmin',
  last_platform_admin: 'admin.users.lastPlatformAdmin',
};
function accountRefusal(err: { code?: unknown; body?: { code?: unknown } } | null): TranslationKey | undefined {
  return ACCOUNT_REFUSALS[String(err?.code ?? err?.body?.code)];
}
type BadgeVariant = 'secondary' | 'destructive' | 'outline';
interface LoginAttempt {
  id: string;
  email: string;
  ip_address: string;
  success: boolean;
  created_at: string;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const PAGE_SIZES = [10, 20, 30, 50, 100];
const PHONE_FILTERS: {
  value: AdminPhoneStatusFilter;
  key: TranslationKey;
  statKey: TranslationKey;
  icon: ElementType;
  tone: Tone;
}[] = [
  { value: 'all', key: 'admin.users.filterAll', statKey: 'admin.users.statAllUsers', icon: Users, tone: 'info' },
  { value: 'verified', key: 'admin.users.filterPhoneVerifiedShort', statKey: 'admin.users.statPhoneVerified', icon: ShieldCheck, tone: 'success' },
  { value: 'unverified', key: 'admin.users.filterPhoneUnverifiedShort', statKey: 'admin.users.statPhoneUnverified', icon: AlertTriangle, tone: 'warning' },
  { value: 'no_phone', key: 'admin.users.filterNoPhoneShort', statKey: 'admin.users.statNoPhone', icon: PhoneOff, tone: 'neutral' },
];

/** The language's own name, as the panel's switcher shows it. */
function localeName(loc: string | null | undefined): string | null {
  if (!loc) return null;
  return loc === 'fa' ? 'فارسی' : loc === 'tr' ? 'Türkçe' : loc === 'en' ? 'English' : loc;
}

/** A translated label, or the raw value when the catalog has none. */
function useLabel() {
  const { t } = useTranslation();
  return (key: string, raw: string) => {
    const label = t(key as TranslationKey);
    return label && label !== key ? label : raw;
  };
}

function usePlatformRoleLabel() {
  const { t } = useTranslation();
  return (role: string) =>
    role === 'admin' ? t('admin.users.roleAdminLabel')
      : role === 'moderator' ? t('admin.users.roleModeratorLabel')
        : role === 'user' ? t('admin.users.roleUserLabel')
          : role;
}

export default function AdminUsersPage() {
  const { t, dir } = useTranslation();
  const roleLabel = usePlatformRoleLabel();
  const [searchParams, setSearchParams] = useSearchParams();
  const searchRef = useRef<HTMLInputElement>(null);

  // The list's state lives in the address (q, phone, sort, page, size), so
  // going back from a user or reloading keeps the same search and page.
  const search = searchParams.get('q') ?? '';
  const phoneParam = searchParams.get('phone');
  const phoneStatus: AdminPhoneStatusFilter = PHONE_FILTERS.some(f => f.value === phoneParam)
    ? (phoneParam as AdminPhoneStatusFilter) : 'all';
  const sortParam = searchParams.get('sort');
  const sort = sortParam === 'oldest' || sortParam === 'name_asc' ? sortParam : 'newest';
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

  // Deep link: /admin/users?user=<uuid> (also ?id=<uuid>, as Finance links
  // it). An invalid value is ignored and never triggers a fetch.
  const rawUserParam = searchParams.get('user') ?? searchParams.get('id');
  const selectedUserId = rawUserParam && UUID_RE.test(rawUserParam) ? rawUserParam : null;

  const openUser = useCallback((id: string) => {
    const next = new URLSearchParams(searchParams);
    next.set('user', id);
    setSearchParams(next);
  }, [searchParams, setSearchParams]);

  const closeUser = useCallback(() => {
    const next = new URLSearchParams(searchParams);
    next.delete('user');
    next.delete('id');
    setSearchParams(next);
  }, [searchParams, setSearchParams]);

  // "/" jumps to the search, as in most admin tools.
  useEffect(() => {
    if (selectedUserId) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== '/' || e.metaKey || e.ctrlKey || e.altKey) return;
      const el = e.target as HTMLElement | null;
      if (el && (el.isContentEditable || ['INPUT', 'TEXTAREA', 'SELECT'].includes(el.tagName))) return;
      e.preventDefault();
      searchRef.current?.focus();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [selectedUserId]);

  // Filtering happens server-side so the count and pagination stay truthful.
  const { data: profiles, isLoading, isFetching, isError: listFailed, refetch: readList } = useAdminProfiles(limit, page * limit, deferredSearch, sort, phoneStatus);
  // One count per phone state, for the summary cards (they follow the search).
  const allCount = useAdminProfileCount(deferredSearch, 'all');
  const verifiedCount = useAdminProfileCount(deferredSearch, 'verified');
  const unverifiedCount = useAdminProfileCount(deferredSearch, 'unverified');
  const noPhoneCount = useAdminProfileCount(deferredSearch, 'no_phone');
  /** Not here yet is `undefined`; could not be read is `null`, a dash. */
  const figure = (q: { data?: number; isError: boolean }) => q.data ?? (q.isError ? null : undefined);
  const countAll = allCount.data;
  const counts: Record<AdminPhoneStatusFilter, number | null | undefined> = {
    all: figure(allCount), verified: figure(verifiedCount), unverified: figure(unverifiedCount), no_phone: figure(noPhoneCount),
  };
  // Without the total the rows still page: a full page may have a next one.
  const total = counts[phoneStatus] ?? null;
  const rowCount = profiles?.length;
  const totalPages = total === null ? '—' : Math.max(1, Math.ceil(total / limit));
  const hasNextPage = total === null ? rowCount === limit : (page + 1) * limit < total;
  const from = total === 0 || rowCount === 0 ? 0 : total === null && !rowCount ? '—' : page * limit + 1;
  const to = total === null ? (rowCount === undefined ? '—' : page * limit + rowCount) : Math.min(total, (page + 1) * limit);
  const filtered = search.trim() !== '' || phoneStatus !== 'all';

  const clearFilters = () => update({ q: null, phone: null });

  const copyEmail = async (email: string) => {
    if (await copyText(email)) toast.success(t('admin.users.copied'));
    else toast.error(t('common.copyFailed'));
  };

  if (selectedUserId) {
    return (
      <UserDetailView
        key={selectedUserId}
        userId={selectedUserId}
        onBack={closeUser}
      />
    );
  }

  return (
    <div className="space-y-6" dir={dir}>
      {/* Page header */}
      <div className="flex items-center gap-3">
        <div className="flex h-11 w-11 shrink-0 items-center justify-center rounded-2xl bg-gradient-to-br from-primary to-primary/70 text-primary-foreground shadow-sm shadow-primary/30">
          <Users className="h-5 w-5" />
        </div>
        <div className="min-w-0">
          <h1 className="text-2xl font-bold tracking-tight text-foreground">{t('admin.users.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('admin.users.subtitle')}</p>
        </div>
      </div>

      {/* Summary: each card is also the phone filter */}
      <div className="grid grid-cols-2 gap-3 lg:grid-cols-4" role="radiogroup" aria-label={t('admin.users.phoneFilter')}>
        {PHONE_FILTERS.map(f => (
          <SummaryCard
            key={f.value}
            label={t(f.statKey)}
            icon={f.icon}
            tone={f.tone}
            value={counts[f.value]}
            share={f.value === 'all' || !countAll ? null : (counts[f.value] ?? 0) / countAll}
            selected={phoneStatus === f.value}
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
              placeholder={t('admin.users.searchPlaceholder')}
              value={search}
              onChange={e => update({ q: e.target.value })}
              onKeyDown={e => { if (e.key === 'Escape' && search) { e.preventDefault(); update({ q: null }); } }}
              className="bg-background ps-9 pe-12"
              aria-label={t('admin.users.searchPlaceholder')}
            />
            {search ? (
              <button
                type="button"
                onClick={() => { update({ q: null }); searchRef.current?.focus(); }}
                aria-label={t('admin.users.clearSearch')}
                title={t('admin.users.clearSearch')}
                className="absolute end-2 top-1/2 flex h-6 w-6 -translate-y-1/2 items-center justify-center rounded-md text-muted-foreground hover:bg-muted hover:text-foreground"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            ) : (
              <kbd className="pointer-events-none absolute end-2.5 top-1/2 hidden h-5 -translate-y-1/2 items-center rounded border bg-muted px-1.5 font-mono text-[10px] text-muted-foreground sm:flex" title={t('admin.users.searchShortcut')}>/</kbd>
            )}
          </div>
          <div className="flex items-center gap-2">
            {isFetching && !isLoading && <Loader2 className="h-4 w-4 animate-spin text-muted-foreground" aria-hidden />}
            {filtered && (
              <Button variant="ghost" size="sm" className="h-9 gap-1.5 text-muted-foreground" onClick={clearFilters}>
                <X className="h-3.5 w-3.5" /> {t('admin.users.clearFilters')}
              </Button>
            )}
            <Select value={sort} onValueChange={v => update({ sort: v === 'newest' ? null : v })}>
              <SelectTrigger className="w-full bg-background sm:w-[170px]" aria-label={t('admin.users.sortBy')}>
                <ArrowUpDown className="me-1.5 h-3.5 w-3.5 text-muted-foreground" />
                <SelectValue placeholder={t('admin.users.sortBy')} />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="newest">{t('admin.users.sortNewest')}</SelectItem>
                <SelectItem value="oldest">{t('admin.users.sortOldest')}</SelectItem>
                <SelectItem value="name_asc">{t('admin.users.sortNameAsc')}</SelectItem>
              </SelectContent>
            </Select>
          </div>
        </div>

        <CardContent className="p-0">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30 hover:bg-muted/30">
                <TableHead>{t('admin.users.colUser')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('admin.users.colCompany')}</TableHead>
                <TableHead className="hidden lg:table-cell text-center">{t('admin.users.colWorkspaces')}</TableHead>
                <TableHead className="hidden sm:table-cell">{t('admin.users.colPhone')}</TableHead>
                <TableHead className="hidden md:table-cell">{t('admin.users.colJoined')}</TableHead>
                <TableHead className="w-8" />
              </TableRow>
            </TableHeader>
            <TableBody>
              {!profiles && !listFailed && Array.from({ length: 6 }).map((_, i) => (
                <TableRow key={`sk${i}`} className="hover:bg-transparent">
                  <TableCell>
                    <div className="flex items-center gap-3">
                      <Skeleton className="h-9 w-9 rounded-full" />
                      <div className="space-y-1.5">
                        <Skeleton className="h-3.5 w-32" />
                        <Skeleton className="h-3 w-44" />
                      </div>
                    </div>
                  </TableCell>
                  <TableCell className="hidden md:table-cell"><Skeleton className="h-3.5 w-24" /></TableCell>
                  <TableCell className="hidden lg:table-cell"><Skeleton className="mx-auto h-3.5 w-6" /></TableCell>
                  <TableCell className="hidden sm:table-cell"><Skeleton className="h-5 w-20 rounded-full" /></TableCell>
                  <TableCell className="hidden md:table-cell"><Skeleton className="h-3.5 w-20" /></TableCell>
                  <TableCell />
                </TableRow>
              ))}
              {listFailed && !profiles && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6}><LoadFailed onRetry={() => void readList()} /></TableCell>
                </TableRow>
              )}
              {profiles?.length === 0 && (
                <TableRow className="hover:bg-transparent">
                  <TableCell colSpan={6}>
                    <div className="flex flex-col items-center gap-2 py-12 text-center">
                      <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                        <SearchX className="h-5 w-5 text-muted-foreground" />
                      </div>
                      <p className="text-sm font-medium">{t('admin.users.noUsers')}</p>
                      {filtered && (
                        <>
                          <p className="text-xs text-muted-foreground">{t('admin.users.noUsersHint')}</p>
                          <Button variant="outline" size="sm" className="mt-1" onClick={clearFilters}>
                            {t('admin.users.clearFilters')}
                          </Button>
                        </>
                      )}
                    </div>
                  </TableCell>
                </TableRow>
              )}
              {profiles?.map(p => {
                const staffRoles = (p.roles ?? []).filter((r: string) => r !== 'user');
                return (
                  <TableRow
                    key={p.id}
                    tabIndex={0}
                    className="group cursor-pointer focus-visible:bg-muted/50 focus-visible:outline-none"
                    onClick={() => openUser(p.id)}
                    onKeyDown={e => { if (e.target === e.currentTarget && (e.key === 'Enter' || e.key === ' ')) { e.preventDefault(); openUser(p.id); } }}
                  >
                    <TableCell className="py-3">
                      <div className="flex items-center gap-3">
                        <div className="relative shrink-0">
                          <Avatar className="h-9 w-9">
                            {p.avatar_url ? <AvatarImage src={p.avatar_url} alt={p.full_name || p.email || ''} className="object-cover" /> : null}
                            <OperatorAvatarFallback className="bg-primary/10 text-primary ring-0" />
                          </Avatar>
                          {p.workspace_logo_url && <WorkspaceBadge logoUrl={p.workspace_logo_url} className="h-4 w-4" />}
                        </div>
                        <div className="min-w-0">
                          <div className="flex items-center gap-1.5">
                            <p className="truncate text-sm font-medium">{p.full_name || '—'}</p>
                            {staffRoles.map((r: string) => (
                              <Badge
                                key={r}
                                variant="outline"
                                className={cn(
                                  'h-5 shrink-0 px-1.5 text-[10px] font-medium',
                                  r === 'admin' ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-primary/30 bg-primary/10 text-primary',
                                )}
                              >
                                {roleLabel(r)}
                              </Badge>
                            ))}
                          </div>
                          <div className="flex min-w-0 items-center gap-1">
                            <p className="truncate text-xs text-muted-foreground" dir="ltr" style={{ textAlign: dir === 'rtl' ? 'right' : 'left' }}>
                              {p.email}
                            </p>
                            <button
                              type="button"
                              onClick={e => { e.stopPropagation(); copyEmail(p.email); }}
                              aria-label={t('admin.users.copy')}
                              title={t('admin.users.copy')}
                              className="shrink-0 rounded p-0.5 text-muted-foreground opacity-0 transition-opacity hover:bg-muted hover:text-foreground focus-visible:opacity-100 group-hover:opacity-100"
                            >
                              <Copy className="h-3 w-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    </TableCell>
                    <TableCell className="hidden md:table-cell text-sm text-muted-foreground">
                      <span className="block max-w-[200px] truncate">{p.company_name || '—'}</span>
                    </TableCell>
                    <TableCell className="hidden lg:table-cell text-center text-sm tabular-nums">
                      {p.workspace_count > 0 ? p.workspace_count : <span className="text-muted-foreground">0</span>}
                    </TableCell>
                    <TableCell className="hidden sm:table-cell">
                      <PhoneStatusCell masked={p.phone_masked} verified={p.phone_verified} />
                    </TableCell>
                    <TableCell className="hidden md:table-cell">
                      {p.created_at ? (
                        <div className="leading-tight" title={format(new Date(p.created_at), 'yyyy-MM-dd HH:mm')}>
                          <p className="text-sm">{formatRelative(p.created_at)}</p>
                          <p className="text-[11px] text-muted-foreground tabular-nums">{format(new Date(p.created_at), 'yyyy-MM-dd')}</p>
                        </div>
                      ) : <span className="text-sm text-muted-foreground">—</span>}
                    </TableCell>
                    <TableCell className="w-8 pe-3">
                      <ChevronRight className="h-4 w-4 text-muted-foreground/50 transition-colors group-hover:text-foreground rtl:rotate-180" />
                    </TableCell>
                  </TableRow>
                );
              })}
            </TableBody>
          </Table>
        </CardContent>

        {/* Pagination */}
        <div className="flex flex-col gap-3 border-t px-4 py-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3 text-xs text-muted-foreground">
            <span className="tabular-nums">
              {t('admin.users.showing', { from: String(from), to: String(to), total: total === null ? '—' : String(total) })}
            </span>
            <Select value={String(limit)} onValueChange={v => update({ size: v === '30' ? null : v })}>
              <SelectTrigger className="h-8 w-[120px] text-xs">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                {PAGE_SIZES.map(n => (
                  <SelectItem key={n} value={String(n)}>{t('admin.users.perPage', { n: String(n) })}</SelectItem>
                ))}
              </SelectContent>
            </Select>
          </div>
          <div className="flex items-center gap-2">
            <Button variant="outline" size="sm" className="h-8 gap-1" disabled={page === 0} onClick={() => setPage(page - 1)}>
              <ChevronLeft className="h-4 w-4 rtl:rotate-180" />
              {t('admin.users.previous')}
            </Button>
            <span className="min-w-[90px] text-center text-xs text-muted-foreground tabular-nums">
              {t('admin.users.pageOf', { n: String(page + 1), total: String(totalPages) })}
            </span>
            <Button variant="outline" size="sm" className="h-8 gap-1" disabled={!hasNextPage} onClick={() => setPage(page + 1)}>
              {t('admin.users.next')}
              <ChevronRight className="h-4 w-4 rtl:rotate-180" />
            </Button>
          </div>
        </div>
      </Card>
    </div>
  );
}

/**
 * The edit form's phone, as read. `opened_phone` is the number it started
 * from, null while that is not known: the field is not editable until it is.
 */
function phoneFields(read: { phone: string | null; country: string | null } | undefined, fallbackCountry: string) {
  return {
    phone: read?.phone || '',
    phone_country: countryFromE164(read?.phone) || read?.country || fallbackCountry,
    opened_phone: read ? read.phone || '' : null,
  };
}

/* ─── User Detail View ─── */
function UserDetailView({ userId, onBack }: { userId: string; onBack: () => void }) {
  const { t, dir } = useTranslation();
  const roleLabel = usePlatformRoleLabel();
  const label = useLabel();
  // A member's preferred language is a panel language (shared/panelLanguages.ts).
  const { locales: allowedLocales, switcher: canSwitchLanguage } = usePanelLanguages();
  const { data: detail, isLoading, isError, refetch } = useAdminUserDetail(userId);
  // The website is registered (server/services/ownerWebsite.ts): fixed for good.
  const websiteFixed = !!(detail as { website_fixed?: boolean } | undefined)?.website_fixed;
  const { data: roles } = useAdminUserRoles(userId);
  const assignRole = useAssignRole();
  const removeRole = useRemoveRole();

  const [tab, setTab] = useState('overview');
  const [roleDialog, setRoleDialog] = useState(false);
  const [selectedRole, setSelectedRole] = useState('');
  const [roleToRemove, setRoleToRemove] = useState<string | null>(null);
  const [passwordDialog, setPasswordDialog] = useState(false);
  const [newPassword, setNewPassword] = useState('');
  const [passwordLoading, setPasswordLoading] = useState(false);
  const [resetLinkLoading, setResetLinkLoading] = useState(false);
  const [blockLoading, setBlockLoading] = useState(false);
  const [impersonateLoading, setImpersonateLoading] = useState(false);
  const [resetConfirm, setResetConfirm] = useState(false);
  const [blockConfirm, setBlockConfirm] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState(false);
  const [deleteTyped, setDeleteTyped] = useState('');
  const [deleteLoading, setDeleteLoading] = useState(false);
  const [avatarConfirm, setAvatarConfirm] = useState(false);
  const [avatarLoading, setAvatarLoading] = useState(false);
  const [editDialog, setEditDialog] = useState(false);
  const [editLoading, setEditLoading] = useState(false);
  const [emailVerifyLoading, setEmailVerifyLoading] = useState(false);
  const uiLocale = (useTranslation() as { locale?: string }).locale ?? 'en';
  // The phone country: Iran in the Iranian edition whatever the dashboard's
  // language, never Iran outside it (src/lib/phone-countries.ts).
  const { edition, isInternational } = useEdition();
  const phoneCountry = defaultPhoneCountry(uiLocale, edition);
  const [editForm, setEditForm] = useState({
    full_name: '',
    email: '',
    company_name: '',
    website_domain: '',
    preferred_locale: '',
    ...phoneFields(undefined, phoneCountry),
  });
  // The deletion is waited for minutes: only a page still open is left at its end.
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const qc = useQueryClient();

  const { data: phoneState } = useQuery({
    queryKey: ['admin-phone-verification', userId],
    queryFn: () => adminGetUserPhoneVerification(userId),
    enabled: !!userId,
  });

  const openEditDialog = () => {
    const pr = detail?.profile;
    setEditForm({
      full_name: pr?.full_name || '',
      email: pr?.email || '',
      company_name: pr?.company_name || '',
      website_domain: pr?.website_domain || '',
      preferred_locale: pr?.preferred_locale || '',
      ...phoneFields(phoneState, phoneCountry),
    });
    setEditDialog(true);
  };
  // A number read while the form is open fills its field: nobody could type there before.
  useEffect(() => {
    if (!editDialog || !phoneState) return;
    setEditForm(f => (f.opened_phone === null ? { ...f, ...phoneFields(phoneState, phoneCountry) } : f));
  }, [editDialog, phoneState, phoneCountry]);

  // Get auth status (banned, etc.)
  const { data: authStatus, refetch: refetchStatus } = useQuery({
    queryKey: ['admin-user-auth-status', userId],
    queryFn: () => adminGetUserStatus(userId),
    enabled: !!userId,
    retry: false,
  });

  const isBanned = !!(authStatus?.banned_until && new Date(authStatus.banned_until) > new Date());

  const copyToClipboard = async (text: string) => {
    if (await copyText(text)) toast.success(t('admin.users.copied'));
    else toast.error(t('common.copyFailed'));
  };

  const handleSendResetLink = async () => {
    if (!detail?.profile?.email) return;
    setResetConfirm(false);
    setResetLinkLoading(true);
    try {
      await adminSendResetLink(detail.profile.email);
      toast.success(t('admin.users.resetLinkSent'));
    } catch (err) {
      toast.error(err.message || t('admin.users.resetLinkFailed'));
    } finally {
      setResetLinkLoading(false);
    }
  };

  const handleChangePassword = async () => {
    if (!newPassword || newPassword.length < 8) {
      toast.error(t('admin.users.passwordMinError'));
      return;
    }
    setPasswordLoading(true);
    try {
      await adminChangePassword(userId, newPassword);
      toast.success(t('admin.users.passwordChanged'));
      setPasswordDialog(false);
      setNewPassword('');
    } catch (err) {
      toast.error(err.message || t('admin.users.passwordChangeFailed'));
    } finally {
      setPasswordLoading(false);
    }
  };

  const handleToggleBlock = async () => {
    setBlockConfirm(false);
    setBlockLoading(true);
    try {
      const result = await adminBlockUser(userId, !isBanned);
      toast.success(result.blocked ? t('admin.users.userBlocked') : t('admin.users.userUnblocked'));
      refetchStatus();
    } catch (err) {
      const refusal = accountRefusal(err);
      toast.error(refusal ? t(refusal) : err.message || t('admin.users.blockFailed'));
    } finally {
      setBlockLoading(false);
    }
  };

  const handleRemoveAvatar = async () => {
    setAvatarConfirm(false);
    setAvatarLoading(true);
    try {
      await adminDeleteUserAvatar(userId);
      toast.success(t('admin.users.avatarRemoved'));
      refetch();
    } catch (err) {
      toast.error(err.message || t('admin.users.avatarRemoveFailed'));
    } finally {
      setAvatarLoading(false);
    }
  };

  const handleImpersonate = async () => {
    try {
      setImpersonateLoading(true);
      const { url } = await adminImpersonateUser(userId);
      // Same tab: the browser has one sign-in, which becomes the
      // user's; the banner on top brings the admin back.
      window.location.assign(url);
    } catch (err) {
      toast.error(err.message || t('admin.users.impersonateFailed'));
    } finally {
      setImpersonateLoading(false);
    }
  };

  const handleSaveProfile = async () => {
    setEditLoading(true);
    try {
      await adminUpdateUserProfile(userId, {
        full_name: editForm.full_name || null,
        company_name: editForm.company_name || null,
        website_domain: editForm.website_domain || null,
        preferred_locale: (editForm.preferred_locale as 'fa' | 'en' | 'tr') || null,
        ...(editForm.email && editForm.email !== detail?.profile?.email ? { email: editForm.email } : {}),
      });
      // Phone lives in its own store; only touch it when the admin changed it
      // from what the form opened with. The rest is saved by now, so a refused
      // number is said to be only that.
      const nextPhone = editForm.phone.trim();
      if (editForm.opened_phone !== null && nextPhone !== editForm.opened_phone) {
        try {
          if (nextPhone) await adminSetUserPhone(userId, nextPhone, isInternational ? WHOLE_NUMBER : editForm.phone_country);
          else await adminRemoveUserPhone(userId);
        } catch (err) {
          refetch();
          refetchStatus();
          toast.error(t('admin.users.phoneNotSaved', { reason: phoneSaveError(err, t) }));
          return;
        }
        qc.invalidateQueries({ queryKey: ['admin-phone-verification', userId] });
      }
      toast.success(t('admin.users.userUpdated'));
      setEditDialog(false);
      refetch();
      refetchStatus();
    } catch (err) {
      toast.error(
        err.code === 'email_in_use' ? t('admin.users.emailInUse')
          : err.code === 'invalid_email' ? t('auth.emailInvalid')
            : refusedFieldsText(err, t, {
              full_name: t('admin.users.fullNameLabel'),
              company_name: t('admin.users.company'),
              website_domain: t('admin.users.website'),
              preferred_locale: t('admin.users.preferredLocale'),
            }) ?? settingsErrorMessage(err, t),
      );
    } finally {
      setEditLoading(false);
    }
  };

  const handleDeleteUser = async () => {
    setDeleteLoading(true);
    try {
      // The DELETE only queues the job; success is reported only once the
      // worker has actually removed the user (files first, then the DB).
      await adminDeleteUser(userId);
      const outcome = await waitForUserDeletion(() => adminGetUserDeletionStatus(userId));
      qc.invalidateQueries({ queryKey: ['admin-profiles'] });
      qc.invalidateQueries({ queryKey: ['admin-profile-count'] });
      qc.invalidateQueries({ queryKey: ['admin-workspaces'] });
      if (outcome.state === 'deleted') {
        toast.success(t('admin.users.deleteUserSuccess'));
        if (mountedRef.current) {
          setDeleteDialog(false);
          onBack();
        }
      } else if (outcome.state === 'failed') {
        toast.error(
          outcome.reason
            ? t('admin.users.deleteUserFailedWithReason', { reason: outcome.reason })
            : t('admin.users.deleteUserFailed'),
        );
      } else {
        toast.info(t('admin.users.deleteUserInProgress'));
        setDeleteDialog(false);
      }
    } catch (err) {
      const refusal = accountRefusal(err);
      toast.error(refusal ? t(refusal) : err.message || t('admin.users.deleteUserFailed'));
    } finally {
      setDeleteLoading(false);
    }
  };

  const handleToggleEmailVerified = async (next: boolean) => {
    setEmailVerifyLoading(true);
    try {
      await adminSetUserEmailVerified(userId, next);
      toast.success(t('admin.users.emailVerificationUpdated'));
      refetchStatus();
    } catch (err) {
      toast.error(err.message || t('admin.users.userUpdateFailed'));
    } finally {
      setEmailVerifyLoading(false);
    }
  };

  const handleRemoveRole = async () => {
    const role = roleToRemove;
    setRoleToRemove(null);
    if (!role) return;
    try {
      await removeRole.mutateAsync({ userId, role: role as AppRole });
      toast.success(t('admin.users.roleRemoved'));
    } catch (err) {
      const refusal = accountRefusal(err);
      toast.error(refusal ? t(refusal) : err.message || t('admin.users.blockFailed'));
    }
  };

  const backButton = (
    <nav className="flex items-center gap-1.5 text-sm text-muted-foreground" aria-label={t('admin.users.title')}>
      <button type="button" onClick={onBack} className="inline-flex items-center gap-1.5 rounded-md px-1.5 py-1 -ms-1.5 hover:bg-muted hover:text-foreground">
        <ArrowLeft className="h-4 w-4 rtl:rotate-180" />
        {t('admin.users.title')}
      </button>
      {detail?.profile && (
        <>
          <ChevronRight className="h-3.5 w-3.5 opacity-50 rtl:rotate-180" />
          <span className="truncate text-foreground">{detail.profile.full_name || detail.profile.email}</span>
        </>
      )}
    </nav>
  );

  if (isLoading) {
    return (
      <div className="space-y-6" dir={dir}>
        {backButton}
        <Card>
          <CardContent className="flex items-center gap-4 p-6">
            <Skeleton className="h-16 w-16 rounded-full" />
            <div className="flex-1 space-y-2">
              <Skeleton className="h-5 w-48" />
              <Skeleton className="h-4 w-64" />
            </div>
          </CardContent>
        </Card>
        <Skeleton className="h-10 w-full max-w-xl" />
        <Skeleton className="h-64 w-full" />
      </div>
    );
  }

  if (!detail && isError) {
    return <div className="space-y-6" dir={dir}>{backButton}<LoadFailed onRetry={() => void refetch()} /></div>;
  }

  if (!detail) {
    return (
      <div className="space-y-6" dir={dir}>
        {backButton}
        <Card>
          <CardContent className="flex flex-col items-center gap-3 py-16 text-center">
            <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
              <UserX className="h-5 w-5 text-muted-foreground" />
            </div>
            <p className="text-sm font-medium">{t('admin.users.userNotFound')}</p>
            <Button variant="outline" size="sm" onClick={onBack}>{t('admin.users.backToList')}</Button>
          </CardContent>
        </Card>
      </div>
    );
  }

  const p = detail.profile;
  const currentRoles: string[] = roles?.map(r => r.role) ?? detail.roles ?? [];
  const staffRoles = currentRoles.filter(r => r !== 'user');
  const workspaces = detail.workspaces ?? [];
  // The logo of the first workspace they own, on the photo's corner.
  const ownedLogo = workspaces.find(w => w.role === 'owner' && w.logo_url)?.logo_url ?? null;
  const emailVerified = !!authStatus?.email_confirmed_at;
  const lastSignIn = authStatus?.last_sign_in_at ?? null;

  return (
    <div className="space-y-6" dir={dir}>
      {backButton}

      {/* Header */}
      <Card className="overflow-hidden">
        <div className="flex flex-col gap-5 p-5 lg:flex-row lg:items-center lg:justify-between">
          <div className="flex min-w-0 items-center gap-4">
            <div className="relative shrink-0">
              <Avatar className="h-16 w-16 ring-4 ring-primary/10">
                {p.avatar_url ? <AvatarImage src={p.avatar_url} alt={p.full_name || p.email || ''} className="object-cover" /> : null}
                <OperatorAvatarFallback className="bg-primary/15 text-primary ring-0" iconClassName="h-8 w-8" />
              </Avatar>
              {ownedLogo && <WorkspaceBadge logoUrl={ownedLogo} className="h-6 w-6" />}
            </div>
            <div className="min-w-0 space-y-1.5">
              <div className="flex flex-wrap items-center gap-2">
                <h1 className="truncate text-xl font-bold tracking-tight">{p.full_name || p.email || '—'}</h1>
                {authStatus && (
                  isBanned
                    ? <StatusPill tone="danger" icon={Ban}>{t('admin.users.blocked')}</StatusPill>
                    : <StatusPill tone="success" icon={CheckCircle2}>{t('admin.users.active')}</StatusPill>
                )}
                {staffRoles.map(role => (
                  <StatusPill key={role} tone={role === 'admin' ? 'danger' : 'info'} icon={Shield}>{roleLabel(role)}</StatusPill>
                ))}
              </div>
              <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm text-muted-foreground">
                <button
                  type="button"
                  onClick={() => copyToClipboard(p.email)}
                  className="inline-flex min-w-0 items-center gap-1.5 hover:text-foreground"
                  title={t('admin.users.copy')}
                >
                  <Mail className="h-3.5 w-3.5 shrink-0" />
                  <span className="truncate" dir="ltr">{p.email}</span>
                  {authStatus && (
                    emailVerified
                      ? <CheckCircle2 className="h-3.5 w-3.5 shrink-0 text-success" aria-label={t('admin.users.emailVerifiedBadge')} />
                      : <AlertTriangle className="h-3.5 w-3.5 shrink-0 text-warning" aria-label={t('admin.users.emailUnverifiedBadge')} />
                  )}
                </button>
                {p.created_at && (
                  <span className="inline-flex items-center gap-1.5" title={format(new Date(p.created_at), 'yyyy-MM-dd HH:mm')}>
                    <Calendar className="h-3.5 w-3.5" />
                    {t('admin.users.joinedOn', { date: isolateLtr(format(new Date(p.created_at), 'yyyy-MM-dd')) })}
                  </span>
                )}
                {authStatus && (
                  <span className="inline-flex items-center gap-1.5" title={lastSignIn ? format(new Date(lastSignIn), 'yyyy-MM-dd HH:mm') : undefined}>
                    <Clock className="h-3.5 w-3.5" />
                    {lastSignIn
                      ? t('admin.users.lastSeen', { date: formatRelative(lastSignIn) })
                      : t('admin.users.neverSignedIn')}
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="flex shrink-0 flex-wrap items-center gap-2">
            <Button variant="outline" size="sm" className="gap-2" onClick={openEditDialog}>
              <Pencil className="h-4 w-4" />
              {t('admin.users.editUser')}
            </Button>
            <Button size="sm" className="gap-2" disabled={impersonateLoading || isBanned} onClick={handleImpersonate}>
              {impersonateLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <LogIn className="h-4 w-4" />}
              {t('admin.users.loginAsUser')}
            </Button>
            <DropdownMenu modal={false} dir={dir}>
              <DropdownMenuTrigger asChild>
                <Button variant="outline" size="icon" className="h-9 w-9" aria-label={t('admin.users.moreActions')} title={t('admin.users.moreActions')}>
                  <MoreHorizontal className="h-4 w-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-56">
                <DropdownMenuItem className="gap-2" disabled={resetLinkLoading} onSelect={() => setResetConfirm(true)}>
                  <Send className="h-4 w-4" /> {t('admin.users.sendResetLink')}
                </DropdownMenuItem>
                <DropdownMenuItem className="gap-2" onSelect={() => setPasswordDialog(true)}>
                  <KeyRound className="h-4 w-4" /> {t('admin.users.changePassword')}
                </DropdownMenuItem>
                <DropdownMenuItem className="gap-2" onSelect={() => setTab('security')}>
                  <ScrollText className="h-4 w-4" /> {t('admin.users.loginLogs')}
                </DropdownMenuItem>
                <DropdownMenuItem className="gap-2" onSelect={() => copyToClipboard(p.id)}>
                  <Fingerprint className="h-4 w-4" /> {t('admin.users.copyUserId')}
                </DropdownMenuItem>
                {p.avatar_url && (
                  <DropdownMenuItem className="gap-2" disabled={avatarLoading} onSelect={() => setAvatarConfirm(true)}>
                    <ImageOff className="h-4 w-4" /> {t('admin.users.removeAvatar')}
                  </DropdownMenuItem>
                )}
                <DropdownMenuSeparator />
                <DropdownMenuItem
                  className={cn('gap-2', !isBanned && 'text-destructive focus:text-destructive')}
                  // Which of the two it would do is not known without the status.
                  disabled={blockLoading || !authStatus}
                  onSelect={() => setBlockConfirm(true)}
                >
                  <Ban className="h-4 w-4" /> {isBanned ? t('admin.users.unblockUser') : t('admin.users.blockUser')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  className="gap-2 text-destructive focus:text-destructive"
                  disabled={deleteLoading}
                  onSelect={() => { setDeleteTyped(''); setDeleteDialog(true); }}
                >
                  <Trash2 className="h-4 w-4" /> {t('admin.users.deleteUser')}
                </DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Key figures */}
        <div className="grid grid-cols-2 divide-x divide-y border-t bg-muted/20 rtl:divide-x-reverse sm:grid-cols-4 sm:divide-y-0">
          <HeaderFigure label={t('admin.users.statWorkspaces')} value={String(workspaces.length)} />
          <HeaderFigure label={t('admin.users.colPhone')} value={phoneState ? <PhoneStatusCell masked={phoneState.phoneMasked ?? null} verified={phoneState.verified ?? null} /> : '—'} />
          <HeaderFigure label={t('admin.users.preferredLocale')} value={localeName(p.preferred_locale) || '—'} />
          <HeaderFigure label={t('admin.users.company')} value={p.company_name || '—'} />
        </div>
      </Card>

      {isBanned && (
        <div className="flex items-start gap-3 rounded-lg border border-destructive/30 bg-destructive/5 p-4 text-sm">
          <Ban className="mt-0.5 h-4 w-4 shrink-0 text-destructive" />
          <div className="flex-1">
            <p className="font-medium text-destructive">{t('admin.users.blockedBannerTitle')}</p>
            <p className="text-muted-foreground">{t('admin.users.blockedBannerDesc')}</p>
          </div>
          <Button size="sm" variant="outline" onClick={() => setBlockConfirm(true)} disabled={blockLoading}>
            {t('admin.users.unblockUser')}
          </Button>
        </div>
      )}

      <Tabs value={tab} onValueChange={setTab} dir={dir} className="space-y-4">
        <TabsList className="h-auto w-full flex-wrap justify-start">
          <TabsTrigger value="overview">{t('admin.users.tabOverview')}</TabsTrigger>
          <TabsTrigger value="workspaces" className="gap-1.5">
            {t('admin.users.tabWorkspaces')}
            <span className="rounded-full bg-muted px-1.5 text-[10px] tabular-nums text-muted-foreground">{workspaces.length}</span>
          </TabsTrigger>
          <TabsTrigger value="security">{t('admin.users.tabSecurity')}</TabsTrigger>
          <TabsTrigger value="messages">{t('admin.users.tabMessages')}</TabsTrigger>
          <TabsTrigger value="finance">{t('admin.users.tabFinance')}</TabsTrigger>
        </TabsList>

        {/* Overview */}
        <TabsContent value="overview" className="mt-0">
          <div className="grid items-start gap-4 lg:grid-cols-3">
            <Section
              className="lg:col-span-2"
              icon={Users}
              title={t('admin.users.profileInfo')}
              action={(
                <Button size="sm" variant="ghost" className="h-8 gap-1.5" onClick={openEditDialog}>
                  <Pencil className="h-3.5 w-3.5" /> {t('admin.users.edit')}
                </Button>
              )}
            >
              <dl className="grid gap-x-6 sm:grid-cols-2">
                <Field icon={Users} label={t('admin.users.fullNameLabel')} value={p.full_name} />
                <Field icon={Mail} label={t('admin.users.email')} value={p.email} ltr onCopy={() => copyToClipboard(p.email)} />
                <Field icon={Building2} label={t('admin.users.company')} value={p.company_name} />
                <Field icon={Link2} label={t('admin.users.website')} value={p.website_domain} ltr />
                <Field icon={Globe} label={t('admin.users.preferredLocale')} value={localeName(p.preferred_locale)} />
                <Field icon={Globe} label={t('admin.users.signupLocale')} value={localeName(p.signup_locale)} />
                <Field icon={Bot} label={t('admin.users.aiMode')} value={p.ai_mode} />
                <Field icon={Calendar} label={t('admin.users.joined')} value={p.created_at ? format(new Date(p.created_at), 'yyyy-MM-dd HH:mm') : null} />
              </dl>
            </Section>

            <div className="space-y-4">
              {detail.account && (
                <Section icon={Building2} title={t('admin.users.account')}>
                  <dl>
                    <Field label={t('admin.users.accountName')} value={detail.account.name} />
                    <Field label={t('admin.users.accountSlug')} value={detail.account.slug} ltr mono />
                    <Field label={t('admin.users.accountRole')} value={label(`invitations.roles.${detail.account.role}`, detail.account.role)} />
                  </dl>
                </Section>
              )}
              <Section icon={Fingerprint} title={t('admin.users.technicalDetails')}>
                <dl>
                  <Field label={t('admin.users.userId')} value={p.id} ltr mono onCopy={() => copyToClipboard(p.id)} />
                  {detail.account && (
                    <Field label={t('admin.users.accountId')} value={detail.account.id} ltr mono onCopy={() => copyToClipboard(detail.account!.id)} />
                  )}
                  <Field icon={MapPin} label={t('admin.users.signupIp')} value={p.signup_ip} ltr mono />
                  {authStatus?.created_at && (
                    <Field icon={Calendar} label={t('admin.users.authCreated')} value={format(new Date(authStatus.created_at), 'yyyy-MM-dd HH:mm')} />
                  )}
                </dl>
              </Section>
            </div>
          </div>
        </TabsContent>

        {/* Workspaces & plans */}
        <TabsContent value="workspaces" className="mt-0 space-y-3">
          {workspaces.length === 0 ? (
            <Card>
              <CardContent className="flex flex-col items-center gap-2 py-12 text-center">
                <div className="flex h-12 w-12 items-center justify-center rounded-full bg-muted">
                  <WorkspaceMark className="h-5 w-5 text-muted-foreground" />
                </div>
                <p className="text-sm text-muted-foreground">{t('admin.users.noWorkspaces')}</p>
              </CardContent>
            </Card>
          ) : (
            <>
              <p className="text-sm text-muted-foreground">{t('admin.users.plansHint')}</p>
              {workspaces.map(ws => <WorkspacePlanCard key={ws.id} workspace={ws} />)}
            </>
          )}
        </TabsContent>

        {/* Sign-in & security */}
        <TabsContent value="security" className="mt-0">
          <div className="grid gap-4 lg:grid-cols-2">
            <Section icon={ShieldCheck} title={t('admin.users.authStatus')}>
              <div className="divide-y">
                <SettingRow
                  label={t('admin.users.status')}
                  hint={!authStatus ? undefined : isBanned ? t('admin.users.blockConfirmDesc') : t('admin.users.activeHint')}
                  value={!authStatus ? '—' : isBanned
                    ? <StatusPill tone="danger" icon={Ban}>{t('admin.users.blocked')}</StatusPill>
                    : <StatusPill tone="success" icon={CheckCircle2}>{t('admin.users.active')}</StatusPill>}
                  action={(
                    <Button
                      size="sm"
                      variant={isBanned ? 'outline' : 'ghost'}
                      className={cn('h-8', !isBanned && 'text-destructive hover:bg-destructive/10 hover:text-destructive')}
                      disabled={blockLoading || !authStatus}
                      onClick={() => setBlockConfirm(true)}
                    >
                      {blockLoading && <Loader2 className="me-1 h-3 w-3 animate-spin" />}
                      {isBanned ? t('admin.users.unblockUser') : t('admin.users.blockUser')}
                    </Button>
                  )}
                />
                <SettingRow
                  label={t('admin.users.emailVerified')}
                  value={!authStatus ? '—' : emailVerified
                    ? <StatusPill tone="success" icon={CheckCircle2}>{t('admin.users.yes')}</StatusPill>
                    : <StatusPill tone="warning" icon={XCircle}>{t('admin.users.no')}</StatusPill>}
                  action={(
                    <Button
                      size="sm"
                      variant="ghost"
                      className="h-8"
                      disabled={emailVerifyLoading || !authStatus}
                      onClick={() => handleToggleEmailVerified(!emailVerified)}
                    >
                      {emailVerifyLoading && <Loader2 className="me-1 h-3 w-3 animate-spin" />}
                      {emailVerified ? t('admin.users.markEmailUnverified') : t('admin.users.markEmailVerified')}
                    </Button>
                  )}
                />
                <SettingRow
                  label={t('admin.users.lastSignIn')}
                  value={<span className="text-sm tabular-nums">{lastSignIn ? format(new Date(lastSignIn), 'yyyy-MM-dd HH:mm') : '—'}</span>}
                />
              </div>
            </Section>

            <Section icon={KeyRound} title={t('admin.users.passwordSection')} description={t('admin.users.passwordSectionHint')}>
              <div className="flex flex-wrap gap-2">
                <Button variant="outline" size="sm" className="gap-2" onClick={() => setResetConfirm(true)} disabled={resetLinkLoading}>
                  {resetLinkLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : <Send className="h-4 w-4" />}
                  {t('admin.users.sendResetLink')}
                </Button>
                <Button variant="outline" size="sm" className="gap-2" onClick={() => setPasswordDialog(true)}>
                  <KeyRound className="h-4 w-4" />
                  {t('admin.users.changePassword')}
                </Button>
              </div>
            </Section>

            <Section
              icon={Shield}
              title={t('admin.users.platformRoles')}
              description={t('admin.users.platformRolesHint')}
              action={(
                <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={() => { setSelectedRole(''); setRoleDialog(true); }}>
                  <Plus className="h-3.5 w-3.5" /> {t('admin.users.assignRole')}
                </Button>
              )}
            >
              {currentRoles.length === 0 ? (
                <p className="text-sm text-muted-foreground">{t('admin.users.noPlatformRoles')}</p>
              ) : (
                <div className="flex flex-wrap gap-2">
                  {currentRoles.map(role => (
                    <span
                      key={role}
                      className={cn(
                        'inline-flex items-center gap-1.5 rounded-full border py-1 pe-1 ps-3 text-xs font-medium',
                        role === 'admin' ? 'border-destructive/30 bg-destructive/10 text-destructive' : 'border-border bg-muted/50',
                      )}
                    >
                      {roleLabel(role)}
                      <button
                        type="button"
                        onClick={() => setRoleToRemove(role)}
                        aria-label={t('admin.users.removeRole')}
                        title={t('admin.users.removeRole')}
                        className="flex h-5 w-5 items-center justify-center rounded-full hover:bg-background/80"
                      >
                        <X className="h-3 w-3" />
                      </button>
                    </span>
                  ))}
                </div>
              )}
            </Section>

            <AdminPhoneVerificationCard userId={userId} />

            <LoginHistoryCard email={p.email} className="lg:col-span-2" />
          </div>
        </TabsContent>

        <TabsContent value="messages" className="mt-0">
          <UserMessagesCard userId={userId} />
        </TabsContent>

        <TabsContent value="finance" className="mt-0">
          <UserBillingAccountsCard userId={userId} />
        </TabsContent>
      </Tabs>

      {/* ── Dialogs ── */}
      <AlertDialog open={deleteDialog} onOpenChange={(v) => { setDeleteDialog(v); if (!v) setDeleteTyped(''); }}>
        <AlertDialogContent dir={dir} className={dir === 'rtl' ? 'text-right' : undefined}>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-destructive">{t('admin.users.deleteUserConfirmTitle')}</AlertDialogTitle>
            <AlertDialogDescription>{t('admin.users.deleteUserConfirmDesc')}</AlertDialogDescription>
          </AlertDialogHeader>
          <div className="space-y-2">
            <label className="text-xs text-muted-foreground">{t('admin.users.deleteUserTypeToConfirm')}</label>
            <Input
              value={deleteTyped}
              onChange={(e) => setDeleteTyped(e.target.value)}
              placeholder={p.email || ''}
              autoComplete="off"
              dir="ltr"
            />
            {deleteLoading && (
              <p className="flex items-center gap-2 text-xs text-muted-foreground">
                <Loader2 className="h-3 w-3 animate-spin" />
                {t('admin.users.deleteUserRunning')}
              </p>
            )}
          </div>
          <AlertDialogFooter className={dir === 'rtl' ? 'sm:flex-row-reverse sm:justify-start' : undefined}>
            <AlertDialogCancel disabled={deleteLoading}>{t('admin.users.cancelAction')}</AlertDialogCancel>
            <AlertDialogAction
              onClick={(e) => { e.preventDefault(); handleDeleteUser(); }}
              disabled={deleteLoading || deleteTyped.trim().toLowerCase() !== (p.email || '').toLowerCase()}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            >
              {deleteLoading ? <Loader2 className="h-4 w-4 animate-spin" /> : t('admin.users.deleteUser')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <ConfirmDialog
        open={resetConfirm}
        onOpenChange={setResetConfirm}
        title={t('admin.users.resetLinkConfirmTitle')}
        description={t('admin.users.resetLinkConfirmDesc').replace('{email}', p.email || '')}
        onConfirm={handleSendResetLink}
      />

      <ConfirmDialog
        open={blockConfirm}
        onOpenChange={setBlockConfirm}
        title={isBanned ? t('admin.users.unblockConfirmTitle') : t('admin.users.blockConfirmTitle')}
        description={isBanned ? t('admin.users.unblockConfirmDesc') : t('admin.users.blockConfirmDesc')}
        destructive={!isBanned}
        onConfirm={handleToggleBlock}
      />

      <ConfirmDialog
        open={avatarConfirm}
        onOpenChange={setAvatarConfirm}
        title={t('admin.users.removeAvatarConfirmTitle')}
        description={t('admin.users.removeAvatarConfirmDesc')}
        destructive
        onConfirm={handleRemoveAvatar}
      />

      <ConfirmDialog
        open={!!roleToRemove}
        onOpenChange={o => { if (!o) setRoleToRemove(null); }}
        title={t('admin.users.removeRoleConfirmTitle', { role: roleToRemove ? roleLabel(roleToRemove) : '' })}
        description={t('admin.users.removeRoleConfirmDesc')}
        destructive
        onConfirm={handleRemoveRole}
      />

      {/* Edit User Dialog */}
      <Dialog open={editDialog} onOpenChange={setEditDialog}>
        <DialogContent className="sm:max-w-lg" dir={dir}>
          <DialogHeader className={dir === 'rtl' ? 'text-right sm:text-right' : undefined}>
            <DialogTitle className="flex items-center gap-2">
              <Pencil className="h-5 w-5" />
              {t('admin.users.editUser')}
            </DialogTitle>
            <DialogDescription>{t('admin.users.editUserDesc')}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-4 sm:grid-cols-2">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t('admin.users.fullNameLabel')}</label>
              <Input value={editForm.full_name} onChange={e => setEditForm(f => ({ ...f, full_name: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t('admin.users.email')}</label>
              <Input dir="ltr" value={editForm.email} onChange={e => setEditForm(f => ({ ...f, email: e.target.value }))} />
              <p className="text-[11px] text-muted-foreground">{t('admin.users.emailEditHint')}</p>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t('admin.users.company')}</label>
              <Input value={editForm.company_name} onChange={e => setEditForm(f => ({ ...f, company_name: e.target.value }))} />
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t('admin.users.website')}</label>
              {/* Fixed once registered (owner, 2026-10-28); the server refuses a change too. */}
              <Input
                dir="ltr"
                value={editForm.website_domain}
                disabled={websiteFixed}
                onChange={e => setEditForm(f => ({ ...f, website_domain: e.target.value }))}
              />
              {websiteFixed && <p className="text-[11px] text-muted-foreground">{t('admin.users.websiteFixedHint')}</p>}
            </div>
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">{t('admin.users.phoneNumber')}</label>
              <AdminPhoneField
                phone={editForm.phone}
                country={editForm.phone_country}
                disabled={editForm.opened_phone === null}
                onPhoneChange={v => setEditForm(f => ({ ...f, phone: v }))}
                onCountryChange={v => setEditForm(f => ({ ...f, phone_country: v }))}
              />
              <p className="text-[11px] text-muted-foreground">{t('admin.users.phoneEditHint')}</p>
            </div>
            {canSwitchLanguage && (
            <div className="space-y-1.5 sm:col-span-2">
              <label className="text-xs font-medium text-muted-foreground">{t('admin.users.preferredLocale')}</label>
              <Select value={editForm.preferred_locale} onValueChange={v => setEditForm(f => ({ ...f, preferred_locale: v }))}>
                <SelectTrigger aria-label={t('admin.users.preferredLocale')}><SelectValue placeholder={t('admin.users.localeNotSet')} /></SelectTrigger>
                <SelectContent>
                  {allowedLocales.map((loc) => (
                    <SelectItem key={loc} value={loc}>{localeName(loc)}</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            )}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setEditDialog(false)}>{t('admin.users.cancel')}</Button>
            <Button onClick={handleSaveProfile} disabled={editLoading}>
              {editLoading && <Loader2 className="h-4 w-4 animate-spin me-2" />}
              {t('admin.users.saveChanges')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Change Password Dialog */}
      <Dialog open={passwordDialog} onOpenChange={o => { setPasswordDialog(o); if (!o) setNewPassword(''); }}>
        <DialogContent className="sm:max-w-sm" dir={dir}>
          <DialogHeader className={dir === 'rtl' ? 'text-right sm:text-right' : undefined}>
            <DialogTitle className="flex items-center gap-2">
              <KeyRound className="h-5 w-5" />
              {t('admin.users.changePassword')}
            </DialogTitle>
            <DialogDescription>
              {t('admin.users.changePasswordFor')} <strong dir="ltr">{p.email}</strong>
            </DialogDescription>
          </DialogHeader>
          <Input
            type="password"
            dir="ltr"
            placeholder={t('admin.users.newPasswordPlaceholder')}
            value={newPassword}
            onChange={e => setNewPassword(canonicalPassword(e.target.value))}
            onKeyDown={e => { if (e.key === 'Enter' && newPassword.length >= 8) handleChangePassword(); }}
            autoFocus
            autoComplete="new-password"
          />
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => { setPasswordDialog(false); setNewPassword(''); }}>{t('admin.users.cancel')}</Button>
            <Button onClick={handleChangePassword} disabled={passwordLoading || newPassword.length < 8}>
              {passwordLoading && <Loader2 className="h-4 w-4 animate-spin me-2" />}
              {t('admin.users.changePassword')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* Assign Platform Role Dialog */}
      <Dialog open={roleDialog} onOpenChange={setRoleDialog}>
        <DialogContent className="sm:max-w-md" dir={dir}>
          <DialogHeader className={dir === 'rtl' ? 'text-right sm:text-right' : undefined}>
            <DialogTitle>{t('admin.users.assignPlatformRole')}</DialogTitle>
          </DialogHeader>
          <div className="space-y-2" role="radiogroup">
            {[
              { value: 'admin', label: t('admin.users.roleAdminLabel'), desc: t('admin.users.roleAdminDesc') },
              { value: 'moderator', label: t('admin.users.roleModeratorLabel'), desc: t('admin.users.roleModeratorDesc') },
              { value: 'user', label: t('admin.users.roleUserLabel'), desc: t('admin.users.roleUserDesc') },
            ].map(r => {
              const alreadyAssigned = currentRoles.includes(r.value);
              const on = selectedRole === r.value;
              return (
                <button
                  key={r.value}
                  type="button"
                  role="radio"
                  aria-checked={on}
                  disabled={alreadyAssigned}
                  onClick={() => setSelectedRole(r.value)}
                  className={cn(
                    'w-full rounded-lg border p-3 text-start transition-colors',
                    on
                      ? 'border-primary bg-primary/5 ring-1 ring-primary'
                      : alreadyAssigned
                        ? 'cursor-not-allowed border-border bg-muted/30 opacity-50'
                        : 'border-border hover:border-primary/40 hover:bg-muted/50',
                  )}
                >
                  <div className="flex items-center justify-between">
                    <span className="text-sm font-medium">{r.label}</span>
                    {alreadyAssigned && <Badge variant="outline" className="text-[10px]">{t('admin.users.assigned')}</Badge>}
                  </div>
                  <p className="mt-0.5 text-xs text-muted-foreground">{r.desc}</p>
                </button>
              );
            })}
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setRoleDialog(false)}>{t('admin.users.cancel')}</Button>
            <Button
              disabled={!selectedRole || currentRoles.includes(selectedRole) || assignRole.isPending}
              onClick={async () => {
                if (!selectedRole) return;
                try {
                  await assignRole.mutateAsync({ userId, role: selectedRole as AppRole });
                  toast.success(t('admin.users.roleAssigned'));
                  setSelectedRole('');
                  setRoleDialog(false);
                } catch (err) {
                  toast.error(err.message || t('admin.users.blockFailed'));
                }
              }}
            >
              {assignRole.isPending && <Loader2 className="h-4 w-4 animate-spin me-2" />}
              {t('admin.users.assign')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}

/* ─── Recent sign-ins ─── */
function LoginHistoryCard({ email, className }: { email: string; className?: string }) {
  const { t } = useTranslation();
  const { data: logs, isError, refetch } = useQuery({
    queryKey: ['admin-login-logs', email],
    queryFn: async () => {
      const body = await adminFetch<{ attempts: LoginAttempt[] }>(
        `/api/admin/management/login-attempts?email=${encodeURIComponent(email)}&limit=50`,
      );
      return body.attempts;
    },
    enabled: !!email,
  });
  const failed = logs?.filter(l => !l.success).length ?? 0;

  return (
    <Section
      className={className}
      icon={ScrollText}
      title={t('admin.users.loginLogs')}
      description={t('admin.users.loginLogsHint')}
      action={logs && logs.length > 0 ? (
        <span className="text-xs text-muted-foreground tabular-nums">
          {t('admin.users.loginSummary', { total: String(logs.length), failed: String(failed) })}
        </span>
      ) : undefined}
    >
      {!logs && isError ? <LoadFailed onRetry={() => void refetch()} /> : !logs && email ? (
        <div className="space-y-2">
          {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
        </div>
      ) : !logs?.length ? (
        <p className="py-6 text-center text-sm text-muted-foreground">{t('admin.users.noLoginAttempts')}</p>
      ) : (
        <div className="max-h-[360px] overflow-y-auto rounded-md border">
          <Table>
            <TableHeader>
              <TableRow className="bg-muted/30 hover:bg-muted/30">
                <TableHead>{t('admin.users.colStatus')}</TableHead>
                <TableHead>{t('admin.users.ip')}</TableHead>
                <TableHead>{t('admin.users.colTime')}</TableHead>
              </TableRow>
            </TableHeader>
            <TableBody>
              {logs.map((log) => (
                <TableRow key={log.id}>
                  <TableCell>
                    {log.success
                      ? <StatusPill tone="success" icon={CheckCircle2}>{t('admin.users.successful')}</StatusPill>
                      : <StatusPill tone="danger" icon={XCircle}>{t('admin.users.failedAttempt')}</StatusPill>}
                  </TableCell>
                  <TableCell className="font-mono text-xs text-muted-foreground" dir="ltr">{log.ip_address || '—'}</TableCell>
                  <TableCell className="whitespace-nowrap text-xs text-muted-foreground tabular-nums">
                    {format(new Date(log.created_at), 'yyyy-MM-dd HH:mm:ss')}
                  </TableCell>
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      )}
    </Section>
  );
}

/* ─── One workspace with its plan ─── */
function WorkspacePlanCard({ workspace }: { workspace: { id: string; name: string; slug: string; role: string; logo_url?: string | null } }) {
  const { t, dir, locale } = useTranslation();
  const label = useLabel();
  const { data: planData, isLoading, isError, refetch } = useWorkspacePlan(workspace.id);
  const { data: allPlans } = useAdminPlans();
  const assignPlan = useAssignPlan();
  const revokePlan = useRevokePlan();

  const [dialogOpen, setDialogOpen] = useState(false);
  const [revokeOpen, setRevokeOpen] = useState(false);
  /** A revoke was refused: another plan runs than the one asked about. */
  const [revokeChanged, setRevokeChanged] = useState(false);
  const [selectedPlanId, setSelectedPlanId] = useState('');
  const [expiresAt, setExpiresAt] = useState('');
  const [expiryPrefill, setExpiryPrefill] = useState<ExpiryPrefill | null>(null);
  /** An assignment waiting for the admin's answer; `asking` false keeps the text while the dialog closes. */
  const [ask, setAsk] = useState({ asking: false, question: '', warnings: [] as string[], seen: undefined as string | undefined });

  const sub = planData?.subscription;
  const plan = planData?.plan;
  const hasActiveSub = !!sub && ['active', 'trialing'].includes(sub.status || '');

  // What an assignment or a revoke replaces, as on Super Admin → Plans: the
  // admin list says whether the period was paid for, which the card's own
  // read (a member may see it) does not.
  const { data: subscriptions, isLoading: subscriptionsLoading, refetch: readSubscriptions } = useAdminSubscriptions({ enabled: dialogOpen || revokeOpen });
  const subIn = (rows: SubscriptionRow[] | undefined) => rows?.find((row) => row.workspace_id === workspace.id);
  /** What an answer is about: sent along, so another plan that runs by then is asked about again. */
  const seenIn = (rows: SubscriptionRow[] | undefined) => (rows ? subscriptionMark(subIn(rows)) : undefined);
  const planById = (id: string | null | undefined) => allPlans?.find((pl) => pl.id === id);
  const runningIn = (row: SubscriptionRow | undefined) => {
    const runningIsFree = Boolean(planById(row?.plan_id)?.is_free);
    return { running: runningPeriod(row, runningIsFree), runningIsFree, runningPlan: planName(planById(row?.plan_id) ?? row?.billing_plans, locale) };
  };
  const { running, runningPlan } = runningIn(subIn(subscriptions));
  const chosenEnd = assignExpiresAt(expiresAt, expiryPrefill);
  // Without a date, the server's default: one month on.
  const newEnd = chosenEnd ? new Date(chosenEnd) : adminAssignmentEnd(new Date(), 'monthly');
  const newEndPassed = !(newEnd.getTime() > Date.now());

  const openDialog = () => {
    setSelectedPlanId(plan?.id || '');
    // Only a future end is offered: the assign route refuses one in the past
    // (an ended subscription's end), and an empty field means one interval on.
    // Left as shown, the exact end is sent back (assignPlanExpiry.ts).
    const prefill = assignExpiryPrefill(sub?.current_period_end);
    setExpiryPrefill(prefill);
    setExpiresAt(prefill?.date ?? '');
    setDialogOpen(true);
  };

  /** Asks first when the assignment would cut a running period, or replace one the customer paid for. */
  const handleSave = () => {
    if (!selectedPlanId || newEndPassed) return;
    askAssign(subscriptions, false);
  };

  const askAssign = (rows: SubscriptionRow[] | undefined, changed: boolean) => {
    const seen = seenIn(rows);
    const question = assignmentQuestion(t, locale, {
      known: rows !== undefined, changed, ...runningIn(subIn(rows)),
      newPlan: planName(planById(selectedPlanId), locale), newEnd,
    });
    if (question) setAsk({ asking: true, seen, ...question });
    else void runAssign(seen);
  };

  /** The list as it is now, or undefined when it cannot be read. */
  const freshSubscriptions = async () => {
    const read = await readSubscriptions();
    return read.isSuccess ? read.data : undefined;
  };

  const runAssign = async (seen: string | undefined) => {
    try {
      await assignPlan.mutateAsync({ workspaceId: workspace.id, planId: selectedPlanId, expiresAt: chosenEnd, seen });
      toast.success(t('admin.users.planAssigned'));
      setDialogOpen(false);
    } catch (err) {
      if (isSubscriptionChanged(err)) return askAssign(await freshSubscriptions(), true);
      toast.error(err.message || t('admin.users.planAssignFailed'));
    }
  };

  const handleRevoke = async () => {
    setRevokeOpen(false);
    try {
      await revokePlan.mutateAsync({ workspaceId: workspace.id, seen: seenIn(subscriptions) });
      toast.success(t('admin.users.planRevoked'));
    } catch (err) {
      if (isSubscriptionChanged(err)) {
        const rows = await freshSubscriptions();
        void refetch();
        if (rows && !subIn(rows)) {
          toast.error(t('admin.plans.assign.changed'));
          return;
        }
        setRevokeChanged(true);
        setRevokeOpen(true);
        return;
      }
      toast.error(err.message || t('admin.users.planRevokeFailed'));
    }
  };

  const fmt = (s: string | null | undefined) => s ? format(new Date(s), 'yyyy-MM-dd') : '—';
  const statusText = sub?.status ? label(`admin.plans.statuses.${sub.status}`, sub.status) : '—';

  return (
    <Card>
      <CardContent className="p-0">
        <div className="flex flex-col gap-3 p-4 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex min-w-0 items-center gap-3">
            <WorkspaceMark
              logoUrl={workspace.logo_url}
              className="h-10 w-10 shrink-0 overflow-hidden rounded-lg bg-primary/10 text-primary"
              imageClassName="h-full w-full object-cover"
            />
            <div className="min-w-0">
              <div className="flex flex-wrap items-center gap-2">
                <p className="truncate text-sm font-semibold">{workspace.name}</p>
                <Badge variant={workspace.role === 'owner' ? 'default' : 'secondary'} className="h-5 px-1.5 text-[10px]">
                  {label(`invitations.roles.${workspace.role}`, workspace.role)}
                </Badge>
              </div>
              <code className="text-xs text-muted-foreground" dir="ltr">{workspace.slug}</code>
            </div>
          </div>
          <div className="flex items-center gap-2">
            {hasActiveSub && (
              <Button
                size="sm"
                variant="ghost"
                className="h-8 text-destructive hover:bg-destructive/10 hover:text-destructive"
                onClick={() => { setRevokeChanged(false); setRevokeOpen(true); }}
                disabled={revokePlan.isPending}
              >
                {t('admin.users.revokePlan')}
              </Button>
            )}
            <Button size="sm" variant="outline" className="h-8 gap-1.5" onClick={openDialog} disabled={!planData}>
              <CreditCard className="h-3.5 w-3.5" />
              {t('admin.users.changePlan')}
            </Button>
          </div>
        </div>

        {isError && !planData ? (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t px-4 py-3 text-sm" role="alert">
            <span className="text-destructive">{t('admin.users.planLoadFailed')}</span>
            <Button size="sm" variant="outline" className="h-8" onClick={() => refetch()}>{t('common.retry')}</Button>
          </div>
        ) : (
        <div className="grid grid-cols-2 gap-px border-t bg-border sm:grid-cols-4">
          {isLoading ? (
            Array.from({ length: 4 }).map((_, i) => (
              <div key={i} className="bg-card p-3"><Skeleton className="h-8 w-full" /></div>
            ))
          ) : (
            <>
              <PlanFigure
                label={t('admin.users.currentPlan')}
                value={(
                  <span className={cn('font-semibold', !hasActiveSub && 'text-muted-foreground')}>
                    {plan?.name || t('admin.users.noActiveSub')}
                  </span>
                )}
              />
              <PlanFigure
                label={t('admin.users.planStatus')}
                value={sub?.status
                  ? <StatusPill tone={hasActiveSub ? 'success' : 'neutral'}>{statusText}</StatusPill>
                  : '—'}
              />
              {/* A bought plan keeps the date its trial ended: only a running trial shows it. */}
              {sub?.status === 'trialing'
                ? <PlanFigure label={t('admin.users.trialEnd')} value={<span className="tabular-nums">{fmt(sub.trial_end)}</span>} />
                : <PlanFigure label={t('admin.users.periodStart')} value={<span className="tabular-nums">{fmt(sub?.current_period_start)}</span>} />}
              <PlanFigure label={t('admin.users.periodEnd')} value={<span className="tabular-nums">{fmt(sub?.current_period_end)}</span>} />
            </>
          )}
        </div>
        )}
        {sub?.cancel_at_period_end && (
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 border-t px-4 py-2 text-xs text-muted-foreground">
            <span className="inline-flex items-center gap-1 text-warning">
              <AlertTriangle className="h-3 w-3" /> {t('admin.users.cancelAtPeriodEnd')}
            </span>
          </div>
        )}
      </CardContent>

      <ConfirmDialog
        open={revokeOpen}
        onOpenChange={setRevokeOpen}
        title={t('admin.users.revokeConfirmTitle')}
        description={t('admin.users.revokeConfirm')}
        warnings={[
          ...(revokeChanged ? [t('admin.plans.assign.changed')] : []),
          ...(!subscriptions && !subscriptionsLoading ? [t('admin.plans.assign.unknown')] : paidPeriodWarnings(t, running)),
        ]}
        destructive
        checking={subscriptionsLoading}
        onConfirm={handleRevoke}
      />

      <ConfirmDialog
        open={ask.asking}
        onOpenChange={(open) => { if (!open) setAsk((a) => ({ ...a, asking: false })); }}
        title={t('admin.plans.assign.confirmTitle')}
        description={ask.question}
        warnings={ask.warnings}
        destructive
        onConfirm={() => void runAssign(ask.seen)}
      />

      <Dialog open={dialogOpen} onOpenChange={setDialogOpen}>
        <DialogContent className="sm:max-w-md" dir={dir}>
          <DialogHeader className={dir === 'rtl' ? 'text-right sm:text-right' : undefined}>
            <DialogTitle className="flex items-center gap-2">
              <CreditCard className="h-5 w-5" /> {t('admin.users.assignPlan')}
            </DialogTitle>
            <DialogDescription>{workspace.name}</DialogDescription>
          </DialogHeader>
          <div className="space-y-4">
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t('admin.users.selectPlan')}</label>
              <Select value={selectedPlanId} onValueChange={setSelectedPlanId}>
                <SelectTrigger><SelectValue placeholder={t('admin.users.selectPlan')} /></SelectTrigger>
                <SelectContent>
                  {allPlans?.map((pl) => (
                    <SelectItem key={pl.id} value={pl.id}>{pl.name} ({pl.slug})</SelectItem>
                  ))}
                </SelectContent>
              </Select>
            </div>
            <div className="space-y-1.5">
              <label className="text-xs font-medium text-muted-foreground">{t('admin.users.expiresAt')}</label>
              <Input type="date" dir="ltr" value={expiresAt} onChange={e => setExpiresAt(e.target.value)} />
            </div>
            <div className="space-y-1 text-xs text-muted-foreground">
              {subscriptions
                ? <p>{runningPeriodText(t, locale, running, runningPlan)}</p>
                : !subscriptionsLoading && <p className="text-destructive">{t('admin.plans.assign.unknown')}</p>}
              {newEndPassed
                ? <p className="text-destructive">{t('admin.plans.assign.endPassed')}</p>
                : <p>{t('admin.plans.assign.newEnd', { end: newEnd.toLocaleDateString(locale) })}</p>}
            </div>
          </div>
          <DialogFooter className="gap-2">
            <Button variant="outline" onClick={() => setDialogOpen(false)}>{t('admin.users.cancel')}</Button>
            <Button onClick={handleSave} disabled={!selectedPlanId || newEndPassed || subscriptionsLoading || assignPlan.isPending}>
              {assignPlan.isPending && <Loader2 className="h-4 w-4 animate-spin me-2" />}
              {t('admin.users.save')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </Card>
  );
}

/* ─── Sent messages (emails + SMS) ─── */
function UserMessagesCard({ userId }: { userId: string }) {
  const { t, dir } = useTranslation();
  const { data, isLoading, isError } = useQuery({
    queryKey: ['admin-user-messages', userId],
    queryFn: () => adminGetUserMessages(userId, 100),
    enabled: !!userId,
    retry: false,
  });

  const fmt = (v: string | null) => (v ? format(new Date(v), 'yyyy-MM-dd HH:mm') : '—');
  const statusVariant = (s: string | null): BadgeVariant =>
    s === 'sent' || s === 'delivered' ? 'secondary' : s === 'failed' || s === 'error' ? 'destructive' : 'outline';
  const [detail, setDetail] = useState<{ title: string; rows: { label: string; value: string | null | undefined }[]; json?: unknown } | null>(null);

  const bodyOf = (meta: unknown): string | null => {
    if (!meta || typeof meta !== 'object') return null;
    const m = meta as Record<string, unknown>;
    const raw = m.text || m.body || m.message || m.content || m.html;
    if (typeof raw !== 'string') return null;
    return raw.replace(/<style[\s\S]*?<\/style>/gi, '').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim() || null;
  };

  return (
    <Section icon={MessageSquare} title={t('admin.users.messagesTitle')}>
      <div dir={dir}>
        {isLoading && (
          <div className="space-y-2">
            {Array.from({ length: 3 }).map((_, i) => <Skeleton key={i} className="h-10 w-full" />)}
          </div>
        )}
        {isError && <p className="text-sm text-destructive">{t('admin.users.messagesLoadFailed')}</p>}

        {data && (
          <Tabs defaultValue="emails" dir={dir}>
            <TabsList>
              <TabsTrigger value="emails">
                {t('admin.users.messagesEmails')} ({data.emails.length})
              </TabsTrigger>
              <TabsTrigger value="sms">
                {t('admin.users.messagesSms')} ({data.sms.length})
              </TabsTrigger>
            </TabsList>

            <TabsContent value="emails" className="mt-3 space-y-3">
              <p className="text-xs text-muted-foreground">{t('admin.users.messagesEmailsNote')}</p>
              {data.emails.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{t('admin.users.messagesNoEmails')}</p>
              ) : (
                <div className="overflow-x-auto rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                        <TableHead>{t('admin.users.colSubject')}</TableHead>
                        <TableHead>{t('admin.users.colTemplate')}</TableHead>
                        <TableHead>{t('admin.users.colStatus')}</TableHead>
                        <TableHead>{t('admin.users.colProvider')}</TableHead>
                        <TableHead>{t('admin.users.colSentAt')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.emails.map(m => (
                        <TableRow
                          key={m.id}
                          className="cursor-pointer"
                          onClick={() => setDetail({
                            title: t('admin.users.msgDetailEmail'),
                            rows: [
                              { label: t('admin.users.colSubject'), value: m.subject },
                              { label: t('admin.users.msgRecipient'), value: m.recipient_email },
                              { label: t('admin.users.colTemplate'), value: m.template_slug },
                              { label: t('admin.users.colStatus'), value: m.status },
                              { label: t('admin.users.colProvider'), value: m.provider_name },
                              { label: t('admin.users.colSentAt'), value: fmt(m.sent_at || m.created_at) },
                              { label: t('admin.users.msgError'), value: m.error_message },
                              { label: t('admin.users.msgBody'), value: bodyOf(m.metadata) ?? t('admin.users.msgNoBody') },
                            ],
                            json: m.metadata,
                          })}
                        >
                          <TableCell className="max-w-[260px] truncate text-sm">{m.subject || '—'}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{m.template_slug || '—'}</TableCell>
                          <TableCell>
                            <Badge variant={statusVariant(m.status)} className="text-xs">{m.status || '—'}</Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{m.provider_name || '—'}</TableCell>
                          <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{fmt(m.sent_at || m.created_at)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </TabsContent>

            <TabsContent value="sms" className="mt-3">
              {data.sms.length === 0 ? (
                <p className="py-6 text-center text-sm text-muted-foreground">{t('admin.users.messagesNoSms')}</p>
              ) : (
                <div className="overflow-x-auto rounded-md border">
                  <Table>
                    <TableHeader>
                      <TableRow className="bg-muted/30 hover:bg-muted/30">
                        <TableHead>{t('admin.users.colRecipient')}</TableHead>
                        <TableHead>{t('admin.users.colPurpose')}</TableHead>
                        <TableHead>{t('admin.users.colStatus')}</TableHead>
                        <TableHead>{t('admin.users.colProvider')}</TableHead>
                        <TableHead>{t('admin.users.colSentAt')}</TableHead>
                      </TableRow>
                    </TableHeader>
                    <TableBody>
                      {data.sms.map(m => (
                        <TableRow
                          key={m.id}
                          className="cursor-pointer"
                          onClick={() => setDetail({
                            title: t('admin.users.msgDetailSms'),
                            rows: [
                              { label: t('admin.users.msgRecipient'), value: m.phone_masked },
                              { label: t('admin.users.colPurpose'), value: m.purpose },
                              { label: t('admin.users.colStatus'), value: m.delivery_status },
                              { label: t('admin.users.colProvider'), value: m.provider_name },
                              { label: t('admin.users.colSentAt'), value: fmt(m.sent_at || m.created_at) },
                            ],
                          })}
                        >
                          <TableCell className="whitespace-nowrap text-sm" dir="ltr">{m.phone_masked || '—'}</TableCell>
                          <TableCell className="text-xs text-muted-foreground">{m.purpose || '—'}</TableCell>
                          <TableCell>
                            <Badge variant={statusVariant(m.delivery_status)} className="text-xs">{m.delivery_status || '—'}</Badge>
                          </TableCell>
                          <TableCell className="text-xs text-muted-foreground">{m.provider_name || '—'}</TableCell>
                          <TableCell className="whitespace-nowrap text-xs text-muted-foreground">{fmt(m.sent_at || m.created_at)}</TableCell>
                        </TableRow>
                      ))}
                    </TableBody>
                  </Table>
                </div>
              )}
            </TabsContent>
          </Tabs>
        )}
        <DetailDialog
          open={!!detail}
          onClose={() => setDetail(null)}
          title={detail?.title || ''}
          rows={detail?.rows || []}
          json={detail?.json}
        />
      </div>
    </Section>
  );
}

/* ─── One message's details ─── */
function DetailDialog({
  open, onClose, title, rows, json,
}: {
  open: boolean;
  onClose: () => void;
  title: string;
  rows: { label: string; value: string | null | undefined }[];
  json?: unknown;
}) {
  const { t, dir } = useTranslation();
  const hasJson = json != null && !(typeof json === 'object' && Object.keys(json as object).length === 0);
  return (
    <Dialog open={open} onOpenChange={o => { if (!o) onClose(); }}>
      <DialogContent className="sm:max-w-2xl max-h-[85vh] overflow-y-auto" dir={dir}>
        <DialogHeader className={dir === 'rtl' ? 'text-right sm:text-right' : ''}>
          <DialogTitle>{title}</DialogTitle>
        </DialogHeader>
        <div className="space-y-2 text-sm">
          {rows.filter(r => r.value).map(r => (
            <div key={r.label} className="flex items-start justify-between gap-3 rounded-md bg-muted/50 px-3 py-2">
              <span className="text-muted-foreground shrink-0">{r.label}</span>
              <span className="font-medium break-all text-end"><bdi>{r.value}</bdi></span>
            </div>
          ))}
          <div>
            <p className="text-xs text-muted-foreground mb-1">{t('admin.users.detailRaw')}</p>
            {hasJson ? (
              <pre dir="ltr" className="max-h-[40vh] overflow-auto rounded-md border bg-muted/40 p-3 text-[11px] leading-relaxed whitespace-pre-wrap break-all">
                {JSON.stringify(json, null, 2)}
              </pre>
            ) : (
              <p className="text-xs text-muted-foreground">{t('admin.users.detailNoRaw')}</p>
            )}
          </div>
        </div>
        <DialogFooter>
          <Button variant="outline" onClick={onClose}>{t('admin.users.detailClose')}</Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
