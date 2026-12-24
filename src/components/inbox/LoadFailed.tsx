/** A list or a thread that could not be read says so, and is read again on request: never drawn as an empty one. */
import { AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';

export function LoadFailed({ title, onRetry }: { title: string; onRetry: () => unknown }) {
  const { t, dir } = useTranslation();
  return (
    <div role="alert" dir={dir} className="py-16 px-6 text-center flex flex-col items-center gap-3">
      <AlertCircle className="w-7 h-7 text-destructive" aria-hidden />
      <p className="text-[13px] font-medium text-foreground">{title}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => { void onRetry(); }}>{t('common.retry')}</Button>
    </div>
  );
}
