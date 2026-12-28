/** A plan that has every switch of the visitor-widget work, for the suites of what each one does; what a plan without them gets is src/test/plans/visitorWidgetPlanKeys.test.ts. */
import { VISITOR_WIDGET_PLAN_KEYS } from '../../../shared/visitorWidgetPlanKeys';

export const VISITOR_WIDGET_PLAN: Record<string, boolean> = Object.fromEntries(VISITOR_WIDGET_PLAN_KEYS.map((key) => [key, true]));
