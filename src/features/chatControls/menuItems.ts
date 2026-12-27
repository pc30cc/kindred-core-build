/**
 * The items of the chat's menu, for the panel's preview of it: the widget's
 * own ids in the widget's own order (docs/visitor-widget/P6.md §6.1), as a
 * visitor has them who can use every one that is on.
 */
import type { ControlParts } from '../../../shared/widgetControls';

export type MenuItemId = 'history' | 'sound' | 'language' | 'window' | 'pdf' | 'transcript' | 'end';

export function menuItems(parts: ControlParts, widget: {
  /** The worn template draws a menu of its own, with these two in it. */
  own: boolean;
  /** Visitors have languages to choose from. */
  languages: boolean;
  /** The worn template offers the transcript. */
  transcript: boolean;
}): MenuItemId[] {
  const items: [MenuItemId, boolean][] = [
    ['history', widget.own || parts.menu],
    ['sound', widget.own || parts.menu],
    ['language', parts.menu && widget.languages],
    ['window', parts.window],
    ['pdf', parts.export],
    ['transcript', parts.transcript && widget.transcript],
    ['end', parts.end],
  ];
  return items.filter(([, shown]) => shown).map(([id]) => id);
}
