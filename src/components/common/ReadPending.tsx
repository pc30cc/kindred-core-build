import type { ReactNode } from 'react';
import { LoadFailed } from '@/components/inbox/LoadFailed';
import { useTranslation } from '@/i18n';

/**
 * Stands where a read has no answer yet: its skeleton while it is on the way,
 * and a retry when it failed. An empty state says something else ("nothing is
 * connected", "no traffic"), so it waits for an answer:
 *
 *   if (!data) return <ReadPending query={query} skeleton={<SkeletonTable />} />;
 */
export function ReadPending({ query, skeleton, title }: {
  query: { isError: boolean; refetch: () => unknown };
  skeleton: ReactNode;
  title?: string;
}) {
  const { t } = useTranslation();
  if (!query.isError) return <>{skeleton}</>;
  return <LoadFailed title={title ?? t('common.loadFailed')} onRetry={query.refetch} />;
}
