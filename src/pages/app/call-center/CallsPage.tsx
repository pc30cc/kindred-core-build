import { useEffect, useMemo, useState } from 'react';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useCallCenterCallLog, useCallCenterCall, useCallCenterCapabilities } from '@/hooks/useCallCenter';
import { Card } from '@/components/ui/card';
import { Button, buttonVariants } from '@/components/ui/button';
import {
  AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription,
  AlertDialogFooter, AlertDialogHeader, AlertDialogTitle,
} from '@/components/ui/alert-dialog';
import { Input } from '@/components/ui/input';
import { Checkbox } from '@/components/ui/checkbox';
import { Sheet, SheetContent, SheetHeader, SheetTitle } from '@/components/ui/sheet';
import { callCenterApi } from '@/lib/call-center-api';
import { useQueryClient } from '@tanstack/react-query';
import { Phone, Video, Search, Copy, Star, Play, Download, Mic, Link as LinkIcon } from 'lucide-react';
import { toast } from '@/hooks/use-toast';
import { useAuth } from '@/features/auth/AuthContext';
import { cn } from '@/lib/utils';
import { copyText } from '@/lib/clipboard';
import { RecordingTimeline } from '@/components/recordings/RecordingTimeline';
import { useTranslation } from '@/i18n';
import { readableError } from '@/lib/errorText';
import { pollState } from '@/lib/queryRetry';
import { ReadPending } from '@/components/common/ReadPending';
import {
  callActionErrorMessage, callEventLabel, callStateLabel, endReasonLabel, isVideoRecording, recordingStateLabel, recordingTypeLabel,
} from '@/features/calls/callLabels';
import { useColleagueName } from '@/features/calls/handOver';
import {
  EmptyState, LoadMoreRow, MetricTile, Panel, PanelSkeleton, SectionHeading, StatusChip, type Tone,
} from '@/features/calls/callCenterUi';
import { VisitorNetworkCard, VisitorNetworkInline } from '@/features/visitors/VisitorNetworkCard';
import { useVisitorNetworkBatchBySession } from '@/hooks/useVisitorNetwork';
import { ContactAvatar } from '@/components/inbox/ContactAvatar';
import { IdentityRowSkeleton } from '@/components/common/IdentitySkeleton';
import { contactDisplayName } from '@/lib/contact-display';
import { useGeoEnrichmentRealtime } from '@/hooks/useGeoEnrichmentRealtime';
import { pageLinkLabel, visitorPageUrl } from '../../../../shared/callCenter/visitorPageUrl';

const STATUS = ['all', 'pending', 'ringing', 'active', 'ended', 'cancelled', 'missed', 'failed'];
const TYPES = ['all', 'audio', 'video'];

function fmtDuration(s?: number | null) {
  if (!s && s !== 0) return '—';
  const m = Math.floor(s / 60); const sec = s % 60;
  return `${m}:${String(sec).padStart(2, '0')}`;
}
function fmtBytes(n?: number | null) {
  if (!n && n !== 0) return '—';
  if (n < 1024) return `${n} B`;
  if (n < 1024 * 1024) return `${(n / 1024).toFixed(1)} KB`;
  if (n < 1024 * 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
  return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
}

/** What a call's `metadata.recording` carries (written by the call widget's /calls/request). */
interface CallRecordingMeta {
  state?: string;
  consent_given?: boolean;
  consent_at?: string | null;
  artifact_id?: string | null;
}

/**
 * Operator-side read-only playback row.
 * No retention, legal-hold, override, restore, adopt, or delete controls.
 * Tokenized URL is minted on demand and reused for the entire native
 * <audio>/<video> session (Range requests inherit the token).
 */
function RecordingPlaybackRow({
  workspaceId,
  callId,
  callType,
  rec,
  selected,
  onToggleSelected,
  canDownload,
}: {
  workspaceId: string;
  callId: string;
  callType: string | null;
  rec: {
    id: string;
    recording_type: string | null;
    duration_seconds: number | null;
    size_bytes: number | null;
    created_at: string;
    has_storage: boolean;
  };
  selected: boolean;
  onToggleSelected: (next: boolean) => void;
  canDownload: boolean;
}) {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const isVideo = isVideoRecording(rec.recording_type, callType);

  async function load() {
    if (loading || url) return;
    setLoading(true);
    try {
      const r = await callCenterApi.mintCallRecordingPlaybackToken(workspaceId, callId, rec.id);
      setUrl(r.url);
    } catch (e: unknown) {
      toast({ title: t('callCenter.calls.loadPlayback'), description: (e instanceof Error && e.message) || 'token_mint_failed', variant: 'destructive' });
    } finally {
      setLoading(false);
    }
  }

  async function download() {
    if (downloading || !rec.has_storage) return;
    setDownloading(true);
    try {
      const r = await callCenterApi.mintCallRecordingDownloadToken(workspaceId, callId, rec.id);
      // Navigate via a transient anchor — the streaming route honors the
      // attachment disposition embedded in the token and sets the
      // Content-Disposition header, so the browser saves the file.
      const a = document.createElement('a');
      a.href = r.url;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
    } catch (e: unknown) {
      toast({ title: t('callCenter.calls.download'), description: (e instanceof Error && e.message) || 'token_mint_failed', variant: 'destructive' });
    } finally {
      setDownloading(false);
    }
  }

  async function copyShareLink() {
    if (!rec.has_storage) return;
    try {
      const r = await callCenterApi.mintCallRecordingDownloadToken(workspaceId, callId, rec.id);
      const abs = r.url.startsWith('http')
        ? r.url
        : `${window.location.origin}${r.url}`;
      await navigator.clipboard.writeText(abs);
      toast({
        title: t('callCenter.calls.shareLinkCopied'),
        description: t('callCenter.calls.shareLinkDesc'),
      });
    } catch (e: unknown) {
      toast({
        title: t('callCenter.calls.shareLinkFailed'),
        description: (e instanceof Error && e.message) || 'token_mint_failed',
        variant: 'destructive',
      });
    }
  }

  return (
    <div className="rounded border bg-background/50 p-2 space-y-2">
      <div className="flex items-center gap-2 text-xs">
        {canDownload && <Checkbox
          checked={selected}
          disabled={!rec.has_storage}
          onCheckedChange={(v) => onToggleSelected(v === true)}
          aria-label={t('callCenter.calls.selectRecordingAria')}
          className="h-3.5 w-3.5"
        />}
        <span className="font-mono text-muted-foreground">{rec.id.slice(0, 8)}…</span>
        <span className="text-muted-foreground">{recordingTypeLabel(t, isVideo ? rec.recording_type : 'audio_only')}</span>
        <span className="text-muted-foreground">·</span>
        <span className="text-muted-foreground">{fmtDuration(rec.duration_seconds)}</span>
        <span className="text-muted-foreground">·</span>
        <span className="text-muted-foreground">{fmtBytes(rec.size_bytes)}</span>
      </div>
      {!rec.has_storage ? (
        <p className="text-[11px] text-muted-foreground">{t('callCenter.calls.artifactUnavailable')}</p>
      ) : (
        <>
          {!url ? (
            <div className="flex items-center gap-2">
              <Button size="sm" variant="outline" className="h-7 text-xs" onClick={load} disabled={loading}>
                <Play className="h-3 w-3 me-1" /> {loading ? t('callCenter.calls.preparing') : t('callCenter.calls.loadPlayback')}
              </Button>
              {canDownload && <>
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={download} disabled={downloading}>
                  <Download className="h-3 w-3 me-1" /> {downloading ? t('callCenter.calls.preparing') : t('callCenter.calls.download')}
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={copyShareLink}>
                  <LinkIcon className="h-3 w-3 me-1" /> {t('callCenter.calls.copyShareLink')}
                </Button>
              </>}
            </div>
          ) : (
            <>
              <RecordingTimeline
                src={url}
                kind={isVideo ? 'video' : 'audio'}
                recordingId={rec.id}
                durationHint={rec.duration_seconds}
                mediaClassName={isVideo ? 'w-full max-h-64 rounded bg-black' : 'w-full'}
              />
              {canDownload && <div className="flex items-center gap-2">
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={download} disabled={downloading}>
                  <Download className="h-3 w-3 me-1" /> {downloading ? t('callCenter.calls.preparing') : t('callCenter.calls.download')}
                </Button>
                <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={copyShareLink}>
                  <LinkIcon className="h-3 w-3 me-1" /> {t('callCenter.calls.copyShareLink')}
                </Button>
              </div>}
            </>
          )}
        </>
      )}
    </div>
  );
}

function RecordingsPanel({ workspaceId, callId, callType, canDownload }: {
  workspaceId: string;
  callId: string;
  callType: string | null;
  /** Taking a recording away is the operator roles' (the server refuses the others): they play it here. */
  canDownload: boolean;
}) {
  const { t } = useTranslation();
  const [state, setState] = useState<{
    loading: boolean;
    error: string | null;
    recordings:
      | Awaited<ReturnType<typeof callCenterApi.listCallRecordings>>['recordings']
      | null;
  }>({ loading: true, error: null, recordings: null });
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [bulkBusy, setBulkBusy] = useState(false);
  const [zipBusy, setZipBusy] = useState(false);

  useEffect(() => {
    let cancelled = false;
    setState({ loading: true, error: null, recordings: null });
    setSelected(new Set());
    callCenterApi
      .listCallRecordings(workspaceId, callId)
      .then((r) => { if (!cancelled) setState({ loading: false, error: null, recordings: r.recordings }); })
      .catch((e) => { if (!cancelled) setState({ loading: false, error: readableError(e), recordings: null }); });
    return () => { cancelled = true; };
  }, [workspaceId, callId]);

  if (state.loading) {
    return <p className="text-[11px] text-muted-foreground">{t('callCenter.calls.loadingRecordings')}</p>;
  }
  if (state.error) {
    return <p className="text-[11px] text-destructive">{t('callCenter.calls.loadRecordingsFailed')} {state.error}</p>;
  }
  if (!state.recordings || state.recordings.length === 0) {
    return <p className="text-[11px] text-muted-foreground">{t('callCenter.calls.noRecordings')}</p>;
  }

  const recs = state.recordings;
  const selectedIds = recs.filter((r) => selected.has(r.id) && r.has_storage).map((r) => r.id);

  function toggle(id: string, next: boolean) {
    setSelected((prev) => {
      const n = new Set(prev);
      if (next) n.add(id); else n.delete(id);
      return n;
    });
  }

  async function bulkDownload() {
    if (bulkBusy || selectedIds.length === 0) return;
    setBulkBusy(true);
    try {
      const r = await callCenterApi.mintCallRecordingBulkDownloadTokens(
        workspaceId, callId, selectedIds,
      );
      let ok = 0;
      let failed = 0;
      for (const item of r.results) {
        if ('url' in item) {
          const a = document.createElement('a');
          a.href = item.url;
          a.rel = 'noopener';
          document.body.appendChild(a);
          a.click();
          a.remove();
          ok++;
          // small stagger so browsers don't drop concurrent navigations
          await new Promise((res) => setTimeout(res, 120));
        } else {
          failed++;
        }
      }
      if (failed > 0) {
        toast({
          title: t('callCenter.calls.bulkPartial'),
          description: t('callCenter.calls.bulkPartialDesc', { ok, failed }),
          variant: 'destructive',
        });
      } else {
        toast({
          title: t('callCenter.calls.bulkStarted'),
          description: t('callCenter.calls.bulkStartedDesc', { count: ok }),
        });
      }
    } catch (e: unknown) {
      toast({
        title: t('callCenter.calls.bulkUnavailable'),
        description: (e instanceof Error && e.message) || 'bulk_token_mint_failed',
        variant: 'destructive',
      });
    } finally {
      setBulkBusy(false);
    }
  }

  async function exportArchive() {
    if (zipBusy || selectedIds.length === 0) return;
    setZipBusy(true);
    try {
      const r = await callCenterApi.exportCallRecordingsArchive(
        workspaceId, callId, selectedIds,
      );
      const href = URL.createObjectURL(r.blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = r.filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      if (r.excluded > 0) {
        toast({
          title: t('callCenter.calls.archivePartial'),
          description: t('callCenter.calls.archivePartialDesc', { included: r.included, excluded: r.excluded }),
        });
      } else {
        toast({
          title: t('callCenter.calls.archiveDownloaded'),
          description: t('callCenter.calls.archiveDownloadedDesc', { count: r.included }),
        });
      }
    } catch (e: unknown) {
      toast({
        title: t('callCenter.calls.archiveFailed'),
        description: (e instanceof Error && e.message) || 'archive_export_failed',
        variant: 'destructive',
      });
    } finally {
      setZipBusy(false);
    }
  }

  return (
    <div className="space-y-2">
      {canDownload && <div className="flex items-center justify-between gap-2">
        <span className="text-[11px] text-muted-foreground">
          {selectedIds.length > 0
            ? t('callCenter.calls.selectedShort', { count: String(selectedIds.length) })
            : t('callCenter.calls.selectToBulk')}
        </span>
        <div className="flex items-center gap-2">
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={bulkDownload}
            disabled={bulkBusy || zipBusy || selectedIds.length === 0}
          >
            <Download className="h-3 w-3 me-1" />
            {bulkBusy ? t('callCenter.calls.preparing') : `${t('callCenter.calls.downloadSelected')}${selectedIds.length ? ` (${selectedIds.length})` : ''}`}
          </Button>
          <Button
            size="sm"
            variant="outline"
            className="h-7 text-xs"
            onClick={exportArchive}
            disabled={zipBusy || bulkBusy || selectedIds.length === 0}
            title={t('callCenter.calls.downloadZip')}
          >
            <Download className="h-3 w-3 me-1" />
            {zipBusy ? t('callCenter.calls.packaging') : t('callCenter.calls.downloadZip')}
          </Button>
        </div>
      </div>}
      {recs.map((rec) => (
        <RecordingPlaybackRow
          key={rec.id}
          workspaceId={workspaceId}
          callId={callId}
          callType={callType}
          rec={rec}
          selected={selected.has(rec.id)}
          onToggleSelected={(next) => toggle(rec.id, next)}
          canDownload={canDownload}
        />
      ))}
      <p className="text-[10px] text-muted-foreground">
        {t('callCenter.calls.readOnlyFooter')}
      </p>
    </div>
  );
}

/** Map a backend call state onto the module's shared status vocabulary. */
function stateTone(s: string): Tone {
  if (['active', 'ringing', 'connecting'].includes(s)) return 'success';
  if (['missed', 'failed'].includes(s)) return 'danger';
  if (['cancelled'].includes(s)) return 'warning';
  return 'neutral';
}

/** Ending a call a colleague is in cuts them off too: asked first, by their name. */
function EndColleaguesCallDialog({ workspaceId, agentId, onCancel, onEnd }: {
  workspaceId: string | undefined;
  agentId: string;
  onCancel: () => void;
  onEnd: () => void;
}) {
  const { t } = useTranslation();
  const name = useColleagueName(workspaceId, agentId);
  return (
    <AlertDialog open onOpenChange={(open) => { if (!open) onCancel(); }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle className="break-words">{t('callCenter.calls.endColleagueTitle', { name })}</AlertDialogTitle>
          <AlertDialogDescription>{t('callCenter.calls.endColleagueBody')}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>{t('callCenter.common.cancel')}</AlertDialogCancel>
          <AlertDialogAction className={buttonVariants({ variant: 'destructive' })} onClick={onEnd}>
            {t('callCenter.calls.endCall')}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}

export default function CallsPage() {
  const { t, locale } = useTranslation();
  const { workspace } = useActiveWorkspace();
  const { user } = useAuth();
  // The server's rules (callOwnership.ts): only the operator roles act on a
  // call or take a recording away, and a colleague's call only the elevated ones end.
  const { data: caps } = useCallCenterCapabilities(workspace?.id);
  const mayOperate = caps?.viewer_may_operate !== false;
  const mayEndForAll = caps?.viewer_may_decline_for_all !== false;
  const [status, setStatus] = useState('all');
  const [type, setType] = useState('all');
  const [search, setSearch] = useState('');
  const [selected, setSelected] = useState<string | null>(null);
  const [pickedCalls, setPickedCalls] = useState<Set<string>>(new Set());
  const [wsZipBusy, setWsZipBusy] = useState(false);
  const qc = useQueryClient();
  const [searchText, setSearchText] = useState('');
  useEffect(() => {
    const id = setTimeout(() => setSearchText(search.trim()), 300);
    return () => clearTimeout(id);
  }, [search]);
  // The server filters: a call further back than the rows on screen is found.
  const log = useCallCenterCallLog(workspace?.id, {
    status: status === 'all' ? undefined : status,
    type: type === 'all' ? undefined : type,
    search: searchText || undefined,
  });
  const filtered = log.calls;
  // The ticked calls on screen: what the button counts is what it exports.
  // One the filter hides stays ticked for when it is shown again.
  const exportable = filtered.filter((c) => pickedCalls.has(c.id)).map((c) => c.id);
  const selectedCall = useCallCenterCall(workspace?.id, selected);
  const { data: detail } = selectedCall;

  const [ending, setEnding] = useState(false);
  /** A colleague's call a lead asked to end: the question names the colleague first. */
  const [askEnd, setAskEnd] = useState<{ callId: string; agentId: string } | null>(null);
  async function endCall(id: string) {
    if (!workspace) return;
    setEnding(true);
    try {
      await callCenterApi.endCall(workspace.id, id);
    } catch (e: unknown) {
      // Over already: the list read again below shows it.
      if ((e as { code?: string } | null)?.code !== 'call_not_active') {
        toast({
          title: t('callCenter.desk.endFailed'),
          description: callActionErrorMessage(t, e),
          variant: 'destructive',
        });
      }
    } finally {
      setEnding(false);
      qc.invalidateQueries({ queryKey: ['call-center'] });
    }
  }

  // ONE batched network read for the whole page (list rows + detail sheet).
  const sessionIds = useMemo(
    () => filtered.map((c) => c.visitor_session_id ?? null),
    [filtered],
  );
  const {
    data: networkBySession, isPending: networkPending, isPlaceholderData: networkStale,
  } = useVisitorNetworkBatchBySession(workspace?.id, sessionIds);
  // Identity (avatar + name) depends on that profile — hold it in a skeleton
  // until it settles so rows never swap identity after paint. While another
  // batch is on its way, only the rows not known yet wait.
  const identityLoading = (sessionId: string | null | undefined) =>
    networkPending ? sessionIds.some(Boolean) : networkStale && !!sessionId && !networkBySession?.[sessionId];
  // Refresh IP/geo once async enrichment lands (reuses the visitors channel).
  useGeoEnrichmentRealtime(workspace?.id);
  const detailProfile = detail?.call?.visitor_session_id
    ? networkBySession?.[detail.call.visitor_session_id] ?? null
    : null;
  // The visitor's page, linked only on the site the call came from
  // (shared/callCenter/visitorPageUrl.ts): the request body is theirs to write.
  const detailPage = detail ? visitorPageUrl(detail.call.page_url, detail.call.origin) : null;

  const summary = useMemo(() => {
    let answered = 0, missed = 0, rejected = 0, totalDur = 0, durCount = 0;
    for (const c of filtered) {
      if (c.state === 'ended') answered++;
      else if (c.state === 'missed') missed++;
      else if (c.state === 'cancelled') rejected++;
      if (c.duration_seconds) { totalDur += c.duration_seconds; durCount++; }
    }
    return { answered, missed, rejected, avg: durCount ? Math.round(totalDur / durCount) : null };
  }, [filtered]);

  /** Totals of calls nobody could read are a dash: 0 is an answer. */
  const shown = (n: number) => (log.data ? n : '—');

  function toggleCallPick(id: string, next: boolean) {
    setPickedCalls((prev) => {
      const n = new Set(prev);
      if (next) n.add(id); else n.delete(id);
      return n;
    });
  }

  async function exportSelectedCallsArchive() {
    if (!workspace || wsZipBusy || exportable.length === 0) return;
    setWsZipBusy(true);
    try {
      // Resolve recordings per selected call, cap items at the same server
      // ARCHIVE_LIMIT (25) so the request is rejected predictably.
      const items: Array<{ call_id: string; recording_id: string }> = [];
      const MAX_ITEMS = 25;
      let truncated = false;
      for (const cid of exportable) {
        try {
          const r = await callCenterApi.listCallRecordings(workspace.id, cid);
          for (const rec of r.recordings) {
            if (!rec.has_storage) continue;
            if (items.length >= MAX_ITEMS) { truncated = true; break; }
            items.push({ call_id: cid, recording_id: rec.id });
          }
        } catch {
          // ignore — server is the authoritative gate
        }
        if (truncated) break;
      }
      if (items.length === 0) {
        toast({
          title: t('callCenter.calls.noExportable'),
          description: t('callCenter.calls.noExportableDesc'),
          variant: 'destructive',
        });
        return;
      }
      const r = await callCenterApi.exportWorkspaceRecordingsArchive(workspace.id, items);
      const href = URL.createObjectURL(r.blob);
      const a = document.createElement('a');
      a.href = href;
      a.download = r.filename;
      a.rel = 'noopener';
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(href), 1000);
      const desc = [
        t('callCenter.calls.workspaceArchiveDesc', { included: r.included, calls: r.calls }),
        r.excluded > 0 ? t('callCenter.calls.workspaceArchiveExcluded', { excluded: r.excluded }) : null,
        truncated ? t('callCenter.calls.workspaceArchiveTruncated', { max: MAX_ITEMS }) : null,
      ].filter(Boolean).join(' · ');
      toast({ title: t('callCenter.calls.workspaceArchiveDownloaded'), description: desc });
    } catch (e: unknown) {
      toast({
        title: t('callCenter.calls.archiveFailed'),
        description: (e instanceof Error && e.message) || 'archive_export_failed',
        variant: 'destructive',
      });
    } finally {
      setWsZipBusy(false);
    }
  }

  return (
    <div className="space-y-4">
      {/* Filters — each row is ONE segmented control, so a set of mutually
          exclusive choices reads as a single switch rather than a row of
          buttons that happen to sit together. */}
      <Panel className="space-y-2.5">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {t('callCenter.calls.statusLabel')}
          </span>
          <div className="flex flex-wrap gap-0.5 rounded-lg bg-muted/60 p-0.5 ring-1 ring-border/60">
            {STATUS.map((s) => (
              <button
                key={s}
                onClick={() => setStatus(s)}
                className={cn(
                  'rounded-md px-2.5 py-1 text-xs transition-all',
                  status === s
                    ? 'bg-card font-semibold text-foreground shadow-[var(--shadow-card)]'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {s === 'all' ? t('callCenter.calls.filterAll') : callStateLabel(t, s)}
              </button>
            ))}
          </div>
        </div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-[10px] font-medium uppercase tracking-wider text-muted-foreground">
            {t('callCenter.calls.typeLabel')}
          </span>
          <div className="flex gap-0.5 rounded-lg bg-muted/60 p-0.5 ring-1 ring-border/60">
            {TYPES.map((s) => (
              <button
                key={s}
                onClick={() => setType(s)}
                className={cn(
                  'inline-flex items-center gap-1.5 rounded-md px-2.5 py-1 text-xs transition-all',
                  type === s
                    ? 'bg-card font-semibold text-foreground shadow-[var(--shadow-card)]'
                    : 'text-muted-foreground hover:text-foreground',
                )}
              >
                {s === 'video' && <Video className="h-3 w-3" />}
                {s === 'audio' && <Phone className="h-3 w-3" />}
                {s === 'all'
                  ? t('callCenter.calls.filterAll')
                  : s === 'video' ? t('callCenter.calls.typeVideo') : t('callCenter.calls.typeAudio')}
              </button>
            ))}
          </div>
          <div className="relative ms-auto min-w-[200px] max-w-sm flex-1">
            <Search className="absolute start-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-muted-foreground" />
            <Input className="h-8 ps-8 text-sm" placeholder={t('callCenter.calls.searchPlaceholder')} value={search} onChange={(e) => setSearch(e.target.value)} />
          </div>
        </div>
      </Panel>

      <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
        <MetricTile
          label={t('callCenter.calls.summary.answered')} value={shown(summary.answered)}
          tone={summary.answered > 0 ? 'success' : 'neutral'} size="sm"
        />
        <MetricTile
          label={t('callCenter.calls.summary.missed')} value={shown(summary.missed)}
          tone={summary.missed > 0 ? 'danger' : 'neutral'} size="sm"
        />
        <MetricTile
          label={t('callCenter.calls.summary.rejectedCancelled')} value={shown(summary.rejected)}
          tone={summary.rejected > 0 ? 'warning' : 'neutral'} size="sm"
        />
        <MetricTile
          label={t('callCenter.calls.summary.avgDuration')}
          value={summary.avg != null ? fmtDuration(summary.avg) : '—'} size="sm"
        />
      </div>

      {log.hasNextPage && (
        <p className="px-1 text-xs text-muted-foreground">
          {t('callCenter.calls.totalsCoverLoaded', { count: filtered.length })}
        </p>
      )}

      {mayOperate && <div className="flex items-center justify-between gap-2 px-1">
        <span className="text-xs text-muted-foreground">
          {exportable.length > 0
            ? t('callCenter.calls.selectedCount', { count: String(exportable.length) })
            : t('callCenter.calls.selectHint')}
        </span>
        <Button
          size="sm"
          variant="outline"
          className="h-7 text-xs"
          onClick={exportSelectedCallsArchive}
          disabled={wsZipBusy || exportable.length === 0}
          title={t('callCenter.calls.exportSelectedZip')}
        >
          <Download className="h-3 w-3 me-1" />
          {wsZipBusy ? t('callCenter.calls.packaging') : `${t('callCenter.calls.exportSelectedZip')}${exportable.length ? ` (${exportable.length})` : ''}`}
        </Button>
      </div>}

      <Panel flush className="overflow-x-auto">
        <table className="w-full text-sm">
          <thead>
            <tr className="border-b border-border/60 bg-muted/30 text-[10px] uppercase tracking-wider text-muted-foreground">
              {mayOperate && <th className="text-start py-2.5 px-3 w-8"></th>}
              <th className="text-start py-2.5 px-3">{t('callCenter.calls.headers.visitor')}</th>
              <th className="text-start py-2.5 px-3">{t('callCenter.calls.headers.type')}</th>
              <th className="text-start py-2.5 px-3">{t('callCenter.calls.headers.state')}</th>
              <th className="text-start py-2.5 px-3">{t('callCenter.calls.headers.duration')}</th>
              <th className="text-start py-2.5 px-3">{t('callCenter.calls.headers.rating')}</th>
              <th className="text-start py-2.5 px-3">{t('callCenter.calls.headers.page')}</th>
              <th className="text-start py-2.5 px-3">{t('callCenter.calls.headers.created')}</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((c) => {
              const net = c.visitor_session_id
                ? networkBySession?.[c.visitor_session_id] ?? null
                : null;
              // Same identity rule as Inbox / Contacts / Visitors: a stable,
              // geo-aware visitor label instead of a generic "anonymous".
              const display =
                c.visitor_name ||
                c.visitor_email ||
                c.visitor_phone ||
                contactDisplayName(
                  null,
                  c.contact_id ?? c.visitor_session_id ?? c.id,
                  t,
                  net?.geo,
                  locale,
                );
              return (
              <tr
                key={c.id}
                onClick={() => setSelected(c.id)}
                className="cursor-pointer border-b border-border/50 transition-colors last:border-0 hover:bg-muted/40"
              >
                {mayOperate && <td className="py-2 px-3" onClick={(e) => e.stopPropagation()}>
                  <Checkbox
                    checked={pickedCalls.has(c.id)}
                    onCheckedChange={(v) => toggleCallPick(c.id, v === true)}
                    aria-label={t('callCenter.calls.selectCallAria')}
                    className="h-3.5 w-3.5"
                  />
                </td>}
                <td className="py-2 px-3">
                  {identityLoading(c.visitor_session_id) ? (
                    <IdentityRowSkeleton lines={2} avatarClassName="h-7 w-7" />
                  ) : (
                  <div className="flex items-center gap-2">
                    <ContactAvatar
                      name={display}
                      email={c.visitor_email}
                      os={net?.device?.os}
                      device={net?.device?.device}
                      countryCode={net?.geo?.country_code}
                      size="xs"
                    />
                    <div className="min-w-0">
                      <div dir="auto" className="font-medium truncate">{display}</div>
                      <VisitorNetworkInline
                        profile={net}
                        t={t}
                        locale={locale}
                      />
                    </div>
                  </div>
                  )}
                </td>
                <td className="py-2 px-3">
                  <span className="inline-flex items-center gap-1 text-xs">
                    {c.call_type === 'video' ? <Video className="h-3 w-3" /> : <Phone className="h-3 w-3" />}
                    {c.call_type === 'video' ? t('callCenter.calls.typeVideo') : t('callCenter.calls.typeAudio')}
                  </span>
                </td>
                <td className="px-3 py-2">
                  <StatusChip tone={stateTone(c.state)} dot pulse={c.state === 'active' || c.state === 'ringing'}>
                    {callStateLabel(t, c.state)}
                  </StatusChip>
                </td>
                <td className="py-2 px-3">{fmtDuration(c.duration_seconds)}</td>
                <td className="py-2 px-3">
                  {c.rating ? (
                    <span className="inline-flex items-center gap-1 text-xs">
                      <Star className="h-3 w-3 fill-warning text-warning" />
                      {c.rating.rating}
                    </span>
                  ) : (
                    <span className="text-xs text-muted-foreground">—</span>
                  )}
                </td>
                <td dir="auto" className="py-2 px-3 text-xs text-muted-foreground truncate max-w-[200px]">{c.page_title || c.page_url || '—'}</td>
                <td className="py-2 px-3 text-xs text-muted-foreground">{new Date(c.created_at).toLocaleString()}</td>
              </tr>
              );
            })}
            {filtered.length === 0 && (
              <tr>
                <td colSpan={8}>
                  {log.data ? (
                    <EmptyState icon={Search} title={t('callCenter.calls.noMatches')} />
                  ) : (
                    <ReadPending query={log} title={t('callCenter.calls.loadFailed')} skeleton={<PanelSkeleton rows={3} className="p-3" />} />
                  )}
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </Panel>

      <LoadMoreRow
        hasMore={log.hasNextPage}
        loading={log.isFetchingNextPage}
        onLoadMore={() => void log.fetchNextPage()}
        note={t('callCenter.common.loadedSoFar', { count: filtered.length })}
        label={t('callCenter.common.loadMore')}
      />

      {askEnd && (
        <EndColleaguesCallDialog
          workspaceId={workspace?.id}
          agentId={askEnd.agentId}
          onCancel={() => setAskEnd(null)}
          onEnd={() => { setAskEnd(null); void endCall(askEnd.callId); }}
        />
      )}

      <Sheet open={!!selected} onOpenChange={(o) => !o && setSelected(null)}>
        <SheetContent className="w-[480px] sm:max-w-[480px] overflow-y-auto">
          <SheetHeader><SheetTitle>{t('callCenter.calls.callDetail')}</SheetTitle></SheetHeader>
          {!detail && <ReadPending query={pollState(selectedCall)} skeleton={<PanelSkeleton rows={3} className="mt-4" />} />}
          {detail && (
            <div className="space-y-4 mt-4">
              <div className="space-y-2">
                <div className="text-sm font-semibold">{detail.call.visitor_name || detail.call.visitor_email || t('callCenter.common.anonymous')}</div>
                <div className="flex flex-wrap gap-2">
                  <StatusChip tone={stateTone(detail.call.state)} dot>
                    {callStateLabel(t, detail.call.state)}
                  </StatusChip>
                  <StatusChip tone="neutral" icon={detail.call.call_type === 'video' ? Video : Phone}>
                    {detail.call.call_type === 'video' ? t('callCenter.calls.typeVideo') : t('callCenter.calls.typeAudio')}
                  </StatusChip>
                </div>
              </div>
              <div className="grid grid-cols-2 gap-2 text-sm">
                <div><div className="text-xs text-muted-foreground">{t('callCenter.calls.subject')}</div>{detail.call.subject || '—'}</div>
                <div><div className="text-xs text-muted-foreground">{t('callCenter.calls.headers.duration')}</div>{fmtDuration(detail.call.duration_seconds)}</div>
                <div><div className="text-xs text-muted-foreground">{t('callCenter.calls.endReason')}</div>{detail.call.end_reason ? endReasonLabel(t, detail.call.end_reason) : '—'}</div>
              </div>
              {detailPage && (
                <div className="text-sm">
                  <div className="text-xs text-muted-foreground">{t('callCenter.calls.headers.page')}</div>
                  {/* The title is the visitor's to write: plain text. The link
                      reads where it really goes (visitorPageUrl.ts). */}
                  {detail.call.page_title && <div dir="auto" className="truncate">{detail.call.page_title}</div>}
                  <a href={detailPage.href} target="_blank" rel="noreferrer" dir="ltr" title={detailPage.href} className="underline truncate block">{pageLinkLabel(detailPage)}</a>
                </div>
              )}
              {/* Same canonical IP/geo panel as Inbox / Live Queue — fed from
                  the page-level batch read, so opening the sheet costs nothing. */}
              <VisitorNetworkCard
                workspaceId={workspace?.id}
                profile={detailProfile}
                showUnknown
                t={t}
                locale={locale}
              />
              {(() => {
                const rec = (detail.call.metadata?.recording as CallRecordingMeta | undefined) || null;
                const consent = rec?.consent_given;
                const consentAt = rec?.consent_at ? new Date(rec.consent_at).toLocaleString() : '—';
                const state = rec?.state || (rec ? 'disabled' : 'not_started');
                const artifact = rec?.artifact_id ? String(rec.artifact_id) : null;
                const artifactMasked = artifact ? (artifact.length > 12 ? artifact.slice(0, 6) + '…' + artifact.slice(-4) : artifact) : null;
                return (
                  <div className="space-y-2 rounded-xl border border-border/70 bg-muted/20 p-3">
                    <SectionHeading icon={Mic} tone="danger" title={t('callCenter.calls.recordingTitle')} />
                    {rec ? (
                      <div className="text-xs grid grid-cols-2 gap-x-3 gap-y-1">
                        <span className="text-muted-foreground">{t('callCenter.calls.state')}</span><span>{recordingStateLabel(t, state)}</span>
                        <span className="text-muted-foreground">{t('callCenter.calls.consent')}</span><span>{consent ? t('callCenter.calls.yes') : t('callCenter.calls.no')}</span>
                        <span className="text-muted-foreground">{t('callCenter.calls.consentAt')}</span><span>{consentAt}</span>
                        {artifactMasked && (<><span className="text-muted-foreground">{t('callCenter.calls.artifact')}</span><span className="font-mono">{artifactMasked}</span></>)}
                      </div>
                    ) : (
                      <p className="text-[11px] text-muted-foreground">{t('callCenter.calls.noRecordingMeta')}</p>
                    )}
                    {workspace?.id ? (
                      <RecordingsPanel workspaceId={workspace.id} callId={detail.call.id} callType={detail.call.call_type} canDownload={mayOperate} />
                    ) : (
                      <p className="text-[11px] text-muted-foreground">{t('callCenter.calls.workspaceUnavailable')}</p>
                    )}
                  </div>
                );
              })()}
              {detail.rating && (
                <div className="space-y-2 rounded-xl border border-warning/30 bg-warning/[0.06] p-3">
                  <div className="text-[10px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {t('callCenter.calls.visitorRating')}
                  </div>
                  <div className="flex items-center gap-1">
                    {[1, 2, 3, 4, 5].map((n) => (
                      <Star
                        key={n}
                        className={cn(
                          'h-4 w-4',
                          n <= (detail.rating.rating || 0)
                            ? 'fill-warning text-warning'
                            : 'text-muted-foreground/40',
                        )}
                      />
                    ))}
                    <span className="ms-1 text-xs text-muted-foreground">
                      {detail.rating.rating}/5
                    </span>
                  </div>
                  {detail.rating.comment && (
                    <p className="text-sm whitespace-pre-wrap">{detail.rating.comment}</p>
                  )}
                  <div className="text-[11px] text-muted-foreground">
                    {new Date(detail.rating.created_at).toLocaleString()}
                  </div>
                </div>
              )}
              <div className="flex gap-2">
                <Button size="sm" variant="outline" onClick={async () => {
                  if (await copyText(detail.call.id)) toast({ title: t('callCenter.calls.callIdCopied') });
                  else toast({ title: t('common.copyFailed'), variant: 'destructive' });
                }}>
                  <Copy className="h-3.5 w-3.5 me-1" /> {t('callCenter.calls.copyId')}
                </Button>
                {mayOperate && ['active', 'ringing', 'connecting'].includes(detail.call.state)
                  && (mayEndForAll || !detail.call.assigned_agent_id || detail.call.assigned_agent_id === user?.id) && (
                  <Button variant="destructive" size="sm" disabled={ending} onClick={() => {
                    const agentId = detail.call.assigned_agent_id;
                    if (agentId && agentId !== user?.id) setAskEnd({ callId: detail.call.id, agentId });
                    else void endCall(detail.call.id);
                  }}>{t('callCenter.calls.endCall')}</Button>
                )}
              </div>
              <div>
                <h3 className="text-sm font-medium mb-2">{t('callCenter.calls.timeline')}</h3>
                <ol className="space-y-2 text-xs">
                  {detail.events.map((e) => (
                    <li key={e.id} className="flex gap-2">
                      <span className="text-muted-foreground shrink-0">{new Date(e.created_at).toLocaleTimeString()}</span>
                      <span>{callEventLabel(t, e.event_type)}</span>
                    </li>
                  ))}
                </ol>
              </div>
              <details className="text-xs">
                <summary className="cursor-pointer text-muted-foreground">{t('callCenter.calls.debugMetadata')}</summary>
                <pre className="mt-2 bg-muted p-2 rounded overflow-x-auto">{JSON.stringify(detail.call, null, 2)}</pre>
              </details>
            </div>
          )}
        </SheetContent>
      </Sheet>
    </div>
  );
}
