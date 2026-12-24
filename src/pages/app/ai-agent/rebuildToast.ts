import type { TranslationKey } from '@/i18n';
import type { KnowledgeIndexRebuildResult } from '@/lib/ai-agent/knowledge';
import { syncErrorText } from './syncErrorText';

type Translate = (key: TranslationKey, params?: Record<string, string | number>) => string;

/** What "Rebuild index" says when it ends: done, done but for a rest that follows or was refused, or not done. */
export function rebuildResultToast(t: Translate, r: KnowledgeIndexRebuildResult): {
  title: string; description?: string; variant?: 'destructive';
} {
  if (r.terminalState === 'failed' || r.errorCode === 'embedding_failed') {
    return {
      title: t('aiAgent.train.rebuildFailed'),
      description: r.errorCode === 'embedding_failed' ? syncErrorText(t, 'ai_billing_denied') : undefined,
      variant: 'destructive',
    };
  }
  const left = r.embeddingFailures + (r.embeddingsPending ?? 0);
  const refused = r.embeddingsRefused ?? 0;
  const notDone = [
    left > 0 && t('aiAgent.train.rebuildLeft', { count: left }),
    refused > 0 && t('aiAgent.train.rebuildRefused', { count: refused }),
  ].filter(Boolean);
  return {
    title: t('aiAgent.train.rebuilt'),
    description: notDone.join(' ')
      || t('aiAgent.train.rebuildSummary', { embeddings: r.embeddingsGenerated, sources: r.sourcesProcessed }),
    ...(refused > 0 && r.embeddingsGenerated === 0 ? { variant: 'destructive' as const } : {}),
  };
}
