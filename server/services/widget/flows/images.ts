/**
 * The uploaded pictures of the guided flows' cards (shared/widgetFlows.ts):
 * kept as storage keys in a draft and in every revision, given an address on
 * every read, and deleted once no draft and no revision of the workspace
 * names them.
 */
import type { ServerConfig } from '../../../config.js';
import { flowImageKeys, type FlowDocument } from '../../../../shared/widgetFlows.js';
import { getServiceClient } from '../../../supabase.js';
import { deleteForOwner } from '../../storage/index.js';
import { createStorageUrlResolver } from '../../storage/urlResolver.js';

/** Each picture's address, by its key; one that cannot be addressed is left out. */
export async function flowImageUrls(config: ServerConfig, workspaceId: string, doc: FlowDocument): Promise<Record<string, string>> {
  const keys = flowImageKeys(doc);
  if (!keys.length) return {};
  const resolver = createStorageUrlResolver(config);
  const urls = await Promise.all(keys.map(async (key) => [key, await resolver.workspace(workspaceId, key)] as const));
  return Object.fromEntries(urls.flatMap(([key, url]) => (url ? [[key, url]] : [])));
}

/**
 * The first card that names a picture which was already deleted (an old draft
 * saved from another window), or null. What `known` names is there; of any
 * other the storage log's last word decides, the one a delete itself goes by.
 * A log that cannot be read refuses nothing.
 */
export async function deletedFlowImage(
  config: ServerConfig, workspaceId: string, doc: FlowDocument, known: ReadonlySet<string>,
): Promise<{ step: string; at: string } | null> {
  const keys = flowImageKeys(doc).filter((key) => !known.has(key));
  const gone = new Set((await Promise.all(keys.map(async (key) => {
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
    return (data as { operation?: unknown } | null)?.operation === 'delete' ? [key] : [];
  }))).flat());
  for (const step of gone.size ? doc.steps : []) {
    const card = step.type === 'cards' ? step.cards.find((c) => c.image_key && gone.has(c.image_key)) : undefined;
    if (card) return { step: step.id, at: `cards.${card.id}.image` };
  }
  return null;
}

/** Whether any draft or revision of the workspace names the picture. Null when that cannot be told. */
async function isNamed(config: ServerConfig, workspaceId: string, key: string): Promise<boolean | null> {
  const names = { steps: [{ cards: [{ image_key: key }] }] };
  const sb = getServiceClient(config);
  const [drafts, revisions] = await Promise.all([
    sb.from('widget_flows').select('id').eq('workspace_id', workspaceId).contains('draft', names).limit(1),
    sb.from('widget_flow_revisions').select('flow_id').eq('workspace_id', workspaceId).contains('document', names).limit(1),
  ]);
  if (drafts.error || revisions.error) return null;
  return !!(drafts.data?.length || revisions.data?.length);
}

/**
 * Deletes those of `keys` nothing names any more (read after the write that
 * dropped them). Best effort: a file left behind harms nobody, so what cannot
 * be read deletes nothing.
 */
export async function deleteUnusedFlowImages(config: ServerConfig, workspaceId: string, keys: readonly string[]): Promise<void> {
  await Promise.all([...new Set(keys)].map(async (key) => {
    if ((await isNamed(config, workspaceId, key)) !== false) return;
    await deleteForOwner(config, { kind: 'workspace', workspaceId }, key).catch(() => undefined);
  }));
}
