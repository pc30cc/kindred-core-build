/**
 * The workspace's own texts in several languages, for the translations page,
 * its links and the AI dialog (docs/visitor-widget/P2D.md §9): what there is,
 * the texts of one kind in one language, and every change a person makes. No
 * change is made by itself: each call here is a button.
 */
import { useCallback, useMemo } from 'react';
import { useInfiniteQuery, useQuery, useQueryClient, type InfiniteData } from '@tanstack/react-query';
import { contentTranslationsApi, contentTranslationsKey, type ContentTextsQuery, type RowVersion } from '@/lib/content-translations-api';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { CONTENT_TRANSLATION_LIMITS, type ContentTextKey, type ContentTextView } from '../../shared/contentTranslation';

type TextsPage = { texts: ContentTextView[]; next: string | null };

export const contentKeyOf = (text: ContentTextKey) => `${text.kind}\n${text.item_id}\n${text.field}`;

/** Which version of a text and of its translation a person has before them. */
export type SeenText = Pick<ContentTextView, 'id' | 'revision' | 'source_hash'>;
export const seenOf = ({ id, revision, source_hash }: SeenText): SeenText => ({ id, revision, source_hash });
/** What of it is another one now, by the server's word for it; null: nothing. */
export function movedSince(seen: SeenText, now: SeenText): 'source_changed' | 'translation_changed' | null {
  if (seen.source_hash !== now.source_hash) return 'source_changed';
  return seen.id !== now.id || seen.revision !== now.revision ? 'translation_changed' : null;
}

export const contentErrorCode = (err: unknown): string => (err instanceof AiAgentApiError && err.code) || 'generic';

/** A refusal is an answer: asking again gives the same one. */
const retry = (failures: number, err: unknown) => failures < 2 && !(err instanceof AiAgentApiError && err.status >= 400 && err.status < 500);

export function useContentTranslationsOverview(workspaceId: string | undefined, options: { staleTime?: number } = {}) {
  return useQuery({
    queryKey: [...contentTranslationsKey(workspaceId), 'overview'],
    queryFn: ({ signal }) => contentTranslationsApi.overview(workspaceId!, signal),
    enabled: !!workspaceId,
    staleTime: options.staleTime ?? 0,
    retry,
  });
}

export function useContentTexts(workspaceId: string | undefined, query: Omit<ContentTextsQuery, 'after'> | null) {
  const list = useInfiniteQuery({
    queryKey: [...contentTranslationsKey(workspaceId), 'texts', query],
    queryFn: ({ pageParam, signal }) => contentTranslationsApi.texts(workspaceId!, { ...query!, ...(pageParam ? { after: pageParam } : {}) }, signal),
    initialPageParam: '',
    getNextPageParam: (last: TextsPage) => last.next ?? undefined,
    enabled: !!workspaceId && !!query,
    retry,
  });
  const texts = useMemo(() => list.data?.pages.flatMap((page) => page.texts) ?? [], [list.data]);
  return { ...list, texts };
}

export interface BulkResult { done: number; left: number; reason: string | null }

/**
 * A change of many texts, where the server takes all of a request or none: a
 * refused one is halved until the text it is about stands alone, so one text
 * somebody just changed holds nobody else's back. A group (the parts of an
 * article) is never divided. An outage stops it.
 */
export async function inHalves(groups: RowVersion[][], send: (rows: RowVersion[]) => Promise<unknown>): Promise<BulkResult> {
  const result: BulkResult = { done: 0, left: 0, reason: null };
  const count = (some: RowVersion[][]) => some.reduce((n, group) => n + group.length, 0);
  let stopped = false;
  const run = async (some: RowVersion[][]): Promise<void> => {
    if (!some.length) return;
    if (!stopped) {
      try {
        await send(some.flat());
        result.done += count(some);
        return;
      } catch (err) {
        result.reason ??= contentErrorCode(err);
        if (!(err instanceof AiAgentApiError) || (err.status !== 409 && err.status !== 404)) stopped = true;
        else if (some.length > 1) {
          const half = Math.ceil(some.length / 2);
          await run(some.slice(0, half));
          await run(some.slice(half));
          return;
        }
      }
    }
    result.left += count(some);
  };
  let turn: RowVersion[][] = [];
  for (const group of groups) {
    if (turn.length && count(turn) + group.length > CONTENT_TRANSLATION_LIMITS.batch) {
      await run(turn);
      turn = [];
    }
    turn.push(group);
  }
  await run(turn);
  return result;
}

export function useContentTranslationActions(workspaceId: string) {
  const client = useQueryClient();
  const refresh = useCallback(() => client.invalidateQueries({ queryKey: contentTranslationsKey(workspaceId) }), [client, workspaceId]);

  /** One text as the server has it now, put where it is shown; the lists themselves are not read again, so it stays under the person's hands. */
  const put = useCallback((text: ContentTextView, language: string) => {
    client.setQueriesData<InfiniteData<TextsPage>>({
      queryKey: [...contentTranslationsKey(workspaceId), 'texts'],
      predicate: ({ queryKey }) => (queryKey[3] as ContentTextsQuery | null)?.language === language,
    }, (old) => old && {
      ...old,
      pages: old.pages.map((page) => ({ ...page, texts: page.texts.map((one) => (contentKeyOf(one) === contentKeyOf(text) ? text : one)) })),
    });
    void client.invalidateQueries({ queryKey: [...contentTranslationsKey(workspaceId), 'overview'] });
  }, [client, workspaceId]);

  /** Every text of these kinds in one state, for the two buttons that take them all. */
  const everyText = useCallback(async (kinds: string[], language: string, status: ContentTextsQuery['status']) => {
    const texts: ContentTextView[] = [];
    for (const kind of kinds) {
      let after: string | undefined;
      do {
        const page = await contentTranslationsApi.texts(workspaceId, { kind, language, status, after });
        texts.push(...page.texts);
        after = page.next ?? undefined;
      } while (after);
    }
    return texts;
  }, [workspaceId]);

  return useMemo(() => ({
    refresh,
    put,
    everyText,
    /** `seen`: the versions the words were written against. */
    save: (text: ContentTextView, language: string, words: string, publish = false, seen: SeenText = text) => contentTranslationsApi.save(workspaceId, {
      kind: text.kind, item_id: text.item_id, field: text.field, language, text: words, source_hash: seen.source_hash, id: seen.id, revision: seen.revision,
      ...(publish ? { publish: true } : {}),
    }),
    discard: (row: RowVersion) => contentTranslationsApi.discard(workspaceId, row),
    review: (rows: RowVersion[]) => contentTranslationsApi.review(workspaceId, rows),
    publish: (rows: RowVersion[]) => contentTranslationsApi.publish(workspaceId, rows),
    unpublish: (rows: RowVersion[]) => contentTranslationsApi.unpublish(workspaceId, rows),
  }), [workspaceId, refresh, put, everyText]);
}
