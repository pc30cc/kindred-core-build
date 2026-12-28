/** Every publish of a flow, newest first; one of them can become the draft again. Visitors notice nothing until it is published. */
import { Loader2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { useFlowRevisions } from '@/hooks/useWidgetFlows';
import { formatDateTime } from '@/lib/date';
import { isolateBidi } from '@/lib/bidi';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { SkeletonCard } from '@/components/common/Skeletons';
import type { FlowSummary } from '@/lib/widget-flows-api';
import { flowWord } from './words';

export function FlowVersions({ workspaceId, flow, unsaved, busy, readOnly, onRestore, onClose }: {
  workspaceId: string;
  flow: Pick<FlowSummary, 'id' | 'name'>;
  /** The editor holds changes that restoring drops. */
  unsaved: boolean;
  /** The version being restored. */
  busy: number | null;
  readOnly: boolean;
  onRestore: (revision: number) => void;
  onClose: () => void;
}) {
  const { t, dir, locale } = useTranslation();
  const w = (key: string, params?: Record<string, string | number>) => flowWord(t, locale, key, params);
  const read = useFlowRevisions(workspaceId, flow.id);
  return (
    <Dialog open onOpenChange={(open) => { if (!open && busy === null) onClose(); }}>
      <DialogContent dir={dir} data-flow-versions className="flex max-h-[calc(100dvh-1rem)] max-w-lg flex-col gap-3 overflow-y-auto">
        <DialogHeader className="pe-8 text-start sm:text-start">
          <DialogTitle className="text-base">{w('versions.title', { name: isolateBidi(flow.name) })}</DialogTitle>
          <DialogDescription className="text-xs leading-relaxed">{w('versions.description')}</DialogDescription>
        </DialogHeader>
        {!readOnly && !!read.data?.length && (
          <p className="text-xs leading-relaxed text-muted-foreground">{w('versions.replaces')}{unsaved && <strong className="font-medium text-warning"> {w('versions.unsaved')}</strong>}</p>
        )}
        {!read.data
          ? read.isError ? <LoadFailed compact title={w('versions.loadFailed')} onRetry={read.refetch} /> : <SkeletonCard lines={3} />
          : !read.data.length ? <p className="text-xs text-muted-foreground">{w('versions.empty')}</p> : (
            <ol className="space-y-2">
              {read.data.map(({ revision, created_at, by, steps, live }) => (
                <li key={revision} data-flow-revision={revision} className="flex flex-wrap items-center gap-2 rounded-lg border border-border/70 p-3">
                  <div className="min-w-0 flex-1 basis-40">
                    <p className="flex items-center gap-2 text-sm font-medium">{w('versions.version', { n: revision })}{live && <Badge className="text-[10px]">{w('versions.live')}</Badge>}</p>
                    <p className="text-[11px] text-muted-foreground">
                      {by ? w('versions.by', { time: formatDateTime(created_at), name: isolateBidi(by) }) : formatDateTime(created_at)}{' · '}{w('list.steps', { count: steps })}
                    </p>
                  </div>
                  {!readOnly && (
                    <Button type="button" variant="outline" size="sm" className="h-11 sm:h-8" disabled={busy !== null} aria-label={w('versions.restoreNamed', { n: revision })} onClick={() => onRestore(revision)}>
                      {busy === revision && <Loader2 className="me-1 h-3.5 w-3.5 animate-spin" aria-hidden />}{w('versions.restore')}
                    </Button>
                  )}
                </li>
              ))}
            </ol>
          )}
      </DialogContent>
    </Dialog>
  );
}
