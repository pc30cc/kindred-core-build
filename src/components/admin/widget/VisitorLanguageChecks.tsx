/**
 * What the automatic checks say about one visitor language, under its name in
 * Super Admin's list (shared/visitorLanguageReview.ts, docs/visitor-widget/
 * P2C.md §6.4): the words, then whether every one of them fits. A fault names
 * its word. A layout that was not measured, or was with another version of
 * the widget, is said and never read as a pass.
 */
import { AlertTriangle, Check, CircleDashed } from 'lucide-react';
import { useTranslation, type TranslationKey } from '@/i18n';
import type { AdminVisitorLanguage } from '@/hooks/useVisitorLanguages';
import { fitState } from '../../../../shared/visitorLanguageReview';
import { WIDGET_LAYOUT_PRINT } from '@/lib/widgetLayoutPrint';

/** How many faults the row names; the rest are counted. */
const NAMED = 4;

export function VisitorLanguageChecks({ language, published }: { language: AdminVisitorLanguage; published: boolean }) {
  const { t } = useTranslation();
  // An older backend says nothing about them, and a language without files has nothing to check.
  if (language.checks === undefined || !language.shipped) return null;
  if (!language.checks) return <p data-language-check="none" className="mt-1 text-[11px] leading-relaxed text-destructive">{t('visitorLanguages.admin.checks.none')}</p>;

  const { words, fit } = language.checks;
  const layout = fitState(language.checks, WIDGET_LAYOUT_PRINT);
  const more = (list: readonly unknown[]) => (list.length > NAMED ? <li>{t('visitorLanguages.admin.checks.more', { count: list.length - NAMED })}</li> : null);
  return (
    <div className="mt-1 space-y-0.5 text-[11px] leading-relaxed">
      {words.problems.length ? (
        <div data-language-check="failed" className="text-destructive">
          <p className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
            <span>{t(published ? 'visitorLanguages.admin.checks.failedLive' : 'visitorLanguages.admin.checks.failed')}</span>
          </p>
          <ul className="ps-[18px]">
            {words.problems.slice(0, NAMED).map((problem) => (
              <li key={`${problem.at}:${problem.check}`}>
                <bdi dir="ltr" className="break-all font-mono" data-latin-digits>{problem.at}</bdi>
                {' · '}{t(`visitorLanguages.admin.checks.problems.${problem.check}` as TranslationKey)}
              </li>
            ))}
            {more(words.problems)}
          </ul>
        </div>
      ) : (
        <p data-language-check="ok" className="flex items-start gap-1.5 text-muted-foreground">
          <Check className="mt-0.5 h-3 w-3 shrink-0 text-success" aria-hidden />
          <span>
            {t('visitorLanguages.admin.checks.ok')}
            {words.sameAsEnglish > 0 && <> · {t('visitorLanguages.admin.checks.sameAsEnglish', { count: words.sameAsEnglish })}</>}
          </span>
        </p>
      )}
      {layout === 'cut' && fit ? (
        <div data-language-fit="cut" className="text-amber-800 dark:text-amber-300">
          <p className="flex items-start gap-1.5">
            <AlertTriangle className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />
            <span>{t('visitorLanguages.admin.checks.cut')}</span>
          </p>
          <ul className="ps-[18px]">
            {fit.cut.slice(0, NAMED).map((where) => <li key={where}><bdi className="break-words">{where}</bdi></li>)}
            {more(fit.cut)}
          </ul>
        </div>
      ) : (
        <p data-language-fit={layout} className="flex items-start gap-1.5 text-muted-foreground">
          {layout === 'fits'
            ? <Check className="mt-0.5 h-3 w-3 shrink-0 text-success" aria-hidden />
            : <CircleDashed className="mt-0.5 h-3 w-3 shrink-0" aria-hidden />}
          <span>
            {layout === 'fits' && fit
              ? t('visitorLanguages.admin.checks.fits', { widths: [...new Set([...fit.chat, ...fit.call])].sort((a, b) => a - b).join(' · ') })
              : t(layout === 'stale' ? 'visitorLanguages.admin.checks.stale' : 'visitorLanguages.admin.checks.unmeasured')}
          </span>
        </p>
      )}
    </div>
  );
}
