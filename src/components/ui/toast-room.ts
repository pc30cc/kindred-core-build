import { useCallback, useRef } from "react";

/** A measure the two kinds of toasts are placed by (toast-place.tsx), on the page's root. */
export function setToastVar(name: string, value: number): void {
  const { style } = document.documentElement;
  if (value > 0) style.setProperty(name, `${Math.round(value)}px`);
  else style.removeProperty(name);
}

/** The ref of the first kind's viewport: the room it takes while it shows something. */
export function useToastRoom(): (viewport: HTMLElement | null) => void {
  const observer = useRef<ResizeObserver | null>(null);
  return useCallback((viewport: HTMLElement | null) => {
    observer.current?.disconnect();
    observer.current = null;
    if (!viewport || typeof ResizeObserver !== "function") return;
    // Its padding stays when it is empty, so its toasts are what counts.
    observer.current = new ResizeObserver(() => setToastVar("--toast-room", viewport.childElementCount ? viewport.offsetHeight : 0));
    observer.current.observe(viewport);
  }, []);
}
