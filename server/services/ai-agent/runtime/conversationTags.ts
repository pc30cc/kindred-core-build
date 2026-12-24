/**
 * Adds one tag to a conversation, beside the tags it has.
 *
 * The whole list is written, so it is written only over the list that was
 * read: a read that failed writes nothing, and a tag somebody added in
 * between is read again and kept.
 */
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';

export interface AddTagResult {
  ok: boolean;
  reason: 'tag_added' | 'tag_already_present' | 'tag_limit_reached' | 'add_tag_failed';
}

/** A text[] as PostgreSQL writes it: what `.eq` on an array column compares with. */
function arrayLiteral(values: string[]): string {
  return `{${values.map((v) => `"${v.replace(/(["\\])/g, '\\$1')}"`).join(',')}}`;
}

export async function addConversationTag(
  config: ServerConfig,
  args: { workspaceId: string; conversationId: string; tag: string; max?: number },
): Promise<AddTagResult> {
  const sb = getServiceClient(config);
  for (let attempt = 0; attempt < 3; attempt += 1) {
    const { data: row, error } = await sb.from('conversations').select('tags')
      .eq('id', args.conversationId).eq('workspace_id', args.workspaceId).maybeSingle();
    if (error || !row) return { ok: false, reason: 'add_tag_failed' };
    const read = (row as { tags?: unknown }).tags;
    const current = Array.isArray(read) ? read.map(String) : [];
    if (current.includes(args.tag)) return { ok: true, reason: 'tag_already_present' };
    if (args.max !== undefined && current.length >= args.max) return { ok: false, reason: 'tag_limit_reached' };
    const write = sb.from('conversations').update({ tags: [...current, args.tag] })
      .eq('id', args.conversationId).eq('workspace_id', args.workspaceId);
    const { data: written, error: writeError } = await (Array.isArray(read)
      ? write.eq('tags', arrayLiteral(current))
      : write.is('tags', null)).select('id').maybeSingle();
    if (writeError) return { ok: false, reason: 'add_tag_failed' };
    if (written) return { ok: true, reason: 'tag_added' };
  }
  return { ok: false, reason: 'add_tag_failed' };
}
