/**
 * Tells an operator why their reply did not go out: the channel it was for is
 * switched off, or the plan no longer has it (403 `plugin_paused` /
 * `plan_locked`). Owners and admins get the way to the plugin; everyone else
 * is told whom to ask. The composer keeps what was written.
 *
 * Every composer uses it: the Inbox, the AI guidance composer and the phone.
 */
import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { isWorkspaceAdmin, useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { useTranslation } from '@/i18n';
import { isNativePlatform } from '@/lib/native';
import { toast } from '@/lib/toast';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';

const CHANNEL_STOPPED: readonly string[] = ['plugin_paused', 'plan_locked'];

/**
 * `channel` is the conversation's (`metadata.channel`), which is also its
 * plugin's id. `failed`: what did not happen, when the channel is not to blame.
 */
export function useReplyRefused(channel: string | null | undefined): (error: unknown, failed?: string) => void {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const workspace = useCurrentWorkspace();
  const { data: role } = useWorkspaceRole(workspace?.id);
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(channel ?? ''));

  return useCallback(
    (error: unknown, failed = t('inbox.replyRefused.notSent')) => {
      const kept = t('inbox.replyRefused.kept');
      const code = error instanceof Error ? error.message : '';
      if (!channel || !CHANNEL_STOPPED.includes(code)) {
        toast.error(failed, { description: kept });
        return;
      }
      // The phone shell has no Plugins page to open.
      const opens = !isNativePlatform() && isWorkspaceAdmin(role);
      toast.error(words(code).title, {
        description: `${t('inbox.replyRefused.notSent')} ${kept}${opens ? '' : ` ${t('inbox.replyRefused.askOwner')}`}`,
        duration: 10_000,
        action: opens
          ? { label: t('inbox.replyRefused.openPlugin'), onClick: () => navigate(`/${workspace?.slug}/plugins/${channel}`) }
          : undefined,
      });
    },
    [t, navigate, workspace?.slug, role, channel, words],
  );
}
