/**
 * What a check of the connection found, point by point and in words. The
 * provider's own answer, in English, is never shown.
 */
import { CircleAlert, CircleCheck, CircleHelp } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import type { BotDiagnostics } from '@/lib/plugins-api';
import { cn } from '@/lib/utils';
import type { BotProviderDescriptor } from '../../../../shared/channels/botProviders';
import type { ConnectionCheck } from '../../../../shared/plugins/state';
import type { PluginErrorWords } from '../pluginErrors';

const LOOK = {
  good: { icon: CircleCheck, tint: 'text-success' },
  bad: { icon: CircleAlert, tint: 'text-destructive' },
  unknown: { icon: CircleHelp, tint: 'text-muted-foreground' },
} as const;

export function CheckResult({ result, bot, name, lastInboundAt, words }: {
  result: BotDiagnostics;
  bot: BotProviderDescriptor;
  /** The messenger's name in the panel's language. */
  name: string;
  lastInboundAt: string | null | undefined;
  words: (code: unknown) => PluginErrorWords;
}) {
  const { t } = useTranslation();

  const finding = ({ id, ok, code }: ConnectionCheck): { mark: keyof typeof LOOK; text: string; more?: string } => {
    if (ok === false) {
      const { title, body } = words(code);
      return { mark: 'bad', text: title, more: body };
    }
    const mark = ok ? 'good' : 'unknown';
    // Who tells the provider our address differs: we do (Telegram, Bale), or the owner in Meta's dashboard.
    const point = id === 'webhook' ? (bot.supportsWebhookRegistration ? 'registered' : 'confirmed') : id;
    return { mark, text: t(`plugins.messenger.check.${point}.${mark}`, { provider: name, date: lastInboundAt ? formatDateTime(lastInboundAt) : '' }) };
  };

  const checks = result.checks ?? [{ id: 'credential' as const, ok: false, code: result.reason ?? null }];
  return (
    <ul role="status" className="space-y-2.5 rounded-lg border border-border/70 bg-muted/30 p-3.5 text-sm" data-check-result>
      {checks.map((check) => {
        const { mark, text, more } = finding(check);
        const { icon: Icon, tint } = LOOK[mark];
        return (
          <li key={check.id} className="flex items-start gap-2.5" data-check={check.id} data-mark={mark}>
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
