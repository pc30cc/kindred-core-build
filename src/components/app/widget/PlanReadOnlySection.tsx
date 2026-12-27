/**
 * A Widget tab the plan does not include, shown read-only (W-04): an upgrade
 * notice naming the capability and the plan, then the tab's own settings
 * with every control disabled (a disabled fieldset), so the owner can see
 * what is stored instead of the tab vanishing after a downgrade. While the
 * plan allows it, the children render as they are.
 *
 * A capability of the visitor-widget work may be on no plan that can be
 * bought (shared/visitorWidgetPlanKeys.ts): then it is only said, with no lock
 * and no way to the plans, which could not give it.
 */
import type { ReactNode } from 'react';
import { Link } from 'react-router-dom';
import { Lock, Sparkles } from 'lucide-react';
import { useTranslation } from '@/i18n';
import { useKeysOnSale } from '@/hooks/useKeysOnSale';
import { useWorkspacePath } from '@/hooks/useWorkspace';
import { Button } from '@/components/ui/button';
import { capabilityLabel } from '@/lib/capability-i18n';
import { VISITOR_WIDGET_PLAN_KEYS } from '../../../../shared/visitorWidgetPlanKeys';

interface Props {
  featureKey: string;
  allowed: boolean;
  children: ReactNode;
}

export function PlanReadOnlySection({ allowed, ...section }: Props) {
  return allowed ? <>{section.children}</> : <ReadOnly {...section} />;
}

function ReadOnly({ featureKey, children }: Omit<Props, 'allowed'>) {
  const { t, locale } = useTranslation();
  const wsPath = useWorkspacePath();
  const ours = VISITOR_WIDGET_PLAN_KEYS.filter((key) => key === featureKey);
  const onSale = useKeysOnSale(ours).length > 0;
  const title = t('widgetPage.locked.title', { feature: capabilityLabel(featureKey, locale) });
  return (
    <div className="space-y-4" data-plan-read-only={featureKey}>
      {ours.length > 0 && !onSale ? <p className="text-xs text-muted-foreground" data-plan-not-sold>{title}</p> : (
        <div className="flex flex-col gap-3 rounded-xl border border-primary/30 bg-primary/5 p-4 sm:flex-row sm:items-center">
          <div className="flex min-w-0 flex-1 items-start gap-3">
            <Lock className="mt-0.5 h-4 w-4 shrink-0 text-primary" aria-hidden="true" />
            <div className="min-w-0 space-y-1">
              <p className="text-sm font-medium">{title}</p>
              <p className="text-xs text-muted-foreground">{t('widgetPage.locked.body')}</p>
            </div>
          </div>
          <Button asChild size="sm" className="shrink-0">
            <Link to={wsPath('/billing')}>
              <Sparkles className="me-1.5 h-3.5 w-3.5" aria-hidden="true" />
              {t('plan.locked.action')}
            </Link>
          </Button>
        </div>
      )}
      <fieldset disabled aria-disabled="true" className="m-0 min-w-0 border-0 p-0 opacity-75">
        {children}
      </fieldset>
    </div>
  );
}
