/** The widget page's tabs in their order, as `?tab=` names them: its tab strip and the panel's quick search. */
import { Clock, Code, MessageSquare, Palette, Settings, Shield, ShoppingBag, SlidersHorizontal, Sparkles, Ticket, Waypoints } from 'lucide-react';
import { VISITOR_EMAIL_FEATURES_ENABLED } from '../../shared/visitorEmail';
import { VISITOR_FLOWS_KEY, WIDGET_TICKETS_KEY } from '../../shared/visitorWidgetPlanKeys';
import { CONTROL_MAIL_PARTS, CONTROL_SWITCHES, RATING_STYLE_SWITCH, type ControlPart } from '../../shared/widgetControls';
import { SHOP_SWITCHES } from '../../shared/widgetShop';

/** Shopping in the chat is there with any of these (Widget → Shopping, the quick search). */
export const SHOP_PLAN_KEYS = Object.values(SHOP_SWITCHES).map((part) => part.planKey);

/** The parts of Widget → Chat tools; the two that mail a visitor only while the platform sends visitors any (shared/visitorEmail.ts). */
export const PANEL_CONTROL_PARTS = (Object.keys(CONTROL_SWITCHES) as ControlPart[]).filter((part) => VISITOR_EMAIL_FEATURES_ENABLED || !CONTROL_MAIL_PARTS.includes(part));
/** That tab is there with any of these. */
export const CONTROLS_PLAN_KEYS = [...PANEL_CONTROL_PARTS.map((part) => CONTROL_SWITCHES[part].planKey), RATING_STYLE_SWITCH.planKey];

export const WIDGET_TABS = [
  { v: 'appearance', icon: Palette },
  { v: 'behavior', icon: Settings },
  { v: 'smart', icon: Sparkles },
  { v: 'flows', icon: Waypoints },
  { v: 'tickets', icon: Ticket },
  { v: 'shop', icon: ShoppingBag },
  { v: 'tools', icon: SlidersHorizontal },
  { v: 'prechat', icon: MessageSquare },
  { v: 'availability', icon: Clock },
  { v: 'domains', icon: Shield },
  { v: 'install', icon: Code },
] as const;

/** The tabs of a part that is off until a plan has it, with any of these keys. */
export const WIDGET_TAB_KEYS: Partial<Record<(typeof WIDGET_TABS)[number]['v'], readonly string[]>> = {
  flows: [VISITOR_FLOWS_KEY], tickets: [WIDGET_TICKETS_KEY], shop: SHOP_PLAN_KEYS, tools: CONTROLS_PLAN_KEYS,
};
