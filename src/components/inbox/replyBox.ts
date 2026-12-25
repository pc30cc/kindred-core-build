/**
 * The replies that leave the message box of a conversation, and what is said
 * and done when one does not go out.
 *
 * What is written lives outside the pages (src/lib/composerDrafts.ts): a
 * reply may be refused long after "send", when the operator writes to
 * somebody else or has closed the Inbox. What was written then comes back
 * into the box of the customer it was written for, and the operator is told,
 * whatever page is open. The Inbox, its box for the AI and the phone's thread
 * share it.
 */
import { useEffect, useRef } from 'react';
import { useNavigate } from 'react-router-dom';
import { useReplyRefused } from '@/features/plugins/useReplyRefused';
import { lockedReason } from '@/hooks/useComposerDraft';
import type { ReplyToSend } from '@/hooks/useConversations';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { isolateBidi } from '@/lib/bidi';
import { composerDraftsEpoch, type TakenDraft } from '@/lib/composerDrafts';
import { isAttachmentUnavailable, newClientMessageId } from '@/lib/conversations-api';
import { isNativePlatform } from '@/lib/native';
import { aiErrorIsKnown, aiErrorWords } from './aiErrorWords';
import { isTranslationRefusal, translationErrorWords } from './translation/words';

/** Core answers in JSON, a refusal too: a broken connection or a proxy's own page say nothing about the reply. */
export const unanswered = (error: unknown): boolean =>
  error instanceof TypeError || error instanceof SyntaxError || (error instanceof AiAgentApiError && !error.body);

/** The customer, for what may have to be said later. */
export interface Customer {
  name: string;
  channel: string | null | undefined;
}

interface Outgoing extends Pick<ReplyToSend, 'conversationId' | 'body' | 'attachmentId' | 'clientMessageId'> {
  /** `failed`: what did not happen, when it was no message to the customer. */
  onFailed: (error: unknown, failed?: string) => void;
}

interface OutgoingReply extends Outgoing {
  /** It is not sent after all: back into its box, and nothing is said. */
  putBack: () => void;
}

/** A suggestion waits in its card, not in the box: only the key of one that failed is kept, for as long as the drafts are. */
const suggestions = { epoch: composerDraftsEpoch(), keys: new Map<string, { clientMessageId: string; translated: boolean }>() };

function failedSuggestions(): typeof suggestions.keys {
  if (suggestions.epoch !== composerDraftsEpoch()) {
    suggestions.epoch = composerDraftsEpoch();
    suggestions.keys.clear();
  }
  return suggestions.keys;
}

/** Of `useComposerDraft`, or of `useDraftText` for the box of what the AI is told. */
interface Draft {
  key: string | null;
  take: (translated?: boolean) => TakenDraft | null;
}

/**
 * `onScreen`: the operator sees this conversation now. `forAi`: the box of
 * what the AI is told; why the AI could not do it is said as well.
 */
export function useReplyBox({ key, take }: Draft, conversationId: string | null | undefined, onScreen = true, forAi = false) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const slug = useCurrentWorkspace()?.slug;
  const refused = useReplyRefused();

  // Read when a reply fails: another conversation, or none, may be on screen by then.
  const shown = useRef<string | null>(null);
  useEffect(() => {
    shown.current = onScreen ? key : null;
    return () => { shown.current = null; };
  }, [key, onScreen]);

  /** Why, when the server gave a reason people can read. A stopped channel is `useReplyRefused`'s to tell. */
  const reasonOf = (error: unknown, channel: Customer['channel']): string | undefined => {
    const code = error instanceof Error ? error.message : '';
    if (channel && code === 'plan_locked') return undefined;
    if (isTranslationRefusal(code)) return translationErrorWords(t, code);
    return lockedReason(t, error) ?? (forAi && aiErrorIsKnown(code) ? aiErrorWords(t, error) : undefined);
  };

  /** `where`: what became of its text and its file. */
  const tell = (error: unknown, { name, channel }: Customer, where: (string | false | undefined)[], failed?: string) => {
    const lost = unanswered(error) ? t('inbox.replyRefused.lost') : '';
    const said = [reasonOf(error, channel), ...where];
    refused(error, {
      channel,
      notSent: t(lost ? 'inbox.replyRefused.unsure' : 'inbox.replyRefused.notSentTo', { name: isolateBidi(name) }),
      // Without an answer it is not known to have failed.
      failed: failed && (lost || failed),
      kept: (lost && !failed ? [lost, ...said, t('inbox.replyRefused.checkFirst')] : said).filter(Boolean).join(' '),
      open: shown.current === key
        ? undefined
        : () => navigate(isNativePlatform() ? `/${slug}/inbox/${conversationId}` : `/${slug}/inbox?c=${conversationId}`),
    });
  };

  /**
   * What stands in the box, to be sent now; it leaves the box at once. Null
   * while there is nothing to send. `translated`: its translation goes out.
   */
  const takeReply = (to: Customer, translated = false): OutgoingReply | null => {
    const reply = conversationId ? take(translated) : null;
    if (!reply || !conversationId) return null;
    const session = composerDraftsEpoch();
    return {
      conversationId,
      body: reply.text,
      attachmentId: reply.attachmentId,
      clientMessageId: reply.clientMessageId,
      putBack: () => { reply.restore(); },
      onFailed: (error, failed) => {
        // Signed out since: there is no box to go back to, and nobody to tell.
        if (session !== composerDraftsEpoch()) return;
        const fileGone = !!reply.attachmentId && isAttachmentUnavailable(error);
        const fits = reply.restore(fileGone ? t('inbox.attachNotSent') : undefined) === null;
        tell(error, to, [
          reply.text.trim() ? t('inbox.replyRefused.back') : !!reply.attachmentId && fits && !fileGone && t('inbox.replyRefused.fileBack'),
          fileGone && fits ? t('inbox.attachNotSent') : !fits && t('inbox.replyRefused.fileAgain'),
        ], failed);
      },
    };
  };

  /** A suggestion, to be sent as it is; when it fails it is still in its card. */
  const takeSuggestion = (body: string, to: Customer, translated = false): Outgoing | null => {
    if (!conversationId) return null;
    const id = `${key}/${body}`;
    const failed = failedSuggestions().get(id);
    // What goes out as written after its translation failed to is another message.
    const clientMessageId = failed && !(failed.translated && !translated) ? failed.clientMessageId : newClientMessageId();
    failedSuggestions().delete(id);
    const session = composerDraftsEpoch();
    return {
      conversationId,
      body,
      attachmentId: null,
      clientMessageId,
      onFailed: (error) => {
        if (session !== composerDraftsEpoch()) return;
        // Sent under this key before: sent again, it is a new message.
        if (!(error instanceof Error && error.message === 'translation_already_sent')) failedSuggestions().set(id, { clientMessageId, translated });
        tell(error, to, []);
      },
    };
  };

  return { takeReply, takeSuggestion, tell };
}
