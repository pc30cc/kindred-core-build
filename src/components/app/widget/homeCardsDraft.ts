/** The home cards as they are being edited (HomeCardsEditor, WidgetPage). */
import { cleanHomeCardsInput, type HomeCardType, type PanelHomeCard } from '../../../../shared/widgetHomeCards';

/** The first thing that keeps the list from being saved; null when it can be. */
export function homeCardsProblem(cards: readonly PanelHomeCard[], workspaceId: string) {
  const read = cleanHomeCardsInput(cards, workspaceId);
  return read.ok === false ? read : null;
}

/** A new card of a type, with nothing filled in. */
export function newHomeCard(type: HomeCardType, taken: readonly string[]): PanelHomeCard {
  let id = '';
  do id = Math.random().toString(36).slice(2, 10); while (!id || taken.includes(id));
  switch (type) {
    case 'article': return { id, type, slug: '' };
    case 'image': return { id, type, alt: {} };
    case 'video': return { id, type, video_url: '', title: {} };
    case 'contact': return { id, type, title: {} };
  }
}
