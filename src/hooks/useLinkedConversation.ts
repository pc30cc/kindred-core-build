/**
 * The conversation a link named (`/inbox?c=<id>`: a notification, "Start
 * chat", a contact's page), read by its id.
 *
 * The list may not hold it: a new one is not in the cached rows yet, and the
 * AI's, a colleague's or a spam conversation is in another queue. It is kept
 * under the lists' own key, as a list of one, so every patch, optimistic
 * change and invalidation the lists get reaches this row too.
 */
import { useQuery } from '@tanstack/react-query';
import { conversationsApi } from '@/lib/conversations-api';
import { addVisitorNetwork } from '@/hooks/useVisitorNetwork';
import { linkedConversationKey } from '@/hooks/inboxListCache';
import type { Conversation } from '@/types/models';

type LinkedRow = Conversation & { locked_by_retention?: boolean };

export function useLinkedConversation(workspaceId: string | undefined, conversationId: string | null) {
  const on = !!workspaceId && !!conversationId;
  return useQuery({
    // Nothing linked: no entry among the lists.
    queryKey: on ? linkedConversationKey(workspaceId, conversationId) : ['conversation-link-none'],
    enabled: on,
    gcTime: 0,
    queryFn: async (): Promise<LinkedRow[]> => {
      const conversation = await conversationsApi.getConversation(workspaceId!, conversationId!).then(
        (res) => res.conversation,
        // Deleted, or no conversation's id at all: a list of none, so the page
        // lets go of it. Any other failure keeps the row it had.
        (err: unknown) => {
          if (err instanceof Error && (err.message === 'conversation_not_found' || (err as { status?: number }).status === 404)) return null;
          throw err;
        },
      );
      const rows = conversation ? [conversation as unknown as LinkedRow] : [];
      await addVisitorNetwork(workspaceId!, rows);
      return rows;
    },
  });
}
