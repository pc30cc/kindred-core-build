/**
 * The Inbox's own search, over the rows its list holds: the name a row shows,
 * and the e-mail and phone of the person, those they typed without a
 * confirmation included. Letters, digits and phones match however they are
 * typed (lib/searchText.ts).
 */
import { phoneMatcher, searchable, textMatcher } from '@/lib/searchText';

interface SearchedContact {
  email?: string | null;
  phone?: string | null;
  metadata?: unknown;
}

export function matchesInboxSearch(search: string, name: string, contact: SearchedContact | null | undefined): boolean {
  if (!search.trim()) return true;
  const meta = (contact?.metadata ?? {}) as Record<string, unknown>;
  const given = (field: 'email' | 'phone') => [contact?.[field], meta[`unverified_${field}`], meta[`other_${field}`]]
    .filter((v): v is string => typeof v === 'string');
  const inText = textMatcher(search);
  if ([name, ...given('email')].some((v) => inText(searchable(v)))) return true;
  const inPhone = phoneMatcher(search);
  return !!inPhone && given('phone').some(inPhone);
}
