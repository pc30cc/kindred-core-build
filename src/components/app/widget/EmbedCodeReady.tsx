/**
 * Around an install snippet: it is offered only once the platform's API
 * address is known (resolveWidgetUrls names a placeholder until then, and a
 * snippet with it works on no site). Meanwhile a skeleton while the platform's
 * settings load, a retry when they could not be read, and who can set the
 * address when it is not set.
 */
import type { ReactNode } from 'react';
import { Info } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Skeleton } from '@/components/common/Skeletons';
import type { ResolvedWidgetUrls } from '@/lib/widgetEmbed';

export interface EmbedCodeReadyProps {
  urls: Pick<ResolvedWidgetUrls, 'apiMissing'>;
  /** The platform settings query behind `urls` (useWidgetPlatformPublicSettings). */
  query: { isLoading: boolean; isError: boolean; isFetching: boolean; refetch: () => unknown };
  children: ReactNode;
}

export function EmbedCodeReady({ urls, query, children }: EmbedCodeReadyProps) {
  const { t } = useTranslation();
  if (!urls.apiMissing) return <>{children}</>;
  if (query.isLoading) return <Skeleton className="h-40 w-full rounded-lg" />;
  if (query.isError) {
    return (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border p-3">
        <p className="text-xs text-muted-foreground">{t('widgetPage.install.loadFailed')}</p>
        <Button type="button" size="sm" variant="outline" disabled={query.isFetching} onClick={() => void query.refetch()}>
          {t('widgetPage.loadFailed.retry')}
        </Button>
      </div>
    );
  }
  return (
    <p className="flex items-start gap-1.5 text-xs text-warning">
      <Info className="mt-0.5 h-3.5 w-3.5 shrink-0" />
      {t('widgetPage.install.missingUrls')}
    </p>
  );
}
