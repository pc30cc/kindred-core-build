/**
 * What became of a reply on its channel (Telegram, Bale, WhatsApp, Instagram,
 * X). The bubble alone looks sent whatever the channel answered, so:
 *
 *   · `ChannelDeliveryFailed`: under a bubble the channel did not take, with
 *     the reason in words (shared/channels/deliveryFailure.ts). Nothing under
 *     one still on its way. `NotDeliveredLine` is the same line in the
 *     conversation's row of the list.
 *   · `ChannelOffNotice`: above the composer while the conversation's channel
 *     is not connected, with the way to its settings for those who may open
 *     them.
 */
import { CircleAlert, Unplug } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { isWorkspaceAdmin, type WorkspaceRole } from '@/hooks/useWorkspaceRole';
import { cn } from '@/lib/utils';
import { deliveryFailureReason, type DeliveryFailureReason } from '../../../shared/channels/deliveryFailure';
import { channelLabel, type ChannelKey } from './ChannelBadge';

type T = (key: string, params?: Record<string, string | number>) => string;

export function NotDeliveredLine({ reason, t, dir, mark = 'not-delivered', className }: {
  reason: DeliveryFailureReason;
  t: T;
  dir: 'ltr' | 'rtl';
  mark?: string;
  className?: string;
}) {
  return (
    <span data-inbox={mark} data-reason={reason} dir={dir} className={cn('mt-1 flex items-center gap-1 text-[11px] font-medium text-destructive', className)}>
      <CircleAlert className="h-3.5 w-3.5 shrink-0" aria-hidden /> {t(`inbox.notDelivered.${reason}`)}
    </span>
  );
}

export function ChannelDeliveryFailed({ metadata, t, dir }: {
  metadata: Record<string, unknown> | null | undefined;
  t: T;
  dir: 'ltr' | 'rtl';
}) {
  const reason = deliveryFailureReason(metadata);
  return reason ? <NotDeliveredLine reason={reason} t={t} dir={dir} /> : null;
}

export function ChannelOffNotice({ channel, role, t, dir }: {
  channel: ChannelKey;
  /** The member's role: only owners and admins open a channel's settings. */
  role: WorkspaceRole | null | undefined;
  t: T;
  dir: 'ltr' | 'rtl';
}) {
  const wsPath = useWorkspacePath();
  return (
    <div
      data-inbox="channel-off"
      role="note"
      className="mb-2 flex items-start gap-2.5 rounded-lg border border-warning/30 bg-warning/10 px-3 py-2"
      dir={dir}
    >
      <Unplug className="mt-0.5 h-4 w-4 shrink-0 text-warning" aria-hidden />
      <div className="min-w-0 flex-1">
        <p className="text-[12.5px] font-semibold text-foreground">{t('inbox.channelOffTitle', { channel: channelLabel(channel, t) })}</p>
        <p className="text-[11.5px] leading-snug text-muted-foreground">{t('inbox.channelOffHint')}</p>
      </div>
      {isWorkspaceAdmin(role) && (
        <Link to={wsPath(`/plugins/${channel}`)} className="shrink-0 self-center text-[11.5px] font-semibold text-primary hover:underline">
          {t('inbox.channelOffSettings')}
        </Link>
      )}
    </div>
  );
}
