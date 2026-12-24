/**
 * An address the assistant's tools may call: https, on a public host. Checked
 * where one is saved and by a server's test, with the crawler's own check of
 * an address (safeCrawlFetch.ts), which is also the one a call has to pass.
 */
import { assertHopAllowed } from './crawler/safeCrawlFetch.js';

export async function isPublicToolAddress(raw: unknown): Promise<boolean> {
  if (typeof raw !== 'string') return false;
  const url = raw.trim();
  return /^https:\/\//i.test(url) && (await assertHopAllowed(url, { isUrlAllowed: () => true })) === null;
}

/** For an address that may be left out: true when there is none. */
export async function isEmptyOrPublicToolAddress(raw: unknown): Promise<boolean> {
  if (raw === undefined || raw === null || raw === '') return true;
  return isPublicToolAddress(raw);
}
