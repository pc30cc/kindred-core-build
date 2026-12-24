/**
 * The Inbox's own search, over the rows its list holds: the name a row shows,
 * and the e-mail and phone of the person, those they typed without a
 * confirmation included. Digits match whatever the keyboard types them in.
 */
import { toLatinDigits } from '@/lib/persian-digits';

interface SearchedContact {
  email?: string | null;
  phone?: string | null;
  metadata?: unknown;
}

/** A phone as its digits, without the zeros a country or a trunk prefix begins with. */
const phoneDigits = (value: string) => value.replace(/\D/g, '').replace(/^0+/, '');

export function matchesInboxSearch(search: string, name: string, contact: SearchedContact | null | undefined): boolean {
  const query = toLatinDigits(search).trim().toLowerCase();
  if (!query) return true;
  const meta = (contact?.metadata ?? {}) as Record<string, unknown>;
  const given = (field: 'email' | 'phone') => [contact?.[field], meta[`unverified_${field}`], meta[`other_${field}`]]
    .filter((v): v is string => typeof v === 'string');
  if ([name, ...given('email')].some((v) => toLatinDigits(v).toLowerCase().includes(query))) return true;
  // Only what can be a phone: digits and the marks people write between them.
  const digits = /^[\d\s()+.-]+$/.test(query) ? phoneDigits(query) : '';
  return !!digits && given('phone').some((v) => phoneDigits(toLatinDigits(v)).includes(digits));
}
