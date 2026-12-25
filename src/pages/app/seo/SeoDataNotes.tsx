/** What the figures of a vendor's lookup cover, said beside them. */
import type { TranslationKey } from '@/i18n';
import { useTranslation } from '@/i18n';

const figure = (n: number) => n.toLocaleString();

function DataNote({ children }: { children: string }) {
  return <p className="text-xs leading-relaxed text-muted-foreground">{children}</p>;
}

/** Keyword research and Site Explorer ask the vendor about one market (keywords/providers/dataforseo.ts). */
export function SearchMarketNote() {
  const { t } = useTranslation();
  return <DataNote>{t('seo.dataNote.market' as TranslationKey)}</DataNote>;
}

/**
 * A lookup stores as many links as the plan reads; only the total covers every
 * link the vendor knows. Shown when the two differ.
 */
export function BacklinksCoverageNote({ scan }: {
  scan: { total_backlinks: number | null; dofollow_count: number | null; nofollow_count: number | null };
}) {
  const { t } = useTranslation();
  const total = scan.total_backlinks ?? 0;
  const read = (scan.dofollow_count ?? 0) + (scan.nofollow_count ?? 0);
  if (read >= total) return null;
  return <DataNote>{t('seo.dataNote.backlinksRead' as TranslationKey, { read: figure(read), total: figure(total) })}</DataNote>;
}

/** The same of a domain's organic keywords: the plan's number of them is read, a thousand at most in one lookup. */
export function KeywordsCoverageNote({ scan }: { scan: { total_keywords: number | null; max_keywords: number } }) {
  const { t } = useTranslation();
  const total = scan.total_keywords ?? 0;
  const read = Math.min(total, scan.max_keywords, 1000);
  if (!(read < total)) return null;
  return <DataNote>{t('seo.dataNote.keywordsRead' as TranslationKey, { read: figure(read), total: figure(total) })}</DataNote>;
}
