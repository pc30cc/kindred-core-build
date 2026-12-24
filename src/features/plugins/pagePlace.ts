/**
 * Where a page of the section stands when it opens. The panel's pages scroll
 * inside the layout's <main>, which the router leaves as it is: a plugin
 * opened from far down the list showed its middle, and the list, on the way
 * back, whatever place the plugin's page had stood at.
 */
import { useEffect, useLayoutEffect, useRef, type RefObject } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';

type Page = RefObject<HTMLElement>;

const mainOf = (page: Page) => page.current?.closest('main') ?? null;

function toTop(page: Page) {
  const main = mainOf(page);
  if (main) main.scrollTop = 0;
}

/** Carried by a link back to the list, which then opens where it was left. */
export const BACK_TO_LIST = { backToList: true };

/** Where the list stood when it was left, and in which entry of the history. */
let left: { entry: string; top: number } | null = null;

/** The list opens at its top, or where it was left for whoever comes back to it. */
export function useListPlace(page: Page, drawn: boolean) {
  const { key: entry, state } = useLocation();
  const wentBack = useNavigationType() === 'POP';
  const linkedBack = (state as Partial<typeof BACK_TO_LIST> | null)?.backToList === true;

  useLayoutEffect(() => {
    const main = mainOf(page);
    if (!drawn || !main) return;
    const returned = !!left && (wentBack ? left.entry === entry : linkedBack);
    main.scrollTop = returned ? left.top : 0;
    return () => {
      left = { entry, top: main.scrollTop };
    };
  }, [page, drawn, entry, wentBack, linkedBack]);
}

/**
 * A plugin's page opens at its top. So does its other face: connecting and
 * disconnecting draw everything under the header anew, and what became of it
 * is said in the header, which then has the keyboard too.
 */
export function usePluginPlace(page: Page, pluginId: string, connected: boolean | undefined) {
  const was = useRef(connected);

  useLayoutEffect(() => toTop(page), [page, pluginId]);

  useEffect(() => {
    const changed = was.current !== undefined && connected !== undefined && was.current !== connected;
    was.current = connected;
    if (!changed) return;
    toTop(page);
    page.current?.querySelector('h1')?.focus({ preventScroll: true });
  }, [page, connected]);
}
