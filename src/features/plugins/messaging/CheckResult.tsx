/**
 * What a check of the connection found, point by point and in words. The
 * provider's own answer, in English, is never shown.
 */
import { CircleAlert, CircleCheck, CircleHelp } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import type { BotDiagnostics } from '@/lib/plugins-api';
import { cn } from '@/lib/utils';
import { hasManualWebhook, type BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import { WEBHOOK_NOT_CONFIRMED } from '../../../../shared/plugins/state';
import type { PluginErrorWords } from '../pluginErrors';

const LOOK = {
  good: { icon: CircleCheck, tint: 'text-success' },
  bad: { icon: CircleAlert, tint: 'text-destructive' },
  unknown: { icon: CircleHelp, tint: 'text-muted-foreground' },
} as const;

interface Finding {
  id: 'credential' | 'webhook' | 'number' | 'account' | 'waiting' | 'message';
  mark: keyof typeof LOOK;
  text: string;
  more?: string;
}

export function CheckResult({ result, bot, name, words }: {
  result: BotDiagnostics;
  bot: BotProviderDescriptor;
  /** The messenger's name in the panel's language. */
  name: string;
  words: (code: unknown) => PluginErrorWords;
}) {
  const { t } = useTranslation();

  const bad = (id: Finding['id'], code: unknown): Finding => {
    const { title, body } = words(code);
    return { id, mark: 'bad', text: title, more: body };
  };
  const good = (id: Finding['id'], text: string): Finding => ({ id, mark: 'good', text });

  const findings = (): Finding[] => {
    // Nothing is left of the connection here: there was nobody to ask.
    if (result.reason) return [bad('credential', 'not_connected')];
    const answered = result.probeStatus === 'succeeded';
    const found: Finding[] = [
      answered
        ? good('credential', t('plugins.messenger.check.credential.good', { provider: name }))
        : result.probeStatus === 'failed'
          ? bad('credential', result.probeError)
          : { id: 'credential', mark: 'unknown', text: t('plugins.messenger.check.credential.unknown', { provider: name }) },
    ];
    // Who tells the provider our address differs: we do (Telegram, Bale), or the owner in Meta's dashboard.
    if (hasManualWebhook(bot.id)) {
      const known = !!(result.webhookVerifiedAt || result.lastInboundAt);
      found.push(known ? good('webhook', t('plugins.messenger.check.confirmed')) : bad('webhook', WEBHOOK_NOT_CONFIRMED));
    } else if (bot.supportsWebhookRegistration && answered) {
      found.push(result.webhookMatches ? good('webhook', t('plugins.messenger.check.registered')) : bad('webhook', 'webhook_failed'));
    }
    if (typeof result.numberRegistered === 'boolean') {
      found.push(result.numberRegistered ? good('number', t('plugins.messenger.check.number')) : bad('number', 'number_not_registered'));
    }
    if (typeof result.accountSubscribed === 'boolean') {
      found.push(result.accountSubscribed ? good('account', t('plugins.messenger.check.account')) : bad('account', 'account_not_subscribed'));
    }
    if (result.pendingUpdateCount) {
      found.push({ id: 'waiting', mark: 'unknown', text: t('plugins.messenger.check.waiting', { provider: name, count: result.pendingUpdateCount }) });
    }
    found.push(
      result.lastInboundAt
        ? good('message', t('plugins.messenger.check.message.good', { date: formatDateTime(result.lastInboundAt) }))
        : { id: 'message', mark: 'unknown', text: t('plugins.messenger.check.message.unknown') },
    );
    return found;
  };

  return (
    <ul role="status" className="space-y-2.5 rounded-lg border border-border/70 bg-muted/30 p-3.5 text-sm" data-check-result>
      {findings().map(({ id, mark, text, more }) => {
        const { icon: Icon, tint } = LOOK[mark];
        return (
          <li key={id} className="flex items-start gap-2.5" data-check={id} data-mark={mark}>
            <Icon className={cn('mt-0.5 h-4 w-4 shrink-0', tint)} aria-hidden />
            <span className="min-w-0 leading-relaxed text-foreground">
              {text}
              {more && <span className="mt-0.5 block text-muted-foreground">{more}</span>}
            </span>
          </li>
        );
      })}
    </ul>
  );
}
