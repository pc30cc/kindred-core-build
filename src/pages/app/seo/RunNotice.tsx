/** How a run that is no result (on its way, failed, cancelled) is said on the SEO pages. */
import type { ReactNode } from 'react';
import { RefreshCw, XCircle } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Card, CardContent } from '@/components/ui/card';
import { Progress } from '@/components/ui/progress';
import { TERMINAL_SEO_STATUSES, type SeoJobStatus } from '@/lib/seo-api';
import { runFailureText } from './runFailure';

/** What is said of a run that is not a result: over the whole page, or as a line above the last result. */
export function RunNotice({
  banner, icon, title, description, progress, progressText, action,
}: {
  banner: boolean;
  icon: ReactNode;
  title: string;
  description?: string;
  progress?: number;
  progressText?: string;
  action?: ReactNode;
}) {
  const bar = progress !== undefined && (
    <div className={banner ? 'max-w-sm space-y-1 pt-1' : 'w-full max-w-sm space-y-2'}>
      <Progress value={progress} />
      {progressText && <p className="text-xs text-muted-foreground">{progressText}</p>}
    </div>
  );
  if (banner) {
    return (
      <Card role="status">
        <CardContent className="flex flex-wrap items-center gap-3 p-4">
          <span className="shrink-0 [&_svg]:h-5 [&_svg]:w-5">{icon}</span>
          <div className="min-w-0 flex-1 basis-60 space-y-1">
            <h3 className="text-sm font-semibold">{title}</h3>
            {description && <p className="text-sm text-muted-foreground">{description}</p>}
            {bar}
          </div>
          {action}
        </CardContent>
      </Card>
    );
  }
  return (
    <Card>
      <CardContent className="flex flex-col items-center justify-center gap-4 py-16 text-center">
        <span className="[&_svg]:h-10 [&_svg]:w-10">{icon}</span>
        <h3 className="text-lg font-semibold">{title}</h3>
        {description && <p className="max-w-md text-sm text-muted-foreground">{description}</p>}
        {bar}
        {action}
      </CardContent>
    </Card>
  );
}

/** The line above the last result of a lookup while a newer one runs, or after a newer one that failed or was cancelled. */
export function NewerRunNote({ run, runningTitle, failedTitle }: {
  run: { status: SeoJobStatus; progress: number; error_category: string | null };
  runningTitle: string;
  failedTitle: string;
}) {
  const { t } = useTranslation();
  const running = !TERMINAL_SEO_STATUSES.has(run.status);
  return (
    <RunNotice
      banner
      icon={running ? <RefreshCw className="animate-spin text-primary" /> : <XCircle className="text-destructive" />}
      title={running ? runningTitle : failedTitle}
      description={running ? t('seo.empty.lastResult') : `${runFailureText(t, run)} ${t('seo.empty.lastResult')}`}
      progress={running ? run.progress : undefined}
    />
  );
}
