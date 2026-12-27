/** The widget page's tabs in their order, as `?tab=` names them: its tab strip and the panel's quick search. */
import { Clock, Code, MessageSquare, Palette, Settings, Shield, ShoppingBag, Sparkles, Waypoints } from 'lucide-react';
import { SHOP_SWITCHES } from '../../shared/widgetShop';

/** Shopping in the chat is there with any of these (Widget → Shopping, the quick search). */
export const SHOP_PLAN_KEYS = Object.values(SHOP_SWITCHES).map((part) => part.planKey);

export const WIDGET_TABS = [
  { v: 'appearance', icon: Palette },
  { v: 'behavior', icon: Settings },
  { v: 'smart', icon: Sparkles },
  { v: 'flows', icon: Waypoints },
  { v: 'shop', icon: ShoppingBag },
  { v: 'prechat', icon: MessageSquare },
  { v: 'availability', icon: Clock },
  { v: 'domains', icon: Shield },
  { v: 'install', icon: Code },
] as const;
