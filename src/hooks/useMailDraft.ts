/**
 * What is written in the Email inbox and not sent yet: the reply of one mail,
 * or the new mail (`threadId` null). Kept with the Inbox's drafts
 * (src/lib/composerDrafts.ts), so it waits at its own mail while the panel is
 * open and is gone with the person's session.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { useAuth } from '@/features/auth/AuthContext';
import { htmlToPlainText } from '@/lib/emailText';
import { randomUuid } from '@/lib/uuid';
import {
  composerDraft, composerDraftKeys, NO_MAIL, subscribeComposerDrafts, updateComposerDraft, type ComposerDraft, type MailPart,
} from '@/lib/composerDrafts';

export type MailDraft = MailPart & { html: string };

const boxOf = (userId: string, workspaceId: string) => `mail:${userId}:${workspaceId}:`;
const mailOf = ({ text, mail }: ComposerDraft): MailDraft => ({ ...(mail ?? NO_MAIL), html: text });

export function useMailDraft(workspaceId: string, threadId: string | null) {
  const { user } = useAuth();
  const key = user?.id ? boxOf(user.id, workspaceId) + (threadId ?? 'new') : null;
  const draft = useSyncExternalStore(subscribeComposerDrafts, () => composerDraft(key));

  const patch = useCallback((change: Partial<MailDraft> | ((now: MailDraft) => Partial<MailDraft>)) => {
    if (!key) return;
    updateComposerDraft(key, (d) => {
      const { html, ...mail } = { ...mailOf(d), ...(typeof change === 'function' ? change(mailOf(d)) : change) };
      return { ...d, text: html, mail };
    });
  }, [key]);
  /** The draft at this moment, for a send that ends after more was written. */
  const now = useCallback(() => mailOf(composerDraft(key)), [key]);

  /**
   * The id this mail goes out under. The same mail again keeps it, so a retry
   * after an answer that never came cannot send it twice. An edited one gets
   * its own: Core takes a known id for the mail it already has, and would
   * drop the edit.
   */
  const requestId = useCallback((): string => {
    const { html, to, subject, files, request } = now();
    const same = request && request.html === html && request.to === to && request.subject === subject
      && request.files.length === files.length && request.files.every((file, i) => file === files[i]);
    if (same) return request.id;
    const id = randomUuid();
    patch({ request: { id, html, to, subject, files } });
    return id;
  }, [now, patch]);
  /** It went out: the same words later are another mail. */
  const wentOut = useCallback((left: Partial<MailDraft>) => patch({ ...left, request: null, sending: false }), [patch]);

  return { ...mailOf(draft), patch, now, requestId, wentOut };
}

/** Something is written in this workspace's mailbox that did not go out. */
export function useUnsentMail(workspaceId: string | undefined): boolean {
  const { user } = useAuth();
  return useSyncExternalStore(subscribeComposerDrafts, () => !!user?.id && !!workspaceId
    && composerDraftKeys(boxOf(user.id, workspaceId)).some((key) => {
      const { html, files, to, subject } = mailOf(composerDraft(key));
      return files.length > 0 || !!to.trim() || !!subject.trim() || !!htmlToPlainText(html);
    }));
}
