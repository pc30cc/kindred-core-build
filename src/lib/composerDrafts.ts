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
  /** Each one as it was sent, with its idempotency key, in the order they were sent. */
  parts: { order: number; text: string; attachmentId: string | null; clientMessageId: string; translated: boolean }[];
}

/** What a mail has besides its text (`text` is its HTML then). */
export interface MailPart {
  /** Its files: read from here when it is sent, or already stored for the mailbox that sends later. */
  files: { filename: string; file?: File; staged?: StagedEmailAttachment }[];
  /** A new mail's; a reply has the thread's own. */
  to: string;
  subject: string;
  /** The last try: its idempotency key, and the mail it was. */
  request: { id: string; html: string; to: string; subject: string; files: MailPart['files'] } | null;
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
   * One idempotency key per message. A failed one sent again alone and
   * unchanged keeps its key, so it is never delivered twice; anything else is
   * a new message. So is what the person wrote after its translation failed to
   * go: under the translation's key the server would answer with that message.
   */
  clientMessageId: string;
  /**
   * The send failed: back into its own thread's composer, after those sent
   * before it that came back too and before whatever was written since. With
   * `fileError` the file itself can no longer be sent and has to be uploaded
   * again. Answers the name of a file that found no place (another one was
   * attached meanwhile), else null. Once the drafts were cleared nothing
   * comes back.
   */
  restore: (fileError?: string) => string | null;
}

export const NO_ATTACHMENT: ComposerAttachment = Object.freeze({
  file: null, attachmentId: null, fileName: '', mimeType: '',
  sizeBytes: 0, status: 'idle' as const, progress: 0, error: '', uploadId: 0,
});
export const NO_MAIL: MailPart = Object.freeze({ files: [], to: '', subject: '', request: null, sending: false });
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

/**
 * What stands in the box is a new message from here on, also where it is one
 * that came back: the server has a message under its key already, and says so.
 */
export function composerDraftIsNew(key: string): void {
  if (composerDraft(key).restored) updateComposerDraft(key, (now) => ({ ...now, restored: null }));
}

/** Empties the composer of a thread and hands over what stood in it. `translated`: its translation is what goes out. */
export function takeComposerDraft(key: string, translated = false): TakenDraft {
  const { text, attachment, restored } = composerDraft(key);
  const order = ++taken;
  const attachmentId = attachment.status === 'ready' ? attachment.attachmentId : null;
  const again = restored?.parts.find((p) => p.text.trim() === text.trim() && p.attachmentId === attachmentId);
  const clientMessageId = again && !(again.translated && !translated) ? again.clientMessageId : newClientMessageId();
  const session = epoch;
  updateComposerDraft(key, () => EMPTY);

  const restore = (fileError?: string): string | null => {
    let homeless: string | null = null;
    if (session !== epoch) return homeless;
    updateComposerDraft(key, (now) => {
      const file = !attachmentId ? NO_ATTACHMENT : fileError
        ? { ...attachment, attachmentId: null, status: 'error' as const, error: fileError }
        : { ...attachment, offered: true };
      const keepsOther = now.attachment.status !== 'idle';
      if (keepsOther && attachmentId) homeless = attachment.fileName;
      const { parts: before, own } = boxParts(now);
      const parts = [...before, { order, text, attachmentId, clientMessageId, translated }].sort((a, b) => a.order - b.order);
      return {
        text: lines(...parts.map((p) => p.text), own),
        attachment: keepsOther ? now.attachment : file,
        restored: { parts },
      };
    });
    return homeless;
  };
  return { text, attachmentId, clientMessageId, restore };
}
