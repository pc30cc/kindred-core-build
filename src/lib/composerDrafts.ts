/**
 * What is written but not sent yet, one draft per thread: the Inbox's by
 * conversation (the reply, the internal note and the AI's guidance each have
 * their own), the team chat's by colleague, the Email inbox's by mail (and one
 * for a new mail). A draft (text and file) belongs
 * to the thread it was made in: another thread opens with its own, this one is
 * there again on return, and an upload or a refused send that ends later goes
 * back to its own thread. In memory only, for the person who wrote it: their
 * sign-out (AuthContext) and the next person's sign-in
 * (IdentityCacheBoundary) clear it.
 */
import { newClientMessageId } from '@/lib/conversations-api';
import type { StagedEmailAttachment } from '@/lib/emailInbox-api';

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

/** The messages whose send failed, back in the composer. */
interface Restored {
  /** Each one's text, in the order they were sent. */
  parts: { order: number; text: string }[];
  /** What the box held then: they, then what the person had written since. */
  text: string;
  attachmentId: string | null;
  /** Its idempotency key; null once it is no longer that one message alone. */
  clientMessageId: string | null;
}

/** What a mail has besides its text (`text` is its HTML then). */
export interface MailPart {
  /** Its files: read from here when it is sent, or already stored for the mailbox that sends later. */
  files: { filename: string; file?: File; staged?: StagedEmailAttachment }[];
  /** A new mail's; a reply has the thread's own. */
  to: string;
  subject: string;
  /** Its idempotency key once it was tried, kept until it goes out. */
  requestId: string | null;
  sending: boolean;
}

export interface ComposerDraft {
  text: string;
  attachment: ComposerAttachment;
  restored: Restored | null;
  mail?: MailPart;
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
   * The send failed: back into its own thread's composer, after those sent
   * before it that came back too and before whatever was written since. With
   * `fileError` the file itself can no longer be sent and has to be uploaded
   * again. Answers the name of a file that found no place (another one was
   * attached meanwhile), else null.
   */
  restore: (fileError?: string) => string | null;
}

export const NO_ATTACHMENT: ComposerAttachment = Object.freeze({
  file: null, attachmentId: null, fileName: '', mimeType: '',
  sizeBytes: 0, status: 'idle' as const, progress: 0, error: '', uploadId: 0,
});
export const NO_MAIL: MailPart = Object.freeze({ files: [], to: '', subject: '', requestId: null, sending: false });
const EMPTY: ComposerDraft = Object.freeze({ text: '', attachment: NO_ATTACHMENT, restored: null });

const drafts = new Map<string, ComposerDraft>();
const listeners = new Set<() => void>();
let taken = 0;
let epoch = 0;

export function subscribeComposerDrafts(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function composerDraft(key: string | null): ComposerDraft {
  return (key && drafts.get(key)) || EMPTY;
}

function isEmpty({ text, attachment, mail }: ComposerDraft): boolean {
  return !text && attachment.status === 'idle' && !(mail && (mail.files.length || mail.to || mail.subject || mail.sending));
}

export function updateComposerDraft(key: string, change: (now: ComposerDraft) => ComposerDraft): void {
  const next = change(composerDraft(key));
  if (isEmpty(next)) drafts.delete(key);
  else drafts.set(key, next);
  listeners.forEach((l) => l());
}

export function composerDraftKeys(prefix: string): string[] {
  return [...drafts.keys()].filter((key) => key.startsWith(prefix));
}

/** Changes when the drafts were cleared: what began before it no longer has a draft to go to. */
export const composerDraftsEpoch = (): number => epoch;

export function clearComposerDrafts(): void {
  epoch += 1;
  drafts.clear();
  listeners.forEach((l) => l());
}

const lines = (...texts: string[]): string => texts.filter(Boolean).join('\n');

/**
 * What stands in the box, as the messages that came back and the person's own
 * text after them. Once they edited a returned one, all of it is their own.
 */
function boxParts({ text, restored }: ComposerDraft): { parts: Restored['parts']; own: string } {
  const back = lines(...(restored?.parts ?? []).map((p) => p.text));
  if (!restored || !back || (text !== back && !text.startsWith(`${back}\n`))) return { parts: [], own: text };
  return { parts: restored.parts, own: text.slice(back.length + 1) };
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
      const { parts: before, own } = boxParts(now);
      const parts = [...before, { order, text }].sort((a, b) => a.order - b.order);
      const merged = lines(...parts.map((p) => p.text), own);
      return {
        text: merged,
        attachment: keepsOther ? now.attachment : file,
        restored: {
          parts,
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
