/**
 * Whether a text carries a credential or a file's storage address, told by
 * its SHAPE: a value that looks like a key next to a name that says so, the
 * prefixes vendors give their keys, a signed link, a private key, an address
 * with a password in it, a place in the file storage.
 *
 * For text people wrote (questions, help articles, titles): "copy the client
 * secret from settings" or "Reset your password" is a sentence, not a
 * credential. An error text of a provider goes through redactSecrets
 * (shared/security/redactSecrets.ts), which takes any value after such a
 * name.
 */

/** A name that says the value after it is a credential, however it is written (`apiKey`, `client_secret`, `AWSAccessKeyId`). */
const NAME = '(?:token|secret|api[_ -]?key|access[_ -]?key|private[_ -]?key|password|passwd|signature|credential|authorization)';
/** `name: value`, `name=value`, `"name": "value"`, `Authorization: Bearer value`. */
const NAMED_VALUE = new RegExp(`${NAME}[\\w-]{0,30}["']?[ \\t]{0,3}[:=][ \\t]{0,3}["']?(?:(?:bearer|basic|token)[ \\t]{1,3})?([^\\s"'<>,;&]{8,})`, 'gi');
const BEARER = /\bbearer[ \t]{1,3}([\w.~+/=-]{8,})/gi;
/** Parameters whose names alone say little: they count in an address only. */
const ADDRESS_PARAMETER = /[?&](?:key|sig|auth)=([^\s"'<>&]{8,})/gi;
const VENDOR_KEY = /\b(?:sk|rk|pk)[-_]([\w-]{16,})/g;

const SHAPES: RegExp[] = [
  /\bAIza[\w-]{20,}/,
  /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/,
  /\b(?:gh[oprsu]_|github_pat_|glpat-)\w{16,}/,
  /\bxox[abeprs]-[\w-]{10,}/,
  // A signed token: three parts, the first two encoded JSON.
  /\beyJ[\w-]{8,2000}\.eyJ[\w-]{8,2000}\.[\w-]{8}/,
  /-----BEGIN [A-Z ]{0,20}PRIVATE KEY-----/,
  // redis://user:password@host
  /\b[a-z][a-z0-9+.-]{1,20}:\/\/[^\s/?#@:]{0,200}:[^\s/?#@]{1,200}@/i,
  // Where files are kept.
  /storage\.googleapis\.com|supabase\.co\/storage|\/storage\/v1\/object/i,
  /(?:storage|signed|public)[_-]?(?:path|url)["']?[ \t]{0,3}[:=][ \t]{0,3}["']?[^\s"'/]{0,200}\//i,
];

/**
 * A key is not a word: letters and digits together, or a long run of mixed
 * letters (`YOUR_API_KEY` is neither), and not the address of a page.
 */
function looksLikeKey(value: string): boolean {
  if (/^https?:/i.test(value)) return false;
  if (/[A-Za-z]/.test(value) && /\d/.test(value)) return true;
  return /[A-Za-z]{32,}/.test(value) && /[a-z]/.test(value) && /[A-Z]/.test(value);
}

export function carriesCredential(text: string | null | undefined): boolean {
  if (!text) return false;
  if (SHAPES.some((shape) => shape.test(text))) return true;
  return [NAMED_VALUE, BEARER, ADDRESS_PARAMETER, VENDOR_KEY]
    .some((named) => [...text.matchAll(named)].some((m) => looksLikeKey(m[1])));
}
