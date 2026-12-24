import { Clock } from 'lucide-react';
import { useTranslation } from '@/i18n';

/** The sign-in page's one line for somebody whose session ended by itself. */
export function SessionEndedNote() {
  const { t } = useTranslation();
  return (
    <p role="status" className="flex items-start gap-2 rounded-xl border border-border bg-muted/50 px-3.5 py-3 text-sm text-foreground">
      <Clock aria-hidden className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
      <span>{t('settings.errors.session')}</span>
    </p>
  );
}
