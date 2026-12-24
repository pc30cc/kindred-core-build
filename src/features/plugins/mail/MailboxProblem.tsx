/**
 * Why a mailbox that was connected cannot be read now, or only late, and the
 * sign-in that puts it right. On the plugin's page and on the Email page.
 */
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { cn } from '@/lib/utils';
import { canSetUp } from '../panel';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { Notice } from '../ui';
import { useBlockedReason } from '../useBlockedReason';
import { mailboxTroubleOf } from './mailboxes';
import { MailboxSignInButton } from './MailboxSignInButton';

export function MailboxProblem({ workspaceId, plugin, returnTo, brief = false, finishing }: {
  workspaceId: string;
  plugin: PluginCatalogItem;
  returnTo?: 'plugins';
  /** On a phone only what is wrong and the button: the plugin's page tells the rest. */
  brief?: boolean;
  /** The browser has just come back from a sign-in. */
  finishing: boolean;
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(plugin.id));
  const trouble = mailboxTroubleOf(plugin);
  const { title, body, code } = words(trouble ?? 'not_connected');
  const able = canSetUp(plugin);
  const { reason } = useBlockedReason(plugin, useWorkspacePath()('/billing'));

  return (
    <Notice
      tone="warning"
      title={title}
      action={
        able ? (
          <MailboxSignInButton workspaceId={workspaceId} pluginId={plugin.id} returnTo={returnTo} size="sm" disabled={finishing}>
            {t('plugins.mailbox.reconnect')}
          </MailboxSignInButton>
        ) : reason?.remedy
      }
    >
      <div className={cn('space-y-1.5', brief && able && 'max-md:hidden')}>
        {/* Without one it was disconnected while its emails were open here. */}
        <p>{trouble ? body : t('plugins.mailbox.wasDisconnected')}</p>
        {able && <p>{t('plugins.mailbox.reconnectHint')}</p>}
        {!able && reason && <p>{`${reason.title}. ${reason.body}`}</p>}
        {code && <p data-latin-digits className="text-xs">{t('plugins.page.errorCode', { code })}</p>}
      </div>
    </Notice>
  );
}
