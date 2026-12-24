import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { applySeoHead, clearSeoHead } from '@/lib/seoHead';
import { fetchKbArticlesPage, fetchKbIndex, type KbIndex } from '@/lib/kb-api';
import { SUPPORTED_LOCALES, type Locale, isRtl } from '@/i18n/config';
import { Button } from '@/components/ui/button';
import { KbSearchBox } from './KbSearchBox';
import { HelpBrandHead } from './HelpBrandHead';
import { HelpUnavailable } from './HelpUnavailable';
import { HelpDefaultRedirect } from '@/components/help/HelpDefaultRedirect';

const TITLES: Record<Locale, string> = {
  en: 'Help center',
  fa: 'مرکز راهنما',
  tr: 'Yardım merkezi',
};

const NO_CONTENT: Record<Locale, string> = {
  en: 'No articles published yet.',
  fa: 'هنوز مقاله‌ای منتشر نشده است.',
  tr: 'Henüz yayımlanmış makale yok.',
};

const MORE: Record<Locale, string> = { en: 'More articles', fa: 'مقاله‌های بیشتر', tr: 'Daha fazla makale' };

const CARD = 'block rounded-lg border border-border bg-card p-4 hover:bg-muted transition-colors';

export default function HelpIndexPage() {
  const { locale } = useParams<{ locale: string }>();
  const norm = (locale || '').toLowerCase();
  const valid = (SUPPORTED_LOCALES as readonly string[]).includes(norm) ? (norm as Locale) : null;
  const [index, setIndex] = useState<KbIndex | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  // The read failed; `attempt` asks again.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!valid) return;
    let alive = true;
    setFailed(false);
    fetchKbIndex(valid)
      .then((found) => { if (alive) setIndex(found); })
      .catch(() => { if (alive) { setIndex(null); setFailed(true); } });
    return () => { alive = false; };
  }, [valid, attempt]);

  useEffect(() => clearSeoHead, []);
  useEffect(() => {
    if (!valid) return;
    const origin = window.location.origin;
    const canonical = `${origin}/help/${valid}`;
    applySeoHead({
      title: TITLES[valid],
      description: TITLES[valid],
      canonical,
      locale: valid,
      dir: isRtl(valid) ? 'rtl' : 'ltr',
      hreflangs: SUPPORTED_LOCALES.map((l) => ({ hreflang: l, href: `${origin}/help/${l}` })),
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'CollectionPage',
        name: TITLES[valid],
        url: canonical,
        inLanguage: valid,
      },
    });
  }, [valid]);

  if (!valid) return <HelpDefaultRedirect />;

  const categories = (index?.categories || []).filter((c) => c.article_count !== 0);
  // An article of a listed category is found there; the others only here.
  const inCategory = new Set((index?.categories || []).map((c) => c.id));
  const loose = (index?.articles || []).filter((a) => !a.category_id || !inCategory.has(a.category_id));

  /** Reads on until another article without a category turns up, or the last page. */
  const more = async () => {
    if (!index) return;
    setLoadingMore(true);
    setFailed(false);
    try {
      const known = new Set(index.articles.map((a) => a.id));
      const added: KbIndex['articles'] = [];
      let next = index.nextOffset;
      while (next !== null && !added.some((a) => !a.category_id || !inCategory.has(a.category_id))) {
        const page = await fetchKbArticlesPage(valid, next);
        added.push(...page.articles.filter((a) => !known.has(a.id)));
        next = page.nextOffset;
      }
      // Only onto the list it continues: the language may have changed meanwhile.
      setIndex((shown) => (shown === index ? { ...index, articles: [...index.articles, ...added], nextOffset: next } : shown));
    } catch {
      setFailed(true);
    } finally {
      setLoadingMore(false);
    }
  };
  // No button while every article left is in a listed category.
  const categorized = categories.reduce((sum, c) => sum + (c.article_count ?? 0), 0);
  const moreLoose = index !== null && index.nextOffset !== null && index.total - categorized > loose.length;

  return (
    <div className="container max-w-3xl py-10" dir={isRtl(valid) ? 'rtl' : 'ltr'}>
      <HelpBrandHead locale={valid} />
      <h1 className="text-3xl md:text-4xl font-bold tracking-tight text-foreground mb-6">
        {TITLES[valid]}
      </h1>
      <KbSearchBox locale={valid} />
      {index && categories.length === 0 && loose.length === 0 && !moreLoose ? (
        <p className="text-muted-foreground mt-8">{NO_CONTENT[valid]}</p>
      ) : null}
      {categories.length + loose.length > 0 ? (
        <div className="mt-8 grid gap-3">
          {categories.map((c) => (
            // One encoded path segment, as on the category page.
            <Link key={c.id} to={`/help/${valid}/c/${encodeURIComponent(c.slug)}`} className={CARD}>
              <div className="font-semibold text-foreground">{c.name}</div>
              {c.description ? <div className="text-sm text-muted-foreground mt-1">{c.description}</div> : null}
            </Link>
          ))}
          {loose.map((a) => (
            <Link key={a.id} to={`/help/${valid}/a/${encodeURIComponent(a.slug)}`} className={CARD}>
              <div className="font-semibold text-foreground">{a.title}</div>
              {a.excerpt ? <div className="text-sm text-muted-foreground mt-1">{a.excerpt}</div> : null}
            </Link>
          ))}
        </div>
      ) : null}
      {failed ? <HelpUnavailable locale={valid} onRetry={() => (index ? void more() : setAttempt((n) => n + 1))} /> : null}
      {moreLoose && !failed ? (
        <Button variant="outline" className="mt-6" disabled={loadingMore} onClick={() => void more()}>{MORE[valid]}</Button>
      ) : null}
    </div>
  );
}
