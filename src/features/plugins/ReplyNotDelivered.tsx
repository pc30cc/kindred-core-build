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
import { useState, type ReactNode } from 'react';
import { AlertCircle, ChevronDown } from 'lucide-react';
import { Link } from 'react-router-dom';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import { pluginErrorKeyOf, type PluginErrorKey } from '../../../shared/plugins/errorCodes';
import { usePluginErrors } from './pluginErrors';
import { usePluginNames } from './pluginNames';
import { isReplyUndelivered } from './replyDelivery';
import { usePluginPage } from './useReplyRefused';

/**
 * What lies in this one message or its customer: the advice of these can be
 * followed in the Inbox. The others' is written for the plugin's own page, so
 * here they lead there, or say whom to ask.
 */
const ABOUT_THIS_REPLY: readonly PluginErrorKey[] = [
  'delivery_failed', 'provider_refused', 'provider_unreachable', 'rate_limited', 'file_not_accepted',
  'x_message_refused', 'x_recipient_refused', 'country_not_reached', 'test_number_only',
];

/** Ours, not the messenger's: the reply's file was gone (server/services/channels/mediaOutbound.ts). */
const FILE_NOT_SENT = 'attachment_fetch_failed';

interface Props {
  metadata: unknown;
  /** The conversation's (`metadata.channel`), which is also its plugin's id. */
  channel: string | null | undefined;
  /** The words stand under the line; else the line opens them. */
  showReason?: boolean;
  className?: string;
}

export function ReplyNotDelivered(props: Props) {
  return isReplyUndelivered(props.metadata) ? <Undelivered {...props} /> : null;
}

function Undelivered({ metadata, channel, showReason = true, className }: Props) {
  const { t, dir } = useTranslation();
  const { nameOf } = usePluginNames();
  const { words } = usePluginErrors(nameOf(channel ?? ''));
  const pageOf = usePluginPage();
  const [opened, setOpened] = useState(false);

  const said = String((metadata as { channel_delivery_error?: unknown }).channel_delivery_error ?? '');
  // WhatsApp's own status call names Meta's number alone.
  const code = /^\d+$/.test(said) ? `${channel}_${said}` : said;
  const key = pluginErrorKeyOf(code);
  const { title, body } = words(code);
  const page = pageOf(channel);
  let reason: ReactNode = null;
  // "It did not arrive" is what the line itself says already.
  if (said === FILE_NOT_SENT) reason = t('inbox.replyRefused.fileLost');
  else if (key === 'delivery_failed') reason = body;
  else if (ABOUT_THIS_REPLY.includes(key)) reason = `${title}. ${body}`;
  else if (key && page) reason = <>{title}. <Link to={page} className="font-medium text-primary underline underline-offset-2">{t('inbox.replyRefused.openPlugin')}</Link></>;
  else if (key) reason = `${title}. ${t('inbox.replyRefused.askOwner')}`;

  const line = 'flex items-center gap-1 font-medium text-destructive';
  const what = <><AlertCircle className="h-3.5 w-3.5 shrink-0" aria-hidden />{t('inbox.notDeliveredLine')}</>;

  return (
    <div dir={dir} data-reply-undelivered="" className={cn('mt-1 max-w-sm text-[11px] leading-relaxed', className)}>
      {reason && !showReason ? (
        // The team's side of a thread is the right one in every language: open or not, the line stays under its bubble there.
        <button type="button" aria-expanded={opened} onClick={() => setOpened((now) => !now)} className={cn(line, '-my-1 ml-auto rounded py-1 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring')}>
          {what}
          <ChevronDown className={cn('h-3 w-3 shrink-0', opened && 'rotate-180')} aria-hidden />
        </button>
      ) : (
        <p className={line}>{what}</p>
      )}
      {reason && (showReason || opened) && <p className="mt-1 text-muted-foreground">{reason}</p>}
    </div>
  );
}
