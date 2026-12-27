/** What of a message's two texts is on screen, in a translated conversation. */
import { useCallback, useState } from 'react';
import type { InboundTranslation } from '@/hooks/useInboundTranslations';
import type { TranslationView } from '../../../../shared/messageTranslation';
import { splitQuote } from '../../../../shared/translationProtect';
import { useBothTexts } from './bothTexts';
import { textAttributes } from './words';

export type TextAttributes = ReturnType<typeof textAttributes>;
export type ShownText = { text: string } & TextAttributes;

/** Whether both texts of a message are shown; and, one at a time, the messages whose other text is. */
export function useOtherTexts() {
  const [ids, setIds] = useState<ReadonlySet<string>>(new Set());
  const { both } = useBothTexts();
  const toggle = useCallback((id: string) => setIds((now) => {
    const next = new Set(now);
    if (!next.delete(id)) next.add(id);
    return next;
  }), []);
  return { both, has: (id: string) => ids.has(id), toggle };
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

/** A message's texts, the operator's language first; only its own where it has no translation. */
function textsOf(message: TranslatedMessage, inbound: Pick<InboundTranslation, 'state' | 'view'>): [ShownText, ShownText?] {
  const body = message.body ?? '';
  const sent = sentTranslation(message);
  if (sent) return [{ text: sent.original, ...textAttributes(sent.source_language) }, { text: body, ...textAttributes(sent.target_language) }];
  if (inbound.state === 'ready' && inbound.view?.text) {
    return [{ text: inbound.view.text, ...textAttributes(inbound.view.target_language) }, { text: body, ...textAttributes(inbound.view.source_language) }];
  }
  return [{ text: body, dir: 'auto' }];
}

/**
 * The text on screen now, which is also what Copy takes: with both, the one in
 * the operator's language; one at a time, a visitor's message translated and a
 * reply as the visitor reads it, until the other one is asked for.
 */
export function shownText(message: TranslatedMessage, inbound: Pick<InboundTranslation, 'state' | 'view'>, other: boolean, both = false): ShownText {
  const [first, second] = textsOf(message, inbound);
  return !second || both || other === !!sentTranslation(message) ? first : second;
}

/** With both on screen, the one under it: without the quote it shares with the first, and nothing where it says the same. */
export function textBelow(message: TranslatedMessage, inbound: Pick<InboundTranslation, 'state' | 'view'>): ShownText | null {
  const [first, second] = textsOf(message, inbound);
  if (!second) return null;
  const [above, below] = [splitQuote(first.text), splitQuote(second.text)];
  const quoted = above.quote.trim() === below.quote.trim();
  const [said, text] = quoted ? [above.own, below.own] : [first.text, second.text];
  return text.trim() && text.trim() !== said.trim() ? { ...second, text } : null;
}
