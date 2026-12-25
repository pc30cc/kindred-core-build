/**
 * The uploaded pictures of the widget's home cards
 * (shared/widgetHomeCards.ts): kept as storage keys in
 * `widget_settings.home_cards`, given an address on every read, and deleted
 * once a save no longer names them.
 */
import type { ServerConfig } from '../../config.js';
import { homeCardImageKeys, readHomeCards, type HomeCard } from '../../../shared/widgetHomeCards.js';
import { getServiceClient } from '../../supabase.js';
import { deleteForOwner } from '../storage/index.js';
import { createStorageUrlResolver, type StorageUrlResolver } from '../storage/urlResolver.js';

/** Each uploaded picture's address, by its key; one that cannot be addressed is left out. */
export async function homeCardImageUrls(
  resolver: Pick<StorageUrlResolver, 'workspace'>,
  workspaceId: string,
  cards: readonly HomeCard[],
): Promise<ReadonlyMap<string, string>> {
  const out = new Map<string, string>();
  await Promise.all(homeCardImageKeys(cards).map(async (key) => {
    const url = await resolver.workspace(workspaceId, key);
    if (url) out.set(key, url);
  }));
  return out;
}

/**
 * A settings row for the panel: each card with an uploaded picture also has
 * its address (`image_src`, which a save drops). A row from before migration
 * 448 is returned as it is.
 */
export async function withHomeCardImages(
  config: ServerConfig,
  workspaceId: string,
  row: Record<string, unknown>,
): Promise<Record<string, unknown>> {
  if (!Array.isArray(row.home_cards) || !row.home_cards.length) return row;
  const cards = readHomeCards(row.home_cards, workspaceId);
  if (!homeCardImageKeys(cards).length) return { ...row, home_cards: cards };
  const urls = await homeCardImageUrls(createStorageUrlResolver(config), workspaceId, cards);
  return {
    ...row,
    home_cards: cards.map((card) => {
      const src = 'image_key' in card && card.image_key ? urls.get(card.image_key) : undefined;
      return src ? { ...card, image_src: src } : card;
    }),
  };
}

const turns = new Map<string, Promise<unknown>>();

/**
 * One change of a workspace's cards or their files at a time (in this
 * process): between reading which pictures are named and deleting the others,
 * no other save may name one of them.
 */
export async function withHomeCardTurn<T>(workspaceId: string, work: () => Promise<T>): Promise<T> {
  const key = workspaceId.toLowerCase();
  const turn = (turns.get(key) ?? Promise.resolve()).then(work);
  const settled = turn.catch(() => undefined);
  turns.set(key, settled);
  try {
    return await turn;
  } finally {
    if (turns.get(key) === settled) turns.delete(key);
  }
}

/**
 * The place of the first card naming a picture that was already deleted (an
 * old list saved from another window), or -1. A picture the stored cards name
 * is there; of any other, the storage log's last word decides, the one a
 * delete itself goes by. A log that cannot be read refuses nothing.
 */
export async function deletedHomeImageAt(
  config: ServerConfig,
  workspaceId: string,
  stored: unknown,
  cards: readonly HomeCard[],
): Promise<number> {
  const known = new Set(homeCardImageKeys(readHomeCards(stored, workspaceId)));
  const gone = await Promise.all(cards.map(async (card) => {
    const [key] = homeCardImageKeys([card]);
    if (!key || known.has(key)) return false;
    const { data } = await getServiceClient(config)
      .from('storage_usage_logs')
      .select('operation')
      .eq('workspace_id', workspaceId)
      .eq('file_key', key)
      .in('operation', ['upload', 'delete'])
      .eq('success', true)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle();
    return (data as { operation?: unknown } | null)?.operation === 'delete';
  }));
  return gone.indexOf(true);
}

/**
 * Deletes the pictures `before` names and the stored cards do not (read again
 * here: another process may have saved since). Best effort: a file left behind
 * harms nobody, so cards that cannot be read delete nothing.
 */
export async function deleteUnusedHomeImages(
  config: ServerConfig,
  workspaceId: string,
  before: unknown,
): Promise<void> {
  if (!homeCardImageKeys(readHomeCards(before, workspaceId)).length) return;
  const { data, error } = await getServiceClient(config)
    .from('widget_settings').select('home_cards').eq('workspace_id', workspaceId).maybeSingle();
  if (error || !data) return;
  const kept = new Set(homeCardImageKeys(readHomeCards((data as { home_cards?: unknown }).home_cards, workspaceId)));
  const dropped = homeCardImageKeys(readHomeCards(before, workspaceId)).filter((key) => !kept.has(key));
  await Promise.all(dropped.map((key) => deleteForOwner(config, { kind: 'workspace', workspaceId }, key).catch(() => undefined)));
}
