/**
 * Sends the browser to Google's or Yahoo's own sign-in page, where a mailbox
 * is connected or connected again. The page it comes back to finishes the
 * connect (useConsentReturn.ts).
 */
import { useEffect, useState, type ReactNode } from 'react';
import { Loader2, Mail } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { startMailboxSignIn } from '@/lib/emailInbox-api';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { mailPluginOf } from './mailboxes';

export function MailboxSignInButton({ workspaceId, pluginId, returnTo, size, variant, disabled = false, children }: {
  workspaceId: string;
  pluginId: string;
  /** 'plugins' for the plugin's page; the Email page otherwise. */
  returnTo?: 'plugins';
  size?: 'sm' | 'lg';
  variant?: 'outline';
  /** A sign-in is being finished already. */
  disabled?: boolean;
  children: ReactNode;
}) {
  const { nameOf } = usePluginNames();
  const { toastError } = usePluginErrors(nameOf(pluginId));
  const [leaving, setLeaving] = useState(false);

  // Back without signing in: the browser may show this page as it was left, still busy.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => event.persisted && setLeaving(false);
    window.addEventListener('pageshow', onShow);
    return () => window.removeEventListener('pageshow', onShow);
  }, []);

  const leave = async () => {
    setLeaving(true);
    try {
      const { url } = await startMailboxSignIn(workspaceId, mailPluginOf(pluginId).mailbox, returnTo);
      window.location.assign(url);
    } catch (error) {
      setLeaving(false);
      toastError(error);
    }
  };

  return (
    <Button type="button" size={size} variant={variant} disabled={leaving || disabled} onClick={() => void leave()}>
      {leaving ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden /> : <Mail className="h-4 w-4" aria-hidden />}
      {children}
    </Button>
  );
}
