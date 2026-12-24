import { useQuery } from '@tanstack/react-query';
import { Link } from 'react-router-dom';
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { aiAgentApi } from '@/lib/ai-agent-api';
import { Card, CardContent, CardHeader, CardTitle } from '@/components/ui/card';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Loader2, BookOpen, MessageCircleQuestion, Globe, FileText, GraduationCap, BookMarked, BookText, type LucideIcon } from 'lucide-react';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { useTranslation, type TranslationKey } from '@/i18n';
import { formatDate } from '@/lib/date';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { AiPageHeader } from '@/components/ai-agent/AiPageHeader';
import { syncErrorText } from './syncErrorText';
import { kbTabPath } from '@/components/app/knowledge/knowledgeBaseTabs';

/** One row of the customer summary (older servers sent `kind`/`last_reason`). */
interface KnowledgeItem {
  source_type?: string | null;
  kind?: string | null;
  source_id?: string | null;
  id?: string | null;
  title?: string | null;
  name?: string | null;
  eligible?: boolean | null;
  /** A file's or a website's own status and the error of its last sync. */
  status?: string | null;
  last_error?: string | null;
  reason?: string | null;
  last_reason?: string | null;
  updated_at?: string | null;
  last_indexed_at?: string | null;
}

function statusKey(item: KnowledgeItem): { key: 'ready' | 'indexing' | 'disabled' | 'needsAttention' | 'failed'; tone: 'green' | 'amber' | 'red' | 'muted' | 'blue' } {
  if (item.eligible === true) return { key: 'ready', tone: 'green' };
  if (item.status === 'failed') return { key: 'failed', tone: 'red' };
  if (item.status === 'paused') return { key: 'disabled', tone: 'muted' };
  const r = item.reason || item.last_reason;
  if (r === 'no_active_chunks' || r === 'embedding_missing') return { key: 'indexing', tone: 'blue' };
  if (r === 'disabled_qna' || r === 'file_not_active' || r === 'website_not_active' || r === 'kb_disabled_for_ai' || r === 'kb_locked') return { key: 'disabled', tone: 'muted' };
  if (r === 'draft_kb' || r === 'candidate_not_approved') return { key: 'needsAttention', tone: 'amber' };
  if (r === 'source_missing') return { key: 'failed', tone: 'red' };
  return { key: 'needsAttention', tone: 'amber' };
}

const TONE: Record<string, string> = {
  green: 'bg-emerald-500/10 text-emerald-700 dark:text-emerald-300 border-emerald-500/30',
  amber: 'bg-amber-500/10 text-amber-700 dark:text-amber-300 border-amber-500/30',
  red: 'bg-destructive/10 text-destructive border-destructive/40',
  muted: 'bg-muted text-muted-foreground border-border',
  blue: 'bg-sky-500/10 text-sky-700 dark:text-sky-300 border-sky-500/30',
};

/**
 * `key` names the group (its `source.<key>` title); `types` are the summary's
 * source types it lists (server/services/ai-agent/sourceHealth.ts).
 */
const SOURCE_GROUPS: Array<{ key: 'qna' | 'website' | 'file' | 'kb_article' | 'learning_candidate'; types: string[]; icon: LucideIcon; tone: string }> = [
  { key: 'qna', types: ['qna'], icon: MessageCircleQuestion, tone: 'bg-amber-500/10 text-amber-600 ring-amber-500/20' },
  // A website and each page crawled from it.
  { key: 'website', types: ['website', 'web_page'], icon: Globe, tone: 'bg-sky-500/10 text-sky-600 ring-sky-500/20' },
  { key: 'file', types: ['file'], icon: FileText, tone: 'bg-violet-500/10 text-violet-600 ring-violet-500/20' },
  { key: 'kb_article', types: ['kb_article'], icon: BookMarked, tone: 'bg-emerald-500/10 text-emerald-600 ring-emerald-500/20' },
  // The summary calls learned answers `learned_qna`.
  { key: 'learning_candidate', types: ['learned_qna'], icon: GraduationCap, tone: 'bg-rose-500/10 text-rose-600 ring-rose-500/20' },
];

/**
 * Each knowledge source's readiness for the assistant, by type. `embedded`:
 * inside the Knowledge Base's status tab (KnowledgeStatusTab.tsx), below the
 * sync status, under a heading of its own instead of a page header, and
 * without the links to the Knowledge Base's tabs, which are right above it.
 */
export default function KnowledgePage({ embedded = false }: { embedded?: boolean }) {
  const wsPath = useWorkspacePath();
  const { workspace } = useActiveWorkspace();
  const wsId = workspace?.id;
  const { t, dir } = useTranslation();
  const tr = (k: string, fb: string, vars?: Record<string, string>) => {
    const v = t(`aiAgent.knowledge.${k}` as TranslationKey, vars);
    return !v || v === `aiAgent.knowledge.${k}` ? fb : v;
  };

  const health = useQuery({
    queryKey: ['ai-knowledge', wsId],
    queryFn: () => aiAgentApi.knowledgeCustomerSummary(wsId!),
    enabled: !!wsId,
    staleTime: 30_000,
  });

  const items: KnowledgeItem[] = health.data?.items || [];

  return (
    <div className={embedded ? 'space-y-4' : 'space-y-8'} dir={dir}>
      {embedded ? (
        <div>
          <h2 className="text-base font-semibold text-foreground">{tr('title', 'Knowledge')}</h2>
          <p className="mt-1 max-w-2xl text-sm text-muted-foreground">{tr('subtitle', 'Sources your AI Agent uses to answer visitors.')}</p>
        </div>
      ) : (
        <>
          <AiPageHeader icon={BookOpen} accent="cyan" title={tr('title', 'Knowledge')} subtitle={tr('subtitle', 'Sources your AI Agent uses to answer visitors.')} />

          {/* Articles, Q&A, files, web pages and learned answers are all
              managed in the Knowledge Base (its tabs) — this page only
              reports RAG indexing status for every source type. */}
          <div className="flex flex-wrap items-center gap-2">
            <Button asChild variant="default" className="shadow-sm">
              <Link to={wsPath(kbTabPath('articles'))}>
                <BookText className="h-4 w-4 me-2" />
                {tr('actions.manageArticles', 'Manage articles & Q&A')}
              </Link>
            </Button>
            <Button asChild variant="outline">
              <Link to={wsPath(kbTabPath('files'))}>
                <FileText className="h-4 w-4 me-2" />
                {tr('actions.manageFiles', 'Manage files')}
              </Link>
            </Button>
          </div>
        </>
      )}

      {health.isLoading ? (
        <div className="flex justify-center py-20"><Loader2 className="h-6 w-6 animate-spin text-muted-foreground" /></div>
      ) : health.isError && !health.data ? (
        <LoadFailed title={t('aiAgent.loadFailed')} onRetry={() => health.refetch()} />
      ) : (
        <div className="grid gap-4">
          {SOURCE_GROUPS.map((g) => {
            const groupItems = items.filter((it) => g.types.includes(it.source_type || it.kind || ''));
            const title = tr(`source.${g.key}`, g.key);
            return (
              <Card key={g.key} data-source-group={g.key} className="overflow-hidden border-border/60 hover:shadow-md transition-shadow">
                <CardHeader className="pb-3">
                  <CardTitle className="text-base flex items-center gap-2.5">
                    <span className={`h-8 w-8 rounded-lg flex items-center justify-center ring-1 ${g.tone}`}>
                      <g.icon className="h-4 w-4" />
                    </span>
                    <span className="flex-1">{title}</span>
                    <Badge variant="outline" className="text-[10px] tabular-nums">{groupItems.length}</Badge>
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {groupItems.length === 0 ? (
                    <p className="text-xs text-muted-foreground italic">{tr('empty', `No ${title} yet.`, { type: title })}</p>
                  ) : (
                    <div className="space-y-1">
                      {groupItems.slice(0, 25).map((it, idx: number) => {
                        const s = statusKey(it);
                        const updated = it.updated_at || it.last_indexed_at;
                        const code = it.reason || it.last_reason;
                        const friendly = s.key === 'failed' && it.last_error
                          ? syncErrorText(t, it.last_error)
                          : code ? tr(`reason.${code}`, tr('reason.default', 'Needs attention')) : null;
                        return (
                          <div key={(it.source_id || it.id || idx) + ''} className="flex items-center gap-2 py-2 px-2 -mx-2 rounded-md text-sm hover:bg-accent/40 transition-colors border-b border-border/40 last:border-b-0">
                            <span className="min-w-0 flex-1 md:flex md:items-center md:gap-2">
                            <span className="block md:flex-1 truncate font-medium" {...(g.key === 'file' || g.key === 'website' ? { 'data-latin-digits': '' } : {})}>{it.title || it.name || tr('untitled', '(untitled)')}</span>
                            {friendly && s.tone !== 'green' && (
                              <span className="block text-[11px] text-muted-foreground break-words">{friendly}</span>
                            )}
                            </span>
                            {updated && (
                              <span className="text-[11px] text-muted-foreground tabular-nums hidden sm:inline">
                                {formatDate(updated)}
                              </span>
                            )}
                            <Badge variant="outline" className={`text-[10px] ${TONE[s.tone]}`}>{tr(`status.${s.key}`, s.key)}</Badge>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </CardContent>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
}