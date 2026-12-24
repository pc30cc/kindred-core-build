import type { ReactElement } from 'react';
import { LoadFailed } from '@/components/inbox/LoadFailed';

interface Read { data: unknown; isError: boolean; refetch: () => unknown }

/**
 * What stands in for a page whose reads (its data, its plan limits) are not
 * all there: a retry when one failed, the skeleton while one is on its way,
 * null once the page can be drawn. "Not on your plan" and "nothing yet" are
 * said only of what was read.
 */
export function unread(reads: Read[], failedTitle: string, skeleton: ReactElement): ReactElement | null {
  const failed = reads.filter((r) => r.isError && r.data === undefined);
  if (failed.length > 0) return <LoadFailed title={failedTitle} onRetry={() => Promise.all(failed.map((r) => r.refetch()))} />;
  return reads.some((r) => r.data === undefined) ? skeleton : null;
}
