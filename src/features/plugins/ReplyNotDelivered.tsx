/**
 * Under a reply that did not reach the customer: that it did not, and why.
 * The messenger refuses some long after "send" (the customer blocked the bot,
 * WhatsApp's 24 hours are over, a token was withdrawn), and a channel that is
 * switched off cancels what was waiting; without this line such a reply looks
 * like any other.
 *
 * `metadata` is the message's: `channel_delivery` and `channel_delivery_error`
 * (server/services/channels/{deliveryStatus,outbound}.ts, /internal/channels/
 * outbound-result). It arrives live with `outbound_delivery_failed`.
 */
import { AlertCircle } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import { pluginErrorKeyOf } from '../../../shared/plugins/errorCodes';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';
import { isReplyUndelivered } from './replyDelivery';

export function ReplyNotDelivered({ metadata, channel, showReason = true, className }: {
  metadata: unknown;
  /** The conversation's (`metadata.channel`), which is also its plugin's id. */
  channel: string | null | undefined;
  /** The words under the line; else they are the line's tooltip. */
  showReason?: boolean;
  className?: string;
}) {
  const { t, dir } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(channel ?? ''));
  if (!isReplyUndelivered(metadata)) return null;

  const said = String((metadata as { channel_delivery_error?: unknown }).channel_delivery_error ?? '');
  // WhatsApp's own status call names Meta's number alone.
  const code = /^\d+$/.test(said) ? `${channel}_${said}` : said;
  const key = pluginErrorKeyOf(code);
  const { title, body } = words(code);
  // "It did not arrive" is what the line itself says already.
  const reason = !key ? null : key === 'delivery_failed' ? body : `${title}. ${body}`;

  return (
    <div dir={dir} data-reply-undelivered="" title={showReason ? undefined : reason ?? undefined} className={cn('mt-1 max-w-sm text-[11px] leading-relaxed', className)}>
      <p className="flex items-center gap-1 font-medium text-destructive">
        <AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />
        {t('inbox.notDelivered')}
      </p>
      {showReason && reason && <p className="mt-0.5 text-muted-foreground">{reason}</p>}
    </div>
  );
}
