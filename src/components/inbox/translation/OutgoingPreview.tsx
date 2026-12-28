/**
 * The reply as the visitor will read it, above the box, before anything is
 * sent (docs/visitor-widget/P2B.md §9.3): correct it, send it, or send what
 * was written instead. The operator's own text stays in the box.
 */
import type { MouseEvent } from 'react';
import { Languages, Loader2, Send, X } from 'lucide-react';
import { useTranslation } from '@/i18n';
import type { ThreadTranslation } from '@/hooks/useThreadTranslation';
import { isolateBidi } from '@/lib/bidi';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { Textarea } from '@/components/ui/textarea';
import { languageLabel, textAttributes, translationErrorWords } from './words';

interface Props {
  translation: Pick<ThreadTranslation, 'gate' | 'settings' | 'outgoing'>;
  onSendTranslation: () => void;
  onSendOriginal: () => void;
  /** A reply is on its way, or may not go now. */
  disabled?: boolean;
  /** Enter in the box sends the reply shown here; said to those who cannot see it. */
  enterSends?: boolean;
  /** A button was used and may be gone: the page puts the focus back into its box. `byKeyboard`: not by a tap or a click. */
  onUsed?: (byKeyboard: boolean) => void;
  className?: string;
}

export function OutgoingPreview({ translation, onSendTranslation, onSendOriginal, disabled = false, enterSends = false, onUsed, className }: Props) {
  const { t, dir, locale } = useTranslation();
  const { gate, settings, outgoing } = translation;
  const { state, view } = outgoing;
  if (gate === 'off' || state === 'none') return null;

  const target = view?.target_language ?? settings?.visitor_language ?? null;
  const language = isolateBidi(languageLabel(target, locale));
  const title = !target ? t('messageTranslation.preview.titleUnknown')
    : t(outgoing.slot === 'suggestion' ? 'messageTranslation.preview.suggestionTitle' : 'messageTranslation.preview.title', { language });
  const small = 'h-8 text-[12px]';
  const using = (act: () => void) => (event: MouseEvent) => {
    act();
    onUsed?.(event.detail === 0);
  };
  const enter = enterSends && !disabled && outgoing.slot === 'draft'
    ? <span className="sr-only"> {t('messageTranslation.preview.enterSends')}</span> : null;
  const original = (
    <Button type="button" size="sm" variant="outline" className={small} disabled={disabled || outgoing.taking} onClick={using(onSendOriginal)}>
      {t('messageTranslation.preview.sendOriginal')}
    </Button>
  );

  return (
    <section
      data-translation="preview"
      data-translation-state={state}
      aria-label={title}
      dir={dir}
      className={cn('mb-2 rounded-xl border border-primary/30 bg-primary/5 px-3 py-2 text-[12.5px] text-foreground shadow-sm', className)}
    >
      <div className="flex items-center gap-2">
        <Languages className="h-3.5 w-3.5 shrink-0 text-primary" aria-hidden />
        <span className="min-w-0 flex-1 truncate font-semibold">{title}</span>
        <button
          type="button"
          onClick={using(outgoing.discard)}
          disabled={outgoing.taking}
          aria-label={t('messageTranslation.preview.close')}
          title={t('messageTranslation.preview.close')}
          className="shrink-0 rounded p-1 text-muted-foreground hover:bg-secondary hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <X className="h-3.5 w-3.5" aria-hidden />
        </button>
      </div>

      <div aria-live="polite">
        {state === 'translating' && (
          <p className="flex items-center gap-2 py-2 text-muted-foreground">
            <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
            {t('messageTranslation.preview.translating')}
          </p>
        )}
        {state === 'failed' && (
          <p className="py-1.5">
            <span className="font-semibold">{t('messageTranslation.preview.failed')}</span>{' '}
            {translationErrorWords(t, outgoing.error)}{' '}
            {outgoing.slot === 'draft' && <span className="text-muted-foreground">{t('messageTranslation.preview.kept')}</span>}
          </p>
        )}
        {state === 'skipped' && (
          <p className="py-1.5">
            {view?.skip_reason === 'same_language'
              ? t('messageTranslation.preview.same', { language })
              : t('messageTranslation.preview.nothing')}
            {enter}
          </p>
        )}
        {state === 'ready' && <p className="sr-only">{t('messageTranslation.preview.ready', { language })}{enter}</p>}
      </div>

      {state === 'ready' && (
        <>
          <Textarea
            aria-label={t('messageTranslation.preview.field')}
            value={outgoing.text}
            disabled={outgoing.taking}
            onChange={(e) => outgoing.edit(e.target.value)}
            rows={Math.min(6, Math.max(2, outgoing.text.split('\n').length))}
            data-latin-digits=""
            className="mt-1.5 max-h-40 min-h-[44px] resize-none bg-background text-[14px] leading-relaxed"
            {...textAttributes(target)}
          />
          {outgoing.corrected && <p className="mt-1 text-[11px] text-muted-foreground">{t('messageTranslation.preview.correctedHint')}</p>}
          {outgoing.missing.length > 0 && (
            <p role="status" data-translation-missing="" className="mt-1 text-[11.5px] text-warning">
              {t('messageTranslation.preview.missing', { parts: outgoing.missing.map(isolateBidi).join(' · ') })}
            </p>
          )}
          {outgoing.error && <p role="alert" className="mt-1 text-[11.5px] text-destructive">{translationErrorWords(t, outgoing.error)}</p>}
        </>
      )}

      {state !== 'translating' && (
        <div className="mt-2 flex flex-wrap items-center gap-2">
          {state === 'ready' && (
            <>
              <Button type="button" size="sm" className={cn(small, 'gap-1.5')} disabled={disabled || outgoing.taking || !outgoing.text.trim()} onClick={using(onSendTranslation)}>
                {outgoing.taking
                  ? <Loader2 className="h-3.5 w-3.5 animate-spin" aria-hidden />
                  : <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden />}
                {t('messageTranslation.preview.sendTranslation')}
              </Button>
              {original}
            </>
          )}
          {state === 'skipped' && (
            <>
              <Button type="button" size="sm" className={cn(small, 'gap-1.5')} disabled={disabled} onClick={using(onSendOriginal)}>
                <Send className="h-3.5 w-3.5 rtl:-scale-x-100" aria-hidden />
                {t('messageTranslation.preview.send')}
              </Button>
              {view?.skip_reason === 'same_language' && (
                <Button type="button" size="sm" variant="ghost" className={small} onClick={using(outgoing.retry)}>
                  {t('messageTranslation.preview.translateAnyway')}
                </Button>
              )}
            </>
          )}
          {state === 'failed' && (
            <>
              <Button type="button" size="sm" className={small} onClick={using(outgoing.retry)}>{t('messageTranslation.preview.retry')}</Button>
              {original}
            </>
          )}
        </div>
      )}
    </section>
  );
}
