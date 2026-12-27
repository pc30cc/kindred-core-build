/**
 * From a text's own screen to its translations. Nothing while the widget
 * speaks one language, while it is not known, and for whoever may not edit
 * these texts; without the plan the link is there with a lock (the page then
 * says what the plan lacks), or, while no plan on sale has translations, plain
 * and only where some are stored. Without `kind`: the page itself.
 */
import { Languages, Lock } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { useCurrentWorkspace, useWorkspacePath } from '@/hooks/useWorkspace';
import { useContentTranslationsOverview } from '@/hooks/useContentTranslations';
import { useKeysOnSale } from '@/hooks/useKeysOnSale';
import { cn } from '@/lib/utils';
import { CONTENT_TRANSLATION_KEY, type ContentKindId } from '../../../shared/contentTranslation';
import { hasTranslations } from './words';

interface Props {
  kind?: ContentKindId;
  item?: string;
  field?: string;
  className?: string;
}

/** The overview reads every kind of text: a settings page with several links asks once in a while. */
const STALE_MS = 60_000;

export function TranslateLink({ kind, item, field, className }: Props) {
  const { t } = useTranslation();
  const workspace = useCurrentWorkspace();
  const wsPath = useWorkspacePath();
  const { data } = useContentTranslationsOverview(workspace?.id, { staleTime: STALE_MS });
  const several = !!data?.ready && data.languages.length > 1;
  const onSale = useKeysOnSale(several && !data.allowed ? [CONTENT_TRANSLATION_KEY] : []).length > 0;
  if (!several) return null;
  const kinds = kind ? data.kinds.filter((one) => one.id === kind) : data.kinds;
  if (!kinds.length || !data.allowed && !onSale && !hasTranslations(kinds)) return null;

  // Of the kind, or of all: which text it is, the page shows. A link to one field says nothing it does not know.
  const outdated = item || field ? 0 : kinds.reduce((n, one) => n + Object.values(one.counts).reduce((sum, counts) => sum + (counts.outdated ?? 0), 0), 0);
  const query = new URLSearchParams(Object.entries({ kind, item, field }).filter((entry): entry is [string, string] => !!entry[1])).toString();
  const locked = !data.allowed && onSale;
  const Icon = locked ? Lock : Languages;
  return (
    <Link
      to={wsPath(`/translations${query ? `?${query}` : ''}`)}
      data-translate-link={kind ?? 'all'}
      aria-label={locked ? t('contentTranslation.page.linkLocked') : undefined}
      title={locked ? t('contentTranslation.page.linkLocked') : undefined}
      className={cn(
        'inline-flex min-h-6 w-fit items-center gap-1.5 rounded text-[11px] font-medium text-primary underline-offset-4 hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring',
        !data.allowed && 'text-muted-foreground', className,
      )}
    >
      <Icon className="h-3.5 w-3.5 shrink-0" aria-hidden />
      <span>{t('contentTranslation.page.link')}</span>
      {data.allowed && outdated > 0 && <span className="text-warning" data-outdated={outdated}>· {t('contentTranslation.page.outdated', { count: outdated })}</span>}
    </Link>
  );
}
