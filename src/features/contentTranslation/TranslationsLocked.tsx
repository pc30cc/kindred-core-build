/**
 * Above the translations of a workspace whose plan has none
 * (shared/visitorWidgetPlanKeys.ts): what is stored can still be read and
 * taken back. The lock and the way to the plans are there only while a plan
 * on sale has them; else it is only said.
 */
import { Lock } from 'lucide-react';
import { Link } from 'react-router-dom';
import { Button } from '@/components/ui/button';
import { useKeysOnSale } from '@/hooks/useKeysOnSale';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { useTranslation } from '@/i18n';
import { cn } from '@/lib/utils';
import { CONTENT_TRANSLATION_KEY } from '../../../shared/contentTranslation';
import { ROW_BUTTON } from './words';

export function TranslationsLocked() {
  const { t } = useTranslation();
  const wsPath = useWorkspacePath();
  const onSale = useKeysOnSale([CONTENT_TRANSLATION_KEY]).length > 0;
  return (
    <div className={cn('flex flex-col gap-3 rounded-lg border p-4 sm:flex-row sm:items-center', onSale && 'border-primary/30 bg-primary/5')} data-translations-locked={onSale ? 'on-sale' : 'not-sold'}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        {onSale && <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden />}
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">{t('contentTranslation.page.lockedTitle')}</p>
          <p className="text-xs leading-relaxed text-muted-foreground">{t('contentTranslation.page.lockedBody')}</p>
        </div>
      </div>
      {onSale && <Button asChild size="sm" className={cn(ROW_BUTTON, 'shrink-0')}><Link to={wsPath('/billing')}>{t('contentTranslation.page.lockedAction')}</Link></Button>}
    </div>
  );
}
