/**
 * AI Agent — the languages a workspace's knowledge is written in: what a
 * message in another language is looked up in (docs/visitor-widget/P2E.md §4).
 * Read only while the AI answers in more than the region's languages.
 *
 * `locale` is what the author picked, so the first one is checked against a
 * text written under it. English is always in the list. Kept five minutes in
 * the process, and dropped with the workspace's other widget caches; an
 * article in a new language is found by its meaning until then.
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { MemoCache } from '../../lib/memoCache.js';
import { onInvalidate } from '../../lib/cacheBus.js';
import { errorMessage } from '../../lib/errorMessage.js';
import { certainLanguage, languageTag } from '../../../shared/translationLanguage.js';

/** Beside English, so three in all at most. */
const LANGUAGES = 2;
/** Rows counted of each kind, the newest first. */
const ROWS = 1_000;
const SAMPLE_CHARS = 4_000;
const UNKNOWN: readonly string[] = ['en'];

interface Known {
  languages: readonly string[];
  /** Those there is a text in: English only when there is. */
  written: readonly string[];
  read: boolean;
}
const known = new MemoCache<Known>({
  name: 'ai-knowledge-languages',
  ttlMs: (value) => (value.read ? 5 * 60_000 : 30_000),
  max: () => 2_000,
  serveStale: () => false,
});
onInvalidate('widget', (workspaceId) => (workspaceId ? known.invalidate(workspaceId) : known.clear()));

/** The two languages with the most knowledge beside English, and English. Never throws. */
export async function knowledgeLanguages(config: ServerConfig, workspaceId: string): Promise<readonly string[]> {
  return (await known.get(workspaceId, () => load(config, workspaceId))).languages;
}

/**
 * Every language the knowledge really has a text in; none when there is no
 * knowledge. A message in one of them finds it by its own words, one in
 * another needs words of theirs, English included. Unreadable counts as
 * English, as the search does. Never throws.
 */
export async function writtenKnowledgeLanguages(config: ServerConfig, workspaceId: string): Promise<readonly string[]> {
  return (await known.get(workspaceId, () => load(config, workspaceId))).written;
}

async function load(config: ServerConfig, workspaceId: string): Promise<Known> {
  try {
    const sb = getServiceClient(config);
    const chunks = () => sb.from('ai_knowledge_chunks').select('locale').eq('workspace_id', workspaceId).eq('status', 'active');
    const articles = () => sb.from('knowledge_base_articles').select('locale').eq('workspace_id', workspaceId).eq('status', 'published').eq('used_by_ai', true);
    const qna = () => sb.from('ai_agent_qna').select('locale').eq('workspace_id', workspaceId).eq('enabled', true);
    const newest = await Promise.all([chunks, articles, qna].map((of) => of().order('updated_at', { ascending: false }).limit(ROWS)));
    const failed = newest.find((r) => r.error);
    if (failed?.error) throw new Error(failed.error.message);

    /** Language → the tag its rows carry, and how many there are. */
    const counted = new Map<string, { tag: string; rows: number }>();
    for (const row of newest.flatMap((r) => (r.data ?? []) as Array<{ locale: string | null }>)) {
      const language = languageTag(row.locale);
      if (!language) continue;
      const seen = counted.get(language);
      if (seen) seen.rows += 1;
      else counted.set(language, { tag: row.locale as string, rows: 1 });
    }
    const most = [...counted].sort((a, b) => b[1].rows - a[1].rows);
    const languages = most.map(([language]) => language);
    if (most.length) {
      const written = certainLanguage(await sample(sb, workspaceId, most[0][1].tag));
      if (written) languages[0] = written;
    }
    const beside = [...new Set(languages)].filter((language) => !UNKNOWN.includes(language)).slice(0, LANGUAGES);
    return { languages: [...beside, ...UNKNOWN], written: [...new Set(languages)], read: true };
  } catch (err) {
    console.warn('[ai-agent.knowledgeLanguages] not readable, looking in English:', errorMessage(err));
    return { languages: UNKNOWN, written: UNKNOWN, read: false };
  }
}

/** A text of the workspace's knowledge under this language, '' when there is none. */
async function sample(sb: ReturnType<typeof getServiceClient>, workspaceId: string, locale: string): Promise<string> {
  const { data: chunk } = await sb.from('ai_knowledge_chunks').select('content')
    .eq('workspace_id', workspaceId).eq('status', 'active').eq('locale', locale).limit(1).maybeSingle();
  let text = (chunk as { content?: unknown } | null)?.content;
  if (typeof text !== 'string' || !text.trim()) {
    const { data: article } = await sb.from('knowledge_base_articles').select('content')
      .eq('workspace_id', workspaceId).eq('status', 'published').eq('used_by_ai', true).eq('locale', locale).limit(1).maybeSingle();
    text = (article as { content?: unknown } | null)?.content;
  }
  return typeof text === 'string' ? text.replace(/<[^>]{0,2000}>/g, ' ').slice(0, SAMPLE_CHARS) : '';
}

/** Tests only. */
export function __resetKnowledgeLanguagesForTests(): void {
  known.clear();
}
