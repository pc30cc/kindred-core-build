// @vitest-environment node
/**
 * EVERY CODE A PLUGIN ANSWERS WITH HAS WORDS
 * (src/i18n/plugins/<locale>/errors.ts).
 *
 * A code that shared/plugins/errorCodes.ts does not know is shown as "That did
 * not work" with the code in small type. That is right for a fault of ours,
 * and useless for something the owner can put right. New codes appear in the
 * server's sources first, so this reads them there: each one gets an entry or
 * an alias, or stands in NO_WORDS_NEEDED under the reason it needs none.
 */
import { readFileSync, readdirSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { pluginsErrorsEn } from '@/i18n/plugins/en/errors';
import { pluginsErrorsFa } from '@/i18n/plugins/fa/errors';
import { pluginsErrorsTr } from '@/i18n/plugins/tr/errors';
import { GMAIL_ERROR_CODES } from '../../../server/services/channels/gmail/types';
import { YAHOO_ERROR_CODES } from '../../../server/services/channels/yahoo/types';
import type { ConnectionHealthState } from '../../../shared/commerce/types';
import { isConnectionErrorCode, PLUGIN_ERROR_KEYS, pluginErrorKeyOf } from '../../../shared/plugins/errorCodes';
import { PLUGIN_BLOCK_REASONS, storeProblemOf } from '../../../shared/plugins/state';

const DIRECTORIES = [
  'server/routes/commerce',
  'server/services/channels',
  'server/services/plugins',
  'server/services/commerce',
  'worker/channels',
  'channels',
];

const SOURCES = [
  ...readdirSync('server/routes').filter((name) => /^plugin\w*\.ts$/.test(name)).map((name) => `server/routes/${name}`),
  ...DIRECTORIES.flatMap((dir) =>
    readdirSync(dir, { recursive: true, encoding: 'utf8' }).filter((name) => name.endsWith('.ts')).map((name) => `${dir}/${name}`),
  ),
];

/** Where a code is said: a field or a variable named for one, a refusal that is built, thrown or sent, a type that lists them. */
const SAID = [
  /\b(?:error|reason|code|errorCode|error_code|lastErrorCode|last_error_code|setupWarning|setup_warning|warning|problem)\s*[:=](?!=)\s*([^,;{}\n]*)/g,
  /\b(?:new\s+\w*Error|fail|failed|failJob|refuse|refused|refusal|reject)\(([^;{}]*)/g,
  /\btype\s+\w*(?:Code|Problem)\s*=([^;]*);/g,
];
/**
 * On its own, or before the details of a stored reason ("send_outcome_unknown: …").
 * Two words at least: a single one in those places is a type, a status or a kind.
 */
const CODE = /['`]([a-z][a-z0-9]*(?:_[a-z0-9]+)+)(?:'|:)/g;

/** Each code, with the first file that says it. */
const CODES = new Map<string, string>();
for (const file of SOURCES) {
  const source = readFileSync(file, 'utf8');
  for (const place of SAID) {
    for (const [, said] of source.matchAll(place)) {
      for (const [, code] of said.matchAll(CODE)) if (!CODES.has(code)) CODES.set(code, file);
    }
  }
}

const NO_WORDS_NEEDED: Record<string, readonly string[]> = {
  'A fault of ours, or a request the panel does not make: the general words, with the code for our support.': [
    'attachment_fetch_failed', 'internal_error', 'invalid_connection_id', 'not_found', 'sync_not_applicable', 'unexpected_error',
  ],
  'Stands beside `reason`, which is what the panel reads.': ['connect_failed'],
  'Between us and the plugin on the shop’s own site: the pairing handshake and signed requests.': [
    'already_used', 'bad_signature', 'body_too_large', 'clock_skew', 'empty_body', 'invalid_base_url', 'invalid_challenge',
    'handshake_failed', 'invalid_code', 'invalid_event_shape', 'invalid_json', 'invalid_provider', 'invalid_redirect', 'invalid_state',
    'invalid_store', 'invalid_verifier', 'missing_signature_headers', 'not_authorized', 'store_already_connected', 'unknown_installation',
    'unsafe_origin',
  ],
  'What the AI is told when a customer asks about their own account or order.': [
    'account_permission_denied', 'identity_expired', 'identity_required', 'order_access_denied', 'order_not_found',
    'variation_not_available',
  ],
  'Said to the visitor in the widget, or written to our log.': ['contact_update_failed', 'invalid_destination'],
  'Between the gateway, the worker, the provider and Core.': [
    'access_denied', 'core_unreachable', 'gateway_not_configured', 'ingest_unavailable', 'invalid_operation',
    'transport_error', 'unsupported_operation', 'unsupported_provider',
  ],
  'Why one file of a customer did not arrive: said in the conversation.': [
    'attachment_row_insert_failed', 'attachment_row_read_failed', 'attachment_row_refused', 'attachment_row_update_failed', 'file_too_large', 'host_not_allowed', 'invalid_url', 'mime_type_not_allowed',
    'storage_mb', 'storage_mb_limit_reached', 'upload_failed',
  ],
  'Why an address may not be called: the store’s own code says it with words.': ['dns_failure'],
  'Not a refusal: how a store was chosen, what a delivery report changed, what an open Inbox is told.': [
    'already_terminal', 'contact_updated', 'not_failable', 'only_one', 'other_site', 'out_of_order', 'outbound_delivery_failed',
    'page_origin', 'switched_off',
  ],
};
const EXCUSED = new Set(Object.values(NO_WORDS_NEEDED).flat());

describe('the codes the server can answer with', () => {
  it('are read from the sources', () => {
    // One of each place a code is said in; none found would make the rest of this file mean nothing.
    for (const code of ['worker_pending', 'number_not_registered', 'x_access_withdrawn', 'gmail_token_revoked', 'commerce_timeout']) {
      expect([...CODES.keys()]).toContain(code);
    }
  });

  it('are all explained, or need no words for a reason given here', () => {
    const unexplained = [...CODES].filter(([code]) => !pluginErrorKeyOf(code) && !EXCUSED.has(code)).map(([code, file]) => `${code} (${file})`);
    expect(unexplained).toEqual([]);
  });

  it('are excused only while they are said, and have no words', () => {
    expect([...EXCUSED].filter((code) => !CODES.has(code)).map((code) => `${code}: nothing says it any more, take it out of the list`)).toEqual([]);
    expect([...EXCUSED].filter((code) => pluginErrorKeyOf(code)).map((code) => `${code}: has words now, take it out of the list`)).toEqual([]);
  });

  it('of the mailboxes are all explained, also those built from the provider’s name', () => {
    const consent = ['access_denied', 'admin_policy_enforced', 'invalid_state', 'unexpected_error'];
    const built = ['gmail', 'yahoo'].flatMap((provider) => consent.map((code) => `${provider}_${code}`));
    expect([...GMAIL_ERROR_CODES, ...YAHOO_ERROR_CODES, ...built].filter((code) => !pluginErrorKeyOf(code))).toEqual([]);
  });

  it('say why a plugin cannot be connected, and what is wrong with a connected store', () => {
    // `disconnected` is a store that was taken away: it is listed nowhere.
    const states: Record<Exclude<ConnectionHealthState, 'disconnected'>, true> = {
      connected: true, degraded: true, reconnecting: true, authentication_error: true, plugin_outdated: true,
      protocol_mismatch: true, stale_origin: true, offline: true,
    };
    const problems = Object.keys(states).map((health) => storeProblemOf(health)).filter((problem) => problem !== null);
    expect(problems.length).toBeGreaterThan(0);
    expect([...PLUGIN_BLOCK_REASONS, ...problems].filter((code) => !pluginErrorKeyOf(code))).toEqual([]);
  });
});

const LOCALES = { en: pluginsErrorsEn, fa: pluginsErrorsFa, tr: pluginsErrorsTr };
const TEXTS = Object.entries(LOCALES).flatMap(([locale, entries]) =>
  Object.entries(entries).flatMap(([key, { title, body }]) => [
    { at: `${locale}.${key}.title`, locale, text: title },
    { at: `${locale}.${key}.body`, locale, text: body },
  ]),
);
const offenders = (test: (text: string, locale: string) => boolean) => TEXTS.filter(({ text, locale }) => test(text, locale)).map(({ at, text }) => `${at}: ${text}`);

it('tells a refusal of the whole account from one customer who cannot be reached', () => {
  const account = [
    'telegram_401', 'whatsapp_190', 'whatsapp_10', 'whatsapp_133010', 'whatsapp_368', 'whatsapp_131031', 'whatsapp_131037', 'whatsapp_131042',
    'instagram_190', 'instagram_368', 'x_credits_exhausted', 'x_access_withdrawn',
  ];
  const customer = [
    'telegram_403', 'whatsapp_131047', 'whatsapp_130497', 'whatsapp_131030', 'instagram_551', 'x_recipient_refused', 'x_message_refused',
    'file_not_accepted', 'telegram_429', 'whatsapp_131016', 'something_new', '', null,
  ];
  expect(account.filter((code) => !isConnectionErrorCode(code))).toEqual([]);
  expect(customer.filter(isConnectionErrorCode)).toEqual([]);
});

describe('the words', () => {
  it.each(Object.keys(LOCALES) as Array<keyof typeof LOCALES>)('%s: a title and a sentence for every key', (locale) => {
    expect(Object.keys(LOCALES[locale]).sort()).toEqual(['generic', ...PLUGIN_ERROR_KEYS].sort());
    expect(TEXTS.filter((entry) => entry.locale === locale && !entry.text.trim()).map(({ at }) => at)).toEqual([]);
  });

  it('hold no code, no name of a server setting, no HTTP status and no token but the plugin’s name', () => {
    expect(offenders((text) => /[{}]|[a-z0-9]_[a-z0-9]|\b[45]\d\d\b/i.test(text.replaceAll('{{provider}}', '')))).toEqual([]);
  });

  it('leave the plugin’s name where the grammar holds for every one of them', () => {
    // Turkish suffixes follow the last vowel of a name. A Persian sentence that begins with «بله» says "yes".
    expect(offenders((text, locale) => locale === 'tr' && /\{\{provider\}\}['’\p{L}]/u.test(text))).toEqual([]);
    expect(offenders((text, locale) => locale === 'fa' && /(?:^|[.؟!؛:]\s*)\{\{provider\}\}/.test(text))).toEqual([]);
  });
});
