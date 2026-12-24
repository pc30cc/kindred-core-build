/** Why something did not work, in words, where it was tried. */
import type { ReactNode } from 'react';
import { useTranslation } from '@/i18n';
import type { PluginErrorWords } from '../pluginErrors';
import { Notice } from '../ui';

export function RefusalNotice({ refusal, tone = 'danger', action }: {
  refusal: PluginErrorWords;
  tone?: 'danger' | 'warning';
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  return (
    <Notice tone={tone} title={refusal.title} action={action}>
      <p>{refusal.body}</p>
      {refusal.code && <p data-latin-digits className="text-xs">{t('plugins.page.errorCode', { code: refusal.code })}</p>}
    </Notice>
  );
}
