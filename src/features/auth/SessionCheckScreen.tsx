/**
 * What a signed-in page shows while the session is checked: the loader, and
 * once the server has not answered a few checks in a row, why it is still
 * there. AuthContext keeps asking, so the page opens by itself.
 */
import { useAuth } from '@/features/auth/AuthContext';
import { BrandLoaderScreen } from '@/components/brand/BrandLoader';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';

export function SessionCheckScreen() {
  const { sessionUnreachable, retrySession } = useAuth();
  const { t } = useTranslation();

  return (
    <>
      <BrandLoaderScreen />
      {sessionUnreachable && (
        <div role="alert" className="fixed inset-x-0 bottom-24 z-50 flex flex-col items-center gap-3 px-6 text-center">
          <p className="text-sm font-medium">{t('common.serverUnreachable')}</p>
          <p className="text-sm text-muted-foreground">{t('common.serverUnreachableHint')}</p>
          <Button variant="outline" size="sm" onClick={retrySession}>{t('common.retry')}</Button>
        </div>
      )}
    </>
  );
}
