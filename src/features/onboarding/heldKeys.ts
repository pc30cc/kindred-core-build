import type { KeyboardEvent as ReactKeyboardEvent } from 'react';
import { isSearchKey } from '@/lib/shortcuts';

/**
 * A key held down repeats: in the guide's cards its repeats decide nothing
 * (a held Enter or Esc that ended the intro would otherwise answer the card
 * after it, then the one after that). Esc's repeats are dropped where Radix
 * reads Esc (`onEscapeKeyDown`); this takes Enter and Space, before the
 * focused button sees them.
 */
export function dropHeldKeys(e: ReactKeyboardEvent): void {
  if (e.repeat && (e.key === 'Enter' || e.key === ' ')) {
    e.preventDefault();
    e.stopPropagation();
  }
}

/** A key with Ctrl or ⌘ (the panel's shortcuts, such as the search's Ctrl/⌘ K). */
function isShortcut(e: KeyboardEvent): boolean {
  return (e.ctrlKey || e.metaKey) && !e.altKey && e.key.length === 1;
}

/**
 * On the window, first (capture): the panel's own shortcuts wait while the
 * guide is on screen (its search would open over a card, or under the
 * tour). The browser's own (copy, find, reload) still work, but its Ctrl/⌘ K
 * (its search bar), which is the panel's search.
 */
export function holdPanelShortcuts(e: KeyboardEvent): boolean {
  if (!isShortcut(e)) return false;
  e.stopPropagation();
  if (isSearchKey(e)) e.preventDefault();
  return true;
}
