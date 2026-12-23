/**
 * A help page whose read failed (src/lib/kb-api.ts throws): said, with a
 * button that asks again. The address stays, so the reader keeps the article
 * they came for. The same words as the server-rendered pages'
 * (server/routes/kb.ts, UNAVAILABLE).
 */
import type { Locale } from '@/i18n/config';
import { Button } from '@/components/ui/button';

const COPY: Record<Locale, { title: string; text: string; retry: string }> = {
  en: { title: 'The help center is not available right now', text: 'Please try again in a moment.', retry: 'Try again' },
  fa: { title: 'مرکز راهنما فعلاً در دسترس نیست', text: 'لطفاً کمی بعد دوباره امتحان کنید.', retry: 'تلاش دوباره' },
  tr: { title: 'Yardım merkezine şu anda ulaşılamıyor', text: 'Lütfen biraz sonra yeniden deneyin.', retry: 'Tekrar dene' },
};

export function HelpUnavailable({ locale, onRetry }: { locale: Locale; onRetry: () => void }) {
  const copy = COPY[locale];
  return (
    <div role="alert" className="mt-8">
      <p className="font-semibold text-foreground">{copy.title}</p>
      <p className="mt-1 text-sm text-muted-foreground">{copy.text}</p>
      <Button variant="outline" size="sm" className="mt-4" onClick={onRetry}>{copy.retry}</Button>
    </div>
  );
}
