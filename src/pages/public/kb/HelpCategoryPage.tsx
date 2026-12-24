import { useEffect, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import { applySeoHead, clearSeoHead } from '@/lib/seoHead';
import { fetchKbCategories, fetchKbCategoryArticles, type KbArticleSummary, type KbCategory } from '@/lib/kb-api';
import { SUPPORTED_LOCALES, type Locale, isRtl } from '@/i18n/config';
import { KbSearchBox } from './KbSearchBox';
import { HelpBrandHead } from './HelpBrandHead';
import { HelpNotFound } from './HelpNotFound';
import { HelpUnavailable } from './HelpUnavailable';
import { HelpDefaultRedirect } from '@/components/help/HelpDefaultRedirect';

const HELP_LABEL: Record<Locale, string> = {
  en: 'Help center',
  fa: 'مرکز راهنما',
  tr: 'Yardım merkezi',
};

export default function HelpCategoryPage() {
  const { locale, slug } = useParams<{ locale: string; slug: string }>();
  const norm = (locale || '').toLowerCase();
  const valid = (SUPPORTED_LOCALES as readonly string[]).includes(norm) ? (norm as Locale) : null;
  const [cat, setCat] = useState<KbCategory | null | undefined>(undefined);
  const [arts, setArts] = useState<KbArticleSummary[]>([]);
  // The read failed; `attempt` asks again.
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    if (!valid || !slug) return;
    let alive = true;
    setFailed(false);
    (async () => {
      const cats = await fetchKbCategories(valid);
      const found = cats.find((c) => c.slug === slug) || null;
      if (!alive) return;
      setCat(found);
      if (!found) return;
      const articles = await fetchKbCategoryArticles(valid, slug);
      if (alive) setArts(articles);
    })().catch(() => {
      if (!alive) return;
      // Nothing of the category shown before stays under this one's address.
      setCat((shown) => (shown?.slug === slug ? shown : undefined));
      setArts([]);
      setFailed(true);
    });
    return () => { alive = false; };
  }, [valid, slug, attempt]);

  useEffect(() => clearSeoHead, []);
  useEffect(() => {
    if (!valid || !slug || !cat) return;
    const origin = window.location.origin;
    const canonical = `${origin}/help/${valid}/c/${slug}`;
    applySeoHead({
      title: cat.name,
      description: cat.description || cat.name,
      canonical,
      locale: valid,
      dir: isRtl(valid) ? 'rtl' : 'ltr',
      hreflangs: SUPPORTED_LOCALES.map((l) => ({ hreflang: l, href: `${origin}/help/${l}/c/${slug}` })),
      jsonLd: [
        { '@context': 'https://schema.org', '@type': 'CollectionPage', name: cat.name, url: canonical, inLanguage: valid },
        {
          '@context': 'https://schema.org',
          '@type': 'BreadcrumbList',
          itemListElement: [
            { '@type': 'ListItem', position: 1, name: HELP_LABEL[valid], item: `${origin}/help/${valid}` },
            { '@type': 'ListItem', position: 2, name: cat.name, item: canonical },
          ],
        },
      ],
    });
  }, [valid, slug, cat]);

  if (!valid) return <HelpDefaultRedirect />;
  if (cat === null) return <HelpNotFound locale={valid} what="category" />;

  return (
    <div className="container max-w-3xl py-10" dir={isRtl(valid) ? 'rtl' : 'ltr'}>
      <HelpBrandHead locale={valid} />
      <nav className="text-sm text-muted-foreground mb-4">
        <Link to={`/help/${valid}`} className="hover:text-foreground">{HELP_LABEL[valid]}</Link>
        <span className="mx-2">/</span>
        <span>{cat?.name || ''}</span>
      </nav>
      <h1 className="text-2xl md:text-3xl font-bold tracking-tight text-foreground mb-3">{cat?.name}</h1>
      {cat?.description ? <p className="text-muted-foreground mb-6">{cat.description}</p> : null}
      <KbSearchBox locale={valid} />
      {failed ? <HelpUnavailable locale={valid} onRetry={() => setAttempt((n) => n + 1)} /> : null}
      <div className="mt-6 grid gap-3">
        {arts.map((a) => (
          <Link
            key={a.slug}
            // The slug is the workspace's free text. Encoded, it stays one path
            // segment: raw, react-router 6 collapses a `../` in it and hands
            // the `/\evil.example` left to pushState as it is, and the visitor
            // lands on that site (GHSA-wrjc-x8rr-h8h6).
            to={`/help/${valid}/a/${encodeURIComponent(a.slug)}`}
            className="block rounded-lg border border-border bg-card p-4 hover:bg-muted transition-colors"
          >
            <div className="font-semibold text-foreground">{a.title}</div>
            {a.excerpt ? <div className="text-sm text-muted-foreground mt-1">{a.excerpt}</div> : null}
          </Link>
        ))}
      </div>
    </div>
  );
}