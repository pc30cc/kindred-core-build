import { useId } from 'react';
import { useTranslation } from '@/i18n';

// These describe local SDK tests only. Keep them out of the selectable providers.
const capabilities = [
  ['Tidio', 'online'],
  ['LiveChat', 'draft'],
  ['JivoChat', 'offline'],
  ['Zendesk', 'messaging'],
  ['Zoho SalesIQ', 'question'],
  ['Intercom', 'newChat'],
  ['LiveAgent', 'open'],
  ['Drift', 'open'],
  ['Freshchat', 'draft'],
  ['Olark', 'open'],
] as const;

export function InternationalWidgetStatus() {
  const { t } = useTranslation();
  const titleId = useId();
  return <section aria-labelledby={titleId} className="mt-4 rounded-lg border bg-muted/20 p-3">
    <h3 id={titleId} className="text-sm font-medium">{t('widgetBridge.localTests.title')}</h3>
    <p className="mt-1 text-xs text-muted-foreground">{t('widgetBridge.localTests.help')}</p>
    <dl className="mt-3 grid gap-x-6 gap-y-2 text-xs sm:grid-cols-2">
      {capabilities.map(([name, capability]) => (
        <div key={name} className="flex flex-wrap items-baseline justify-between gap-x-2">
          <dt className="font-medium"><bdi dir="ltr">{name}</bdi></dt>
          <dd className="text-muted-foreground">{t(`widgetBridge.localTests.${capability}`)}</dd>
        </div>
      ))}
    </dl>
  </section>;
}
