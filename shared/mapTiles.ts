/**
 * The placeholders a map tile address may carry. Leaflet, which draws every
 * map of the panel, fills these and throws on any other name.
 */
const TILE_PLACEHOLDERS = new Set(['s', 'x', 'y', '-y', 'z', 'r']);

/** The placeholders of a tile address no map can fill, as they are written; none: the address can be drawn. */
export function unknownTilePlaceholders(template: string): string[] {
  // Leaflet's own pattern (Util.template).
  return [...template.matchAll(/\{ *([\w_ -]+) *\}/g)].filter((m) => !TILE_PLACEHOLDERS.has(m[1])).map((m) => m[0]);
}
