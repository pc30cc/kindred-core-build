/**
 * A help address with nothing under it: said, with the way back to the list.
 * The same words as the server-rendered article page (server/routes/kb.ts,
 * ARTICLE_NOT_FOUND).
 */
import { useEffect } from 'react';
import { Link } from 'react-router-dom';
import { applySeoHead } from '@/lib/seoHead';
import { type Locale, isRtl } from '@/i18n/config';
import { HelpBrandHead } from './HelpBrandHead';
import { KbSearchBox } from './KbSearchBox';

const COPY: Record<Locale, { article: string; category: string; text: string; back: string }> = {
  en: { article: 'Article not found', category: 'Category not found', text: 'It may have been removed or its address may have changed.', back: 'All articles' },
  fa: { article: 'این مقاله پیدا نشد', category: 'این دسته پیدا نشد', text: 'شاید حذف شده یا نشانی آن تغییر کرده باشد.', back: 'همهٔ مقاله‌ها' },
  tr: { article: 'Makale bulunamadı', category: 'Kategori bulunamadı', text: 'Kaldırılmış veya adresi değişmiş olabilir.', back: 'Tüm makaleler' },
};

export function HelpNotFound({ locale, what }: { locale: Locale; what: 'article' | 'category' }) {
  const copy = COPY[locale];
  const dir = isRtl(locale) ? 'rtl' : 'ltr';
  useEffect(() => {
    applySeoHead({ title: copy[what], locale, dir, robots: 'noindex,follow' });
  }, [copy, what, locale, dir]);
  return (
    <div className="container max-w-3xl py-10" dir={dir}>
      <HelpBrandHead locale={locale} />
      <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-foreground mb-3">{copy[what]}</h1>
      <p className="text-muted-foreground mb-6">{copy.text}</p>
      <KbSearchBox locale={locale} />
      <Link to={`/help/${locale}`} className="mt-6 inline-block text-primary hover:underline">{copy.back}</Link>
    </div>
  );
}
