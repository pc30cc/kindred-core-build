/**
 * A reply seen in the visitor's language before it is sent
 * (docs/visitor-widget/P2B.md §9.3 and §9.4): the one in the box, or a
 * suggestion sent from its card. Nothing here sends a message: it hands over
 * what to send, and takes it back when the send was refused.
 */
import { useCallback, useEffect, useMemo, useSyncExternalStore } from 'react';
import { translationApi } from '@/lib/translation-api';
import { composerDraft, composerDraftIsNew, composerDraftsEpoch } from '@/lib/composerDrafts';
import type { PostSendAction } from '@/lib/conversations-api';
import {
  dropOutgoingTranslation, newDraftId, nextOutgoingRequest, outgoingTranslation, patchOutgoingTranslation,
  setOutgoingTranslation, subscribeOutgoingTranslations, type OutgoingState, type OutgoingTranslation,
} from '@/lib/outgoingTranslations';
import type { ThreadTranslationSettings, TranslationView } from '../../shared/messageTranslation';
import { missingParts } from '../../shared/translationProtect';
import { errorCode, pause, PENDING_EVERY_MS, PENDING_TIMES } from './useInboundTranslations';

/** `draft`: what stands in the box. `suggestion`: the AI's, sent as it is from its card. */
export type OutgoingSlot = 'draft' | 'suggestion';

/** A translation on its way to the send. */
export interface TakenTranslation {
  /** What the operator wrote, or the suggestion as it stands in its card. */
  source: string;
  body: string;
  translationId: string;
  action: PostSendAction | undefined;
  /** It went out. */
  sent: () => void;
  /** It was refused, or not sent after all: shown again while it can still be sent. Call it once the box has its text back. */
  putBack: (error?: unknown) => void;
}

export interface TakenOriginal {
  text: string;
  action: PostSendAction | undefined;
  settle: (sent: boolean) => void;
}

/** The server no longer has it for this reply: the next one asked for is a new one. */
const ALREADY_SENT = 'translation_already_sent';
const GONE = [ALREADY_SENT, 'translation_not_found'];
/** What it says now has to be read again; asking for it costs nothing. */
const READ_AGAIN = ['translation_changed', 'translation_not_ready'];

interface Input {
  workspaceId: string | undefined;
  conversationId: string | null;
  /** Of the box (useComposerDraft). */
  draftKey: string | null;
  draftText: string;
  settings: ThreadTranslationSettings | null;
  /** When `settings` were read (ms). */
  settingsAt: number;
  reloadSettings: () => void;
  /** The settings now, read again when they are not known; null: nobody could say. */
  ensureSettings: () => Promise<ThreadTranslationSettings | null | undefined>;
}

export function useOutgoingTranslation({
  workspaceId, conversationId, draftKey, draftText, settings, settingsAt, reloadSettings, ensureSettings,
}: Input) {
  const suggestionKey = draftKey && `${draftKey}#suggestion`;
  const draft = useSyncExternalStore(subscribeOutgoingTranslations, () => outgoingTranslation(draftKey));
  const suggestion = useSyncExternalStore(subscribeOutgoingTranslations, () => outgoingTranslation(suggestionKey));
  const slot: OutgoingSlot = suggestion ? 'suggestion' : 'draft';
  const shown = suggestion ?? draft;
  const keyOf = useCallback((of: OutgoingSlot) => (of === 'draft' ? draftKey : suggestionKey), [draftKey, suggestionKey]);

  // The box says something else now: its translation is no longer of it.
  // Emptied, whatever is written next is another reply.
  const typed = draftText.trim();
  useEffect(() => {
    if (!draftKey || !draft || draft.source === typed) return;
    if (!typed) dropOutgoingTranslation(draftKey);
    else if (draft.state !== 'none') patchOutgoingTranslation(draftKey, { state: 'none', view: null, text: '', error: null, request: nextOutgoingRequest() });
  }, [draftKey, draft, typed]);

  // The visitor turned out to write, or was said to read, another language.
  const answeredIn = settings?.visitor_language ?? null;
  useEffect(() => {
    if (!answeredIn) return;
    for (const [key, entry] of [[draftKey, draft], [suggestionKey, suggestion]] as const) {
      if (!key || !entry?.view || entry.taking || settingsAt <= entry.at || entry.view.target_language === answeredIn) continue;
      if (key === draftKey) patchOutgoingTranslation(key, { state: 'none', view: null, text: '', error: null });
      else dropOutgoingTranslation(key);
    }
  }, [draftKey, suggestionKey, draft, suggestion, answeredIn, settingsAt]);

  const ask = useCallback(async (
    of: OutgoingSlot, source: string,
    { retry = false, action, settle }: { retry?: boolean; action?: PostSendAction; settle?: (sent: boolean) => void } = {},
  ) => {
    const key = keyOf(of);
    if (!key || !workspaceId || !conversationId || !source) { settle?.(false); return; }
    if (of === 'draft' && suggestionKey) dropOutgoingTranslation(suggestionKey);
    const before = outgoingTranslation(key);
    if (before && settle && before.settle !== settle) before.settle?.(false);
    // The same one again: what is there, or on its way, answers it.
    if (before?.source === source && !retry && (before.state === 'translating' || before.state === 'ready')) {
      patchOutgoingTranslation(key, { action: action ?? before.action, settle: settle ?? before.settle });
      return;
    }
    if (before?.state === 'translating' && before.source === source) return;
    // A suggestion's draft is its text; the box keeps one until it is sent or emptied.
    const draftId = before && (of === 'draft' || before.source === source) ? before.draftId : newDraftId();
    const request = nextOutgoingRequest();
    setOutgoingTranslation(key, {
      draftId, source, request, state: 'translating', view: null, text: '', error: null, at: 0,
      action: action ?? before?.action, settle: settle ?? before?.settle,
    });
    const current = () => outgoingTranslation(key)?.request === request;
    const failed = (error: string) => patchOutgoingTranslation(key, { state: 'failed', view: null, error, at: Date.now() }, request);
    try {
      const known = await ensureSettings();
      if (known === undefined) { failed('translation_unavailable'); return; }
      if (!known?.enabled) { if (current()) dropOutgoingTranslation(key); return; }
      const again = retry && (before?.view?.status === 'failed' || before?.view?.status === 'skipped');
      let view: TranslationView | null = null;
      for (let time = 0; time <= PENDING_TIMES; time++) {
        if (time) await pause(PENDING_EVERY_MS);
        if (!current()) return;
        view = (await translationApi.preview({ workspaceId, conversationId }, draftId, source, again && time === 0)).translation;
        if (view.status !== 'pending') break;
      }
      if (!view || view.status === 'pending') { failed('translation_not_ready'); return; }
      const applied = patchOutgoingTranslation(key, {
        state: view.status, view, text: view.text ?? '', error: view.error, at: Date.now(),
      }, request);
      if (applied && view.target_language !== known.visitor_language) reloadSettings();
    } catch (error) {
      const code = errorCode(error);
      failed(code);
      if (code === 'translation_off' || code === 'feature_not_available') reloadSettings();
    }
  }, [keyOf, suggestionKey, workspaceId, conversationId, ensureSettings, reloadSettings]);

  const takeForSend = async (of: OutgoingSlot = slot): Promise<TakenTranslation | null> => {
    const key = keyOf(of);
    const entry = outgoingTranslation(key);
    if (!key || !workspaceId || !entry?.view || entry.state !== 'ready' || entry.taking || !entry.text.trim()) return null;
    const unchanged = () => of === 'suggestion' || composerDraft(draftKey).text.trim() === entry.source;
    if (!unchanged()) return null;
    let { view } = entry;
    if (entry.text !== view.text) {
      patchOutgoingTranslation(key, { taking: true, error: null });
      try {
        view = (await translationApi.correct(workspaceId, view.id, entry.text)).translation;
      } catch (error) {
        const code = errorCode(error);
        if (code === 'feature_not_available') reloadSettings();
        if (code === ALREADY_SENT && of === 'draft') composerDraftIsNew(key);
        patchOutgoingTranslation(key, {
          taking: false, error: code,
          ...(GONE.includes(code) ? { state: 'failed' as const, view: null, draftId: newDraftId() } : {}),
        }, entry.request);
        return null;
      }
      const now = outgoingTranslation(key);
      if (!now || now.request !== entry.request || now.state !== 'ready') return null;
      patchOutgoingTranslation(key, { taking: false, view });
      // Written on while it was saved: that is not what was meant to go.
      if (now.text !== entry.text || !unchanged()) return null;
    }
    if (!view.text) return null;
    const session = composerDraftsEpoch();
    dropOutgoingTranslation(key, false);
    return {
      source: entry.source,
      body: view.text,
      translationId: view.id,
      action: entry.action,
      sent: () => entry.settle?.(true),
      putBack: (error) => {
        const code = error instanceof Error ? error.message : '';
        if (code === 'feature_not_available') reloadSettings();
        const now = outgoingTranslation(key);
        if (code === ALREADY_SENT && of === 'draft' && session === composerDraftsEpoch()) composerDraftIsNew(key);
        if (session !== composerDraftsEpoch() || GONE.includes(code) || (now && now.state !== 'none') || !unchanged()) {
          entry.settle?.(false);
          return;
        }
        const back: OutgoingTranslation = { ...entry, view, text: view.text ?? '', error: null, taking: false };
        if (READ_AGAIN.includes(code)) {
          if (of === 'suggestion') { entry.settle?.(false); return; }
          setOutgoingTranslation(key, { ...back, state: 'none', view: null, text: '' });
        } else setOutgoingTranslation(key, back);
      },
    };
  };

  /** What was written, to be sent as it is: only ever by the operator's own click. */
  const takeOriginal = (of: OutgoingSlot = slot): TakenOriginal | null => {
    const key = keyOf(of);
    const entry = outgoingTranslation(key);
    if (!key || !entry) return null;
    dropOutgoingTranslation(key, false);
    return { text: entry.source, action: entry.action, settle: (sent) => entry.settle?.(sent) };
  };

  const text = shown?.text ?? '';
  const missing = useMemo(
    () => (shown?.state === 'ready' && shown.text !== shown.view?.text ? missingParts(shown.source, shown.text) : []),
    [shown],
  );

  return {
    /** Which reply the card is about; the box's own is `draftState`. */
    slot,
    state: (shown?.state ?? 'none') as OutgoingState,
    view: shown?.view ?? null,
    text,
    /** Whether the person changed the translation. */
    corrected: shown?.state === 'ready' && (shown.view?.corrected || shown.text !== shown.view?.text),
    missing,
    error: shown?.error ?? null,
    taking: !!shown?.taking,
    /** Of what stands in the box now: `none` also when what is held is of other words. */
    draftState: (draft && draft.source === typed ? draft.state : 'none') as OutgoingState,
    preview: (action?: PostSendAction) => ask('draft', typed, { action }),
    /** A suggestion's "Send now": answers once it was sent, or not. */
    suggest: (source: string, action?: PostSendAction) => new Promise<boolean>((settle) => {
      void ask('suggestion', source.trim(), { action, settle });
    }),
    retry: () => { if (shown) void ask(slot, shown.source, { retry: true }); },
    edit: (next: string) => {
      const key = keyOf(slot);
      if (key && shown?.state === 'ready') patchOutgoingTranslation(key, { text: next, error: null });
    },
    discard: () => {
      const key = keyOf(slot);
      if (!key) return;
      if (slot === 'suggestion') dropOutgoingTranslation(key);
      else patchOutgoingTranslation(key, { state: 'none', view: null, text: '', error: null, request: nextOutgoingRequest() });
    },
    takeForSend,
    takeOriginal,
  };
}
