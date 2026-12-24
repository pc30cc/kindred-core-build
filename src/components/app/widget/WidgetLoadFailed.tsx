/** Settings that could not be read: said, with a retry, in place of a form that would show defaults as if they were stored. */
import { useTranslation } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Card, CardContent } from '@/components/ui/card';

export function WidgetLoadFailed({ busy, onRetry }: { busy: boolean; onRetry: () => void }) {
  const { t, dir } = useTranslation();
  return (
    <Card className="card-elevated" dir={dir}>
      <CardContent className="flex flex-col items-center gap-3 p-10 text-center" role="alert">
        <p className="text-sm font-medium">{t('widgetPage.loadFailed.title')}</p>
        <p className="text-xs text-muted-foreground">{t('widgetPage.loadFailed.body')}</p>
        <Button type="button" variant="outline" size="sm" disabled={busy} onClick={onRetry}>
          {t('widgetPage.loadFailed.retry')}
        </Button>
      </CardContent>
    </Card>
  );
}
