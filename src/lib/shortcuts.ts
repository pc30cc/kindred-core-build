/**
 * The K key of the panel's search shortcut (Ctrl/⌘ K). A layout that writes
 * another alphabet reports its own letter in `key` (Persian: ن), so there the
 * physical key decides; a Latin layout goes by its letter, wherever it is.
 * Some browsers send a keydown without a `key` (autofill).
 */
export function isSearchKey(e: Pick<KeyboardEvent, 'key' | 'code'>): boolean {
  const key = (e.key ?? '').toLowerCase();
  return key === 'k' || (e.code === 'KeyK' && !/^[a-z]$/.test(key));
}
