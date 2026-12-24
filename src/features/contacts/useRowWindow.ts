import { useCallback, useEffect, useLayoutEffect, useRef, useState, type RefObject } from 'react';

/** A list up to this long is drawn whole. */
export const WHOLE_LIST = 100;
/** Rows drawn and taken away together. */
const CHUNK = 25;
/** A row's height before one was measured. */
const ROW_GUESS = 57;

/** What stands in the table's body: rows `from` (included) to `to` (not), or the room of the ones that are not drawn. */
export type RowPart = { from: number; to: number } | { from: number; space: number };

interface Options {
  count: number;
  /** The table's body: its children are the rows and the spaces, in their order. */
  body: RefObject<HTMLTableSectionElement>;
  /** The row that holds the keyboard's focus (-1: none): it is kept wherever the page is scrolled to. */
  focused: number;
  /** What the columns' widths depend on beside the page's width: a change measures them again. */
  columnsOf: string;
}

/**
 * The rows of a long table near the window. The others are one empty row of
 * their height, so the scroll bar, the wheel and the keyboard go through the
 * whole list. Whichever box scrolls the table: the panel's looks differ.
 *
 * `columns` are the widths the first rows gave the columns; without them a
 * table fits its columns to the rows that are drawn, and they would move
 * under the eye while scrolling.
 */
export function useRowWindow({ count, body, focused, columnsOf }: Options): { parts: RowPart[]; columns: number[] | null } {
  const long = count > WHOLE_LIST;
  const chunks = Math.ceil(count / CHUNK);
  const rowsOf = useCallback((chunk: number) => Math.min(CHUNK, count - chunk * CHUNK), [count]);

  const [near, setNear] = useState({ first: 0, last: 1 });
  /** From one row's top to the next one's, by chunk, once it was drawn. */
  const pitches = useRef(new Map<number, number>());
  /** What a row not drawn yet counts: the first one measured, and no moving mean, which would shift the place of every other row with each draw. */
  const [guess, setGuess] = useState(0);
  /** Between two rows (a look that sets them apart). */
  const gap = useRef(0);
  const heightOf = useCallback(
    (chunk: number) => (pitches.current.get(chunk) ?? (guess || ROW_GUESS)) * rowsOf(chunk),
    [rowsOf, guess],
  );
  /** The chunks that stand in the window, and `margin` screens above and below it. */
  const inWindow = useCallback((margin: number) => {
    const top = body.current?.getBoundingClientRect().top ?? 0;
    const from = -top - margin * window.innerHeight;
    const to = -top + (1 + margin) * window.innerHeight;
    let first = 0;
    let y = 0;
    while (first < chunks - 1 && y + heightOf(first) < from) y += heightOf(first++);
    let last = first;
    y += heightOf(first);
    while (last < chunks - 1 && y < to) y += heightOf(++last);
    return { first, last };
  }, [body, chunks, heightOf]);

  const look = useCallback(() => {
    if (!body.current) return;
    const next = inWindow(1);
    setNear((now) => (now.first === next.first && now.last === next.last ? now : next));
  }, [body, inWindow]);

  const frameOf = useRef(0);
  useEffect(() => {
    if (!long) return;
    const onScroll = () => {
      frameOf.current ||= requestAnimationFrame(() => { frameOf.current = 0; look(); });
    };
    // Captured: whichever box scrolls the table.
    window.addEventListener('scroll', onScroll, { capture: true, passive: true });
    window.addEventListener('resize', onScroll);
    // Another list (a search, a filter) may leave the window elsewhere.
    onScroll();
    return () => {
      cancelAnimationFrame(frameOf.current);
      frameOf.current = 0;
      window.removeEventListener('scroll', onScroll, { capture: true });
      window.removeEventListener('resize', onScroll);
    };
  }, [long, look]);

  const parts: RowPart[] = [];
  if (!long) {
    parts.push({ from: 0, to: count });
  } else {
    const kept = focused >= 0 ? Math.floor(focused / CHUNK) : -1;
    const last = Math.min(near.last, chunks - 1);
    const first = Math.min(near.first, last);
    for (let chunk = 0; chunk < chunks; chunk++) {
      const from = chunk * CHUNK;
      const before = parts[parts.length - 1];
      if ((chunk >= first && chunk <= last) || chunk === kept) {
        if (before && 'to' in before) before.to = from + rowsOf(chunk);
        else parts.push({ from, to: from + rowsOf(chunk) });
      } else if (before && 'space' in before) before.space += heightOf(chunk);
      else parts.push({ from, space: heightOf(chunk) - gap.current });
    }
  }

  const [columns, setColumns] = useState<{ of: string; widths: number[] } | null>(null);
  const widths = long && columns?.of === columnsOf ? columns.widths : null;
  const refitted = useRef('');

  // After every draw of a long list: the heights of what stands there, then
  // whether it still covers the window. It sets something only while a height
  // or a width is not known yet, so it settles.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  useLayoutEffect(() => {
    if (!long || !body.current) return;
    const drawn = Array.from(body.current.children);
    let at = 0;
    for (const part of parts) {
      if ('space' in part) { at += 1; continue; }
      if (drawn.length > at + 1) gap.current = Math.max(0, drawn[at + 1].getBoundingClientRect().top - drawn[at].getBoundingClientRect().bottom);
      for (let row = part.from; row < part.to; row += CHUNK) {
        const rows = Math.min(CHUNK, part.to - row);
        const top = drawn[at]?.getBoundingClientRect().top ?? 0;
        const bottom = drawn[at + rows - 1]?.getBoundingClientRect().bottom ?? 0;
        if (bottom > top) {
          const pitch = (bottom - top + gap.current) / rows;
          pitches.current.set(row / CHUNK, pitch);
          if (!guess) setGuess(pitch);
        }
        at += rows;
      }
    }
    // Rows of another height than guessed (or a shorter list): what is drawn
    // no longer covers the window. In the next frame, never in this one.
    const seen = inWindow(0);
    if ((seen.first < near.first || seen.last > near.last) && !frameOf.current) {
      frameOf.current = requestAnimationFrame(() => { frameOf.current = 0; look(); });
    }

    const table = body.current.closest('table');
    const heads = Array.from(table?.querySelectorAll('thead th') ?? []).map((th) => th.getBoundingClientRect().width).filter((w) => w > 0);
    if (!widths) {
      if (heads.length) setColumns({ of: columnsOf, widths: heads });
      return;
    }
    // A row further down that does not fit its column has them measured again, once for the rows that stand there.
    const here = `${near.first}-${near.last}`;
    if (refitted.current === here) return;
    if (Array.from(body.current.querySelectorAll('td[data-col]')).some((cell) => cell.scrollWidth > cell.clientWidth + 1)) {
      refitted.current = here;
      setColumns(null);
    }
  });

  // The page's width changed (the window, the menu's fold): the widths are its no more.
  useEffect(() => {
    const box = body.current?.closest('table')?.parentElement;
    if (!long || !box || typeof ResizeObserver === 'undefined') return;
    let width = box.clientWidth;
    const seen = new ResizeObserver(() => {
      if (box.clientWidth === width) return;
      width = box.clientWidth;
      refitted.current = '';
      setColumns(null);
    });
    seen.observe(box);
    return () => seen.disconnect();
  }, [long, body]);

  return { parts, columns: widths };
}
