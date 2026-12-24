/** The end of a sign-in at Google or Yahoo that comes back to the Email page. */
import { useCallback, useState } from 'react';
import { pluginIdOfMailbox } from '@/features/plugins/mail/mailboxes';
import { usePluginNames } from '@/features/plugins/pluginNames';
import { useConsentReturn, type ConsentOutcome } from '@/features/plugins/useConsentReturn';
import { useRefreshPlugins } from '@/features/plugins/usePlugins';
import { useTranslation } from '@/i18n';
import { toast } from '@/lib/toast';

export interface MailboxSignIn {
  /** The plugin whose mailbox is being connected right now. */
  finishing: string | null;
  /** It stays until it is tried again: a toast is gone before it is read. */
  refused: { pluginId: string; error: unknown } | null;
}

export function useMailboxSignIn(workspaceId: string | undefined): MailboxSignIn {
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const refresh = useRefreshPlugins(workspaceId);
  const [refused, setRefused] = useState<MailboxSignIn['refused']>(null);
  const onConsent = useCallback(
    ({ provider, error }: ConsentOutcome) => {
      const pluginId = pluginIdOfMailbox(provider);
      setRefused(error === null ? null : { pluginId, error });
      if (error === null) toast.success(t('plugins.page.connected', { name: nameOf(pluginId) }));
      return refresh();
    },
    [refresh, nameOf, t],
  );
  const finishing = useConsentReturn(onConsent);
  return { finishing: finishing && pluginIdOfMailbox(finishing), refused };
}
