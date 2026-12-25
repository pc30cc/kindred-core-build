/** Which of a message's two texts is on screen, in a translated conversation. */
import { useCallback, useState } from 'react';
import type { InboundTranslation } from '@/hooks/useInboundTranslations';
import type { TranslationView } from '../../../../shared/messageTranslation';
import { textAttributes } from './words';

export type TextAttributes = ReturnType<typeof textAttributes>;

/** The messages whose other text is shown. */
export function useOtherTexts() {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const toggle = useCallback((id: string) => setIds((now) => {
    const next = new Set(now);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  return { has: (id: string) => ids.has(id), toggle };
}

export interface TranslatedMessage {
  body: string | null;
  translation?: TranslationView | null;
}

/** An operator's reply that went out in another language, with what they wrote. */
export function sentTranslation(message: TranslatedMessage): (TranslationView & { original: string }) | null {
  const view = message.translation;
  return view?.direction === 'outbound' && view.status === 'ready' && view.original ? { ...view, original: view.original } : null;
}

/** The text on screen now, which is also what Copy takes. */
export function shownText(message: TranslatedMessage, inbound: Pick<InboundTranslation, 'state' | 'view'>, other: boolean): { text: string } & TextAttributes {
  const body = message.body ?? '';
  const sent = sentTranslation(message);
  if (sent) return other ? { text: sent.original, ...textAttributes(sent.source_language) } : { text: body, ...textAttributes(sent.target_language) };
  if (inbound.state === 'ready' && inbound.view?.text) {
    return other ? { text: body, ...textAttributes(inbound.view.source_language) } : { text: inbound.view.text, ...textAttributes(inbound.view.target_language) };
  }
  return { text: body, dir: 'auto' };
}
