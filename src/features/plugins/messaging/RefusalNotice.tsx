/** Why something did not work, in words, where it was tried. */
import type { ReactNode } from 'react';
import { ExternalLink } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { useTranslation } from '@/i18n';
import type { PluginErrorWords } from '../pluginErrors';
import { Notice } from '../ui';

export function RefusalNotice({ refusal, tone = 'danger', action }: {
  refusal: PluginErrorWords;
  tone?: 'danger' | 'warning';
  action?: ReactNode;
}) {
  const { t } = useTranslation();
  const signIn = refusal.signIn && (
    <Button asChild size="sm">
      {/* In a tab of its own: what was typed and refused stays in this one. */}
      <a href={refusal.signIn} target="_blank" rel="noopener noreferrer">
        {t('auth.login')}
        <ExternalLink className="h-4 w-4" aria-hidden />
      </a>
    </Button>
  );
  return (
    <Notice tone={tone} title={refusal.title} action={action || signIn}>
      <p>{refusal.body}</p>
      {refusal.code && <p data-latin-digits className="text-xs">{t('plugins.page.errorCode', { code: refusal.code })}</p>}
    </Notice>
  );
}
