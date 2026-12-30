/**
 * Settings → Inbox → Blocked visitors: who this workspace blocked, by whom
 * and when, and the way back (docs/VISITOR_BLOCKS.md). Every member who may
 * use the Inbox may block, so each of them may also undo it here.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Loader2, UserX } from 'lucide-react';
import { useI18n, useTranslation } from '@/i18n';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useWorkspacePath, useCurrentWorkspace } from '@/hooks/useWorkspace';
import { toast } from '@/hooks/use-toast';
import { formatDate } from '@/lib/date';
import { visitorBlocksApi, type VisitorBlock } from '@/lib/visitor-blocks-api';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';

export default function BlockedVisitorsPage() {
  const { t } = useTranslation();
  const { dir, locale } = useI18n();
  const { workspace } = useActiveWorkspace();
  const wsPath = useWorkspacePath();
  const qc = useQueryClient();
  const [busy, setBusy] = useState<string | null>(null);
  const workspaceId = workspace?.id;
  const { data, isLoading, isError, refetch } = useQuery({
    queryKey: ['visitor-blocks', workspaceId],
    queryFn: () => visitorBlocksApi.list(workspaceId!),
    enabled: !!workspaceId,
  });

  async function unblock(block: VisitorBlock) {
    if (!workspaceId || busy) return;
    setBusy(block.id);
    try {
      await visitorBlocksApi.unblock({ workspace_id: workspaceId, block_id: block.id });
      toast({ title: t('visitorBlocks.unblockedTitle') });
      void qc.invalidateQueries({ queryKey: ['conversations', workspaceId] });
      await refetch();
    } catch {
      toast({ title: t('inbox.actionFailed'), description: t('visitorBlocks.tryAgain'), variant: 'destructive' });
    } finally {
      setBusy(null);
    }
  }

  return (
    <div dir={dir} className="space-y-5 animate-fade-in">
      <div>
        <h1 className="flex items-center gap-2 text-2xl font-semibold tracking-tight text-foreground"><UserX className="h-6 w-6" />{t('visitorBlocks.listTitle')}</h1>
        <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{t('visitorBlocks.listSubtitle')}</p>
      </div>
      <Card className="divide-y divide-border/60">
        {isLoading || !workspaceId ? (
          <div className="flex justify-center p-8"><Loader2 className="h-5 w-5 animate-spin text-muted-foreground" /></div>
        ) : isError ? (
          <div className="space-y-3 p-8 text-center text-sm text-muted-foreground">
            <p>{t('visitorBlocks.loadFailed')}</p>
            <Button size="sm" variant="outline" onClick={() => { void refetch(); }}>{t('common.retry')}</Button>
          </div>
        ) : !data?.length ? (
          <p className="p-8 text-center text-sm text-muted-foreground">{t('visitorBlocks.empty')}</p>
        ) : data.map((block) => (
          <div key={block.id} className="flex flex-wrap items-center gap-3 p-4">
            <div className="min-w-0 flex-1">
              <div className="flex flex-wrap items-center gap-2">
                <span dir="auto" className="truncate text-sm font-semibold text-foreground">{block.label || t('visitorBlocks.unnamed')}</span>
                {block.ip_blocked && <Badge variant="outline" className="text-[11px]">{t('visitorBlocks.ipToo')}</Badge>}
              </div>
              <p className="mt-0.5 text-xs text-muted-foreground">
                {block.blocked_by_name
                  ? t('visitorBlocks.byOn', { name: block.blocked_by_name, date: formatDate(block.created_at, undefined, locale) })
                  : formatDate(block.created_at, undefined, locale)}
              </p>
            </div>
            {block.conversation_id && (
              <Button asChild size="sm" variant="ghost"><Link to={wsPath(`/inbox?c=${block.conversation_id}`)}>{t('visitorBlocks.openChat')}</Link></Button>
            )}
            <Button size="sm" variant="outline" className="gap-1.5" disabled={!!busy} onClick={() => { void unblock(block); }}>
              {busy === block.id && <Loader2 className="h-3.5 w-3.5 animate-spin" />}{t('visitorBlocks.unblock')}
            </Button>
          </div>
        ))}
      </Card>
    </div>
  );
}
