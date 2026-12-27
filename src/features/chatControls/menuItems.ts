/**
 * The items of the chat's menu, for the panel's preview of it: the widget's
 * own ids in the widget's own order (docs/visitor-widget/P6.md §6.1), as a
 * visitor has them who can use every one that is on.
 */
import type { ControlParts } from '../../../shared/widgetControls';

export type MenuItemId = 'history' | 'sound' | 'language' | 'window' | 'ticket' | 'tickets' | 'voice' | 'video' | 'callback' | 'pdf' | 'transcript' | 'end';

const CALLS: ReadonlySet<MenuItemId> = new Set(['voice', 'video', 'callback']);

export function menuItems(parts: ControlParts, widget: {
  /** The worn template draws a menu of its own, with these two in it. */
  own: boolean;
  /** Visitors have languages to choose from. */
  languages: boolean;
  /** Visitors can open tickets. */
  tickets: boolean;
  /** The call center's calls are offered in the chat. */
  calls: boolean;
  /** The worn template offers the transcript. */
  transcript: boolean;
}): MenuItemId[] {
  const items: [MenuItemId, boolean][] = [
    ['history', widget.own || parts.menu],
    ['sound', widget.own || parts.menu],
    ['language', parts.menu && widget.languages],
    ['window', parts.window],
    ['ticket', widget.tickets],
    ['tickets', widget.tickets],
    ['voice', widget.calls],
    ['video', widget.calls],
    ['callback', widget.calls],
    ['pdf', parts.export],
    ['transcript', parts.transcript && widget.transcript],
    ['end', parts.end],
  ];
  const shown = items.filter(([, on]) => on).map(([id]) => id);
  // The calls have their own row in the chat: they stand in a menu that is there, and bring none.
  return widget.own || shown.some((id) => !CALLS.has(id)) ? shown : [];
}
