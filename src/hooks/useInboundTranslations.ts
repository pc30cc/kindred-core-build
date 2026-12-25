/**
 * The visitor's messages in the language the operator reads: asked for by the
 * open thread, never by the visitor (docs/visitor-widget/P2B.md §5 and §9.4).
 * The newest ones by themselves, each once per visit of the thread; an older
 * or a failed one when the operator clicks.
 */
import { useCallback, useEffect, useRef, useState } from 'react';
import { translationApi } from '@/lib/translation-api';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { erasedMessageText } from '@/lib/systemMessageText';
import { TRANSLATION_LIMITS, type ThreadTranslationSettings, type TranslationView } from '../../shared/messageTranslation';
import { decidesVisitorLanguage, sameLanguage } from '../../shared/translationLanguage';

/** How often a translation another worker has is asked for again, and how many times at most. */
export const PENDING_EVERY_MS = 3_000;
export const PENDING_TIMES = 40;

/** What a thread's row has to have (both pages' messages do). */
export interface TranslatableMessage {
  id: string;
  body: string | null;
  sender_type: string;
  metadata?: unknown;
  translation?: TranslationView | null;
}

export interface InboundTranslation {
  view: TranslationView | null;
  state: 'none' | 'pending' | 'ready' | 'skipped' | 'failed';
  /** Whether asking for it is possible now. */
  canTranslate: boolean;
  translate: () => void;
}

export function errorCode(error: unknown): string {
  return error instanceof AiAgentApiError && error.code ? error.code : 'generic';
}

/** Waits; false when `signal` ended it first. */
export function pause(ms: number, signal?: AbortSignal): Promise<boolean> {
  return new Promise((resolve) => {
    if (signal?.aborted) { resolve(false); return; }
    const stop = () => { clearTimeout(timer); resolve(false); };
    const timer = setTimeout(() => { signal?.removeEventListener('abort', stop); resolve(true); }, ms);
    signal?.addEventListener('abort', stop, { once: true });
  });
}

function usePageVisible(): boolean {
  const [visible, setVisible] = useState(() => document.visibilityState !== 'hidden');
  useEffect(() => {
    const read = () => setVisible(document.visibilityState !== 'hidden');
    document.addEventListener('visibilitychange', read);
    return () => document.removeEventListener('visibilitychange', read);
  }, []);
  return visible;
}

/** A visitor's message with words to translate, short enough for it. */
function translatable(message: TranslatableMessage): message is TranslatableMessage & { body: string } {
  return message.sender_type === 'contact'
    && !!message.body?.trim()
    && message.body.length <= TRANSLATION_LIMITS.textChars
    && !erasedMessageText(message, (key) => key);
}

interface Visit {
  asked: Set<string>;
  busy: boolean;
  ended: AbortController;
}

interface Input {
  workspaceId: string | undefined;
  conversationId: string | null;
  /** Translation is on in this conversation, and this member may use it. */
  on: boolean;
  settings: ThreadTranslationSettings | null;
  messages: readonly TranslatableMessage[] | undefined;
  reloadSettings: () => void;
}

export function useInboundTranslations({ workspaceId, conversationId, on, settings, messages, reloadSettings }: Input) {
  const reading = settings?.reading_language ?? null;
  const visible = usePageVisible();
  /** What was answered here, before the thread is read again; of the text it was answered for. */
  const [answers, setAnswers] = useState<ReadonlyMap<string, { body: string; view: TranslationView }>>(new Map());
  const [asking, setAsking] = useState<ReadonlySet<string>>(new Set());
  const [stopped, setStopped] = useState<string | null>(null);
  const [round, setRound] = useState(0);
  const visit = useRef<Visit | null>(null);
  const latest = useRef({ settings, messages, reloadSettings });
  latest.current = { settings, messages, reloadSettings };

  useEffect(() => {
    const now: Visit = { asked: new Set(), busy: false, ended: new AbortController() };
    visit.current = now;
    setAsking(new Set());
    setStopped(null);
    setRound((n) => n + 1);
    return () => { now.ended.abort(); };
  }, [workspaceId, conversationId, reading, on]);

  const viewOf = (message: TranslatableMessage): TranslationView | null => {
    const fits = (view: TranslationView | null | undefined): TranslationView | null =>
      (view?.direction === 'inbound' && (!reading || view.target_language === reading) ? view : null);
    const stored = fits(message.translation);
    const answer = answers.get(message.id);
    const own = answer && answer.body === message.body ? fits(answer.view) : null;
    if (!stored || !own) return stored ?? own;
    // The later try; of one try, the one that has ended.
    if (stored.attempt !== own.attempt) return stored.attempt > own.attempt ? stored : own;
    return stored.status === 'pending' ? own : stored;
  };

  const ask = useCallback(async (rows: (TranslatableMessage & { body: string })[], { byHand = false, retry = false } = {}) => {
    const current = visit.current;
    if (!workspaceId || !conversationId || !current || current.ended.signal.aborted || !rows.length) return;
    const { signal } = current.ended;
    const bodies = new Map(rows.map((row) => [row.id, row.body]));
    let left = [...bodies.keys()];
    left.forEach((id) => current.asked.add(id));
    if (!byHand) current.busy = true;
    setAsking((now) => new Set([...now, ...left]));
    /** Not asked for after all: what is asked again once the operator says so. */
    const stop = (why: string, unanswered: string[]) => {
      unanswered.forEach((id) => current.asked.delete(id));
      setStopped(why);
    };
    try {
      for (let time = 0; left.length && time <= PENDING_TIMES; time++) {
        if (time && !(await pause(PENDING_EVERY_MS, signal))) return;
        // A tab nobody sees asks nothing.
        while (document.visibilityState === 'hidden') if (!(await pause(PENDING_EVERY_MS, signal))) return;
        const answer = await translationApi.messages({ workspaceId, conversationId }, left, retry && time === 0, signal);
        if (signal.aborted) return;
        const views = new Map(answer.results.map((one) => [one.message_id, one.translation]));
        setAnswers((now) => {
          const next = new Map(now);
          views.forEach((view, id) => { if (bodies.has(id)) next.set(id, { body: bodies.get(id)!, view }); });
          return next;
        });
        const known = latest.current.settings;
        const news = [...views].some(([id, view]) => view.source_language
          && !sameLanguage(view.source_language, known?.visitor_language) && decidesVisitorLanguage(bodies.get(id) ?? ''));
        if (news && known?.visitor_language_source !== 'operator') latest.current.reloadSettings();
        const waiting = left.filter((id) => views.get(id)?.status === 'pending');
        const done = left.filter((id) => !waiting.includes(id));
        setAsking((now) => new Set([...now].filter((id) => !done.includes(id))));
        if (answer.stopped || answer.limited) {
          stop(answer.stopped ?? 'limited', left.filter((id) => !views.has(id)));
          // What another worker has is still coming.
        } else if (byHand && !waiting.length) setStopped(null);
        left = waiting;
      }
    } catch (error) {
      if (signal.aborted) return;
      const code = errorCode(error);
      stop(code, left);
      // Turned off, or taken from the plan, meanwhile: the bar follows.
      if (code === 'translation_off' || code === 'feature_not_available') latest.current.reloadSettings();
    } finally {
      if (!signal.aborted) {
        if (!byHand) current.busy = false;
        setAsking((now) => new Set([...now].filter((id) => !bodies.has(id))));
        setRound((n) => n + 1);
      }
    }
  }, [workspaceId, conversationId]);

  useEffect(() => {
    const current = visit.current;
    if (!on || !visible || stopped || !current || current.busy) return;
    const newest = (messages ?? []).filter(translatable).slice(-TRANSLATION_LIMITS.automatic);
    const todo = newest.filter((row) => !current.asked.has(row.id) && !viewOf(row));
    if (todo.length) void ask(todo);
    // `viewOf` reads `answers` and `reading`, which are here.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [on, visible, stopped, messages, answers, reading, round, ask]);

  const inboundOf = (message: TranslatableMessage): InboundTranslation => {
    const possible = translatable(message);
    const view = possible ? viewOf(message) : null;
    const shown = asking.has(message.id) ? 'pending'
      : !view || view.status === 'pending' ? 'none'
        // A failure is only worth saying where it can be tried again.
        : view.status === 'ready' || on ? view.status : 'none';
    return {
      view,
      state: shown,
      canTranslate: on && possible && shown !== 'pending',
      translate: () => {
        if (on && possible) void ask([message], { byHand: true, retry: view?.status === 'failed' || view?.status === 'skipped' });
      },
    };
  };

  const resume = useCallback(() => setStopped(null), []);
  return { inboundOf, stopped, resume };
}
