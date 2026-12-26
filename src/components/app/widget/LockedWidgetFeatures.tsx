/**
 * Widget → Appearance: the page's settings the plan does not have, in one
 * card with one way to the plans (shared/visitorWidgetPlanKeys.ts). Only what
 * another plan on sale has is named: with none, nothing could be done about
 * it, and the page is as it was. A setting that is already stored shows in
 * its own place too, read-only.
 */
import { Link } from 'react-router-dom';
import { Lock, Sparkles } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { usePlans } from '@/hooks/usePlans';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { capabilityLabel } from '@/lib/capability-i18n';
import type { VisitorWidgetPlanKey } from '../../../../shared/visitorWidgetPlanKeys';

/** Those of `keys` that some plan on sale has. */
function useKeysOnSale(keys: readonly VisitorWidgetPlanKey[]): VisitorWidgetPlanKey[] {
  const { data: plans } = usePlans();
  return keys.filter((key) => plans?.some((plan) => plan.entitlements?.[key] === true));
}

export function LockedWidgetFeatures({ keys }: { keys: readonly VisitorWidgetPlanKey[] }) {
  const { t, locale } = useTranslation();
  const wsPath = useWorkspacePath();
  const shown = useKeysOnSale(keys);
  if (!shown.length) return null;
  return (
    <div className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4 sm:flex-row sm:items-center" data-locked-widget-features={shown.join(' ')}>
      <div className="flex min-w-0 flex-1 items-start gap-3">
        <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
        <div className="min-w-0 space-y-1">
          <p className="text-sm font-medium">{t('widgetPage.locked.moreTitle')}</p>
          <ul className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
            {shown.map((key) => <li key={key}>{capabilityLabel(key, locale)}</li>)}
          </ul>
        </div>
      </div>
      <Button asChild size="sm" className="shrink-0">
        <Link to={wsPath('/billing')}>
          <Sparkles className="me-1.5 h-3.5 w-3.5" aria-hidden="true" />
          {t('plan.locked.action')}
        </Link>
      </Button>
    </div>
  );
}
