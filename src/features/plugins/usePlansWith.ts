/**
 * Which of the plans on sale have a plugin, by name, for someone whose plan
 * does not. The names are listed rather than "from X up": the plans are not
 * one ladder (a plan without AI can come after one with it).
 */
import { useCallback } from 'react';
import { usePlans } from '@/hooks/usePlans';
import { useTranslation } from '@/i18n';
import type { PluginCatalogItem } from '@/lib/plugins-api';
import { planLabel } from '@/pages/app/billing/account/accountUi';

/**
 * Answers the plans' names in one line, `null` when no plan on sale has the
 * plugin (only our support can add it), and `undefined` while that is not known.
 */
export function usePlansWith(): (keys: PluginCatalogItem['planKeys']) => string | null | undefined {
  const { locale } = useTranslation();
  const { data: plans } = usePlans();
  return useCallback(
    ({ channel, modules }) => {
      if (!plans) return undefined;
      const needed = channel ? [channel, ...modules] : modules;
      const names = plans
        .filter((plan) => needed.every((key) => plan.entitlements?.[key] === true))
        .map((plan) => planLabel(plan.name, plan.localized, locale))
        .filter(Boolean);
      return names.length ? names.join(locale === 'fa' ? '، ' : ', ') : null;
    },
    [plans, locale],
  );
}
