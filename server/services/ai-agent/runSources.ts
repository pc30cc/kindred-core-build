/**
 * AI Agent — how a turn's sources are recorded.
 *
 * `ai_agent_runs.kb_article_ids` and `ai_agent_suggestions.source_article_ids`
 * hold uuids of help articles. Retrieval gives every source that is not a Q&A
 * pair the kind 'kb_article', also a website page (whose id is
 * '<source>:<hash>'), a file or a learned answer: those are named in the run's
 * metadata (`retrieval.selected_sources`), never in the two uuid columns.
 */
import type { RetrievedSource } from './retrieval.js';

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type RecordedSource = Pick<RetrievedSource, 'kind' | 'id'> & { source_type?: string | null; source_url?: string | null };

/** The help articles among a turn's sources. The keyword retriever names no source_type: its 'kb_article' is one. */
export function articleIdsOf(sources: readonly RecordedSource[]): string[] {
  return sources
    .filter((s) => (s.source_type || s.kind) === 'kb_article' && UUID_RE.test(s.id))
    .map((s) => s.id);
}

/** A turn's sources as a run's `metadata.retrieval.selected_sources` names them, where no retrieval report exists (the Playground). */
export function namedSources(sources: readonly (RetrievedSource & RecordedSource)[]): Record<string, unknown>[] {
  return sources.map((s) => ({
    id: s.id,
    source_type: s.source_type || s.kind,
    kind: s.kind,
    title: s.title,
    slug: s.slug ?? null,
    source_url: s.source_type === 'file' ? null : (s.source_url ?? null),
    locale: s.locale ?? null,
    score: s.score,
  }));
}
