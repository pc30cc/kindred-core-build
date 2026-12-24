/**
 * The address Meta sends messages to, and the word it checks it with: the
 * owner enters both in their Meta app (WhatsApp, Instagram). Holding a valid
 * token does not prove that step: only Meta calling the address does.
 */
import { CircleCheck, Loader2 } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { formatDateTime } from '@/lib/date';
import type { TelegramStatus } from '@/lib/plugins-api';
import { CopyField } from '../ui';
import { webhookWorks } from './messenger';

export function WebhookAddress({ integration }: { integration: TelegramStatus['integration'] }) {
  const { t } = useTranslation();
  const { webhookUrl, verifyToken, webhookVerifiedAt } = integration ?? {};

  // Installing makes both; an installation that has neither gets them when Connect is pressed.
  if (!webhookUrl || !verifyToken) {
    return (
      <p className="rounded-lg border border-dashed border-border p-3 text-sm leading-relaxed text-muted-foreground">
        {t('plugins.messenger.webhook.notYet')}
      </p>
    );
  }
  return (
    <div className="space-y-4">
      <CopyField label={t('plugins.messenger.webhook.callbackUrl')} value={webhookUrl} />
      <CopyField label={t('plugins.messenger.webhook.verifyToken')} value={verifyToken} />
      <p role="status" className="flex items-start gap-2 text-sm leading-relaxed text-muted-foreground">
        {webhookWorks(integration) ? (
          <>
            <CircleCheck className="mt-0.5 h-4 w-4 shrink-0 text-success" aria-hidden />
            {webhookVerifiedAt
              ? t('plugins.messenger.webhook.confirmed', { date: formatDateTime(webhookVerifiedAt) })
              : t('plugins.messenger.webhook.receiving')}
          </>
        ) : (
          <>
            <Loader2 className="mt-0.5 h-4 w-4 shrink-0 animate-spin text-info" aria-hidden />
            {t('plugins.messenger.webhook.waiting')}
          </>
        )}
      </p>
    </div>
  );
}
