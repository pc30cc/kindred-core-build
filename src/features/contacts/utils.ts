import type { Contact } from '@/types/models';
import { formatRelative } from '@/lib/date';
import { contactDisplayName, type ContactDisplayT, type DisplayGeoInfo } from '@/lib/contact-display';
import { localizedLocationLabel } from '@/lib/geo/localizedGeo';
import { flagEmoji } from '@/hooks/useVisitorNetwork';
import { csvFile, readCsvText } from '../../../shared/csv';
import { isContactPhone } from '../../../shared/contactRow';
import { isContactExistsError } from '@/lib/contacts-api';
import { phoneMatcher, searchable, textMatcher, type SearchableText } from '@/lib/searchText';
import { settingsErrorMessage } from '@/lib/settingsErrors';
import type { TranslationKey } from '@/i18n';

/** What to tell the person when creating, importing or saving a contact failed. */
export function contactSaveError(err: unknown, t: (key: TranslationKey, params?: Record<string, string | number>) => string): string {
  if (isContactExistsError(err)) return t('contacts.alreadyExists');
  return settingsErrorMessage(err, t);
}

/** Whether the server would refuse a phone typed on a contact's form; the number the contact has (`held`) is saved as it is. */
export function phoneRefused(typed: string, held?: string | null): boolean {
  const phone = typed.trim();
  return !!phone && phone !== (held ?? '').trim() && !isContactPhone(phone);
}

export function getInitials(name?: string | null, email?: string | null): string {
  if (name && name.trim()) {
    const parts = name.trim().split(/\s+/);
    return ((parts[0]?.[0] ?? '') + (parts[1]?.[0] ?? '')).toUpperCase() || '?';
  }
  if (email) return email.charAt(0).toUpperCase();
  return '?';
}

/**
 * Delegates to the canonical resolver (src/lib/contact-display.ts) so
 * Contacts never disagrees with Inbox about what an anonymous visitor is
 * called.
 *
 * City precedence: `networkGeo` (when the caller has one — the live
 * session-based geo from useVisitorNetworkBatchByContact/useVisitorNetwork,
 * the SAME canonical source Inbox reads) wins over `metadata.city` (a
 * snapshot only ever written once a visitor identifies — see
 * identityMerge.ts's resolveContactGeoPatch — so it can be stale or, for a
 * still-anonymous contact, simply absent). Callers that don't have a
 * network profile handy (or haven't fetched one) still get the
 * metadata.city fallback for free, so this stays a drop-in for existing
 * call sites.
 *
 * @param networkGeo the live network profile's `geo` (preferred — carries
 *   `country_code` so city localization can't collide two same-named
 *   cities), a bare city string (legacy call sites), or omitted.
 * @param locale active UI locale — drives city/country localization.
 */
export function getDisplayName(
  c: Contact,
  t: ContactDisplayT,
  networkGeo?: DisplayGeoInfo | string | null,
  locale?: string,
): string {
  let geoInfo: DisplayGeoInfo;
  if (typeof networkGeo === 'object' && networkGeo !== null) {
    geoInfo = { ...networkGeo };
  } else {
    geoInfo = { city: typeof networkGeo === 'string' ? networkGeo : undefined };
  }
  if (!geoInfo.city) {
    const meta = getLocationFromMetadata(c);
    geoInfo.city = meta.city ?? null;
    geoInfo.country_code = geoInfo.country_code ?? meta.countryCode ?? null;
  }
  return contactDisplayName(c, c.id, t, geoInfo, locale);
}

/**
 * Localized "City, Country" label for the Contacts location column/rows.
 * Prefers the live network profile (has `country_code`) over the
 * `metadata.city`/`metadata.country` snapshot, mirroring `getDisplayName`'s
 * own precedence so Contacts never shows two different cities for the same
 * contact in the same view.
 */
export function getLocalizedLocation(
  c: Contact,
  locale: string,
  networkGeo?: DisplayGeoInfo | null,
): { label: string | null; flag: string | null } {
  const meta = getLocationFromMetadata(c);
  const geo: DisplayGeoInfo = networkGeo?.city || networkGeo?.country_code
    ? networkGeo
    : { city: meta.city ?? null, country_code: meta.countryCode ?? null };
  const label = localizedLocationLabel(
    { city: geo.city, country_code: geo.country_code, region: geo.region, country: meta.country ?? null },
    locale,
  );
  // metadata.country_flag is only written once a visitor identifies, so fall
  // back to deriving the flag from whichever country code we actually have.
  const flag = meta.flag ?? (flagEmoji(geo.country_code) || null);
  return { label, flag };
}


/** Locale-aware relative time (Persian/Turkish/English follow the active UI locale). */
export function timeAgo(dateStr?: string | null): string {
  if (!dateStr) return '—';
  return formatRelative(dateStr);
}

export function getCompanyFromMetadata(c: Contact): string | null {
  const meta = (c.metadata ?? {}) as Record<string, unknown>;
  const company = (meta.company ?? meta.org ?? meta.organization) as string | undefined;
  return company || null;
}

/**
 * An e-mail or phone this person gave (in the chat, or in the shop they signed
 * in to) that is not in the contact's own field, because another contact holds
 * it or this one has a confirmed one: the server keeps it in the metadata
 * (server/services/widget/claimedIdentity.ts). Null when there is none.
 */
export function getUnconfirmedIdentifier(
  c: { email?: string | null; phone?: string | null; metadata?: unknown },
  field: 'email' | 'phone',
): string | null {
  const meta = (c.metadata ?? {}) as Record<string, unknown>;
  const norm = (v: string) => (field === 'email' ? v.trim().toLowerCase() : v.replace(/[^0-9+]/g, ''));
  const own = norm(c[field] ?? '');
  for (const value of [meta[`unverified_${field}`], meta[`other_${field}`]]) {
    if (typeof value === 'string' && norm(value) && norm(value) !== own) return value;
  }
  return null;
}

export function getLocationFromMetadata(c: Contact): { city?: string; country?: string; flag?: string; countryCode?: string } {
  const meta = (c.metadata ?? {}) as Record<string, unknown>;
  return {
    city: (meta.city as string) || undefined,
    country: (meta.country as string) || undefined,
    flag: (meta.country_flag as string) || undefined,
    countryCode: (meta.country_code as string) || undefined,
  };
}

export function getScoreFromMetadata(c: Contact): number {
  const meta = (c.metadata ?? {}) as Record<string, unknown>;
  const s = Number(meta.score);
  if (Number.isFinite(s) && s >= 0 && s <= 5) return s;
  return 0;
}

/** A contact's texts folded once; the list keeps the same object until the contact changes. */
const searchTexts = new WeakMap<Contact, SearchableText>();

/** The contact list's search: name, e-mail, phone and company, however they are typed (lib/searchText.ts). */
export function matchContacts(query: string): (contact: Contact) => boolean {
  const inText = textMatcher(query);
  const inPhone = phoneMatcher(query);
  return (c) => {
    let text = searchTexts.get(c);
    if (!text) {
      text = searchable([c.name, c.email, c.phone, getCompanyFromMetadata(c)].filter(Boolean).join(' '));
      searchTexts.set(c, text);
    }
    return inText(text) || (!!c.phone && !!inPhone?.(c.phone));
  };
}

/** The contacts as a CSV file (`shared/csv.ts`), ready for `downloadCsvText`. */
export function exportContactsToCSV(contacts: Contact[], columns?: string[]): string {
  const cols = columns ?? ['name', 'email', 'phone', 'tags', 'company', 'notes', 'created_at', 'updated_at'];
  return csvFile([
    cols,
    ...contacts.map((c) => cols.map((col) => {
      if (col === 'tags') return (c.tags ?? []).join('|');
      if (col === 'company') return getCompanyFromMetadata(c);
      return (c as unknown as Record<string, unknown>)[col];
    })),
  ]);
}

/** What stands between the cells: what the first line has most of (Excel writes `;` where a comma is the decimal mark). */
function cellSeparator(src: string): string {
  const seen = { ',': 0, ';': 0, '\t': 0 };
  let inQ = false;
  for (const ch of src.trimStart()) {
    if (ch === '"') inQ = !inQ;
    else if (inQ) continue;
    else if (ch === '\n') break;
    else if (ch in seen) seen[ch as keyof typeof seen] += 1;
  }
  return (Object.keys(seen) as Array<keyof typeof seen>).reduce((most, ch) => (seen[ch] > seen[most] ? ch : most), ',');
}

/** One pass over the whole text: a line break ends a row only outside quotes. */
export function parseCSV(text: string): { headers: string[]; rows: string[][] } {
  const lines: string[][] = [];
  let row: string[] = [];
  let cur = '';
  let inQ = false;
  const endCell = () => {
    row.push(readCsvText(cur));
    cur = '';
  };
  const endRow = () => {
    endCell();
    // A line with nothing on it is no row.
    if (row.length > 1 || row[0].trim()) lines.push(row);
    row = [];
  };
  const src = text.replace(/\r\n?/g, '\n');
  const separator = cellSeparator(src);
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (inQ) {
      if (ch !== '"') cur += ch;
      else if (src[i + 1] === '"') {
        cur += '"';
        i++;
      } else inQ = false;
    } else if (ch === '"' && !cur.trim()) {
      // Only the start of a cell opens a quoted one; later it is a character.
      cur = '';
      inQ = true;
    } else if (ch === separator) endCell();
    else if (ch === '\n') endRow();
    else cur += ch;
  }
  endRow();
  const [headers = [], ...rows] = lines;
  return { headers: headers.map((h) => h.trim()), rows };
}

/** What a CSV column can be imported as; `label` is a translation key. */
export const CONTACT_FIELDS = [
  { key: 'name', label: 'contacts.colName' },
  { key: 'email', label: 'contacts.email' },
  { key: 'phone', label: 'contacts.phone' },
  { key: 'tags', label: 'contacts.importWizard.fieldTags' },
  { key: 'company', label: 'contacts.company' },
  { key: 'notes', label: 'contacts.notes' },
] as const;
