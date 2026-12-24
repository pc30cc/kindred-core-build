/**
 * Asks before unsaved changes of a messenger are left behind: when the tab is
 * closed, and at every link of the panel that leads to another page (the
 * click is held back before the link sees it). The browser's Back and a
 * sign-out are asked about by the panel's own gate (UnsavedChangesGate). Other sections of this page keep the draft, and
 * are not asked about. A save on its way goes on when the page is left, and
 * says how it ended wherever one is by then: only closing the tab cuts it off.
 */
import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { useUnsavedChanges } from '@/features/unsaved/unsavedChanges';
import { ConfirmDialog } from '../ui';
import { useUnsavedDrafts } from './useDraft';

/** The link of the panel this click would open here, instead of this page. */
function linkAway(event: MouseEvent): HTMLAnchorElement | null {
  if (event.defaultPrevented || event.button !== 0 || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return null;
  const link = event.target instanceof Element ? event.target.closest<HTMLAnchorElement>('a[href]') : null;
  if (!link || (link.target && link.target !== '_self') || link.hasAttribute('download')) return null;
  return link.origin === window.location.origin && link.pathname !== window.location.pathname ? link : null;
}

/** For a messenger's page, whatever section of it is open. */
export function UnsavedGuard({ workspaceId, provider }: { workspaceId: string; provider: string }) {
  const { unsaved, saving, discardAll } = useUnsavedDrafts(workspaceId, provider);
  const letGo = useUnsavedChanges(unsaved);
  const leave = () => {
    letGo();
    discardAll();
  };
  return unsaved || saving ? <LeaveGuard unsaved={unsaved} onLeave={leave} /> : null;
}

function LeaveGuard({ unsaved, onLeave }: { unsaved: boolean; onLeave: () => void }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [link, setLink] = useState<HTMLAnchorElement | null>(null);
  const leaving = useRef(false);

  useEffect(() => {
    const onUnload = (event: BeforeUnloadEvent) => {
      if (leaving.current) return;
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  useEffect(() => {
    if (!unsaved) return;
    const onClick = (event: MouseEvent) => {
      const away = leaving.current ? null : linkAway(event);
      if (!away) return;
      event.preventDefault();
      event.stopPropagation();
      setLink(away);
    };
    document.addEventListener('click', onClick, true);
    return () => document.removeEventListener('click', onClick, true);
  }, [unsaved]);

  return (
    <ConfirmDialog
      open={link !== null}
      onOpenChange={(open) => !open && setLink(null)}
      title={t('plugins.messenger.leave.title')}
      description={t('plugins.messenger.leave.body')}
      confirmLabel={t('plugins.messenger.leave.leave')}
      cancelLabel={t('plugins.messenger.leave.stay')}
      destructive
      onConfirm={() => {
        leaving.current = true;
        onLeave();
        // The link itself is followed, because it may do more than its address says: "All plugins"
        // opens the list where it was left. One in a menu may be gone with the menu.
        if (link.isConnected) link.click();
        else navigate(link.pathname + link.search + link.hash);
      }}
    />
  );
}
