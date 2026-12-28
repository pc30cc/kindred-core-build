import { usePlans } from '@/hooks/usePlans';
import type { VisitorWidgetPlanKey } from '../../shared/visitorWidgetPlanKeys';

/** Those of `keys` that some plan on sale has: none until the plans are read, and they are read only when there is a key to ask for. */
export function useKeysOnSale(keys: readonly VisitorWidgetPlanKey[]): VisitorWidgetPlanKey[] {
  const { data: plans } = usePlans({ enabled: keys.length > 0 });
  return keys.filter((key) => plans?.some((plan) => plan.entitlements?.[key] === true));
}
