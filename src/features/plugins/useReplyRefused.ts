/**
 * Tells an operator why their reply did not go out: the channel it was for is
 * switched off, or the plan no longer has it (403 `plugin_paused` /
 * `plan_locked`). Owners and admins get the way to the plugin; everyone else
 * is told whom to ask.
 *
 * Every message box uses it, through src/components/inbox/replyBox.ts.
 */
import { useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import { useCurrentWorkspace } from '@/hooks/useWorkspace';
import { isWorkspaceAdmin, useWorkspaceRole } from '@/hooks/useWorkspaceRole';
import { useTranslation } from '@/i18n';
import { isNativePlatform } from '@/lib/native';
import { toast } from '@/lib/toast';
import { usePluginNames } from './pluginNames';

const CHANNEL_STOPPED = ['plugin_paused', 'plan_locked'] as const;

/** Time to read it, and at the top: at the bottom it would lie over the Send button it speaks of. */
export const REFUSED_TOAST = {
  duration: 10_000,
  position: 'top-center',
  style: { marginTop: 'env(safe-area-inset-top)' },
} as const;

interface Refusal {
  /** The conversation's (`metadata.channel`), which is also its plugin's id. */
  channel: string | null | undefined;
  /** What did not happen, as a sentence. */
  notSent: string;
  /** What to call it when the channel is not to blame; else `notSent`. */
  failed?: string;
  /** Where what was written is now; empty when nothing was. */
  kept: string;
  /** The way to the conversation, when it is not the one on screen. */
  open?: () => void;
}

/** The way to a plugin's page, for who can open it: owners and admins, and nobody in the phone shell, which has no Plugins page. */
export function usePluginPage(): (id: string) => string | null {
  const workspace = useCurrentWorkspace();
  const { data: role } = useWorkspaceRole(workspace?.id);
  return useCallback(
    (id) => (workspace && isWorkspaceAdmin(role) && !isNativePlatform() ? `/${workspace.slug}/plugins/${id}` : null),
    [workspace, role],
  );
}

export function useReplyRefused(): (error: unknown, refusal: Refusal) => void {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const pageOf = usePluginPage();
  const { nameOf } = usePluginNames();

  return useCallback(
    (error, { channel, notSent, failed = notSent, kept, open }) => {
      const code = error instanceof Error ? error.message : '';
      const stopped = channel ? CHANNEL_STOPPED.find((one) => one === code) : undefined;
      const page = stopped ? pageOf(channel) : null;
      const said = stopped ? [notSent, kept, !page && t('inbox.replyRefused.askOwner')] : [kept];

      toast.error(stopped ? t(`plugins.errors.${stopped}.title`, { provider: nameOf(channel) }) : failed, {
        description: said.filter(Boolean).join(' ') || undefined,
        ...REFUSED_TOAST,
        action: page
          ? { label: t('inbox.replyRefused.openPlugin'), onClick: () => navigate(page) }
          : open && { label: t('inbox.replyRefused.openConversation'), onClick: open },
      });
    },
    [t, navigate, pageOf, nameOf],
  );
}
