import { useMemo, useState } from 'react';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useCallCenterCapabilities, useCallCenterRecordings } from '@/hooks/useCallCenter';
import { Card } from '@/components/ui/card';
import { Button } from '@/components/ui/button';
import { callCenterApi } from '@/lib/call-center-api';
import { toast } from '@/hooks/use-toast';
import { Play, Download, Link as LinkIcon, Mic, Video, AlertCircle } from 'lucide-react';
import { RecordingTimeline } from '@/components/recordings/RecordingTimeline';
import { formatDateTime } from '@/lib/date';
import { useTranslation, type TranslationKey } from '@/i18n';
import { readableError } from '@/lib/errorText';
import { ReadPending } from '@/components/common/ReadPending';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { isVideoRecording, recordingTypeLabel } from '@/features/calls/callLabels';
import { LoadMoreRow, PanelSkeleton } from '@/features/calls/callCenterUi';

type WorkspaceRec = Awaited<
  ReturnType<typeof callCenterApi.listWorkspaceRecordings>
>['recordings'][number];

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

function RecordingRow({
  workspaceId,
  rec,
  canDownload,
}: {
  workspaceId: string;
  rec: WorkspaceRec;
  /** The operator roles' (the server refuses the others): they play it here. */
  canDownload: boolean;
}) {
  const { t } = useTranslation();
  const [url, setUrl] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);
  const [downloading, setDownloading] = useState(false);
  const isVideo = isVideoRecording(rec.recording_type, rec.call?.call_type);

  async function load() {
    if (loading || url || !rec.has_storage) return;
    setLoading(true);
    try {
      const r = await callCenterApi.mintCallRecordingPlaybackToken(workspaceId, rec.call_id, rec.id);
      setUrl(r.url);
    } catch (e) {
      toast({
        title: t('callCenter.calls.loadPlayback'),
        description: (e as Error)?.message || 'token_mint_failed',
        variant: 'destructive',
      });
    } finally {
      setLoading(false);
    }
  }

  async function download() {
    if (downloading || !rec.has_storage) return;
    setDownloading(true);
    try {
      const r = await callCenterApi.mintCallRecordingDownloadToken(workspaceId, rec.call_id, rec.id);
      const a = document.createElement('a');
      a.href = r.url; a.rel = 'noopener';
      document.body.appendChild(a); a.click(); a.remove();
    } catch (e) {
      toast({
        title: t('callCenter.calls.download'),
        description: (e as Error)?.message || 'token_mint_failed',
        variant: 'destructive',
      });
    } finally {
      setDownloading(false);
    }
  }

  async function share() {
    if (!rec.has_storage) return;
    try {
      const r = await callCenterApi.mintCallRecordingDownloadToken(workspaceId, rec.call_id, rec.id);
      const abs = r.url.startsWith('http') ? r.url : `${window.location.origin}${r.url}`;
      await navigator.clipboard.writeText(abs);
      toast({
        title: t('callCenter.calls.shareLinkCopied'),
        description: t('callCenter.calls.shareLinkDesc'),
      });
    } catch (e) {
      toast({
        title: t('callCenter.calls.shareLinkFailed'),
        description: (e as Error)?.message || 'token_mint_failed',
        variant: 'destructive',
      });
    }
  }

  const visitor =
    rec.call?.visitor_name?.trim() ||
    rec.call?.visitor_email?.trim() ||
    t('callCenter.recordingsPage.anonymous');
  const when = formatDateTime(rec.created_at);

  return (
    <Card className="p-3 space-y-2">
      <div className="flex items-center gap-3 flex-wrap text-sm">
        <div className="h-8 w-8 rounded bg-muted flex items-center justify-center text-muted-foreground">
          {isVideo ? <Video className="h-4 w-4" /> : <Mic className="h-4 w-4" />}
        </div>
        <div className="min-w-0 flex-1">
          <div dir="auto" className="font-medium truncate">{visitor}</div>
          <div className="text-xs text-muted-foreground">
            {when} · {recordingTypeLabel(t, isVideo ? rec.recording_type : 'audio_only')} · {fmtDuration(rec.duration_seconds)} · {fmtBytes(rec.size_bytes)}
          </div>
        </div>
        {!rec.has_storage ? (
          <span className="text-[11px] text-muted-foreground">{t('callCenter.calls.artifactUnavailable')}</span>
        ) : !url ? (
          <div className="flex items-center gap-1">
            <Button size="sm" variant="outline" className="h-7 text-xs" onClick={load} disabled={loading}>
              <Play className="h-3 w-3 me-1" /> {loading ? t('callCenter.calls.preparing') : t('callCenter.calls.loadPlayback')}
            </Button>
            {canDownload && <>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={download} disabled={downloading}>
                <Download className="h-3 w-3 me-1" /> {downloading ? t('callCenter.calls.preparing') : t('callCenter.calls.download')}
              </Button>
              <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={share}>
                <LinkIcon className="h-3 w-3 me-1" /> {t('callCenter.calls.copyShareLink')}
              </Button>
            </>}
          </div>
        ) : canDownload && (
          <div className="flex items-center gap-1">
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={download} disabled={downloading}>
              <Download className="h-3 w-3 me-1" /> {downloading ? t('callCenter.calls.preparing') : t('callCenter.calls.download')}
            </Button>
            <Button size="sm" variant="ghost" className="h-7 text-xs" onClick={share}>
              <LinkIcon className="h-3 w-3 me-1" /> {t('callCenter.calls.copyShareLink')}
            </Button>
          </div>
        )}
      </div>
      {url && (
        <RecordingTimeline
          src={url}
          kind={isVideo ? 'video' : 'audio'}
          recordingId={rec.id}
          durationHint={rec.duration_seconds}
          mediaClassName={isVideo ? 'w-full max-h-64 rounded bg-black' : 'w-full'}
        />
      )}
    </Card>
  );
}

export default function RecordingsPage() {
  const { t } = useTranslation();
  const { workspace } = useActiveWorkspace();
  const capabilities = useCallCenterCapabilities(workspace?.id);
  const { data: caps } = capabilities;
  const [filter, setFilter] = useState<'all' | 'audio' | 'video'>('all');

  const recordingOn =
    !!caps?.recording?.enabled_by_platform && !!caps?.recording?.enabled_by_plan;

  const list = useCallCenterRecordings(workspace?.id, recordingOn);

  const filtered = useMemo(() => {
    return list.recordings.filter((r) => {
      if (filter === 'all') return true;
      const v = isVideoRecording(r.recording_type, r.call?.call_type);
      return filter === 'video' ? v : !v;
    });
  }, [list.recordings, filter]);

  if (!caps) {
    return <ReadPending query={capabilities} skeleton={<PanelSkeleton rows={3} />} />;
  }
  if (!recordingOn) {
    return (
      <Card className="p-6 flex items-start gap-3">
        <AlertCircle className="mt-0.5 h-5 w-5 text-warning" />
        <div>
          <h2 className="font-semibold">{t('callCenter.recordingsPage.title')}</h2>
          <p className="text-sm text-muted-foreground mt-1">
            {t('callCenter.recordingsPage.disabledByPlatform')}
          </p>
        </div>
      </Card>
    );
  }

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-lg font-semibold">{t('callCenter.recordingsPage.title')}</h1>
        <p className="text-sm text-muted-foreground">{t('callCenter.recordingsPage.subtitle')}</p>
      </div>

      <div className="flex flex-wrap items-center gap-2">
        {(['all', 'audio', 'video'] as const).map((f) => (
          <Button
            key={f}
            size="sm"
            variant={filter === f ? 'default' : 'outline'}
            className="h-7 text-xs"
            onClick={() => setFilter(f)}
          >
            {t(`callCenter.recordingsPage.filters.${f}` as TranslationKey)}
          </Button>
        ))}
      </div>

      {list.isPending && (
        <p className="text-sm text-muted-foreground">{t('callCenter.calls.loadingRecordings')}</p>
      )}
      {list.error && !list.data && (
        <LoadFailed title={t('callCenter.recordingsPage.loadFailed')} onRetry={list.refetch} />
      )}
      {list.error && list.data && (
        <Card className="p-3 text-sm text-destructive border-destructive/40 bg-destructive/5">
          {t('callCenter.recordingsPage.loadFailed')}: {readableError(list.error)}
        </Card>
      )}
      {list.data && !list.error && !list.hasNextPage && filtered.length === 0 && (
        <Card className="p-6 text-sm text-muted-foreground text-center">
          {t('callCenter.recordingsPage.empty')}
        </Card>
      )}

      <div className="space-y-2">
        {workspace && filtered.map((rec) => (
          <RecordingRow key={rec.id} workspaceId={workspace.id} rec={rec} canDownload={caps?.viewer_may_operate !== false} />
        ))}
      </div>

      <LoadMoreRow
        hasMore={list.hasNextPage}
        loading={list.isFetchingNextPage}
        onLoadMore={() => void list.fetchNextPage()}
        note={t('callCenter.common.loadedSoFar', { count: list.recordings.length })}
        label={t('callCenter.common.loadMore')}
      />
    </div>
  );
}