import { useState, useEffect, useMemo, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation, type TranslationKey } from '@/i18n';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import {
  useContacts, useCreateContact, useBulkDeleteContacts,
} from '@/hooks/useContacts';
import { useContactChannels } from '@/hooks/useContactChannels';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Badge } from '@/components/ui/badge';
import { Checkbox } from '@/components/ui/checkbox';
import {
  Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle, DialogTrigger,
} from '@/components/ui/dialog';
import {
  DropdownMenu, DropdownMenuContent, DropdownMenuItem,
  DropdownMenuSeparator, DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent,
  AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import {
  Plus, Search, Filter, Download, Upload, MoreHorizontal, Star, Eye,
  Mail, Phone, Users, ChevronDown, Trash2, Loader2, FileDown, X, Lock,
  MessageSquare, PhoneCall, AlertCircle,
} from 'lucide-react';
import { usePlanAccess } from '@/hooks/useEntitlements';
import { useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { isReadOnlyRole } from '../../../shared/readOnlyRole';
import { useIsMobile } from '@/hooks/use-mobile';
import { cn } from '@/lib/utils';
import { downloadCsvText } from '@/lib/csvDownload';
import { toast } from '@/hooks/use-toast';
import { useRowWindow, WHOLE_LIST } from '@/features/contacts/useRowWindow';
import { ContactImportWizard } from '@/features/contacts/ContactImportWizard';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { ChannelBadge, resolveChannelKey } from '@/components/inbox/ChannelBadge';
import { resolveClientPlatform } from '@/components/inbox/clientPlatform';
import { Skeleton } from '@/components/ui/skeleton';
import {
  contactSaveError, getDisplayName, timeAgo,
  getCompanyFromMetadata, getLocalizedLocation, getScoreFromMetadata,
  exportContactsToCSV, matchContacts, phoneRefused,
} from '@/features/contacts/utils';

import { NETWORK_BATCH_MAX, useVisitorNetworkBatchByContact } from '@/hooks/useVisitorNetwork';

type SortKey = 'name' | 'email' | 'company' | 'last_active' | 'score';

/**
 * The list as it stood when a contact was opened from it: coming back finds
 * the same search, filters, order and place.
 */
interface ListView {
  search: string; filterTag: string | null; filterHasEmail: boolean; filterHasPhone: boolean;
  sortBy: SortKey; sortDir: 'asc' | 'desc';
}
let leftAt: { slug: string | undefined; contact: string; view: ListView } | null = null;

export default function ContactsPage() {
  const { t, dir, locale } = useTranslation();
  const phone = useIsMobile();
  const navigate = useNavigate();
  const { slug: wsSlug } = useParams();
  const workspace = useCurrentWorkspace();
  const { data: contacts, isLoading, isError, refetch } = useContacts(workspace?.id);
  const { data: channels } = useContactChannels(workspace?.id);
  const createContact = useCreateContact(workspace?.id);
  const bulkDelete = useBulkDeleteContacts();
  // The plan's contact features, by the one rule every surface uses
  // (src/lib/planAccess.ts): offered only when the plan says yes.
  const plan = usePlanAccess(workspace?.id);
  const can = (key: string) => plan.feature(key);
  // A read-only member (viewer) sees the list and no button that changes it.
  const { data: role } = useWorkspaceRole(workspace?.id);
  const readOnly = isReadOnlyRole(role);
  const canCreate = can('contact_create');
  const canBulk = !readOnly && can('bulk_contact_actions');
  const canTags = can('contact_tags');
  const canImport = can('contact_import');
  const canExport = can('contact_export');
  const goBilling = () => navigate(`/${wsSlug}/billing`);
  const lockedToast = () => {
    toast({ title: t('contacts.featureLockedTitle'), description: t('contacts.featureLockedDesc'), variant: 'destructive' });
  };

  const openCreate = () => (canCreate ? setCreateOpen(true) : (lockedToast(), goBilling()));
  const openImport = () => (canImport ? setImportOpen(true) : (lockedToast(), goBilling()));

  const [importOpen, setImportOpen] = useState(false);
  const [createOpen, setCreateOpen] = useState(false);
  const [bulkDeleteOpen, setBulkDeleteOpen] = useState(false);
  const [came] = useState(() => (leftAt?.slug === wsSlug ? leftAt : null));
  const [search, setSearch] = useState(came?.view.search ?? '');
  const [filterTag, setFilterTag] = useState(came?.view.filterTag ?? null);
  const [filterHasEmail, setFilterHasEmail] = useState(came?.view.filterHasEmail ?? false);
  const [filterHasPhone, setFilterHasPhone] = useState(came?.view.filterHasPhone ?? false);
  const [sortBy, setSortBy] = useState<SortKey>(came?.view.sortBy ?? 'last_active');
  const [sortDir, setSortDir] = useState<'asc' | 'desc'>(came?.view.sortDir ?? 'desc');
  const [picked, setSelected] = useState<Set<string>>(new Set());
  const [createForm, setCreateForm] = useState({ name: '', email: '', phone: '' });
  const [createPressed, setCreatePressed] = useState(false);

  const allTags = useMemo(() => {
    const set = new Set<string>();
    contacts?.forEach((c) => (c.tags ?? []).forEach((t) => set.add(t)));
    return Array.from(set).sort();
  }, [contacts]);

  // Contacts over the plan's limit (phase 4) arrive redacted with `locked`:
  // listed in place, blurred, not clickable, never selected or exported.
  // (A locked row has no name, email or tags, so any filter or search leaves it out.)
  const lockedCount = useMemo(() => (contacts ?? []).filter((c) => c.locked).length, [contacts]);
  // Only contacts still in the list count as selected: one deleted elsewhere
  // (or locked meanwhile) leaves the selection with its row.
  const selected = useMemo(
    () => new Set((contacts ?? []).filter((c) => !c.locked && picked.has(c.id)).map((c) => c.id)),
    [contacts, picked],
  );

  const filtered = useMemo(() => {
    if (!contacts) return [];
    const matches = search.trim() ? matchContacts(search) : null;
    let list = contacts.filter((c) => {
      if (filterHasEmail && !c.email) return false;
      if (filterHasPhone && !c.phone) return false;
      if (filterTag && !(c.tags ?? []).includes(filterTag)) return false;
      if (matches && !matches(c)) return false;
      return true;
    });

    list = [...list].sort((a, b) => {
      let av: string | number = '', bv: string | number = '';
      switch (sortBy) {
        case 'name': av = a.name ?? ''; bv = b.name ?? ''; break;
        case 'email': av = a.email ?? ''; bv = b.email ?? ''; break;
        case 'company': av = getCompanyFromMetadata(a) ?? ''; bv = getCompanyFromMetadata(b) ?? ''; break;
        case 'score': av = getScoreFromMetadata(a); bv = getScoreFromMetadata(b); break;
        case 'last_active':
        default:
          av = a.updated_at ?? a.created_at ?? '';
          bv = b.updated_at ?? b.created_at ?? '';
      }
      const cmp = av < bv ? -1 : av > bv ? 1 : 0;
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return list;
  }, [contacts, search, filterTag, filterHasEmail, filterHasPhone, sortBy, sortDir]);
  const selectable = useMemo(() => filtered.filter((c) => !c.locked), [filtered]);

  // Geo lives on visitor_sessions (the canonical source Inbox reads);
  // metadata.city is only written once a visitor self-identifies, so the list
  // showed no location for most rows while the detail page (which resolves
  // the session profile) did. Resolve the SAME network profile for every row
  // on screen — one batched request, never one per row. A list that fits in
  // one request is asked for whole, so searching it asks for nothing; of a
  // longer one, the rows around those on the screen, once the typing and the
  // scrolling rest.
  const [rested, setRested] = useState(filtered);
  useEffect(() => {
    const timer = setTimeout(() => setRested(filtered), 400);
    return () => clearTimeout(timer);
  }, [filtered]);
  const rowsRef = useRef<HTMLTableSectionElement>(null);
  const [firstAsked, setFirstAsked] = useState(0);
  const long = (contacts?.length ?? 0) > NETWORK_BATCH_MAX;
  useEffect(() => {
    if (!long) return;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const measure = () => {
      const box = rowsRef.current?.getBoundingClientRect();
      const first = box?.height ? Math.floor((Math.max(0, -box.top) / box.height) * rested.length) : 0;
      // Half a batch at a time: the rows below the first one are in it too.
      const step = Math.ceil(NETWORK_BATCH_MAX / 2);
      setFirstAsked(Math.floor(first / step) * step);
    };
    const onScroll = () => {
      clearTimeout(timer);
      timer = setTimeout(measure, 200);
    };
    measure();
    // Captured: whichever box scrolls the table.
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    return () => {
      clearTimeout(timer);
      window.removeEventListener('scroll', onScroll, { capture: true });
    };
  }, [long, rested]);
  const visibleContactIds = useMemo(() => {
    const open = (contacts ?? []).filter((c) => !c.locked);
    if (open.length <= NETWORK_BATCH_MAX) return open.map((c) => c.id);
    return (rested.length ? rested : filtered).slice(firstAsked, firstAsked + NETWORK_BATCH_MAX).filter((c) => !c.locked).map((c) => c.id);
  }, [contacts, filtered, rested, firstAsked]);
  const asked = useMemo(() => new Set(visibleContactIds), [visibleContactIds]);
  const {
    data: networkByContact, isPending: networkPending, isPlaceholderData: networkStale,
  } = useVisitorNetworkBatchByContact(workspace?.id, visibleContactIds);
  // Identity (avatar + name + location) is derived from the geo/device profile.
  // Rendering rows before that batch resolves makes names and avatars visibly
  // swap on every load, so hold those cells in a skeleton until it settles.
  // While another batch is on its way, only the rows not known yet wait.
  const identityLoading = (id: string) =>
    asked.has(id) && (networkPending || (networkStale && !networkByContact?.[id]));

  // A long list draws the rows near the window. The row with the keyboard's
  // focus is one of them, wherever the page is scrolled to; so is the one
  // the person comes back from.
  const [focusedId, setFocusedId] = useState<string | null>(came?.contact ?? null);
  const rows = useRowWindow({
    count: filtered.length,
    body: rowsRef,
    focused: useMemo(() => (focusedId ? filtered.findIndex((c) => c.id === focusedId) : -1), [filtered, focusedId]),
    columnsOf: [locale, canBulk, canTags, networkPending].join(),
  });
  const windowed = filtered.length > WHOLE_LIST;

  // Back from a contact: its row stands in the window again.
  const listed = !!contacts?.length;
  useEffect(() => {
    if (!listed) return;
    leftAt = null;
    if (!came) return;
    // In the next frame: the rows drawn first say how tall the others are.
    const frame = requestAnimationFrame(() => {
      const row = Array.from(rowsRef.current?.children ?? []).find((r) => r instanceof HTMLElement && r.dataset.contact === came.contact);
      const box = row?.getBoundingClientRect();
      if (box && (box.top < 0 || box.bottom > window.innerHeight)) row.scrollIntoView({ block: 'center', inline: 'nearest' });
    });
    return () => cancelAnimationFrame(frame);
  }, [listed, came]);

  const toggleSort = (key: SortKey) => {
    if (sortBy === key) setSortDir((d) => (d === 'asc' ? 'desc' : 'asc'));
    else { setSortBy(key); setSortDir('desc'); }
  };

  const toggleSelect = (id: string) => {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  };

  const toggleSelectAll = () => {
    if (selected.size === selectable.length) setSelected(new Set());
    else setSelected(new Set(selectable.map((c) => c.id)));
  };

  const openContact = (id: string) => {
    if (contacts?.find((c) => c.id === id)?.locked) return;
    leftAt = { slug: wsSlug, contact: id, view: { search, filterTag, filterHasEmail, filterHasPhone, sortBy, sortDir } };
    navigate(`/${wsSlug}/contacts/${id}`);
  };

  // A phone the server would refuse is said once the button was pressed.
  const badPhone = phoneRefused(createForm.phone);
  const handleCreate = async () => {
    setCreatePressed(badPhone);
    if (badPhone) return;
    try {
      await createContact.mutateAsync(createForm);
      setCreateForm({ name: '', email: '', phone: '' });
      setCreateOpen(false);
      toast({ title: t('contacts.toastCreated') });
    } catch (e) {
      toast({ title: t('contacts.toastError'), description: contactSaveError(e, t), variant: 'destructive' });
    }
  };

  const handleExport = () => {
    if (!canExport) { lockedToast(); goBilling(); return; }
    // Locked rows are redacted: the owner exports them from the billing page.
    if (!selectable.length) {
      toast({ title: t('contacts.toastNothingToExport'), variant: 'destructive' });
      return;
    }
    downloadCsvText(`contacts-${new Date().toISOString().slice(0, 10)}.csv`, exportContactsToCSV(selectable));
    const exported = t('contacts.toastExportedDesc', { count: String(selectable.length) });
    toast({
      title: t('contacts.toastExported'),
      description: selectable.length < filtered.length ? `${exported} ${t('contacts.locked.exportNote')}` : exported,
    });
  };

  const handleBulkDelete = async () => {
    try {
      const res = await bulkDelete.mutateAsync(Array.from(selected));
      toast({ title: t('contacts.toastDeleted'), description: t('contacts.toastDeletedDesc', { count: String(res.deleted) }) });
      setSelected(new Set());
      setBulkDeleteOpen(false);
    } catch (e) {
      toast({ title: t('contacts.toastError'), description: contactSaveError(e, t), variant: 'destructive' });
    }
  };

  const activeFilters = (filterTag ? 1 : 0) + (filterHasEmail ? 1 : 0) + (filterHasPhone ? 1 : 0);
  const withEmail = contacts?.filter((c) => c.email).length ?? '—';
  const withPhone = contacts?.filter((c) => c.phone).length ?? '—';

  return (
    <div data-page="contacts" className="flex flex-col h-full bg-background" dir={dir}>
      {/* ── Header ── */}
      <div data-page-header className="border-b border-border bg-card px-5 py-3">
        <div className="flex items-center justify-between gap-3 flex-wrap">
          <div className="flex items-center gap-3">
            <div className="flex items-center gap-2">
              <Users className="w-5 h-5 text-primary" />
              <h1 data-page-title className="text-base font-bold text-foreground">
                {t('contacts.title')}
              </h1>
            </div>
            <Badge variant="secondary" className="text-xs">{contacts ? filtered.length : '—'}</Badge>
          </div>

          <div data-page-actions className="flex items-center gap-2 flex-wrap">
            {/* Search */}
            <div data-page-search className="relative">
              <Search className="absolute start-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-muted-foreground" />
              <Input
                placeholder={t('contacts.searchPlaceholder')}
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                className="h-9 ps-8 pe-3 w-[220px] text-xs"
              />
            </div>

            {/* Filters */}
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button data-page-action="filters" variant="outline" size="sm" className="h-9 text-xs gap-1.5">
                  <Filter className="w-3.5 h-3.5" />
                  {t('contacts.filters')}
                  {activeFilters > 0 && (
                    <Badge variant="default" className="ms-1 h-4 px-1.5 text-[10px]">{activeFilters}</Badge>
                  )}
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-64">
                <div className="p-2 space-y-2">
                  <div className="flex items-center gap-2">
                    <Checkbox id="has-email" checked={filterHasEmail} onCheckedChange={(v) => setFilterHasEmail(!!v)} />
                    <Label htmlFor="has-email" className="text-xs cursor-pointer flex-1">{t('contacts.hasEmail')}</Label>
                  </div>
                  <div className="flex items-center gap-2">
                    <Checkbox id="has-phone" checked={filterHasPhone} onCheckedChange={(v) => setFilterHasPhone(!!v)} />
                    <Label htmlFor="has-phone" className="text-xs cursor-pointer flex-1">{t('contacts.hasPhone')}</Label>
                  </div>
                </div>
                {canTags && allTags.length > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <div className="p-2">
                      <Label className="text-[10px] uppercase tracking-wide text-muted-foreground font-semibold">{t('contacts.tagsLabel')}</Label>
                      <div className="flex flex-wrap gap-1 mt-2 max-h-32 overflow-y-auto">
                        {allTags.map((tag) => (
                          <button
                            key={tag}
                            onClick={() => setFilterTag(filterTag === tag ? null : tag)}
                            className={cn(
                              'text-[10px] px-2 py-1 rounded-full border transition-colors',
                              filterTag === tag
                                ? 'bg-primary text-primary-foreground border-primary'
                                : 'bg-secondary text-foreground border-transparent hover:border-border',
                            )}
                          >
                            {tag}
                          </button>
                        ))}
                      </div>
                    </div>
                  </>
                )}
                {activeFilters > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => { setFilterTag(null); setFilterHasEmail(false); setFilterHasPhone(false); }}>
                      <X className="w-3.5 h-3.5 me-2" />{t('contacts.clearFilters')}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>

            {!readOnly && <Button
              data-page-action="import"
              variant="outline"
              size="sm"
              className={cn('h-9 text-xs gap-1.5', !canImport && 'opacity-60')}
              onClick={openImport}
              title={canImport ? undefined : t('contacts.featureLockedDesc')}
            >
              {canImport ? <Upload className="w-3.5 h-3.5" /> : <Lock className="w-3.5 h-3.5" />}
              {t('contacts.import')}
            </Button>}

            {!readOnly && <Dialog open={createOpen} onOpenChange={setCreateOpen}>
              {canCreate ? (
                <DialogTrigger asChild>
                  <Button data-page-action="new" size="sm" className="h-9 text-xs gap-1.5">
                    <Plus className="w-3.5 h-3.5" />{t('contacts.newContact')}
                  </Button>
                </DialogTrigger>
              ) : (
                <Button
                  data-page-action="new"
                  size="sm"
                  className="h-9 text-xs gap-1.5 opacity-60"
                  onClick={openCreate}
                  title={t('contacts.featureLockedDesc')}
                >
                  <Lock className="w-3.5 h-3.5" />{t('contacts.newContact')}
                </Button>
              )}
              <DialogContent dir={dir}>
                <DialogHeader>
                  <DialogTitle className="text-start">{t('contacts.addContact')}</DialogTitle>
                </DialogHeader>
                <div className="space-y-3">
                  <div className="space-y-1.5">
                    <Label className="text-xs">{t('contacts.name')}</Label>
                    <Input value={createForm.name} onChange={(e) => setCreateForm((p) => ({ ...p, name: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">{t('contacts.email')}</Label>
                    <Input type="email" value={createForm.email} onChange={(e) => setCreateForm((p) => ({ ...p, email: e.target.value }))} />
                  </div>
                  <div className="space-y-1.5">
                    <Label className="text-xs">{t('contacts.phone')}</Label>
                    <Input value={createForm.phone} aria-invalid={(createPressed && badPhone) || undefined} onChange={(e) => setCreateForm((p) => ({ ...p, phone: e.target.value }))} />
                    {createPressed && badPhone && <p role="alert" className="text-xs text-destructive">{t('contacts.phoneInvalid')}</p>}
                  </div>
                </div>
                <DialogFooter>
                  <Button variant="outline" onClick={() => setCreateOpen(false)}>{t('contacts.cancel')}</Button>
                  {/* A contact needs a name, an e-mail or a phone (as the CSV import asks). */}
                  <Button
                    onClick={handleCreate}
                    disabled={createContact.isPending || !Object.values(createForm).some((v) => v.trim())}
                  >
                    {createContact.isPending ? <Loader2 className="w-4 h-4 animate-spin" /> : t('contacts.create')}
                  </Button>
                </DialogFooter>
              </DialogContent>
            </Dialog>}

            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button data-page-action="more" variant="outline" size="sm" className="h-9 text-xs gap-1.5">
                  {t('contacts.actions')} <ChevronDown className="w-3.5 h-3.5" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem onClick={handleExport}>
                  {canExport
                    ? <FileDown className="w-3.5 h-3.5 me-2" />
                    : <Lock className="w-3.5 h-3.5 me-2" />}
                  <span className={cn(!canExport && 'text-muted-foreground')}>{t('contacts.exportCsv')}</span>
                </DropdownMenuItem>
                {canBulk && selected.size > 0 && (
                  <>
                    <DropdownMenuSeparator />
                    <DropdownMenuItem onClick={() => setBulkDeleteOpen(true)} className="text-destructive">
                      <Trash2 className="w-3.5 h-3.5 me-2" />{t('contacts.deleteSelected', { count: String(selected.size) })}
                    </DropdownMenuItem>
                  </>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </div>

        {/* Stat strip */}
        <div data-page-stats className="flex items-center gap-4 mt-3 text-xs text-muted-foreground">
          <div className="flex items-center gap-1.5">
            <Users className="w-3.5 h-3.5" /><span>{t('contacts.statTotal', { count: String(contacts?.length ?? '—') })}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Mail className="w-3.5 h-3.5" /><span>{t('contacts.statWithEmail', { count: String(withEmail) })}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <Phone className="w-3.5 h-3.5" /><span>{t('contacts.statWithPhone', { count: String(withPhone) })}</span>
          </div>
        </div>
      </div>

      {/* Bulk action bar — a plan feature (bulk_contact_actions). */}
      {canBulk && selected.size > 0 && (
        <div data-page-bulkbar className="bg-primary/10 border-b border-primary/20 px-5 py-2 flex items-center justify-between">
          <span className="text-xs font-medium text-foreground">
            {t('contacts.selectedCount', { count: String(selected.size) })}
          </span>
          <div className="flex items-center gap-2">
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={() => setSelected(new Set())}>
              {t('contacts.clear')}
            </Button>
            <Button size="sm" variant="destructive" className="h-7 text-xs gap-1.5" onClick={() => setBulkDeleteOpen(true)}>
              <Trash2 className="w-3.5 h-3.5" />{t('contacts.delete')}
            </Button>
          </div>
        </div>
      )}

      {/* Plan lock summary (phase 4): contacts over the plan's limit. */}
      {lockedCount > 0 && (
        <div data-page-locked-summary className="bg-warning/10 border-b border-warning/30 px-5 py-2 flex items-center justify-between gap-3">
          <span className="flex items-center gap-1.5 text-xs text-foreground">
            <Lock className="w-3.5 h-3.5 text-warning shrink-0" />
            {t('contacts.locked.summary', { count: String(lockedCount) })}
          </span>
          <Button size="sm" variant="outline" className="h-7 text-xs" onClick={goBilling}>
            {t('contacts.locked.upgrade')}
          </Button>
        </div>
      )}

      {/* ── Table ── */}
      <div data-page-scroller className="flex-1 overflow-auto">
        {isLoading ? (
          <div className="flex items-center justify-center py-24">
            <Loader2 className="w-6 h-6 animate-spin text-primary" />
          </div>
        ) : isError && !contacts ? (
          // The list could not be read: it says so, never that it is empty.
          <div data-page-error="contacts" role="alert" className="flex flex-col items-center gap-3 py-24 px-6 text-center">
            <AlertCircle className="w-6 h-6 text-destructive" />
            <p className="text-sm text-muted-foreground">{t('contacts.listFailed')}</p>
            <Button size="sm" variant="outline" onClick={() => void refetch()}>{t('common.retry')}</Button>
          </div>
        ) : !filtered.length ? (
          <EmptyState
            t={t}
            hasContacts={!!contacts?.length}
            readOnly={readOnly}
            canCreate={canCreate}
            canImport={canImport}
            onAdd={openCreate}
            onImport={openImport}
          />
        ) : (
          // The whole table fits a laptop; narrower screens keep the columns that
          // say who a contact is; on a phone the address is under the name.
          <table
            className="w-full text-sm max-md:table-fixed max-2xl:[&_td]:px-2 max-2xl:[&_th]:px-2"
            style={rows.columns ? { tableLayout: 'fixed' } : undefined}
            aria-rowcount={windowed ? filtered.length + 1 : undefined}
          >
            {rows.columns && <colgroup>{rows.columns.map((width, i) => <col key={i} style={{ width }} />)}</colgroup>}
            <thead className="bg-card sticky top-0 z-10 border-b border-border">
              <tr className="text-[11px] uppercase tracking-wide text-muted-foreground font-semibold">
                {canBulk && (
                  <th data-col="select" className="w-10 p-3">
                    <Checkbox
                      checked={selected.size > 0 && selected.size === selectable.length}
                      onCheckedChange={toggleSelectAll}
                    />
                  </th>
                )}
                <Th col="name" label={t('contacts.colName')} sortKey="name" current={sortBy} dir={sortDir} onClick={toggleSort} icon={Users} />
                <Th col="email" className="max-md:hidden" label={t('contacts.colEmail')} sortKey="email" current={sortBy} dir={sortDir} onClick={toggleSort} icon={Mail} />
                <th data-col="source" className="max-lg:hidden text-start p-3 font-semibold">{t('contacts.colSource')}</th>
                <th data-col="location" className="max-md:hidden text-start p-3 font-semibold">{t('contacts.colLocation')}</th>
                <Th col="company" className="max-lg:hidden" label={t('contacts.colCompany')} sortKey="company" current={sortBy} dir={sortDir} onClick={toggleSort} />
                {canTags && <th data-col="segments" className="max-md:hidden text-start p-3 font-semibold">{t('contacts.colSegments')}</th>}
                <Th col="last-active" className="max-md:w-28" label={t('contacts.colLastActive')} sortKey="last_active" current={sortBy} dir={sortDir} onClick={toggleSort} />
                <Th col="score" className="max-xl:hidden" label={t('contacts.colScore')} sortKey="score" current={sortBy} dir={sortDir} onClick={toggleSort} icon={Star} />
                <th data-col="preview" className="max-md:hidden w-16 text-center p-3 font-semibold">{t('contacts.colPreview')}</th>
              </tr>
            </thead>
            <tbody
              ref={rowsRef}
              onFocus={windowed ? (e) => setFocusedId(e.target.closest('tr')?.dataset.contact ?? null) : undefined}
              onBlur={windowed ? () => setFocusedId(null) : undefined}
            >
              {rows.parts.flatMap((part) => ('space' in part ? [
                <tr key={`space-${part.from}`} aria-hidden data-row-space style={{ height: part.space, padding: 0, background: 'none', boxShadow: 'none' }}>
                  <td style={{ height: part.space, padding: 0, border: 0, background: 'none' }} />
                </tr>,
              ] : filtered.slice(part.from, part.to).map((c, i) => {
                const rowIndex = windowed ? part.from + i + 2 : undefined;
                if (c.locked) {
                  return (
                    <LockedContactRow
                      key={c.id}
                      id={c.id}
                      rowIndex={rowIndex}
                      canBulk={canBulk}
                      canTags={canTags}
                      label={t('contacts.locked.name')}
                      badge={t('contacts.locked.badge')}
                      tooltip={t('contacts.locked.tooltip')}
                      since={timeAgo(c.created_at)}
                    />
                  );
                }
                const isSel = selected.has(c.id);
                const company = getCompanyFromMetadata(c);
                const loc = getLocalizedLocation(c, locale, networkByContact?.[c.id]?.geo ?? null);
                const score = getScoreFromMetadata(c);
                const net = networkByContact?.[c.id];
                const name = getDisplayName(c, t, net?.geo, locale);
                return (
                  <tr
                    key={c.id}
                    data-contact={c.id}
                    aria-rowindex={rowIndex}
                    className={cn(
                      'border-b border-border/50 transition-colors cursor-pointer',
                      isSel ? 'bg-primary/5' : 'hover:bg-secondary/30',
                    )}
                    onClick={() => openContact(c.id)}
                  >
                    {canBulk && (
                      <td data-col="select" className="p-3" onClick={(e) => e.stopPropagation()}>
                        <Checkbox checked={isSel} onCheckedChange={() => toggleSelect(c.id)} />
                      </td>
                    )}
                    <td data-col="name" className="p-3">
                      <div className="flex items-center gap-2.5">
                        {identityLoading(c.id) ? (
                          <>
                            <Skeleton className="h-8 w-8 rounded-full shrink-0" />
                            <Skeleton className="h-4 w-32" />
                          </>
                        ) : (
                          <>
                            <ContactAvatar
                              name={name}
                              email={c.email}
                              avatarUrl={c.avatar_url}
                              os={net?.device?.os}
                              device={net?.device?.device}
                              countryCode={net?.geo?.country_code}
                              countryName={net?.geo?.country}
                              size="sm"
                            />
                            <span className="min-w-0 md:max-w-[155px] 2xl:max-w-[260px]">
                              <span dir="auto" className="block truncate font-medium text-foreground ltr:text-left rtl:text-right">{name}</span>
                              {phone && c.email && (
                                <span data-phone-email dir="ltr" className="block truncate text-xs text-muted-foreground rtl:text-right" data-latin-digits="">{c.email}</span>
                              )}
                            </span>
                          </>
                        )}
                      </div>
                    </td>
                    <td data-col="email" className="max-md:hidden p-3 text-muted-foreground max-w-[150px] 2xl:max-w-[220px]">
                      {/* Left to right: a long address is cut at its end. */}
                      <span dir="ltr" className="block truncate rtl:text-right" data-latin-digits="">{c.email || '—'}</span>
                    </td>
                    <td data-col="source" className="max-lg:hidden p-3">
                      <SourceBadge read={!!channels} info={channels?.[c.id]} metadata={(c as { metadata?: Record<string, unknown> | null }).metadata} t={t} />
                    </td>
                    <td data-col="location" className="max-md:hidden p-3 text-muted-foreground">
                      {identityLoading(c.id) ? (
                        <Skeleton className="h-4 w-24" />
                      ) : loc.label ? (
                        <div className="flex max-w-[140px] items-center 2xl:max-w-[240px] gap-1.5" title={loc.label}>
                          {loc.flag && <span>{loc.flag}</span>}
                          <span className="min-w-0 truncate">{loc.label}</span>
                        </div>
                      ) : asked.has(c.id) || net ? (
                        <span className="text-muted-foreground/50 italic text-xs">{t('contacts.unknown')}</span>
                      ) : (
                        // Not asked yet: unknown to the list, not to the server.
                        <span className="text-muted-foreground/50">…</span>
                      )}
                    </td>

                    <td data-col="company" className="max-lg:hidden p-3 text-muted-foreground break-words">
                      {company || <span className="text-muted-foreground/50 italic text-xs">{t('contacts.unknown')}</span>}
                    </td>
                    {canTags && (
                    <td data-col="segments" className="max-md:hidden p-3">
                      {(c.tags ?? []).length === 0 ? (
                        <span className="text-muted-foreground/50 italic text-xs">{t('contacts.noSegments')}</span>
                      ) : (
                        <div className="flex flex-wrap gap-1 max-w-[180px]">
                          {(c.tags ?? []).slice(0, 2).map((tag) => (
                            <Badge key={tag} variant="secondary" className="text-[10px] h-5 px-1.5">{tag}</Badge>
                          ))}
                          {(c.tags ?? []).length > 2 && (
                            <Badge variant="outline" className="text-[10px] h-5 px-1.5">+{(c.tags ?? []).length - 2}</Badge>
                          )}
                        </div>
                      )}
                    </td>
                    )}
                    <td data-col="last-active" className="p-3 text-muted-foreground text-xs">{timeAgo(c.updated_at ?? c.created_at)}</td>
                    <td data-col="score" className="max-xl:hidden p-3">
                      <div className="flex items-center gap-0.5">
                        {[1, 2, 3, 4, 5].map((n) => (
                          <Star
                            key={n}
                            className={cn(
                              'w-3.5 h-3.5',
                              n <= score ? 'fill-warning text-warning' : 'text-muted-foreground/25',
                            )}
                          />
                        ))}
                      </div>
                    </td>
                    <td data-col="preview" className="max-md:hidden p-3 text-center" onClick={(e) => e.stopPropagation()}>
                      <Button size="sm" variant="ghost" className="h-7 px-1 text-xs gap-1 2xl:px-2" onClick={() => openContact(c.id)}>
                        <Eye className="w-3 h-3" />{t('contacts.preview')}
                      </Button>
                    </td>
                  </tr>
                );
              })))}
            </tbody>
          </table>
        )}
      </div>

      {/* Import wizard */}
      <ContactImportWizard open={importOpen} onOpenChange={setImportOpen} workspaceId={workspace?.id} />

      {/* Bulk delete confirmation */}
      <AlertDialog open={bulkDeleteOpen} onOpenChange={setBulkDeleteOpen}>
        <AlertDialogContent dir={dir}>
          <AlertDialogHeader>
            <AlertDialogTitle className="text-start">{t('contacts.bulkDeleteTitle', { count: String(selected.size) })}</AlertDialogTitle>
            <AlertDialogDescription className="text-start">
              {t('contacts.bulkDeleteDesc')}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('contacts.cancel')}</AlertDialogCancel>
            <AlertDialogAction onClick={handleBulkDelete} className="bg-destructive text-destructive-foreground hover:bg-destructive/90">
              {t('contacts.delete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}

/**
 * A contact over the plan's limit (phase 4). The server sent only its id and
 * creation time, so every cell is a blurred placeholder; the row is not
 * clickable and has no checkbox. Deleting older contacts or upgrading
 * unlocks it.
 */
function LockedContactRow({ id, rowIndex, canBulk, canTags, label, badge, tooltip, since }: {
  id: string;
  /** Its place in a list that is not drawn whole. */
  rowIndex: number | undefined;
  canBulk: boolean;
  canTags: boolean;
  label: string;
  badge: string;
  tooltip: string;
  since: string;
}) {
  const blurred = <span aria-hidden className="inline-block h-3 w-20 rounded bg-muted-foreground/20 blur-sm" />;
  return (
    <tr
      data-contact-locked={id}
      aria-rowindex={rowIndex}
      aria-disabled="true"
      title={tooltip}
      className="border-b border-border/50 cursor-not-allowed select-none"
    >
      {canBulk && <td data-col="select" className="p-3" />}
      <td data-col="name" className="p-3">
        <div className="flex items-center gap-2.5">
          <div className="h-8 w-8 rounded-full bg-muted flex items-center justify-center shrink-0">
            <Lock className="w-3.5 h-3.5 text-muted-foreground" />
          </div>
          <span className="font-medium text-muted-foreground truncate">{label}</span>
          <Badge variant="outline" className="text-[10px] h-5 px-1.5 gap-1 border-warning/40 text-warning">
            <Lock className="w-2.5 h-2.5" />{badge}
          </Badge>
        </div>
      </td>
      <td data-col="email" className="max-md:hidden p-3 pointer-events-none">{blurred}</td>
      <td data-col="source" className="max-lg:hidden p-3 pointer-events-none">{blurred}</td>
      <td data-col="location" className="max-md:hidden p-3 pointer-events-none">{blurred}</td>
      <td data-col="company" className="max-lg:hidden p-3 pointer-events-none">{blurred}</td>
      {canTags && <td data-col="segments" className="max-md:hidden p-3 pointer-events-none">{blurred}</td>}
      <td data-col="last-active" className="p-3 text-muted-foreground text-xs">{since}</td>
      <td data-col="score" className="max-xl:hidden p-3 pointer-events-none">{blurred}</td>
      <td data-col="preview" className="max-md:hidden p-3" />
    </tr>
  );
}

function Th({ col, className, label, sortKey, current, dir, onClick, icon: Icon }: {
  /** A hook for the Art theme's narrow layouts (which columns a phone shows). */
  col?: string;
  className?: string;
  label: string; sortKey: SortKey; current: SortKey; dir: 'asc' | 'desc'; onClick: (k: SortKey) => void; icon?: React.ElementType;
}) {
  const active = current === sortKey;
  return (
    <th data-col={col} className={cn('text-start p-3 font-semibold', className)}>
      <button
        className={cn(
          'flex items-center gap-1.5 hover:text-foreground transition-colors',
          active && 'text-foreground',
        )}
        onClick={() => onClick(sortKey)}
      >
        {Icon && <Icon className="w-3.5 h-3.5" />}
        {label}
        {active && <ChevronDown className={cn('w-3 h-3 transition-transform', dir === 'asc' && 'rotate-180')} />}
      </button>
    </th>
  );
}

function EmptyState({ t, hasContacts, readOnly, canCreate, canImport, onAdd, onImport }: {
  t: (k: TranslationKey, p?: Record<string, string>) => string;
  hasContacts: boolean;
  /** A member who only reads: no buttons, and no text that asks for contacts. */
  readOnly: boolean;
  /** The plan includes adding / importing; when false the button is the header's locked one. */
  canCreate: boolean;
  canImport: boolean;
  onAdd: () => void;
  onImport: () => void;
}) {
  return (
    <div className="flex flex-col items-center justify-center py-24 px-6 text-center">
      <div className="w-16 h-16 rounded-2xl bg-primary/10 flex items-center justify-center mb-4">
        <Users className="w-8 h-8 text-primary" />
      </div>
      <h3 className="text-base font-semibold text-foreground">
        {hasContacts ? t('contacts.emptyFilteredTitle') : t('contacts.emptyTitle')}
      </h3>
      {(hasContacts || !readOnly) && (
        <p className="text-sm text-muted-foreground mt-1 max-w-sm">
          {hasContacts ? t('contacts.emptyFilteredDesc') : t('contacts.emptyDesc')}
        </p>
      )}
      {!hasContacts && !readOnly && (
        <div className="flex gap-2 mt-5">
          <Button
            onClick={onAdd}
            className={cn('gap-1.5', !canCreate && 'opacity-60')}
            title={canCreate ? undefined : t('contacts.featureLockedDesc')}
          >
            {canCreate ? <Plus className="w-4 h-4" /> : <Lock className="w-4 h-4" />}{t('contacts.addContact')}
          </Button>
          <Button
            variant="outline"
            onClick={onImport}
            className={cn('gap-1.5', !canImport && 'opacity-60')}
            title={canImport ? undefined : t('contacts.featureLockedDesc')}
          >
            {canImport ? <Upload className="w-4 h-4" /> : <Lock className="w-4 h-4" />}{t('contacts.importCsv')}
          </Button>
        </div>
      )}
    </div>
  );
}

function SourceBadge({
  read,
  info,
  metadata,
  t,
}: {
  /** Whether the origins are read: until then none is called unknown. */
  read: boolean;
  info?: { chat: boolean; call: boolean; calls: number };
  metadata?: Record<string, unknown> | null;
  t: (k: TranslationKey, v?: Record<string, string | number>) => string;
}) {
  // External channels (Telegram, WhatsApp, …) win: they describe the real
  // origin more precisely than the generic chat/call derivation.
  const channel = resolveChannelKey(metadata);
  if (channel !== 'widget') {
    return <ChannelBadge channel={channel} t={t as (k: string) => string} clientPlatform={resolveClientPlatform(metadata)} />;
  }
  if (!read) return <span className="text-muted-foreground/50 text-xs">—</span>;
  if (!info || (!info.chat && !info.call)) {
    return <span className="text-muted-foreground/50 italic text-xs">{t('contacts.sourceUnknown')}</span>;
  }
  if (info.chat && info.call) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-primary/10 px-2 py-0.5 text-[10px] font-medium text-primary">
        <MessageSquare className="w-3 h-3" />
        <PhoneCall className="w-3 h-3" />
        {t('contacts.sourceBoth')}
      </span>
    );
  }
  if (info.call) {
    return (
      <span className="inline-flex items-center gap-1 rounded-full bg-success/15 px-2 py-0.5 text-[10px] font-medium text-success">
        <PhoneCall className="w-3 h-3" />
        {t('contacts.sourceCall')}
      </span>
    );
  }
  return (
    <span className="inline-flex items-center gap-1 rounded-full bg-secondary px-2 py-0.5 text-[10px] font-medium text-muted-foreground">
      <MessageSquare className="w-3 h-3" />
      {t('contacts.sourceChat')}
    </span>
  );
}
