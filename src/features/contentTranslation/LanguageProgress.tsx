/** How far one language is: "18 of 24 published, 2 outdated". */
import { useTranslation } from '@/i18n';
import type { LanguageTotals } from './words';

export function LanguageProgress({ totals }: { totals: LanguageTotals }) {
  const { t } = useTranslation();
  if (!totals.total) return <span className="block text-[11px] text-muted-foreground">{t('contentTranslation.page.originals')}</span>;
  return (
    <span className="block space-y-1" data-language-progress={`${totals.done}/${totals.total}`}>
      <span className="block h-1 overflow-hidden rounded-full bg-secondary" aria-hidden>
        <span className="block h-full rounded-full bg-primary" style={{ width: `${Math.round((totals.done / totals.total) * 100)}%` }} />
      </span>
      <span className="flex flex-wrap items-center gap-x-2 gap-y-1 text-[11px] text-muted-foreground">
        <span>{t('contentTranslation.page.published', { done: totals.done, total: totals.total })}</span>
        {totals.outdated > 0 && <span className="rounded-full border border-warning/50 px-1.5 text-[10px] font-medium text-warning">{t('contentTranslation.page.outdated', { count: totals.outdated })}</span>}
        {totals.generated > 0 && <span className="rounded-full bg-secondary px-1.5 text-[10px] font-medium text-secondary-foreground">{t('contentTranslation.page.toReview', { count: totals.generated })}</span>}
      </span>
    </span>
  );
}
