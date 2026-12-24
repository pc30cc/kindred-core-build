/**
 * Where a WooCommerce shop answers: its approved origin and the folder
 * WordPress is installed in (https://example.com/shop), recorded as the
 * connection's `store_id` when the store was connected. Every call to the
 * plugin's REST routes starts there; the signature never covers the folder.
 *
 * Only ever on the approved origin: a record that says anything else is
 * answered by the origin alone, which is also what a shop at the root of its
 * domain, or one connected by a plugin older than 1.2.7, has recorded.
 */
export function wooStoreBase(approvedOrigin: string, recorded: string | null | undefined): string {
  try {
    const url = new URL(recorded ?? '');
    if (url.origin === new URL(approvedOrigin).origin) return `${approvedOrigin}${url.pathname.replace(/\/+$/, '')}`;
  } catch {
    // not an address: the origin
  }
  return approvedOrigin;
}
