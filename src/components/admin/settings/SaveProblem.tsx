/** In a page's save bar: the first field that holds the save back, by name, and the way to its tab. */
import { AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { fieldProblemText } from '@/lib/refusedFields';
import type { AppProblem } from './appProblems';

export function SaveProblem({ problems, onShow }: {
  problems: AppProblem[];
  /** Absent for a field already in front of the person. */
  onShow?: () => void;
}) {
  const { t } = useTranslation();
  const first = problems[0];
  const reason = t('adminPages.refusedFields.named', { field: t(first.label), problem: fieldProblemText(t, first) });
  return (
    <div className="flex min-w-0 items-center gap-2 text-sm text-destructive">
      <AlertCircle className="h-4 w-4 shrink-0" />
      <p className="min-w-0">
        {t('admin.macosApp.common.cannotSave', { reason })}
        {problems.length > 1 && (
          <span className="ms-1 text-muted-foreground">{t('admin.macosApp.common.moreIssues', { count: problems.length - 1 })}</span>
        )}
      </p>
      {onShow && (
        <Button variant="link" size="sm" className="h-auto shrink-0 p-0" onClick={onShow}>
          {t('admin.macosApp.common.showIssue')}
        </Button>
      )}
    </div>
  );
}
