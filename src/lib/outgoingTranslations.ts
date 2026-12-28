/**
 * The translations of replies not sent yet, beside the drafts they belong to
 * (src/lib/composerDrafts.ts): one for what stands in a conversation's box,
 * and one for a suggestion sent from its card. Each remembers the exact text
 * it was asked for and the number of its request, so an answer that comes
 * late, for a text, a draft or a conversation left behind, changes nothing
 * (docs/visitor-widget/P2B.md §9.4). In memory only, and gone with the drafts.
 */
import type { PostSendAction } from '@/lib/conversations-api';
import { composerDraftsEpoch, subscribeComposerDrafts } from '@/lib/composerDrafts';
import type { TranslationView } from '../../shared/messageTranslation';

export type OutgoingState = 'none' | 'translating' | 'ready' | 'skipped' | 'failed';

export interface OutgoingTranslation {
  /** Names the reply to the server: the same one until it is sent or cleared. */
  draftId: string;
  /** The text it is a translation of, exactly as it was asked. */
  source: string;
  request: number;
  state: OutgoingState;
  view: TranslationView | null;
  /** What will be sent: the translation, or the person's correction of it. */
  text: string;
  /** Why there is none (a code of shared/messageTranslation.ts, or the connection's). */
  error: string | null;
  /** When the answer came (ms). */
  at: number;
  /** Being handed to the send now. */
  taking?: boolean;
  /** What happens to the conversation once it is sent. */
  action?: PostSendAction;
  /** Whoever waits for it to be sent (a suggestion's card): whether it was. */
  settle?: (sent: boolean) => void;
}

const entries = new Map<string, OutgoingTranslation>();
const listeners = new Set<() => void>();
let epoch = composerDraftsEpoch();
let requests = 0;

const tell = () => listeners.forEach((listener) => listener());

subscribeComposerDrafts(() => {
  if (epoch === composerDraftsEpoch()) return;
  epoch = composerDraftsEpoch();
  const waiting = [...entries.values()];
  entries.clear();
  waiting.forEach((entry) => entry.settle?.(false));
  tell();
});

export function subscribeOutgoingTranslations(listener: () => void): () => void {
  listeners.add(listener);
  return () => { listeners.delete(listener); };
}

export function outgoingTranslation(key: string | null): OutgoingTranslation | null {
  return (key && entries.get(key)) || null;
}

/** Changes the one held; nothing when there is none, or (`request`) when it is no longer the one asked for. */
export function patchOutgoingTranslation(key: string, change: Partial<OutgoingTranslation>, request?: number): boolean {
  const now = entries.get(key);
  if (!now || (request !== undefined && now.request !== request)) return false;
  entries.set(key, { ...now, ...change });
  tell();
  return true;
}

/** Puts one there: a new request, or one whose send was refused. */
export function setOutgoingTranslation(key: string, entry: OutgoingTranslation): void {
  entries.set(key, entry);
  tell();
}

export function dropOutgoingTranslation(key: string, settle = true): void {
  const now = entries.get(key);
  if (!now) return;
  entries.delete(key);
  if (settle) now.settle?.(false);
  tell();
}

export const nextOutgoingRequest = (): number => (requests += 1);

/** A UUID also where `crypto.randomUUID` is missing (a page without HTTPS). */
export function newDraftId(): string {
  if (typeof crypto.randomUUID === 'function') return crypto.randomUUID();
  const bytes = crypto.getRandomValues(new Uint8Array(16));
  bytes[6] = (bytes[6] & 0x0f) | 0x40;
  bytes[8] = (bytes[8] & 0x3f) | 0x80;
  const hex = [...bytes].map((byte) => byte.toString(16).padStart(2, '0')).join('');
  return [hex.slice(0, 8), hex.slice(8, 12), hex.slice(12, 16), hex.slice(16, 20), hex.slice(20)].join('-');
}
