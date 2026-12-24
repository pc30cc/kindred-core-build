/**
 * Canonical subject identity resolver.
 *
 * Every export/delete query in the worker MUST use the resolved set
 * returned here (contact_ids + visitor_ids + emails) as the filter.
 * Never trust the raw subject_id alone — it would miss merged identities.
 */

import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { findHolders, otherKey, unverifiedKey } from '../widget/claimedIdentity.js';
import type {
  PrivacySubjectType,
  ResolvedSubject,
} from './types.js';

/**
 * The e-mail addresses only noted on the subject's contacts (typed in the
 * chat, claimedIdentity.ts): the visitor's reply email goes to such a one too.
 * One that another contact of the workspace has in its own field is that
 * contact's, and so are its mails: it goes with that contact.
 */
async function notedEmails(
  sb: ReturnType<typeof getServiceClient>,
  workspaceId: string,
  contactIds: string[],
  known: string[],
): Promise<string[]> {
  const { data, error } = await sb.from('contacts').select('metadata').eq('workspace_id', workspaceId).in('id', contactIds);
  if (error) throw new Error(`the contacts' noted addresses were not read: ${error.message}`);
  // Another spelling of an address counts: the rows are found by the exact one.
  const out: string[] = [];
  for (const { metadata } of (data || []) as Array<{ metadata: Record<string, unknown> | null }>) {
    for (const value of [metadata?.[unverifiedKey('email')], metadata?.[otherKey('email')]]) {
      if (typeof value !== 'string' || !value.trim() || known.includes(value) || out.includes(value)) continue;
      const { email: holder } = await findHolders(sb, workspaceId, value, null);
      if (!holder || contactIds.includes(holder.id)) out.push(value);
    }
  }
  return out;
}

export async function resolveSubject(
  config: ServerConfig,
  workspaceId: string | null,
  subjectType: PrivacySubjectType,
  subjectId: string,
): Promise<ResolvedSubject> {
  const sb = getServiceClient(config);

  // The SQL function accepts a workspace_id (uuid). For user-subject jobs
  // we still call it with NULL — the function handles that branch.
  const { data, error } = await sb.rpc('resolve_privacy_subject', {
    _workspace_id: workspaceId,
    _subject_type: subjectType,
    _subject_id: subjectId,
  });

  if (error) {
    throw new Error(`resolve_privacy_subject failed: ${error.message}`);
  }

  const raw = (data ?? {}) as Partial<Record<keyof ResolvedSubject, unknown>>;
  const contactIds: string[] = Array.isArray(raw.contact_ids) ? raw.contact_ids : [];
  const emails: string[] = Array.isArray(raw.emails) ? raw.emails : [];
  const noted = workspaceId && contactIds.length ? await notedEmails(sb, workspaceId, contactIds, emails) : [];
  return {
    contact_ids: contactIds,
    visitor_ids: Array.isArray(raw.visitor_ids) ? raw.visitor_ids : [],
    emails: [...emails, ...noted],
  };
}

export function isSubjectEmpty(s: ResolvedSubject): boolean {
  return (
    s.contact_ids.length === 0 &&
    s.visitor_ids.length === 0 &&
    s.emails.length === 0
  );
}