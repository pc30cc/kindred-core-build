/**
 * Where the panel's toasts stand. There are two kinds (toast.tsx, sonner.tsx),
 * both in the top corner, and two rules:
 *
 *  - on a phone they start below the header of what is open, so its Back, its
 *    name and its buttons stay in reach: `<ToastsBelow />` marks the end of a
 *    header, and the lowest one on screen counts (`--toast-top`);
 *  - while the first kind shows something, the second starts under it
 *    (`--toast-room`, from the first one's own height: toast-room.ts).
 */
import { useEffect, useRef } from "react";
import { setToastVar } from "@/components/ui/toast-room";

/** The panel's phone layout ends here (useIsMobile, Tailwind's `md`). */
const PHONE = "(max-width: 767px)";

const marks = new Set<HTMLElement>();

function place(): void {
  let top = 0;
  if (window.matchMedia(PHONE).matches) {
    for (const mark of marks) {
      const box = mark.getBoundingClientRect();
      // Without a width it is not on screen (the list behind an open thread).
      if (box.width > 0) top = Math.max(top, box.bottom);
    }
  }
  setToastVar("--toast-top", top);
}

/** The end of a header the toasts may not cover on a phone: right after it, in its column. */
export function ToastsBelow() {
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const mark = ref.current;
    if (!mark) return;
    marks.add(mark);
    place();
    // Its own width tells when it is hidden or shown; the header's height,
    // and its column's, when it moves.
    const observer = typeof ResizeObserver === "function" ? new ResizeObserver(place) : null;
    for (const el of [mark, mark.previousElementSibling, mark.parentElement]) if (el) observer?.observe(el);
    window.addEventListener("resize", place);
    return () => {
      marks.delete(mark);
      observer?.disconnect();
      window.removeEventListener("resize", place);
      place();
    };
  }, []);
  return <div ref={ref} aria-hidden data-toasts-below="" className="h-0 w-full shrink-0" />;
}
