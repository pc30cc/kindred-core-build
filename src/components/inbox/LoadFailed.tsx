/** A list or a thread that could not be read says so, and is read again on request: never drawn as an empty one. */
import { AlertCircle } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';

export function LoadFailed({ title, onRetry, compact }: {
  title: string;
  onRetry: () => unknown;
  /** Inside a picker or a card's corner: without a page's room around it. */
  compact?: boolean;
}) {
  const { t, dir } = useTranslation();
  return (
    <div role="alert" dir={dir} className={cn('text-center flex flex-col items-center', compact ? 'py-4 px-3 gap-2' : 'py-16 px-6 gap-3')}>
      <AlertCircle className="w-7 h-7 text-destructive" aria-hidden />
      <p className="text-[13px] font-medium text-foreground">{title}</p>
      <Button type="button" size="sm" variant="outline" onClick={() => { void onRetry(); }}>{t('common.retry')}</Button>
    </div>
  );
}
