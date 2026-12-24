/**
 * The open conversation went from the list because of somebody else (a
 * colleague resolved, closed or took it, routing gave it on, the timer closed
 * it): the operator is told what happened to it, with a button that opens it
 * again where it is now. What they do themselves, here or in another tab, is
 * no news to them.
 */
import { useCallback, useEffect, useRef } from 'react';
import { useNavigate, useParams } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { toast } from '@/lib/toast';
import { conversationsApi } from '@/lib/conversations-api';
import type { ConversationEventDetail } from '@/features/notifications/operatorAssignmentAlert';

/** How long a change explains that the conversation left (the list is read again at once). */
const RECENT_MS = 60_000;
/** How long what the system does after the viewer's own move belongs to it (a hand-back that routing gives on). */
const FOLLOWS_MS = 10_000;

/** The events that can take a conversation out of a list. */
function moves(payload: NonNullable<ConversationEventDetail['payload']>): boolean {
  const changes = payload.changes as { status?: unknown; assigned_to?: unknown } | null | undefined;
  return !!changes?.status || !!changes?.assigned_to
    || ['conversation_resolved', 'conversation_reopened', 'spam_changed', 'ai_human_takeover', 'ai_managed', 'ai_handoff_requested'].includes(String(payload.kind));
}

interface Row {
  status?: string | null;
  assigned_to?: string | null;
  is_spam?: boolean | null;
  ai_state?: string | null;
}

export function useLeftConversation({ workspaceId, viewerId, nameOf }: {
  workspaceId: string | undefined;
  viewerId: string | undefined;
  /** A team member as the Inbox names them. */
  nameOf: (userId: string) => string;
}) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const { slug } = useParams();
  /** Who moved a conversation last, and when (no name: routing, a timer, the visitor). */
  const movedBy = useRef(new Map<string, { by: string | null; at: number }>());

  useEffect(() => {
    const onEvent = (evt: Event) => {
      const payload = (evt as CustomEvent<ConversationEventDetail>).detail?.payload;
      if (!payload?.conversation_id || !moves(payload)) return;
      const before = movedBy.current.get(payload.conversation_id);
      if (!payload.actor_id && before?.by && before.by === viewerId && Date.now() - before.at < FOLLOWS_MS) return;
      movedBy.current.set(payload.conversation_id, { by: payload.actor_id ?? null, at: Date.now() });
    };
    window.addEventListener('inbox:conversation-event', onEvent);
    return () => window.removeEventListener('inbox:conversation-event', onEvent);
  }, [viewerId]);

  /** The viewer moves this conversation now: that it leaves the list is their own doing. */
  const movedByMe = useCallback((id: string) => {
    if (viewerId) movedBy.current.set(id, { by: viewerId, at: Date.now() });
  }, [viewerId]);

  const notFound = useCallback(() => {
    toast(t('inbox.linkNotFound'), { id: 'inbox-not-found', description: t('inbox.linkNotFoundDesc') });
  }, [t]);

  /** The open conversation is no longer in the list it was in; `heldBy` had it there. */
  const left = useCallback(async (id: string, heldBy: string | null, draftKept: boolean) => {
    const last = movedBy.current.get(id);
    movedBy.current.delete(id);
    const by = last && Date.now() - last.at < RECENT_MS ? last.by : null;
    if (!workspaceId || (by && by === viewerId)) return;
    let row: Row | null = null;
    try {
      row = (await conversationsApi.getConversation(workspaceId, id)).conversation as Row | null;
    } catch (err) {
      if ((err as Error)?.message === 'conversation_not_found') { notFound(); return; }
      // Not read: it is said without what happened.
    }
    let title = t('inbox.leftMoved');
    let box: Record<string, string> = {};
    if (row?.is_spam) {
      title = t('inbox.leftSpam');
      box = { queue: 'spam', status: 'all' };
    } else if (row?.status === 'resolved' || row?.status === 'closed') {
      title = row.status === 'closed' ? t('inbox.leftClosed')
        : by ? t('inbox.leftResolvedBy', { name: nameOf(by) }) : t('inbox.leftResolved');
      box = { status: row.status };
    } else if (row?.assigned_to && row.assigned_to !== viewerId && row.assigned_to !== heldBy) {
      title = t('inbox.leftAssigned', { name: nameOf(row.assigned_to) });
    }
    toast(title, {
      id: `left-${id}`,
      description: draftKept ? t('inbox.leftDraft') : undefined,
      action: {
        label: t('inbox.leftOpen'),
        onClick: () => navigate(`/${slug}/inbox?${new URLSearchParams({ ...box, c: id })}`),
      },
      duration: 10_000,
    });
  }, [workspaceId, viewerId, nameOf, navigate, slug, t, notFound]);

  return { movedByMe, left, notFound };
}
