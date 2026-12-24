/**
 * Credential redaction shared by Core, the Channels Gateway and the Channels
 * Worker.
 *
 * Lives in `shared/` on purpose: Core must be able to redact provider
 * credentials out of error strings WITHOUT importing a provider client (those
 * live in `channels/providers/**` and are the only code allowed to open a
 * socket to a provider).
 */

/** The digits are read from the first of a run only, however long it is. */
const BOT_TOKEN = /(?<!\d)\d{6,}:[A-Za-z0-9_-]{20,}/g;

/**
 * Meta's access tokens: `EA…` (Page, system user) and `IG…` (Instagram Login),
 * 100 characters and more. An id that happens to begin the same is shorter.
 */
const META_TOKEN = /(?<![A-Za-z0-9_-])(?:EA|IG)[A-Za-z0-9]{60,}/g;

/** Redacts any bot token or Meta access token accidentally present in a string. */
export function redactToken(text: string): string {
  return String(text).replace(BOT_TOKEN, '[REDACTED_BOT_TOKEN]').replace(META_TOKEN, '[REDACTED_ACCESS_TOKEN]');
}
