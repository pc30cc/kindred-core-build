/**
 * Why a mailbox that was connected cannot be read now, and the sign-in that
 * puts it right. On the plugin's page and on the Email page.
 */
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { canSetUp } from '../panel';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { Notice } from '../ui';
import { MailboxSignInButton } from './MailboxSignInButton';

export function MailboxProblem({ workspaceId, plugin, returnTo }: {
  workspaceId: string;
  plugin: PluginCatalogItem;
  returnTo?: 'plugins';
}) {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(plugin.id));
  const { title, body, code } = words(plugin.accounts[0]?.problem ?? 'not_connected');
  const able = canSetUp(plugin);

  return (
    <Notice
      tone="warning"
      title={title}
      action={
        able && (
          <MailboxSignInButton workspaceId={workspaceId} pluginId={plugin.id} returnTo={returnTo} size="sm">
            {t('plugins.mailbox.reconnect')}
          </MailboxSignInButton>
        )
      }
    >
      <p>{body}</p>
      <p>{able ? t('plugins.mailbox.reconnectHint') : words(plugin.blockedReason).body}</p>
      {code && <p data-latin-digits className="text-xs">{t('plugins.page.errorCode', { code })}</p>}
    </Notice>
  );
}
