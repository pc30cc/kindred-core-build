/**
 * Asks before a page with unsaved changes is left inside the panel: by a menu
 * item or a link, or by the browser's Back and Forward.
 *
 * Only a move the person makes is held, and only one to another page: a
 * redirect of the panel's own (`replace`: a session that ended, a lost access)
 * and a change of the same page's address pass. A sign-out by hand asks here
 * too (`askFirst`). Back has already moved the address
 * when the page hears of it, so the address is put back first and the move is
 * made again when the person chooses to leave.
 *
 * The question does not lock the page: a call that rings or is on stays above
 * it and can be answered, and touching anything else means staying.
 */
import { useContext, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { UNSAFE_NavigationContext as NavigationContext, parsePath, useLocation, type Navigator, type To } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import {
  Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogPortal, DialogTitle,
} from '@/components/ui/dialog';
import { useTranslation } from '@/i18n';
import { answerWith, hasUnsavedChanges } from './unsavedChanges';

/** Where the router says an entry of the browser's history lies. */
const indexOf = (state: unknown): number | null => {
  const idx = (state as { idx?: unknown } | null)?.idx;
  return typeof idx === 'number' ? idx : null;
};

export function UnsavedChangesGate({ children }: { children: ReactNode }) {
  const { t, dir } = useTranslation();
  const router = useContext(NavigationContext);
  const location = useLocation();
  /** The move that waits for the answer. */
  const [leave, setLeave] = useState<(() => void) | null>(null);
  const shown = useRef({ pathname: location.pathname, index: null as number | null });

  useLayoutEffect(() => {
    shown.current = { pathname: location.pathname, index: indexOf(window.history.state) };
  }, [location]);
  useEffect(() => {
    answerWith((go) => setLeave(() => go));
    return () => answerWith(null);
  }, []);
  // Another page is on the screen: there is nothing left to ask.
  useEffect(() => setLeave(null), [location.pathname]);

  const guarded = useMemo(() => {
    const push: Navigator['push'] = (to: To, state, options) => {
      const pathname = typeof to === 'string' ? parsePath(to).pathname : to.pathname;
      const go = () => router.navigator.push(to, state, options);
      if (hasUnsavedChanges() && pathname && pathname !== shown.current.pathname) setLeave(() => go);
      else go();
    };
    // The router's own navigator, with this one method in front of its own.
    const navigator = Object.create(router.navigator, { push: { value: push } }) as Navigator;
    return { ...router, navigator };
  }, [router]);

  useLayoutEffect(() => {
    let puttingBack = false;
    let leaving = false;
    const onPop = (e: PopStateEvent) => {
      if (puttingBack) {
        puttingBack = false;
        e.stopImmediatePropagation();
        return;
      }
      if (leaving) {
        leaving = false;
        return;
      }
      const here = shown.current.index;
      const next = indexOf(e.state);
      if (!hasUnsavedChanges() || window.location.pathname === shown.current.pathname) return;
      if (here === null || next === null || here === next) return;
      e.stopImmediatePropagation();
      puttingBack = true;
      window.history.go(here - next);
      setLeave(() => () => {
        leaving = true;
        window.history.go(next - here);
      });
    };
    // Before the router's own listener.
    window.addEventListener('popstate', onPop, true);
    return () => window.removeEventListener('popstate', onPop, true);
  }, []);

  const stay = () => setLeave(null);

  return (
    <NavigationContext.Provider value={guarded}>
      {children}
      <Dialog open={!!leave} modal={false} onOpenChange={(open) => { if (!open) stay(); }}>
        <DialogPortal>
          <div aria-hidden data-slot="dialog-overlay" className="fixed inset-0 z-50 bg-black/80" />
        </DialogPortal>
        <DialogContent
          role="alertdialog"
          dir={dir}
          className="sm:max-w-md"
          data-testid="unsaved-changes"
          // A menu that closes as it navigates gives the focus back to its button: that is no answer.
          onFocusOutside={(e) => e.preventDefault()}
        >
          <DialogHeader>
            <DialogTitle>{t('common.unsavedTitle')}</DialogTitle>
            <DialogDescription>{t('common.unsavedBody')}</DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button variant="outline" onClick={stay}>{t('common.unsavedStay')}</Button>
            <Button variant="destructive" onClick={() => { stay(); leave?.(); }}>{t('common.unsavedLeave')}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </NavigationContext.Provider>
  );
}
