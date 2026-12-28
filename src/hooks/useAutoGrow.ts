/**
 * A message box as tall as what is written in it, up to its own max-height,
 * where it starts to scroll. Without it a `rows={1}` box stays one line, and
 * a longer draft shows it and the top half of the next.
 *
 * It follows the ELEMENT, as useStickToBottom does: the box can come after
 * its text (a draft that was kept), and be another one later.
 */
import { useEffect, useLayoutEffect, useState, type RefObject } from 'react';

function fit(box: HTMLTextAreaElement): void {
  // Measured flat, its row held as it is: given the room for a moment, the
  // thread above would lose its place. No scrollbar takes a letter's room.
  const row = box.parentElement!;
  const held = row.style.minHeight;
  row.style.minHeight = `${row.offsetHeight}px`;
  box.style.overflowY = 'hidden';
  box.style.height = '0';
  box.style.height = `${box.scrollHeight}px`;
  box.style.overflowY = '';
  row.style.minHeight = held;
}

export function useAutoGrow(boxRef: RefObject<HTMLTextAreaElement | null>, text: string): void {
  const [box, setBox] = useState<HTMLTextAreaElement | null>(null);

  // After every commit, before the paint; only when the element changed: the
  // same state again can still ask for another render, and that for the next.
  // eslint-disable-next-line react-hooks/exhaustive-deps -- a ref's element changes without telling
  useLayoutEffect(() => { if (boxRef.current !== box) setBox(boxRef.current); });

  useLayoutEffect(() => { if (box) fit(box); }, [box, text]);

  // The same words take more lines in a narrower box: the window, a button beside it.
  useEffect(() => {
    if (!box || typeof ResizeObserver !== 'function') return;
    let width = box.clientWidth;
    const observer = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      fit(box);
    });
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);
}
