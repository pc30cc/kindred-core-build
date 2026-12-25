/** What a Super Admin page shows in the place of rows it could not read: never "nothing here", which only an answer can say. */
import { ErrorState } from '@/pages/app/billing/shared';
import { useTranslation } from '@/i18n';

export function LoadFailed({ onRetry, message }: { onRetry: () => void; message?: string }) {
  const { t } = useTranslation();
  return (
    <ErrorState
      message={message ?? t('admin.simpleBilling.common.loadFailed')}
      onRetry={onRetry}
      retryLabel={t('admin.simpleBilling.common.retry')}
    />
  );
}
