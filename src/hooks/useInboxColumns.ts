/**
 * The Inbox's columns by the room there really is: the page's own width (the
 * menu beside it may be open or a rail) and the widths the person dragged.
 * The thread always keeps enough to read and write in:
 *
 *  - the list gives way first, for as long as the page is that narrow; the
 *    width the person set is kept and comes back with the room;
 *  - where the details beside the thread would leave it less, they are a
 *    drawer over it;
 *  - where even the narrowest list would, list and thread take turns, as on
 *    a phone.
 */
import { useCallback, useEffect, useLayoutEffect, useState } from 'react';

export const MIN_THREAD_WIDTH = 380;
export const MIN_LIST_WIDTH = 260;
export const MIN_DETAILS_WIDTH = 240;
const MAX_LIST_WIDTH = 640;
const MAX_DETAILS_WIDTH = 600;
/** The handle between the thread and the details. */
const DIVIDER_WIDTH = 6;
/** Art keeps its list this narrow up to 1280px. */
const ART_LIST_WIDTH = 320;

const between = (min: number, value: number, max: number) => Math.max(min, Math.min(value, max));
const windowIs = (minWidth: number) => typeof window !== 'undefined' && window.matchMedia(`(min-width: ${minWidth}px)`).matches;

export interface InboxColumnsWanted {
  /** The widths the person set. */
  listWidth: number;
  detailsWidth: number;
  /** The page's width; 0 while it cannot be measured (the window's breakpoints decide then). */
  pageWidth: number;
  windowWidth: number;
  art: boolean;
}

export interface InboxColumns {
  /** The list beside the thread; else they take turns. */
  sideBySide: boolean;
  listWidth: number;
  maxListWidth: number;
  /** The details in a column of their own; else a drawer over the thread. */
  detailsBeside: boolean;
  maxDetailsWidth: number;
}

export function inboxColumns({ listWidth, detailsWidth, pageWidth, windowWidth, art }: InboxColumnsWanted): InboxColumns {
  const wide = windowIs(768);
  const known = pageWidth > 0;
  const sideBySide = wide && (!known || pageWidth >= MIN_LIST_WIDTH + MIN_THREAD_WIDTH);
  const maxListWidth = between(
    MIN_LIST_WIDTH,
    known ? pageWidth - MIN_THREAD_WIDTH : MAX_LIST_WIDTH,
    art && windowWidth < 1280 ? ART_LIST_WIDTH : MAX_LIST_WIDTH,
  );
  const shown = Math.min(listWidth, maxListWidth);
  const left = pageWidth - shown - DIVIDER_WIDTH - MIN_THREAD_WIDTH;
  return {
    sideBySide,
    listWidth: shown,
    maxListWidth,
    detailsBeside: sideBySide && (known ? left >= detailsWidth : windowIs(1024)),
    maxDetailsWidth: known ? between(MIN_DETAILS_WIDTH, left, MAX_DETAILS_WIDTH) : MAX_DETAILS_WIDTH,
  };
}

export function useInboxColumns(wanted: Pick<InboxColumnsWanted, 'listWidth' | 'detailsWidth' | 'art'>) {
  const [page, pageRef] = useState<HTMLElement | null>(null);
  const [room, setRoom] = useState<{ pageWidth: number; windowWidth: number } | null>(null);

  // Before the paint, so no column is drawn in a place it does not keep.
  useLayoutEffect(() => {
    if (!page) return;
    const read = () => {
      const next = { pageWidth: page.clientWidth, windowWidth: window.innerWidth };
      setRoom((now) => (now?.pageWidth === next.pageWidth && now.windowWidth === next.windowWidth ? now : next));
    };
    read();
    window.addEventListener('resize', read);
    const observer = typeof ResizeObserver === 'function' ? new ResizeObserver(read) : null;
    observer?.observe(page);
    return () => {
      window.removeEventListener('resize', read);
      observer?.disconnect();
    };
  }, [page]);

  // The phone's layout starts with the window (Tailwind's `md`), also where nothing is measured.
  const [wide, setWide] = useState(() => windowIs(768));
  useEffect(() => {
    const mq = window.matchMedia('(min-width: 768px)');
    const handler = () => setWide(mq.matches);
    mq.addEventListener('change', handler);
    return () => mq.removeEventListener('change', handler);
  }, []);

  const columns = inboxColumns({ pageWidth: 0, windowWidth: 0, ...room, ...wanted });
  /** How far a point lies from the page's start, in the direction of writing. */
  const fromStart = useCallback((clientX: number, rtl: boolean) => {
    const box = page?.getBoundingClientRect();
    if (!box) return 0;
    return rtl ? box.right - clientX : clientX - box.left;
  }, [page]);

  return {
    ...columns,
    /** The window is wider than a phone's. */
    wide,
    pageRef,
    fromStart,
    /** List and thread take turns; undefined until the page was measured. */
    onePane: !wide ? true : room ? !columns.sideBySide : undefined,
  };
}
