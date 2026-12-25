import { useEffect, useState, useMemo } from 'react';
import { Link, useParams } from 'react-router-dom';
import { applySeoHead, clearSeoHead } from '@/lib/seoHead';
import { fetchKbArticle, type KbArticle } from '@/lib/kb-api';
import { sanitizeKbHtml } from '@/lib/sanitizeKbHtml';
import { SUPPORTED_LOCALES, type Locale, isRtl } from '@/i18n/config';
import { HelpBrandHead } from './HelpBrandHead';
import { HelpNotFound } from './HelpNotFound';
import { HelpUnavailable } from './HelpUnavailable';
import { HelpDefaultRedirect } from '@/components/help/HelpDefaultRedirect';

const HELP_LABEL: Record<Locale, string> = {
  en: 'Help center',
  fa: 'مرکز راهنما',
  tr: 'Yardım merkezi',
};

export default function HelpArticlePage() {
  const { locale, slug } = useParams<{ locale: string; slug: string }>();
  const norm = (locale || '').toLowerCase();
  const valid = (SUPPORTED_LOCALES as readonly string[]).includes(norm) ? (norm as Locale) : null;
  const [article, setArticle] = useState<KbArticle | null | undefined>(undefined);
  // The read failed; `attempt` asks again.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!valid || !slug) return;
    let alive = true;
    setFailed(false);
    fetchKbArticle(valid, slug)
      .then((a) => { if (alive) setArticle(a); })
      .catch(() => { if (alive) { setArticle(undefined); setFailed(true); } });
    return () => { alive = false; };
  }, [valid, slug, attempt]);

  const description = useMemo(() => {
    if (!article) return '';
    return (article.excerpt || article.title || '').slice(0, 160);
  }, [article]);

  useEffect(() => clearSeoHead, []);
  useEffect(() => {
    if (!valid || !slug || !article) return;
    const origin = window.location.origin;
    const canonical = `${origin}/help/${valid}/a/${slug}`;
    applySeoHead({
      title: article.title,
      description,
      canonical,
      locale: valid,
      dir: isRtl(valid) ? 'rtl' : 'ltr',
      hreflangs: SUPPORTED_LOCALES.map((l) => ({ hreflang: l, href: `${origin}/help/${l}/a/${slug}` })),
      jsonLd: [
        {
          '@context': 'https://schema.org',
          '@type': 'Article',
          headline: article.title,
          description,
          inLanguage: valid,
          dateModified: article.updated_at,
          mainEntityOfPage: canonical,
        },
        {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: HELP_LABEL[valid], item: `${origin}/help/${valid}` },
            { '@type': 'ListItem', position: 2, name: article.title, item: canonical },
          ],
        },
      ],
    });
  }, [valid, slug, article, description]);

  if (!valid) return <HelpDefaultRedirect />;
  if (article === null) return <HelpNotFound locale={valid} what="article" />;

  return (
    <div className="container max-w-3xl py-10" dir={isRtl(valid) ? 'rtl' : 'ltr'}>
      <HelpBrandHead locale={valid} />
      <nav className="text-sm text-muted-foreground mb-4">
        <Link to={`/help/${valid}`} className="hover:text-foreground">{HELP_LABEL[valid]}</Link>
      </nav>
      {failed ? <HelpUnavailable locale={valid} onRetry={() => setAttempt((n) => n + 1)} /> : null}
      <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-foreground mb-3">
        {article?.title || ''}
      </h1>
      {article?.updated_at ? (
        <div className="text-sm text-muted-foreground mb-6">
          {new Date(article.updated_at).toLocaleDateString(
            valid === 'fa' ? 'fa-IR' : valid === 'tr' ? 'tr-TR' : 'en-US',
          )}
        </div>
      ) : null}
      {article ? (
        <article
          className="prose prose-neutral max-w-none [&_a]:text-primary [&_img]:rounded-md [&_h2]:mt-8 [&_h3]:mt-6"
          // The workspace's writing, through the help centers' one allow-list
          // (shared/kbArticleHtml.ts), as the server-rendered page does.
          dangerouslySetInnerHTML={{ __html: sanitizeKbHtml(article.content) }}
        />
      ) : null}
    </div>
  );
}