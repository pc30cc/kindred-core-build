/**
 * Asks before unsaved changes are left behind: when the tab is closed, and
 * at every link of the panel that leads to another page. The router
 * (BrowserRouter) has no blocker of its own, so the click is held back before
 * the link sees it. Other sections of this page keep the draft, and are not
 * asked about.
 */
import { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { ConfirmDialog } from '../ui';

/** The page of the panel a click would open here, instead of this one. */
function pageOpenedBy(event: MouseEvent): string | null {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return null;
  const to = new URL(link.href, window.location.href);
  if (to.origin !== window.location.origin || to.pathname === window.location.pathname) return null;
  return to.pathname + to.search + to.hash;
}

export function LeaveGuard({ onLeave }: { onLeave: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [to, setTo] = useState<string | null>(null);

  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    const onClick = (event: MouseEvent) => {
      const page = pageOpenedBy(event);
      if (!page) return;
      event.preventDefault();
      event.stopPropagation();
      setTo(page);
    };
    window.addEventListener('beforeunload', onUnload);
    document.addEventListener('click', onClick, true);
    return () => {
      window.removeEventListener('beforeunload', onUnload);
      document.removeEventListener('click', onClick, true);
    };
  }, []);

  return (
    <ConfirmDialog
      open={to !== null}
      onOpenChange={(open) => !open && setTo(null)}
      title={t('plugins.messenger.leave.title')}
      description={t('plugins.messenger.leave.body')}
      confirmLabel={t('plugins.messenger.leave.leave')}
      cancelLabel={t('plugins.messenger.leave.stay')}
      destructive
      onConfirm={() => {
        onLeave();
        navigate(to!);
      }}
    />
  );
}
