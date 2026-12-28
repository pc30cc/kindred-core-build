/**
 * The composer of the open thread, for the Inbox (`box: 'inbox'`, by
 * conversation) and the team chat (`box: 'team'`, by colleague): its text, its
 * one file and what is taken to be sent. Everything stays with the thread it
 * was made in (src/lib/composerDrafts.ts), also when another one is opened
 * while a file uploads or a send is on its way.
 */
import { useCallback, useSyncExternalStore } from 'react';
import { toast } from '@/hooks/use-toast';
import { useTranslation } from '@/i18n';
import { useAuth } from '@/features/auth/AuthContext';
import { conversationsApi } from '@/lib/conversations-api';
import { readableError } from '@/lib/errorText';
import { humanSize } from '@/components/inbox/MessageAttachmentView';
import {
  composerDraft, NO_ATTACHMENT, subscribeComposerDrafts, takeComposerDraft, updateComposerDraft,
  type ComposerAttachment, type ComposerDraft, type TakenDraft,
} from '@/lib/composerDrafts';

type Translate = ReturnType<typeof useTranslation>['t'];

const MAX_BYTES = 25 * 1024 * 1024;
let uploads = 0;

/** Best-effort: takes back a file nobody sent. One a message may hold is left alone. */
function discard(workspaceId: string, attachment: Pick<ComposerAttachment, 'attachmentId' | 'offered'>): void {
  if (!attachment.attachmentId || attachment.offered) return;
  conversationsApi.deleteAttachment({ workspace_id: workspaceId, attachment_id: attachment.attachmentId }).catch(() => {});
}

interface DraftOf<Box extends string> {
  box: Box;
  workspaceId: string | undefined;
  /** The open conversation, or the colleague; null while none is. */
  threadId: string | null;
}

/** The unsent text of a thread, for a box without files: its internal note (`note`), its guidance to the AI (`guide`). */
export function useDraftText({ box, workspaceId, threadId }: DraftOf<'inbox' | 'team' | 'note' | 'guide'>) {
  const { user } = useAuth();
  const key = user?.id && workspaceId && threadId ? `${box}:${user.id}:${workspaceId}:${threadId}` : null;
  const { text, attachment } = useSyncExternalStore(subscribeComposerDrafts, () => composerDraft(key));

  const setText = useCallback((next: string | ((prev: string) => string)) => {
    if (!key) return;
    updateComposerDraft(key, (d) => ({ ...d, text: typeof next === 'function' ? next(d.text) : next }));
  }, [key]);

  /** Takes the text out to be sent, also an empty one. */
  const take = (translated = false): TakenDraft | null => (key ? takeComposerDraft(key, translated) : null);

  return { key, text, attachment, setText, take };
}

export function useComposerDraft({ allowedMimes, ...of }: DraftOf<'inbox' | 'team'> & { allowedMimes: ReadonlySet<string> }) {
  const { box, workspaceId, threadId } = of;
  const { t, locale } = useTranslation();
  const { key, text, attachment, setText, take: takeDraft } = useDraftText(of);

  const removeAttachment = useCallback(() => {
    if (!key || !workspaceId) return;
    discard(workspaceId, composerDraft(key).attachment);
    updateComposerDraft(key, (d) => ({ ...d, attachment: NO_ATTACHMENT }));
  }, [key, workspaceId]);

  /** Uploads a file into this thread's draft, in place of the one it holds. */
  const upload = useCallback(async (file: File) => {
    if (!key || !workspaceId) return;
    if (file.size === 0) {
      toast({
        title: t('inbox.attachEmpty'),
        description: t('inbox.attachEmptyDesc', { name: file.name }),
        variant: 'destructive',
      });
      return;
    }
    if (!allowedMimes.has(file.type)) {
      toast({
        title: t('inbox.attachInvalidType') || 'File type not allowed',
        description: t('inbox.attachInvalidTypeDesc', { name: file.name }),
        variant: 'destructive',
      });
      return;
    }
    if (file.size > MAX_BYTES) {
      toast({
        title: t('inbox.attachTooLarge') || 'File too large',
        description: humanSize(MAX_BYTES, locale),
        variant: 'destructive',
      });
      return;
    }
    const uploadId = ++uploads;
    // Removed or replaced meanwhile: this upload's answers change nothing.
    const current = () => composerDraft(key).attachment.uploadId === uploadId;
    const patch = (change: Partial<ComposerAttachment>) => {
      if (current()) updateComposerDraft(key, (d) => ({ ...d, attachment: { ...d.attachment, ...change } }));
    };
    discard(workspaceId, composerDraft(key).attachment);
    updateComposerDraft(key, (d) => ({
      ...d,
      attachment: {
        file, attachmentId: null, fileName: file.name, mimeType: file.type,
        sizeBytes: file.size, status: 'uploading', progress: 5, error: '', uploadId,
      },
    }));
    try {
      const init = await conversationsApi.initAttachment({
        workspace_id: workspaceId,
        // A team-chat file is never bound to a visitor's thread.
        conversation_id: box === 'inbox' ? threadId : null,
        file,
      });
      if (!current()) {
        discard(workspaceId, { attachmentId: init.attachment_id });
        return;
      }
      patch({ attachmentId: init.attachment_id, progress: 20 });
      await conversationsApi.uploadAttachment({
        workspace_id: workspaceId,
        attachment_id: init.attachment_id,
        file,
        onProgress: (pct) => patch({ progress: Math.max(composerDraft(key).attachment.progress, pct) }),
      });
      patch({ status: 'ready', progress: 100 });
    } catch (e) {
      if (!current()) return;
      const failed = t('inbox.attachUploadFailed');
      const reason = readableError(e, failed);
      patch({ status: 'error', error: reason });
      toast({
        title: failed,
        description: reason === failed ? undefined : reason,
        variant: 'destructive',
      });
    }
  }, [key, workspaceId, box, threadId, allowedMimes, t, locale]);

  const retryUpload = useCallback(() => {
    const { file } = composerDraft(key).attachment;
    if (file) void upload(file);
  }, [key, upload]);

  /** Takes the draft out to be sent; null while it cannot be (see `sendable`). */
  const take = (translated = false): TakenDraft | null => (sendable(composerDraft(key)) ? takeDraft(translated) : null);

  return { key, text, setText, attachment, upload, retryUpload, removeAttachment, canSend: sendable({ text, attachment }), take };
}

/** A file still uploading or failed waits for the person: the text never goes without it on its own. */
function sendable({ text, attachment }: Pick<ComposerDraft, 'text' | 'attachment'>): boolean {
  return attachment.status === 'ready' || (attachment.status === 'idle' && !!text.trim());
}

/** Why the plan refused it, in words, when that is what the server answered. */
export function lockedReason(t: Translate, err: unknown): string | undefined {
  const code = (err as { message?: string } | null)?.message;
  return code === 'plan_locked' || code === 'conversation_locked' ? t(`billing.locks.errors.${code}`) : undefined;
}

/**
 * Says that a message was not sent: why, when the server gave a reason people
 * can read, else what to do. `lostFile` is what `TakenDraft.restore` answered.
 */
export function toastSendFailed(t: Translate, err: unknown, { kept = true, lostFile = null }: { kept?: boolean; lostFile?: string | null } = {}): void {
  const lines = [
    lockedReason(t, err),
    lostFile ? t('inbox.sendFailedFile', { name: lostFile }) : null,
  ].filter(Boolean);
  toast({
    title: t('inbox.sendFailed'),
    description: lines.join(' ') || (kept ? t('inbox.sendFailedKept') : undefined),
    variant: 'destructive',
  });
}
