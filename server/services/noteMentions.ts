/**
 * Who an internal note names.
 *
 * The notification settings of the apps and the web panel promise that a
 * colleague who names you always reaches you ("Only when I am mentioned",
 * quiet hours). No composer picks people from a list, so the names are read
 * from the note's text: a member is named by their full name (two words or
 * more, with or without an @), or by an @ and their first name. A first name
 * alone is not enough: it is as often the customer's, or an ordinary word.
 *
 * Only active members of the note's workspace, never the author, and never a
 * member hidden from them (teamVisibility.ts). Who of them is told, and how,
 * is still push/recipients.ts's to say.
 */
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { hiddenMembersFor } from './teamVisibility.js';

/**
 * Letters as people type them: case, accents, the Arabic and Persian forms
 * of ye and kaf, the Turkish dotless i and half-spaces make no difference.
 */
function fold(value: string): string {
  return value.normalize('NFKD').replace(/[\p{M}\u200B-\u200F]/gu, '').toLowerCase()
    .replace(/[يى]/g, 'ی').replace(/ك/g, 'ک').replace(/ı/g, 'i')
    .replace(/\s+/g, ' ').trim();
}

const LETTER = '[\\p{L}\\p{N}]';

/** `name` (folded) as whole words, with `at` before it. */
function named(at: '@' | '@?', name: string): RegExp {
  return new RegExp(`(?<!${LETTER})${at}${name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?!${LETTER})`, 'gu');
}

/** The members whose name `text` says (see above), in the order given. */
export function mentionedMembers(text: string, members: ReadonlyArray<{ id: string; name: string | null }>): string[] {
  const people = members.map((m) => ({ id: m.id, name: fold(m.name ?? '') })).filter((m) => m.name);
  const found = new Set<string>();
  // Full names first, the longest first, each taken out of the text once
  // read: "@Ali Rezaei" is not also the other Ali.
  let rest = fold(text);
  const fullNames = [...new Set(people.map((m) => m.name))].filter((name) => name.includes(' ')).sort((a, b) => b.length - a.length);
  for (const name of fullNames) {
    const without = rest.replace(named('@?', name), ' ');
    if (without === rest) continue;
    rest = without;
    for (const m of people) if (m.name === name) found.add(m.id);
  }
  for (const m of people) if (named('@', m.name.split(' ')[0]).test(rest)) found.add(m.id);
  return people.filter((m) => found.has(m.id)).map((m) => m.id);
}

/** The members a note names, for its push. Never throws: a failed read names nobody. */
export async function membersNamedInNote(
  config: ServerConfig,
  note: { workspaceId: string; authorId: string; text: string },
): Promise<string[]> {
  try {
    const sb = getServiceClient(config);
    const { data: rows, error } = await sb
      .from('workspace_members')
      .select('user_id')
      .eq('workspace_id', note.workspaceId)
      .is('suspended_at', null);
    if (error) throw new Error(error.message);
    const ids = ((rows ?? []) as Array<{ user_id: string }>).map((r) => String(r.user_id)).filter((id) => id !== note.authorId);
    if (!ids.length) return [];
    const { data: profiles, error: profilesError } = await sb.from('profiles').select('id, full_name').in('id', ids);
    if (profilesError) throw new Error(profilesError.message);
    const mentioned = mentionedMembers(note.text, ((profiles ?? []) as Array<{ id: string; full_name: string | null }>)
      .map((p) => ({ id: String(p.id), name: p.full_name })));
    if (!mentioned.length) return [];
    const hidden = await hiddenMembersFor(config, note.workspaceId, note.authorId);
    return mentioned.filter((id) => !hidden.has(id));
  } catch (err) {
    console.warn('[notes] who the note names could not be read:', err instanceof Error ? err.message : err);
    return [];
  }
}
