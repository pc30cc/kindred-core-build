/**
 * Gives the keyboard back to the button that opened a dialog. Radix does it
 * for a dialog with a trigger of its own; one that is opened from state left
 * it on the page's body. To be spread on the dialog's content.
 */
import { useMemo, useRef } from 'react';

export function useFocusReturn() {
  const opener = useRef<Element | null>(null);
  return useMemo(
    () => ({
      // Asked before the focus moves into the dialog.
      onOpenAutoFocus: () => {
        opener.current = document.activeElement;
      },
      onCloseAutoFocus: (event: Event) => {
        event.preventDefault();
        if (opener.current instanceof HTMLElement) opener.current.focus();
        // The opener went with what was ended or put right, or is locked now: the header says what became of it.
        if (document.activeElement === document.body) document.querySelector<HTMLElement>('main h1')?.focus({ preventScroll: true });
      },
    }),
    [],
  );
}
