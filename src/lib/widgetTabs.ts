/** The widget page's tabs in their order, as `?tab=` names them: its tab strip and the panel's quick search. */
import { Clock, Code, MessageSquare, Palette, Settings, Shield, Sparkles, Waypoints } from 'lucide-react';

export const WIDGET_TABS = [
  { v: 'appearance', icon: Palette },
  { v: 'behavior', icon: Settings },
  { v: 'smart', icon: Sparkles },
  { v: 'flows', icon: Waypoints },
  { v: 'prechat', icon: MessageSquare },
  { v: 'availability', icon: Clock },
  { v: 'domains', icon: Shield },
  { v: 'install', icon: Code },
] as const;
