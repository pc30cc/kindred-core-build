import { usePlans } from '@/hooks/usePlans';
import type { VisitorWidgetPlanKey } from '../../shared/visitorWidgetPlanKeys';

/** Those of `keys` that some plan on sale has. */
export function useKeysOnSale(keys: readonly VisitorWidgetPlanKey[]): VisitorWidgetPlanKey[] {
  const { data: plans } = usePlans();
  return keys.filter((key) => plans?.some((plan) => plan.entitlements?.[key] === true));
}
