/**
 * The message box of each conversation: what is written in it, its file, and
 * the replies that left it and did not go out.
 *
 * It lives outside the pages: a reply may be refused long after "send", when
 * the operator writes to somebody else or has closed the Inbox. What was
 * written then comes back into the box of the customer it was written for,
 * and the operator is told, whatever page is open. The Inbox, its box for the
 * AI and the phone's thread share it.
 */
import { useEffect, useMemo, useRef, useSyncExternalStore, type SetStateAction } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '@/features/auth/AuthContext';
import { useReplyRefused } from '@/features/plugins/useReplyRefused';
import type { ReplyToSend } from '@/hooks/useConversations';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { isolateBidi } from '@/lib/bidi';
import { newClientMessageId } from '@/lib/conversations-api';
import { isNativePlatform } from '@/lib/native';

/** The one file beside the text; it is uploaded as soon as it is picked. */
export interface ReplyFile {
  file: File | null;
  attachmentId: string | null;
  fileName: string;
  mimeType: string;
  sizeBytes: number;
  status: 'idle' | 'uploading' | 'ready' | 'error';
  progress: number;
  error: string;
  /** It left once, and the customer may have it. */
  sentOnce?: boolean;
}

export const NO_FILE: ReplyFile = {
  file: null, attachmentId: null, fileName: '', mimeType: '',
  sizeBytes: 0, status: 'idle', progress: 0, error: '',
};

interface SentReply {
  body: string;
  file: ReplyFile;
  clientMessageId: string;
}

interface Box {
  text: string;
  file: ReplyFile;
  /** What came back, in the order it was sent; its texts stand at the start of `text` until they are edited. */
  failed: SentReply[];
}

const EMPTY: Box = { text: '', file: NO_FILE, failed: [] };

const boxes = new Map<string, Box>();
/** A suggestion waits in its card, not in the box: only its key is kept. */
const failedSuggestions = new Map<string, string>();
const readers = new Set<() => void>();

function subscribe(read: () => void): () => void {
  readers.add(read);
  return () => { readers.delete(read); };
}

const boxOf = (key: string): Box => boxes.get(key) ?? EMPTY;

function write(key: string, change: Partial<Box>): void {
  const box = { ...boxOf(key), ...change };
  // Emptied, it also forgets what had failed: the same words later are a new message.
  if (box.text || box.file.status !== 'idle') boxes.set(key, box);
  else boxes.delete(key);
  readers.forEach((read) => read());
}

const joined = (texts: string[]): string => texts.filter((text) => text.trim()).join('\n');

/** Empties the box to send what stood in it; null when there is nothing to send. */
function take(key: string): SentReply | null {
  const { text, file: picked, failed } = boxOf(key);
  const file = picked.status === 'ready' ? picked : NO_FILE;
  if (!text.trim() && !file.attachmentId) return null;
  // The same again after a failure may have arrived the first time: with the
  // same key the server sends it once. Anything else is a message of its own.
  const again = failed.find((reply) => reply.body.trim() === text.trim() && reply.file.attachmentId === file.attachmentId);
  write(key, EMPTY);
  return { body: text, file, clientMessageId: again?.clientMessageId ?? newClientMessageId() };
}

/** Back into its box, before what was written since. False when another file has its file's place. */
function putBack(key: string, reply: SentReply): boolean {
  const box = boxOf(key);
  const earlier = joined(box.failed.map(({ body }) => body));
  const untouched = !!earlier && (box.text === earlier || box.text.startsWith(`${earlier}\n`));
  const failed = [...(untouched ? box.failed : []), reply];
  const since = untouched ? box.text.slice(earlier.length + 1) : box.text;
  const hasFile = reply.file.status !== 'idle';
  const fits = !hasFile || box.file.status === 'idle';
  write(key, {
    text: joined([...failed.map(({ body }) => body), since]),
    file: hasFile && fits ? { ...reply.file, sentOnce: true } : box.file,
    failed,
  });
  return fits;
}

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

/**
 * `onScreen`: the operator sees this conversation now. `forAi`: the box of
 * what the AI is told, which must never be taken for the customer's.
 */
export function useReplyBox(conversationId: string | null | undefined, onScreen = true, forAi = false) {
  const { t } = useTranslation();
  const { user } = useAuth();
  const navigate = useNavigate();
  const slug = useCurrentWorkspace()?.slug;
  const refused = useReplyRefused();
  // Another member who signs in here has boxes of their own.
  const key = conversationId && user ? `${user.id}/${conversationId}${forAi ? '/ai' : ''}` : '';
  const { text, file } = useSyncExternalStore(subscribe, () => boxOf(key));

  // Read when a reply fails: another conversation, or none, may be on screen by then.
  const shown = useRef('');
  useEffect(() => {
    shown.current = onScreen ? key : '';
    return () => { shown.current = ''; };
  }, [key, onScreen]);

  const setters = useMemo(() => ({
    setText: (next: SetStateAction<string>) => {
      if (key) write(key, { text: typeof next === 'function' ? next(boxOf(key).text) : next });
    },
    setFile: (next: SetStateAction<ReplyFile>) => {
      if (key) write(key, { file: typeof next === 'function' ? next(boxOf(key).file) : next });
    },
  }), [key]);

  /** `where`: what became of its text and its file. */
  const tell = (error: unknown, { name, channel }: Customer, where: (string | false)[], failed?: string) => {
    const lost = unanswered(error) ? t('inbox.replyRefused.lost') : '';
    refused(error, {
      channel,
      notSent: t(lost ? 'inbox.replyRefused.unsure' : 'inbox.replyRefused.notSentTo', { name: isolateBidi(name) }),
      // Without an answer it is not known to have failed.
      failed: failed && (lost || failed),
      kept: (lost && !failed ? [lost, ...where, t('inbox.replyRefused.checkFirst')] : where).filter(Boolean).join(' '),
      open: shown.current === key
        ? undefined
        : () => navigate(isNativePlatform() ? `/${slug}/inbox/${conversationId}` : `/${slug}/inbox?c=${conversationId}`),
    });
  };

  /** What stands in the box, to be sent now; it leaves the box at once. */
  const takeReply = (to: Customer): Outgoing | null => {
    const reply = key ? take(key) : null;
    return reply && {
      conversationId,
      body: reply.body,
      attachmentId: reply.file.attachmentId,
      clientMessageId: reply.clientMessageId,
      onFailed: (error, failed) => {
        const fits = putBack(key, reply);
        tell(error, to, [
          reply.body.trim() ? t('inbox.replyRefused.back') : fits && t('inbox.replyRefused.fileBack'),
          !fits && t('inbox.replyRefused.fileAgain'),
        ], failed);
      },
    };
  };

  /** A suggestion, to be sent as it is; when it fails it is still in its card. */
  const takeSuggestion = (body: string, to: Customer): Outgoing => {
    const id = `${key}/${body}`;
    const clientMessageId = failedSuggestions.get(id) ?? newClientMessageId();
    failedSuggestions.delete(id);
    return {
      conversationId,
      body,
      attachmentId: null,
      clientMessageId,
      onFailed: (error) => {
        failedSuggestions.set(id, clientMessageId);
        tell(error, to, []);
      },
    };
  };

  return { text, file, ...setters, takeReply, takeSuggestion, tell };
}
