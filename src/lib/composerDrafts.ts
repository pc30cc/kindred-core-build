/**
 * What is written but not sent yet, one draft per thread: the Inbox's by
 * conversation (the reply, the internal note and the AI's guidance each have
 * their own), the team chat's by colleague. A draft (text and file) belongs
 * to the thread it was made in: another thread opens with its own, this one is
 * there again on return, and an upload or a refused send that ends later goes
 * back to its own thread. In memory only, for the person who wrote it: their
 * sign-out (AuthContext) and the next person's sign-in
 * (IdentityCacheBoundary) clear it.
 */
import { newClientMessageId } from '@/lib/conversations-api';

export interface ComposerAttachment {
  file: File | null;
  attachmentId: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: 'idle' | 'uploading' | 'ready' | 'error';
  progress: number;
  error: string;
  /** The upload that fills it; 0 without one. A later answer of another upload is not its own. */
  uploadId: number;
  /** It went out with a send whose outcome is not known: a message may hold it. */
  offered?: boolean;
}

/** A message whose send failed, back in the composer as it was. */
interface Restored {
  order: number;
  text: string;
  attachmentId: string | null;
  /** Its idempotency key; null once it is no longer that one message alone. */
  clientMessageId: string | null;
}

export interface ComposerDraft {
  text: string;
  attachment: ComposerAttachment;
  restored: Restored | null;
}

/** A draft taken out of the composer to be sent. */
export interface TakenDraft {
  text: string;
  attachmentId: string | null;
  /**
   * One idempotency key per message. A failed one sent again unchanged keeps
   * its key, so it is never delivered twice; anything else is a new message.
   */
  clientMessageId: string;
  /**
   * The send failed: back into its own thread's composer, beside whatever was
   * written there since. With `fileError` the file itself can no longer be
   * sent and has to be uploaded again. Answers the name of a file that found
   * no place (another one was attached meanwhile), else null.
   */
  restore: (fileError?: string) => string | null;
}

export const NO_ATTACHMENT: ComposerAttachment = Object.freeze({
  file: null, attachmentId: null, fileName: '', mimeType: '',
  sizeBytes: 0, status: 'idle' as const, progress: 0, error: '', uploadId: 0,
});
const EMPTY: ComposerDraft = Object.freeze({ text: '', attachment: NO_ATTACHMENT, restored: null });

const drafts = new Map<string, ComposerDraft>();
const listeners = new Set<() => void>();
let taken = 0;

export function subscribeComposerDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function composerDraft(key: string | null): ComposerDraft {
  return (key && drafts.get(key)) || EMPTY;
}

export function updateComposerDraft(key: string, change: (now: ComposerDraft) => ComposerDraft): void {
  const next = change(composerDraft(key));
  if (!next.text && next.attachment.status === 'idle') drafts.delete(key);
  else drafts.set(key, next);
  listeners.forEach((l) => l());
}

export function clearComposerDrafts(): void {
  drafts.clear();
  listeners.forEach((l) => l());
}

/** Empties the composer of a thread and hands over what stood in it. */
export function takeComposerDraft(key: string): TakenDraft {
  const { text, attachment, restored } = composerDraft(key);
  const order = ++taken;
  const attachmentId = attachment.status === 'ready' ? attachment.attachmentId : null;
  const again = restored && restored.text === text && restored.attachmentId === attachmentId ? restored.clientMessageId : null;
  const clientMessageId = again ?? newClientMessageId();
  updateComposerDraft(key, () => EMPTY);

  const restore = (fileError?: string): string | null => {
    let homeless: string | null = null;
    updateComposerDraft(key, (now) => {
      const untouched = !now.text && now.attachment.status === 'idle';
      const file = !attachmentId ? NO_ATTACHMENT : fileError
        ? { ...attachment, attachmentId: null, status: 'error' as const, error: fileError }
        : { ...attachment, offered: true };
      const keepsOther = now.attachment.status !== 'idle';
      if (keepsOther && attachmentId) homeless = attachment.fileName;
      // In the order they were sent: after an earlier message that came back
      // too, before anything written since.
      const parts = now.restored && now.restored.text === now.text && now.restored.order < order
        ? [now.text, text] : [text, now.text];
      const merged = parts.filter(Boolean).join('\n');
      return {
        text: merged,
        attachment: keepsOther ? now.attachment : file,
        restored: {
          order: Math.max(order, now.restored?.order ?? 0),
          text: merged,
          attachmentId,
          clientMessageId: untouched ? clientMessageId : null,
        },
      };
    });
    return homeless;
  };
  return { text, attachmentId, clientMessageId, restore };
}
