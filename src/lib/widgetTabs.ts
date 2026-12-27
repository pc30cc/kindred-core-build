/** The widget page's tabs in their order, as `?tab=` names them: its tab strip and the panel's quick search. */
import { Clock, Code, MessageSquare, Palette, Settings, Shield, ShoppingBag, Sparkles, Ticket, Waypoints } from 'lucide-react';
import { VISITOR_FLOWS_KEY, WIDGET_TICKETS_KEY } from '../../shared/visitorWidgetPlanKeys';
import { SHOP_SWITCHES } from '../../shared/widgetShop';

/** Shopping in the chat is there with any of these (Widget → Shopping, the quick search). */
export const SHOP_PLAN_KEYS = Object.values(SHOP_SWITCHES).map((part) => part.planKey);

export const WIDGET_TABS = [
  { v: 'appearance', icon: Palette },
  { v: 'behavior', icon: Settings },
  { v: 'smart', icon: Sparkles },
  { v: 'flows', icon: Waypoints },
  { v: 'tickets', icon: Ticket },
  { v: 'shop', icon: ShoppingBag },
  { v: 'prechat', icon: MessageSquare },
  { v: 'availability', icon: Clock },
  { v: 'domains', icon: Shield },
  { v: 'install', icon: Code },
] as const;

/** The tabs of a part that is off until a plan has it, with any of these keys. */
export const WIDGET_TAB_KEYS: Partial<Record<(typeof WIDGET_TABS)[number]['v'], readonly string[]>> = {
  flows: [VISITOR_FLOWS_KEY], tickets: [WIDGET_TICKETS_KEY], shop: SHOP_PLAN_KEYS,
};
