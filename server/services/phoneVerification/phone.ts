/**
 * Phone normalization. Canonical storage format is always E.164.
 *
 * Only Iran (+98) is enabled in this phase because the active SMS vendors are
 * Iranian; the country table below is the extension point — adding an entry is
 * enough to support a new country.
 */
import type { Edition } from '../../../shared/edition.js';

/**
 * Country table — adding an entry is enough to support a new country.
 * `dial` is the E.164 prefix (no `+`), `national` validates the subscriber
 * number after the trunk zero / country prefix has been stripped.
 */
export const COUNTRY_TABLE = {
  IR: { dial: '98', national: /^9\d{9}$/ },
  TR: { dial: '90', national: /^5\d{9}$/ },
  AE: { dial: '971', national: /^5\d{8}$/ },
  IQ: { dial: '964', national: /^7\d{9}$/ },
  AF: { dial: '93', national: /^7\d{8}$/ },
  GB: { dial: '44', national: /^7\d{9}$/ },
  DE: { dial: '49', national: /^1[5-7]\d{8,9}$/ },
} as const;

export const SUPPORTED_COUNTRIES = Object.keys(COUNTRY_TABLE) as unknown as readonly (keyof typeof COUNTRY_TABLE)[];
export type SupportedCountry = keyof typeof COUNTRY_TABLE;

export function isSupportedCountry(value: unknown): value is SupportedCountry {
  return typeof value === 'string' && (SUPPORTED_COUNTRIES as readonly string[]).includes(value);
}

/**
 * The country of an E.164 number, by its calling code; null for one outside
 * the table. The database keeps the same rule beside a stored number
 * (`phone_country_code`, migration 317b, with ANY_E164_COUNTRY for null).
 */
export function countryOfE164(e164: string | null | undefined): SupportedCountry | null {
  if (!e164) return null;
  const known = [...SUPPORTED_COUNTRIES]
    .sort((a, b) => COUNTRY_TABLE[b].dial.length - COUNTRY_TABLE[a].dial.length)
    .find((c) => e164.startsWith(`+${COUNTRY_TABLE[c].dial}`));
  return known ?? null;
}

const PERSIAN_DIGITS = '۰۱۲۳۴۵۶۷۸۹';
const ARABIC_DIGITS = '٠١٢٣٤٥٦٧٨٩';

/** Converts Persian/Arabic-Indic digits to ASCII and strips separators. */
export function toAsciiDigits(input: string): string {
  let out = '';
  for (const ch of String(input ?? '')) {
    const p = PERSIAN_DIGITS.indexOf(ch);
    if (p >= 0) { out += String(p); continue; }
    const a = ARABIC_DIGITS.indexOf(ch);
    if (a >= 0) { out += String(a); continue; }
    out += ch;
  }
  return out;
}

export type NormalizeResult =
  | { ok: true; e164: string; country: SupportedCountry }
  | { ok: false; reason: 'phone_invalid' | 'phone_country_not_supported' };

/**
 * Accepts `09121234567`, `9121234567`, `989121234567`, `+989121234567` and the
 * Persian/Arabic digit variants of each (same shapes for other countries).
 * Landlines are rejected.
 */
export function normalizePhoneToE164(input: unknown, country: unknown): NormalizeResult {
  if (!isSupportedCountry(country)) return { ok: false, reason: 'phone_country_not_supported' };
  if (typeof input !== 'string') return { ok: false, reason: 'phone_invalid' };

  let raw = toAsciiDigits(input).trim();
  const hadPlus = raw.startsWith('+');
  raw = raw.replace(/[\s\-().]/g, '');
  if (hadPlus) raw = raw.slice(1);
  if (!/^\d+$/.test(raw)) return { ok: false, reason: 'phone_invalid' };

  const entry = COUNTRY_TABLE[country];
  // Strip the international prefix / country code / trunk zero, then validate
  // the remaining national number for the selected country.
  let national = raw;
  if (national.startsWith('00' + entry.dial)) national = national.slice(2 + entry.dial.length);
  else if (national.startsWith(entry.dial) && national.length > entry.dial.length + 6) {
    national = national.slice(entry.dial.length);
  }
  if (national.startsWith('0')) national = national.slice(1);

  if (!entry.national.test(national)) return { ok: false, reason: 'phone_invalid' };
  return { ok: true, e164: `+${entry.dial}${national}`, country };
}

/**
 * Pseudo-country of the International edition's phone field: the number is
 * typed whole, in international form (`+` or `00`, then the country code).
 * ISO 3166 reserves `ZZ` for "unknown or unspecified".
 */
export const ANY_E164_COUNTRY = 'ZZ';

export type InternationalNormalizeResult =
  | { ok: true; e164: string; country: SupportedCountry | typeof ANY_E164_COUNTRY }
  | { ok: false; reason: 'phone_invalid' | 'phone_country_not_supported' };

/**
 * Any E.164 mobile number (International edition, delivered by Telnyx):
 * `+447700900123`, `00447700900123`, separators and Persian/Arabic digits
 * allowed. A number in a country of COUNTRY_TABLE keeps that country's own,
 * mobile-only rule; any other country only has to be well-formed E.164
 * (`+`, 7–15 digits, no leading zero) — Telnyx's Verify Profile decides which
 * destinations it serves.
 */
export function normalizeInternationalPhone(input: unknown): InternationalNormalizeResult {
  if (typeof input !== 'string') return { ok: false, reason: 'phone_invalid' };
  let raw = toAsciiDigits(input).trim().replace(/[\s\-().]/g, '');
  if (raw.startsWith('00')) raw = `+${raw.slice(2)}`;
  if (!/^\+[1-9]\d{6,14}$/.test(raw)) return { ok: false, reason: 'phone_invalid' };
  const known = countryOfE164(raw);
  if (known) return normalizePhoneToE164(raw, known);
  return { ok: true, e164: raw, country: ANY_E164_COUNTRY };
}

/**
 * A number typed for someone else (Super Admin, a shop's guest), by the
 * platform's edition. International: a whole number (`+` or `00` first) is
 * any country's; one without its country code is read only in the `country`
 * that was named with it, never guessed. Everywhere else: `country`'s own rule.
 */
export function normalizePhoneForEdition(
  input: unknown,
  edition: Edition | null,
  country: unknown,
): InternationalNormalizeResult {
  const whole = typeof input === 'string' && /^\s*(\+|00)/.test(toAsciiDigits(input));
  if (edition === 'international' && (whole || !isSupportedCountry(country))) return normalizeInternationalPhone(input);
  return normalizePhoneToE164(input, country);
}

/**
 * A person's own number, typed without naming its country (Settings →
 * Account), by the rules their verification uses: International takes the
 * whole number (`+` or `00` first); everywhere else one without a country
 * code is Iranian, and a whole one is read in its own country.
 */
export function normalizeOwnPhone(input: unknown, edition: Edition | null): InternationalNormalizeResult {
  const typed = typeof input === 'string' ? toAsciiDigits(input).trim().replace(/[\s\-().]/g, '').replace(/^00/, '+') : '';
  return normalizePhoneForEdition(input, edition, edition === 'international' ? undefined : countryOfE164(typed) ?? 'IR');
}

/** An Iranian fixed line with its area code: `02188887777`, `982188887777`, `+98 21 …`. */
const IRAN_FIXED_LINE = /^(?:0|\+?98)([1-8]\d{9})$/;

/**
 * The number of a contact the team types or imports (digits, `+` or `00` in
 * front), whole: `00…` is `+…`, and in the Iranian edition a mobile number or
 * a fixed line without its country code is Iranian. Unlike the numbers a code
 * is sent to, one that fits none of these is no error: it stays as it is.
 */
export function wholeContactPhone(number: string, edition: Edition | null): string {
  const whole = number.replace(/^00(?=[1-9]\d{6,14}$)/, '+');
  if (edition !== 'iran' || /^\+(?!98)/.test(whole)) return whole;
  const mobile = normalizePhoneToE164(whole, 'IR');
  if (mobile.ok === true) return mobile.e164;
  const fixed = IRAN_FIXED_LINE.exec(whole);
  return fixed ? `+98${fixed[1]}` : whole;
}

/** What `wholeContactPhone` reads as this number, itself first: how a contact stored before may hold it. */
export function contactPhoneSpellings(number: string, edition: Edition | null): string[] {
  if (!number.startsWith('+')) return [number];
  const spellings = [number, `00${number.slice(1)}`];
  const national = edition === 'iran' && number.startsWith('+98') ? number.slice(3) : '';
  if (national) spellings.push(`98${national}`, `0${national}`, national);
  return spellings.filter((s) => wholeContactPhone(s, edition) === number);
}

/** `+989121234567` → `+98912*****67`. Used everywhere a phone is displayed. */
export function maskE164(phone: string | null | undefined): string | null {
  if (!phone) return null;
  const digits = String(phone).replace(/\D/g, '');
  if (digits.length <= 7) return null;
  const head = digits.slice(0, 5);
  const tail = digits.slice(-2);
  return `+${head}${'*'.repeat(digits.length - 7)}${tail}`;
}

/**
 * Adapter-facing local format. The database always keeps E.164.
 *
 * EVERY path that hands a phone number to the SMS service must go through
 * this: the Iranian vendors reject `+989121234567` and want `09121234567`.
 * That applies to plain notifications (invitations, billing) just as much as
 * to OTPs -- a rejected send is a rejected send.
 *
 * The `typeof` guard is deliberate. Some callers read the number straight out
 * of an untyped job payload, where it can be null; returning it untouched
 * lets their own "no recipient" handling deal with it instead of throwing
 * here.
 */
export function toProviderFormat(e164: string): string {
  return typeof e164 === 'string' && e164.startsWith('+98') ? `0${e164.slice(3)}` : e164;
}