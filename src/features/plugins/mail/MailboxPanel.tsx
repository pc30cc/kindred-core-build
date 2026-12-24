/**
 * How Gmail and Yahoo Mail are connected to the workspace, and the connected
 * mailbox itself. Nothing is typed here: the mailbox is connected on the
 * provider's own sign-in page (MailboxSignInButton.tsx).
 *
 * A mailbox that is switched off or stopped by the plan is the page's to say
 * (PluginStateNotice.tsx); one that broke, or whose new email comes late, is
 * said here, beside its remedy.
 */
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { useMutation } from '@tanstack/react-query';
import { Inbox, Mail, Unplug } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Panel, SectionHeading } from '@/features/calls/callCenterUi';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import { clearWorkspaceEmailCache } from '@/lib/emailCache';
import { disconnectMailbox } from '@/lib/emailInbox-api';
import { toast } from '@/lib/toast';
import type { PluginAccount } from '../../../../shared/plugins/state';
import { GuideList } from '../GuideText';
import type { PluginPanelProps } from '../panel';
import { usePluginErrors } from '../pluginErrors';
import { usePluginNames } from '../pluginNames';
import { SetupGuide } from '../SetupGuide';
import { ConfirmDialog, EndingButton, FactList, Notice, StateChip } from '../ui';
import { mailboxTroubleOf, mailPluginOf } from './mailboxes';
import { MailboxProblem } from './MailboxProblem';
import { MailboxSignInButton } from './MailboxSignInButton';

export function MailboxPanel(props: PluginPanelProps) {
  const { workspaceId, plugin, canSetUp, finishing } = props;
  const { t } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(plugin.id));
  const [account] = plugin.accounts;

  if (account) return <ConnectedMailbox {...props} account={account} />;

  if (!canSetUp) {
    const { title, body } = words(plugin.blockedReason);
    return (
      <Notice tone="neutral" title={title}>
        <p>{body}</p>
      </Notice>
    );
  }

  const { id } = mailPluginOf(plugin.id);
  return (
    <SetupGuide
      pluginId={id}
      slots={{
        connect: (
          <div className="space-y-4">
            <GuideList items={[t(`plugins.${id}.beforeConnect.mailbox`), t(`plugins.${id}.beforeConnect.permissions`)]} />
            <MailboxSignInButton workspaceId={workspaceId} pluginId={id} returnTo="plugins" disabled={finishing}>
              {t(`plugins.${id}.connect`)}
            </MailboxSignInButton>
          </div>
        ),
      }}
    />
  );
}

function ConnectedMailbox({ workspaceId, plugin, account, finishing, onChanged }: PluginPanelProps & { account: PluginAccount }) {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const { nameOf } = usePluginNames();
  const name = nameOf(plugin.id);
  const { toastError } = usePluginErrors(name);
  const { id, mailbox } = mailPluginOf(plugin.id);
  const [asking, setAsking] = useState(false);
  // Off already, or stopped by the plan: there is no switch to turn off.
  const running = plugin.state === 'active' || plugin.state === 'attention';

  const disconnect = useMutation({
    // Without a connection it fails at once, and is not carried out by itself long after.
    networkMode: 'always',
    mutationFn: () => disconnectMailbox(workspaceId, mailbox),
    onSuccess: () => {
      // What this browser kept of the mailbox goes with it.
      void clearWorkspaceEmailCache(workspaceId);
      toast.success(t('plugins.mailbox.disconnected', { name }));
    },
    onError: toastError,
    onSettled: async () => {
      await onChanged();
      setAsking(false);
    },
  });

  return (
    <div className="space-y-4">
      {mailboxTroubleOf(plugin) && <MailboxProblem workspaceId={workspaceId} plugin={plugin} returnTo="plugins" finishing={finishing} />}
      <Panel className="space-y-5 sm:p-5">
        <SectionHeading icon={Mail} title={t('plugins.section.connection')} action={<StateChip state={plugin.state} />} />
        <FactList
          facts={[
            !!account.label && { label: t('plugins.page.account'), value: account.label, code: true },
            !!account.connectedAt && { label: t('plugins.page.connectedAt'), value: formatDateTime(account.connectedAt) },
            // Gmail is read live and tells no time of its own.
            !!account.lastActivityAt && { label: t('plugins.page.lastActivity'), value: formatDateTime(account.lastActivityAt) },
          ]}
        />
        <div className="flex flex-wrap items-center gap-2">
          {plugin.state === 'active' && (
            <Button asChild size="sm">
              <Link to={wsPath('/email')}>
                <Inbox className="h-4 w-4" aria-hidden />
                {t('plugins.mailbox.openInbox')}
              </Link>
            </Button>
          )}
          <EndingButton size="sm" onClick={() => setAsking(true)}>
            <Unplug className="h-4 w-4" aria-hidden />
            {t('plugins.mailbox.disconnect')}
          </EndingButton>
        </div>
      </Panel>
      <ConfirmDialog
        open={asking}
        onOpenChange={setAsking}
        title={t('plugins.mailbox.disconnectTitle', { name })}
        description={`${t('plugins.mailbox.disconnectBody')}${running ? ` ${t('plugins.mailbox.switchOffInstead')}` : ''}`}
        confirmLabel={t('plugins.mailbox.disconnect')}
        cancelLabel={t('plugins.mailbox.cancel')}
        destructive
        busy={disconnect.isPending}
        onConfirm={() => disconnect.mutate()}
      >
        <GuideList
          items={[
            t(`plugins.${id}.afterDisconnect.stops`),
            t(`plugins.${id}.afterDisconnect.access`),
            t(`plugins.${id}.afterDisconnect.kept`),
          ]}
        />
      </ConfirmDialog>
    </div>
  );
}
