import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useCallCenterCallbacks, useCallCenterCapabilities } from '@/hooks/useCallCenter';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Badge } from '@/components/ui/badge';
import { callCenterApi, callbackMatchesSearch, callbackReference, type CallbackRequest } from '@/lib/call-center-api';
import { useQueryClient } from '@tanstack/react-query';
import { Tabs, TabsList, TabsTrigger, TabsContent } from '@/components/ui/tabs';
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useSearchParams } from 'react-router-dom';
import {
  Dialog, DialogContent, DialogHeader, DialogTitle, DialogDescription, DialogFooter,
} from '@/components/ui/dialog';
import { Textarea } from '@/components/ui/textarea';
import {
  PhoneCall, Mail, Globe, Clock, Search, Video, Phone, User2,
  CheckCircle2, XCircle, UserPlus, Flame, CalendarClock, RefreshCw, Copy, MessageSquare,
} from 'lucide-react';
import { cn } from '@/lib/utils';
import { pollState } from '@/lib/queryRetry';
import { ReadPending } from '@/components/common/ReadPending';
import { copyText } from '@/lib/clipboard';
import { formatRelative } from '@/lib/date';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/i18n';
import { callActionErrorMessage, callbackStatusLabel } from '@/features/calls/callLabels';
import { toLatinDigits } from '@/lib/persian-digits';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { MetricTile, PanelSkeleton, StatusChip, type Tone } from '@/features/calls/callCenterUi';
import { useVisitorNetworkBatchBySession, type VisitorNetworkProfile } from '@/hooks/useVisitorNetwork';
import { useGeoEnrichmentRealtime } from '@/hooks/useGeoEnrichmentRealtime';
import { VisitorNetworkInline } from '@/features/visitors/VisitorNetworkCard';
import { httpPageUrl, pageLinkLabel } from '../../../../shared/callCenter/visitorPageUrl';

type StatusKey = 'requested' | 'in_progress' | 'scheduled' | 'completed' | 'cancelled';

/** What a callback's metadata may carry (the widget's form, the operator's resolution note). */
interface CallbackMeta {
  name?: string;
  subject?: string;
  message?: string;
  page_url?: string;
  urgency?: string;
  resolution_note?: string;
}

/** A callback's metadata, with only the string fields this page reads. */
function callbackMeta(c: CallbackRequest): CallbackMeta {
  const raw = c.metadata && typeof c.metadata === 'object' ? c.metadata : {};
  const out: CallbackMeta = {};
  for (const key of ['name', 'subject', 'message', 'page_url', 'urgency', 'resolution_note'] as const) {
    const value = raw[key];
    if (typeof value === 'string') out[key] = value;
  }
  return out;
}

/** Callback status → the module's shared status vocabulary. */
const CALLBACK_TONE: Record<string, Tone> = {
  requested: 'warning',
  in_progress: 'info',
  scheduled: 'primary',
  completed: 'success',
  cancelled: 'neutral',
};

function StatusPill({ status }: { status: string }) {
  const { t } = useTranslation();
  return (
    <StatusChip
      tone={CALLBACK_TONE[status] ?? 'neutral'}
      dot
      pulse={status === 'in_progress'}
      className="text-[10px] uppercase tracking-wide"
    >
      {callbackStatusLabel(t, status)}
    </StatusChip>
  );
}

function KpiCard({ label, value, accent, icon: Icon }: { label: string; value: number | string; accent: string; icon: React.ComponentType<{ className?: string }> }) {
  return (
    <Card className="p-3.5 flex items-center gap-3">
      <div className={cn('h-10 w-10 rounded-lg flex items-center justify-center', accent)}>
        <Icon className="h-5 w-5" />
      </div>
      <div className="min-w-0">
        <div className="text-[11px] uppercase tracking-wide text-muted-foreground font-medium">{label}</div>
        <div className="text-xl font-bold tabular-nums leading-tight">{value}</div>
      </div>
    </Card>
  );
}

function CallbackRow({
  c,
  mayOperate,
  onAction,
  onComplete,
  onCancel,
  highlight,
  rowRef,
  profile,
}: {
  c: CallbackRequest;
  /** Taking, completing and cancelling are the operator roles' (the server refuses the others). */
  mayOperate: boolean;
  onAction: (id: string, fn: 'assignCallback') => void;
  onComplete: (c: CallbackRequest) => void;
  onCancel: (c: CallbackRequest) => void;
  highlight?: boolean;
  rowRef?: (el: HTMLDivElement | null) => void;
  /** Pre-fetched by the page in ONE batched request — never fetched per row. */
  profile?: VisitorNetworkProfile | null;
}) {
  const { t, locale } = useTranslation();
  const meta = callbackMeta(c);
  const name: string = meta.name || c.contact_email || c.contact_phone || t('callCenter.common.anonymousVisitor');
  const subject: string = meta.subject || '—';
  const message: string = meta.message || c.notes || '';
  // The visitor's page as an http(s) address, or none: anything else would
  // throw while the row draws (and blank the page) or link elsewhere. A
  // callback stores no origin; the server keeps only a page on the widget's
  // site (shared/callCenter/visitorPageUrl.ts), and the label is its real host.
  const page = httpPageUrl(meta.page_url);
  const urgency: string = meta.urgency || 'normal';
  const isUrgent = urgency === 'urgent';
  const isVideo = c.channel === 'video';
  const requested = c.requested_at || c.created_at;
  // The reference code the visitor saw on the widget (screen 19); the search finds it too.
  const ref = callbackReference(c.id);
  const isOpen = c.status === 'requested' || c.status === 'in_progress' || c.status === 'scheduled';
  const resolutionNote: string | undefined = meta.resolution_note;

  async function copy(value: string, copied: string, shown: ReactNode = value) {
    if (await copyText(value)) toast({ title: copied, description: shown });
    else toast({ title: t('common.copyFailed'), variant: 'destructive' });
  }

  return (
    <div ref={rowRef} className="scroll-mt-24">
    <Card className={cn(
      'p-0 overflow-hidden transition hover:shadow-md',
      isUrgent && isOpen && 'ring-1 ring-destructive/40',
      highlight && 'ring-2 ring-primary shadow-lg animate-pulse-once',
    )}>
      {isUrgent && isOpen && (
        <div className="flex items-center gap-1.5 border-b border-destructive/20 bg-destructive/10 px-4 py-1.5 text-xs font-semibold text-destructive">
          <Flame className="h-3.5 w-3.5" /> {t('callCenter.callbacks.urgentHandle')}
        </div>
      )}
      <div className="p-4">
        <div className="flex items-start gap-3">
          <div className={cn(
            'h-11 w-11 rounded-xl flex items-center justify-center shrink-0 shadow-sm',
            isVideo ? 'bg-info/10 text-info' : 'bg-primary/10 text-primary',
          )}>
            {isVideo ? <Video className="h-5 w-5" /> : <Phone className="h-5 w-5" />}
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 flex-wrap">
              <span dir="auto" className="font-semibold truncate">{name}</span>
              <StatusPill status={c.status} />
              <Badge
                variant="outline"
                className="text-[10px] font-mono cursor-pointer hover:bg-muted"
                onClick={() => copy(ref, t('callCenter.callbacks.referenceCopied'), <bdi data-latin-digits>{ref}</bdi>)}
              >
                <bdi data-latin-digits>#{ref}</bdi> <Copy className="h-2.5 w-2.5 ms-1" />
              </Badge>
            </div>
            {subject !== '—' && (
              <div dir="auto" className="text-sm text-foreground/80 mt-0.5 truncate">{subject}</div>
            )}
            {message && (
              <div className="text-xs text-muted-foreground mt-1 line-clamp-2 flex gap-1.5">
                <MessageSquare className="h-3 w-3 shrink-0 mt-0.5" />
                <span>{message}</span>
              </div>
            )}
            {/* Highly legible contact strip */}
            <div className="flex flex-wrap gap-2 mt-3">
              {c.contact_phone && (
                <div className="inline-flex items-center gap-1.5 bg-muted/60 hover:bg-muted rounded-md px-2.5 py-1.5 border">
                  <PhoneCall className="h-3.5 w-3.5 text-primary shrink-0" />
                  <a href={`tel:${toLatinDigits(c.contact_phone)}`} dir="ltr" className="text-sm font-semibold tracking-wide text-foreground tabular-nums hover:text-primary">
                    {c.contact_phone}
                  </a>
                  <button
                    type="button"
                    onClick={() => copy(c.contact_phone!, t('callCenter.callbacks.phoneCopied'))}
                    className="text-muted-foreground hover:text-foreground transition"
                    title={t('callCenter.callbacks.copyPhone')}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
              {c.contact_email && (
                <div className="inline-flex items-center gap-1.5 bg-muted/60 hover:bg-muted rounded-md px-2.5 py-1.5 border">
                  <Mail className="h-3.5 w-3.5 text-primary shrink-0" />
                  <a href={`mailto:${c.contact_email}`} dir="ltr" className="text-sm font-semibold text-foreground hover:text-primary break-all">
                    {c.contact_email}
                  </a>
                  <button
                    type="button"
                    onClick={() => copy(c.contact_email!, t('callCenter.callbacks.emailCopied'))}
                    className="text-muted-foreground hover:text-foreground transition"
                    title={t('callCenter.callbacks.copyEmail')}
                  >
                    <Copy className="h-3.5 w-3.5" />
                  </button>
                </div>
              )}
            </div>
            <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground mt-2">
              {page && (
                <a href={page.href} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 hover:text-primary truncate max-w-[220px]">
                  <Globe className="h-3 w-3" /><span className="truncate" dir="ltr">{pageLinkLabel(page)}</span>
                </a>
              )}
              <span className="inline-flex items-center gap-1" title={new Date(requested).toLocaleString()}>
                <Clock className="h-3 w-3" />{formatRelative(requested)}
              </span>
              <VisitorNetworkInline profile={profile} t={(k: string) => t(k as Parameters<typeof t>[0])} locale={locale} />
              {c.scheduled_for && (
                <span className="inline-flex items-center gap-1 text-info">
                  <CalendarClock className="h-3 w-3" />{new Date(c.scheduled_for).toLocaleString()}
                </span>
              )}
            </div>
            {c.status === 'completed' && resolutionNote && (
              <div className="mt-3 rounded-xl border border-success/25 bg-success/[0.06] p-2.5 text-xs">
                <div className="mb-1 flex items-center gap-1 text-[10px] font-semibold uppercase tracking-wide text-success">
                  <CheckCircle2 className="h-3 w-3" /> {t('callCenter.callbacks.resolutionNote')}
                </div>
                <div className="text-foreground/90 whitespace-pre-wrap">{resolutionNote}</div>
              </div>
            )}
          </div>
        </div>

        <div className="flex flex-wrap gap-2 mt-3 justify-end">
          {c.contact_phone && isOpen && (
            <Button size="sm" variant="outline" asChild>
              <a href={`tel:${toLatinDigits(c.contact_phone)}`}><PhoneCall className="h-3.5 w-3.5 me-1" />{t('callCenter.callbacks.dial')}</a>
            </Button>
          )}
          {c.contact_email && isOpen && (
            <Button size="sm" variant="outline" asChild>
              <a href={`mailto:${c.contact_email}`}><Mail className="h-3.5 w-3.5 me-1" />{t('callCenter.callbacks.emailBtn')}</a>
            </Button>
          )}
          {mayOperate && c.status === 'requested' && (
            <Button size="sm" variant="secondary" onClick={() => onAction(c.id, 'assignCallback')}>
              <UserPlus className="h-3.5 w-3.5 me-1" />{t('callCenter.callbacks.assignMe')}
            </Button>
          )}
          {mayOperate && isOpen && (
            <Button size="sm" onClick={() => onComplete(c)}>
              <CheckCircle2 className="h-3.5 w-3.5 me-1" />{t('callCenter.callbacks.complete')}
            </Button>
          )}
          {mayOperate && isOpen && (
            <Button size="sm" variant="ghost" onClick={() => onCancel(c)}>
              <XCircle className="h-3.5 w-3.5 me-1" />{t('callCenter.callbacks.cancel')}
            </Button>
          )}
        </div>
      </div>
    </Card>
    </div>
  );
}

export default function CallbacksPage() {
  const { t } = useTranslation();
  const TAB_DEFS: Array<{ key: StatusKey | 'all'; label: string }> = [
    { key: 'all', label: t('callCenter.callbacks.tabs.all') },
    { key: 'requested', label: t('callCenter.callbacks.tabs.pending') },
    { key: 'in_progress', label: t('callCenter.callbacks.tabs.inProgress') },
    { key: 'scheduled', label: t('callCenter.callbacks.tabs.scheduled') },
    { key: 'completed', label: t('callCenter.callbacks.tabs.completed') },
    { key: 'cancelled', label: t('callCenter.callbacks.tabs.cancelled') },
  ];
  const { workspace } = useActiveWorkspace();
  const list = useCallCenterCallbacks(workspace?.id);
  const { data, isFetching, refetch, dataUpdatedAt } = list;
  const { data: caps } = useCallCenterCapabilities(workspace?.id);
  const qc = useQueryClient();
  const [tab, setTab] = useState<string>('requested');
  const [q, setQ] = useState('');
  const [searchParams] = useSearchParams();
  const focusId = searchParams.get('focus');
  const [completeTarget, setCompleteTarget] = useState<CallbackRequest | null>(null);
  const [cancelTarget, setCancelTarget] = useState<CallbackRequest | null>(null);
  const [completeNote, setCompleteNote] = useState('');
  const [submitting, setSubmitting] = useState(false);
  const rowRefs = useRef<Record<string, HTMLDivElement | null>>({});

  /** Says why, and reads the list again: a colleague may have handled the callback since it was read. */
  function actionFailed(e: unknown) {
    const handled = (e as { code?: unknown } | null)?.code === 'callback_already_handled';
    toast({
      title: t('callCenter.callbacks.actionFailed'),
      description: handled
        ? t('callCenter.callbacks.alreadyHandled')
        : callActionErrorMessage(t, e),
      variant: 'destructive',
    });
    qc.invalidateQueries({ queryKey: ['call-center', 'callbacks'] });
  }

  async function act(id: string, fn: 'assignCallback' | 'cancelCallback') {
    if (!workspace) return;
    try {
      await callCenterApi[fn](workspace.id, id);
      qc.invalidateQueries({ queryKey: ['call-center', 'callbacks'] });
      toast({ title: fn === 'assignCallback' ? t('callCenter.callbacks.callbackAssigned') : t('callCenter.callbacks.callbackCancelled') });
    } catch (e: unknown) {
      actionFailed(e);
    }
  }

  async function submitComplete() {
    if (!workspace || !completeTarget) return;
    setSubmitting(true);
    try {
      await callCenterApi.completeCallback(workspace.id, completeTarget.id, completeNote.trim() || undefined);
      qc.invalidateQueries({ queryKey: ['call-center', 'callbacks'] });
      toast({ title: t('callCenter.callbacks.callbackCompleted') });
      setCompleteTarget(null);
      setCompleteNote('');
    } catch (e: unknown) {
      actionFailed(e);
    } finally {
      setSubmitting(false);
    }
  }

  const items: CallbackRequest[] = data?.callbacks || [];

  // Canonical Geo/IP for the whole page in ONE request (phase-2 batch
  // endpoint, reused as-is). Callbacks carry the visitor session that
  // produced them, so they resolve the exact same profile the Inbox and the
  // Call Center show for that visitor.
  const callbackSessionIds = useMemo(
    () => items.map((c) => c.visitor_session_id ?? null),
    [items],
  );
  const { data: networkBySession } = useVisitorNetworkBatchBySession(workspace?.id, callbackSessionIds);
  // Refresh IP/geo once async enrichment lands (reuses the visitors channel).
  useGeoEnrichmentRealtime(workspace?.id);

  const counts = useMemo(() => {
    const m: Record<string, number> = { all: items.length };
    for (const c of items) m[c.status] = (m[c.status] || 0) + 1;
    return m;
  }, [items]);

  const today = useMemo(() => {
    const start = new Date(); start.setHours(0, 0, 0, 0);
    return items.filter((c) => new Date(c.created_at).getTime() >= start.getTime()).length;
  }, [items]);

  const urgent = useMemo(
    () => items.filter((c) => callbackMeta(c).urgency === 'urgent' && (c.status === 'requested' || c.status === 'in_progress')).length,
    [items],
  );

  // Name, subject, notes, e-mail, phone, or the reference code a visitor reads out.
  const filtered = useMemo(
    () => items.filter((c) => (tab === 'all' || c.status === tab) && callbackMatchesSearch(c, q)),
    [items, tab, q],
  );

  /** A count nobody could read is a dash: 0 is an answer. */
  const shown = (n: number | undefined) => (data ? n ?? 0 : '—');

  // When a focus id is set (from Overview deep link), switch to "All" tab
  // and scroll to the target row.
  useEffect(() => {
    if (!focusId || items.length === 0) return;
    const target = items.find((c) => c.id === focusId);
    if (!target) return;
    if (tab !== 'all' && target.status !== tab) setTab('all');
    const t = setTimeout(() => {
      const el = rowRefs.current[focusId];
      if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
    }, 120);
    return () => clearTimeout(t);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [focusId, items.length]);

  return (
    <div className="space-y-5">
      {/* Header */}
      <div className="flex items-end justify-between gap-3 flex-wrap">
        <div>
          <h1 className="text-2xl font-bold tracking-tight">{t('callCenter.callbacks.title')}</h1>
          <p className="text-sm text-muted-foreground">{t('callCenter.callbacks.subtitle')}</p>
        </div>
        <div className="flex items-center gap-2">
          {/* 0 until the first answer. */}
          {dataUpdatedAt > 0 && (
            <span className="text-xs text-muted-foreground">
              {t('callCenter.callbacks.updatedPrefix')} {formatRelative(dataUpdatedAt)}
            </span>
          )}
          <Button size="sm" variant="outline" onClick={() => refetch()} disabled={isFetching}>
            <RefreshCw className={cn('h-3.5 w-3.5 me-1', isFetching && 'animate-spin')} />
            {t('callCenter.common.refresh')}
          </Button>
        </div>
      </div>

      {/* KPI strip */}
      <div className="grid grid-cols-2 md:grid-cols-4 lg:grid-cols-6 gap-3">
        <MetricTile
          label={t('callCenter.callbacks.kpi.pending')} value={shown(counts.requested)}
          icon={PhoneCall} size="sm" tone={(counts.requested || 0) > 0 ? 'warning' : 'neutral'}
        />
        <MetricTile
          label={t('callCenter.callbacks.kpi.inProgress')} value={shown(counts.in_progress)}
          icon={User2} size="sm" tone={(counts.in_progress || 0) > 0 ? 'info' : 'neutral'}
        />
        <MetricTile
          label={t('callCenter.callbacks.kpi.scheduled')} value={shown(counts.scheduled)}
          icon={CalendarClock} size="sm" tone={(counts.scheduled || 0) > 0 ? 'primary' : 'neutral'}
        />
        <MetricTile
          label={t('callCenter.callbacks.kpi.urgentOpen')} value={shown(urgent)}
          icon={Flame} size="sm" tone={urgent > 0 ? 'danger' : 'neutral'}
        />
        <MetricTile label={t('callCenter.callbacks.kpi.today')} value={shown(today)} icon={Clock} size="sm" />
        <MetricTile
          label={t('callCenter.callbacks.kpi.completed')} value={shown(counts.completed)}
          icon={CheckCircle2} size="sm" tone={(counts.completed || 0) > 0 ? 'success' : 'neutral'}
        />
      </div>

      {/* Filters */}
      <div className="flex items-center gap-3 flex-wrap">
        <div className="relative flex-1 min-w-[220px] max-w-md">
          <Search className="h-4 w-4 absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground" />
          <Input
            placeholder={t('callCenter.callbacks.searchPlaceholder')}
            value={q}
            onChange={(e) => setQ(e.target.value)}
            className="pl-9"
          />
        </div>
      </div>

      <Tabs value={tab} onValueChange={setTab} className="space-y-4">
        <TabsList className="bg-muted/50 flex-wrap h-auto">
          {TAB_DEFS.map((tab2) => (
            <TabsTrigger key={tab2.key} value={tab2.key}>
              {tab2.label}
              {counts[tab2.key] ? (
                <span className="ms-1.5 text-[10px] bg-background rounded px-1.5 py-0.5 font-semibold">
                  {counts[tab2.key]}
                </span>
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>

        {TAB_DEFS.map((tab2) => (
          <TabsContent key={tab2.key} value={tab2.key} className="space-y-2.5 mt-0">
            {!data ? (
              <Card><ReadPending query={pollState(list)} skeleton={<PanelSkeleton rows={3} className="p-4" />} /></Card>
            ) : filtered.length === 0 ? (
              <Card className="p-12 text-center space-y-2 border-dashed">
                <PhoneCall className="h-8 w-8 mx-auto text-muted-foreground/60" />
                <p className="text-sm text-muted-foreground">{t('callCenter.callbacks.noTabResults', { tab: (TAB_DEFS.find(x => x.key === tab)?.label || '').toLowerCase() })}</p>
              </Card>
            ) : (
              filtered.map((c) => (
                <CallbackRow
                  key={c.id}
                  c={c}
                  mayOperate={caps?.viewer_may_operate !== false}
                  onAction={act}
                  onCancel={setCancelTarget}
                  onComplete={(cb) => { setCompleteTarget(cb); setCompleteNote(''); }}
                  highlight={focusId === c.id}
                  rowRef={(el) => { rowRefs.current[c.id] = el; }}
                  profile={networkBySession?.[c.visitor_session_id ?? ''] ?? null}
                />
              ))
            )}
          </TabsContent>
        ))}
      </Tabs>

      <Dialog
        open={!!completeTarget}
        onOpenChange={(open) => {
          if (!open) { setCompleteTarget(null); setCompleteNote(''); }
        }}
      >
        <DialogContent>
          <DialogHeader>
            <DialogTitle className="flex items-center gap-2">
              <CheckCircle2 className="h-5 w-5 text-success" />
              {t('callCenter.callbacks.completeTitle')}
            </DialogTitle>
            <DialogDescription>
              {completeTarget ? (
                <>{t('callCenter.callbacks.completeDescPrefix')} <span className="font-medium text-foreground">
                  {callbackMeta(completeTarget).name || completeTarget.contact_phone || completeTarget.contact_email || t('callCenter.callbacks.thisVisitor')}
                </span> {t('callCenter.callbacks.completeDescSuffix')}</>
              ) : null}
            </DialogDescription>
          </DialogHeader>
          <div className="space-y-2">
            <label className="text-xs font-semibold uppercase tracking-wide text-muted-foreground">
              {t('callCenter.callbacks.resolutionOptional')}
            </label>
            <Textarea
              value={completeNote}
              onChange={(e) => setCompleteNote(e.target.value)}
              placeholder={t('callCenter.callbacks.resolutionPlaceholder')}
              rows={5}
              maxLength={2000}
            />
            <div className="text-[11px] text-muted-foreground text-end">{completeNote.length}/2000</div>
          </div>
          <DialogFooter>
            <Button
              variant="ghost"
              onClick={() => { setCompleteTarget(null); setCompleteNote(''); }}
              disabled={submitting}
            >
              {t('callCenter.common.cancel')}
            </Button>
            <Button onClick={submitComplete} disabled={submitting}>
              <CheckCircle2 className="h-4 w-4 me-1" />
              {submitting ? t('callCenter.common.saving') : t('callCenter.callbacks.markCompleted')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>

      {/* It stands beside Complete and cannot be taken back: asked about first. */}
      <AlertDialog open={!!cancelTarget} onOpenChange={(open) => { if (!open) setCancelTarget(null); }}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('callCenter.callbacks.cancelTitle')}</AlertDialogTitle>
            <AlertDialogDescription>
              {cancelTarget && t('callCenter.callbacks.cancelDesc', {
                name: callbackMeta(cancelTarget).name || cancelTarget.contact_phone || cancelTarget.contact_email || t('callCenter.callbacks.thisVisitor'),
              })}
            </AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t('callCenter.callbacks.cancelKeep')}</AlertDialogCancel>
            <AlertDialogAction onClick={() => { if (cancelTarget) void act(cancelTarget.id, 'cancelCallback'); }}>
              {t('callCenter.callbacks.cancelConfirm')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </div>
  );
}
