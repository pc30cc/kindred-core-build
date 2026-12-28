/**
 * The words of a message in a translated conversation: what the operator
 * reads, where it came from, and the other text under it, or a click away for
 * those who want one at a time (docs/visitor-widget/P2B.md §9.2). It draws
 * nothing of its own around a message that has no translation.
 */
import type { ReactNode } from 'react';
import { Languages, Loader2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import type { InboundTranslation } from '@/hooks/useInboundTranslations';
import { isolateBidi } from '@/lib/bidi';
import { cn } from '@/lib/utils';
import { sentTranslation, shownText, textBelow, type TextAttributes, type TranslatedMessage } from './bubbleText';
import { languageLabel, translationErrorWords } from './words';

interface Props {
  message: TranslatedMessage;
  inbound: InboundTranslation;
  /** Its other text is asked for (useOtherTexts). */
  other: boolean;
  onToggle: () => void;
  /** Both at once (useOtherTexts): the operator's language, and the other one under it. */
  both: boolean;
  /** The page's own way of drawing a message's text (its links, its quote); `below`: the small one under the first. */
  children: (text: string, attributes: TextAttributes, below: boolean) => ReactNode;
}

const NOTE = 'mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[11px] leading-snug text-muted-foreground';
/** The mark and its words, never one without the other on a line. */
const SAID = 'inline-flex min-w-0 items-center gap-1.5';
const LINK = 'font-medium text-primary hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring rounded';
/** The other text: under the line that says what it is, smaller and quieter than the one that is read. */
const BELOW = 'mt-0.5 text-[12.5px] leading-[1.6] text-muted-foreground';

export function TranslatedBubble({ message, inbound, other, onToggle, both, children }: Props) {
  const { t, dir, locale } = useTranslation();
  const { text, ...attributes } = shownText(message, inbound, other, both);
  const words = children(text, attributes, false);
  const sent = sentTranslation(message);
  const said = (tag: string | null) => isolateBidi(languageLabel(tag, locale));
  const second = both ? textBelow(message, inbound) : null;
  const under = second && (
    <div data-translation-below="" className={BELOW}>{children(second.text, { dir: second.dir, lang: second.lang }, true)}</div>
  );

  if (sent) {
    return (
      <div data-translation="bubble" data-translation-state="sent" data-translation-original={(!both && other) || undefined}>
        {words}
        <div dir={dir} className={NOTE}>
          <span className={SAID}>
            <Languages className="h-3 w-3 shrink-0" aria-hidden />
            <span>
              <span>{t('messageTranslation.bubble.sentIn', { language: said(sent.target_language) })}</span>
              {sent.corrected && <>&nbsp;· <span>{t('messageTranslation.bubble.corrected')}</span></>}
            </span>
          </span>
          {!both && (
            <button type="button" className={LINK} aria-pressed={other} onClick={onToggle}>
              {t(other ? 'messageTranslation.bubble.showSent' : 'messageTranslation.bubble.showWritten')}
            </button>
          )}
        </div>
        {under}
      </div>
    );
  }
  if (inbound.state === 'ready' && inbound.view) {
    const from = inbound.view.source_language;
    return (
      <div data-translation="bubble" data-translation-state="ready" data-translation-original={(!both && other) || undefined}>
        {words}
        <div dir={dir} className={NOTE}>
          <span className={SAID}>
            <Languages className="h-3 w-3 shrink-0" aria-hidden />
            <span>{from ? t('messageTranslation.bubble.from', { language: said(from) }) : t('messageTranslation.bubble.fromUnknown')}</span>
          </span>
          {!both && (
            <button type="button" className={LINK} aria-pressed={other} onClick={onToggle}>
              {t(other ? 'messageTranslation.bubble.showTranslation' : 'messageTranslation.bubble.showOriginal')}
            </button>
          )}
        </div>
        {under}
      </div>
    );
  }
  if (inbound.state === 'pending') {
    return (
      <div data-translation="bubble" data-translation-state="pending" aria-busy="true">
        {words}
        <div dir={dir} className={NOTE}>
          <Loader2 className="h-3 w-3 shrink-0 animate-spin" aria-hidden />
          <span>{t('messageTranslation.bubble.translating')}</span>
        </div>
      </div>
    );
  }
  if (inbound.state === 'failed') {
    return (
      <div data-translation="bubble" data-translation-state="failed">
        {words}
        <div dir={dir} className={NOTE}>
          <span>{t('messageTranslation.bubble.failed')} {translationErrorWords(t, inbound.view?.error)}</span>
          {inbound.canTranslate && (
            <button type="button" className={LINK} onClick={inbound.translate}>{t('messageTranslation.bubble.retry')}</button>
          )}
        </div>
      </div>
    );
  }
  return <>{words}</>;
}

/** "Translate", or "Translate anyway" for one already in the reader's language: in the message's menu. */
export function TranslateMessageButton({ inbound, className, withText }: { inbound: InboundTranslation; className?: string; withText?: boolean }) {
  const { t } = useTranslation();
  const anyway = inbound.state === 'skipped' && inbound.view?.skip_reason === 'same_language';
  if (!inbound.canTranslate || (inbound.state !== 'none' && !anyway)) return null;
  const label = t(anyway ? 'messageTranslation.bubble.translateAnyway' : 'messageTranslation.bubble.translate');
  return (
    <button type="button" aria-label={label} title={label} onClick={inbound.translate} className={cn('inline-flex items-center gap-1', className)}>
      <Languages className="h-3.5 w-3.5 shrink-0" aria-hidden />
      {withText && <span>{label}</span>}
    </button>
  );
}
