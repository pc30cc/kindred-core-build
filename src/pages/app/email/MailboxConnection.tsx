/**
 * The mailbox plugins on the Email page: what it shows while no mailbox can
 * be opened, why one that was open closed, and how a sign-in that began here
 * ended. Connected, switched off, out of the plan: the plugins' catalogue
 * says it, the same here as in Plugins.
 */
import type { ReactNode } from 'react';
import { Mail } from 'lucide-react';
import { MailboxProblem } from '@/features/plugins/mail/MailboxProblem';
import { MailboxSignInButton } from '@/features/plugins/mail/MailboxSignInButton';
import { mailboxTroubleOf, mailPluginOf } from '@/features/plugins/mail/mailboxes';
import { RefusalNotice } from '@/features/plugins/messaging/RefusalNotice';
import { canSetUp } from '@/features/plugins/panel';
import { usePluginErrors } from '@/features/plugins/pluginErrors';
import { usePluginNames } from '@/features/plugins/pluginNames';
import { PluginStateNotice } from '@/features/plugins/PluginStateNotice';
import { Notice } from '@/features/plugins/ui';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { isPluginConnected } from '../../../../shared/plugins/state';
import type { MailboxSignIn } from './useMailboxSignIn';

/** Why a mailbox cannot be opened, or shows new email late, with what puts it right. */
export function MailboxNotice({ workspaceId, plugin, brief, signingIn }: {
  workspaceId: string;
  plugin: PluginCatalogItem;
  /** It stands above emails that can be read. */
  brief?: boolean;
  signingIn: boolean;
}) {
  const wsPath = useWorkspacePath();
  // Its access was withdrawn, or it was disconnected: a new sign-in opens it again.
  if (mailboxTroubleOf(plugin) || (!isPluginConnected(plugin.state) && canSetUp(plugin))) {
    return <MailboxProblem workspaceId={workspaceId} plugin={plugin} brief={brief} finishing={signingIn} />;
  }
  return <PluginStateNotice plugin={plugin} workspaceId={workspaceId} billingPath={wsPath('/billing')} onOpenConnection={null} />;
}

/** No mailbox can be opened: connect one, or read why the connected one stands still. */
export function ConnectMailbox({ workspaceId, plugins, signingIn, note }: {
  workspaceId: string;
  /** The mailbox plugins this workspace is offered or has. */
  plugins: readonly PluginCatalogItem[];
  signingIn: boolean;
  note?: ReactNode;
}) {
  const { t } = useTranslation();
  const connected = plugins.filter((plugin) => isPluginConnected(plugin.state));
  // Beside one that lost its access another can be connected in its place.
  const lost = connected.length > 0 && connected.every((plugin) => plugin.state === 'attention' && mailboxTroubleOf(plugin));
  const connectable = connected.length && !lost ? [] : plugins.filter((plugin) => !connected.includes(plugin) && canSetUp(plugin));
  // With nothing connected and nothing to connect, each reason is said once.
  const notices = connected.length || connectable.length
    ? connected
    : plugins.filter(({ blockedReason }, index) => plugins.findIndex((plugin) => plugin.blockedReason === blockedReason) === index);

  return (
    <div className="flex min-h-0 flex-1 overflow-y-auto p-4 sm:p-8">
      <div data-email="connect" className="m-auto flex w-full max-w-xl flex-col items-center gap-4 text-center">
        <div data-email="connect-icon" className="flex h-16 w-16 items-center justify-center rounded-2xl bg-primary/10 text-primary">
          <Mail className="h-8 w-8" aria-hidden />
        </div>
        {!connected.length && (
          <div className="max-w-md space-y-1.5">
            <h2 className="text-lg font-semibold text-foreground">{t('emailInbox.connectTitle')}</h2>
            <p className="text-sm leading-relaxed text-muted-foreground">
              {t(plugins.length ? 'emailInbox.connectDescription' : 'emailInbox.connectUnavailable')}
            </p>
          </div>
        )}
        {notices.length > 0 && (
          <div className="w-full space-y-3 text-start">
            {notices.map((plugin) => <MailboxNotice key={plugin.id} workspaceId={workspaceId} plugin={plugin} signingIn={signingIn} />)}
          </div>
        )}
        {note}
        {!signingIn && connectable.length > 0 && (
          <div className="flex flex-wrap items-center justify-center gap-2">
            {connectable.map(({ id }, index) => (
              <MailboxSignInButton key={id} workspaceId={workspaceId} pluginId={id} size="lg" variant={index || lost ? 'outline' : undefined}>
                {t(`plugins.${mailPluginOf(id).id}.connect`)}
              </MailboxSignInButton>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

/** What became of the sign-in the browser came back from, in words; nothing when there was none. */
export function MailboxSignInNotice({ finishing, refused }: MailboxSignIn) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(refused?.pluginId ?? ''));
  if (!finishing && !refused) return null;
  return (
    <div className="shrink-0 px-4 pt-4">
      {finishing ? (
        <Notice tone="info" busy title={t('plugins.page.connecting', { name: nameOf(finishing) })} />
      ) : (
        <RefusalNotice refusal={words(refused.error)} />
      )}
    </div>
  );
}
