/**
 * THE CODES A PLUGIN ANSWERS WITH, and the words they are given.
 *
 * Routes, the Channels Worker, the mailbox adapters and the store connectors
 * each have their own codes (`gmail_token_revoked`, `telegram_401`,
 * `store_offline`…). The panel never shows one of them: `pluginErrorKeyOf`
 * says which entry of `plugins.errors` (src/i18n/plugins/<locale>/errors.ts)
 * explains it, and `null` means "say that it did not work, and name the code
 * for our support". A new code gets an entry, or an alias here; a test reads
 * the server's sources for codes that have neither
 * (src/test/plugins/pluginErrorTexts.test.ts).
 *
 * PURE module (no I/O).
 */

export const PLUGIN_ERROR_KEYS = [
  // Anything
  'network',
  'session_ended',
  'not_allowed',
  'rate_limited',
  'service_not_ready',
  // Why a plugin cannot be set up
  'unknown_plugin',
  'coming_soon',
  'disabled_by_platform',
  'maintenance_mode',
  'not_installable',
  'not_configured',
  'not_available_in_edition',
  'plan_locked',
  'plan_unreadable',
  'plugin_paused',
  'not_connected',
  // Messaging channels
  'invalid_token',
  'invalid_credentials',
  'credential_rejected',
  'duplicate_account',
  'different_account',
  'provider_unreachable',
  'provider_refused',
  'payment_required',
  'account_restricted',
  'name_not_approved',
  'country_not_reached',
  'test_number_only',
  'webhook_failed',
  'webhook_delete_failed',
  'webhook_not_confirmed',
  'invalid_signature',
  'operation_in_flight',
  'operation_abandoned',
  'worker_pending',
  'channels_worker_offline',
  'delivery_failed',
  'file_not_accepted',
  // WhatsApp, Instagram and X
  'permission_missing',
  'account_not_subscribed',
  'number_not_registered',
  'number_not_verified',
  'registration_pin_invalid',
  'registration_rate_limited',
  'registration_failed',
  'instagram_login_token',
  'x_dm_permission_missing',
  'x_credits_exhausted',
  'x_poll_failed',
  'x_message_refused',
  'x_recipient_refused',
  // X's own sign-in page
  'x_app_rejected',
  'x_access_denied',
  'x_sign_in_expired',
  'x_access_withdrawn',
  'x_keys_retiring',
  // Mailboxes
  'mail_auth_failed',
  'mail_access_denied',
  'mail_admin_blocked',
  'mail_link_expired',
  'mail_permission_missing',
  'mail_token_revoked',
  'mail_account_in_use',
  'mail_provider_error',
  'mail_watch_failed',
  'mail_poll_failed',
  'mail_send_failed',
  'mail_outcome_unknown',
  'mail_attachment_unreadable',
  // Stores
  'store_offline',
  'store_authentication_error',
  'store_plugin_outdated',
  'store_plugin_inactive',
  'store_protocol_mismatch',
  'store_stale_origin',
  'store_invalid_response',
  'store_timeout',
  'store_schema_unsupported',
  'store_switched_off',
  'store_catalog_syncing',
  'store_check_rate_limited',
  'store_sync_running',
  'store_catalog_too_large',
] as const;
export type PluginErrorKey = (typeof PLUGIN_ERROR_KEYS)[number];

const KEYS: ReadonlySet<string> = new Set(PLUGIN_ERROR_KEYS);

/** Codes that say the same as one of the keys above. */
const ALIASES: Readonly<Record<string, PluginErrorKey>> = {
  forbidden: 'not_allowed',
  insufficient_permissions: 'not_allowed',
  unknown_provider: 'unknown_plugin',
  // Asked in a way the panel does not ask, or not carried out: try again.
  invalid_request: 'operation_abandoned',
  invalid_profile: 'operation_abandoned',
  profile_update_failed: 'operation_abandoned',
  diagnostics_failed: 'operation_abandoned',
  disconnect_failed: 'operation_abandoned',
  update_failed: 'operation_abandoned',
  encryption_not_configured: 'service_not_ready',
  channels_not_configured: 'service_not_ready',
  credential_store_failed: 'service_not_ready',
  ingress_unavailable: 'service_not_ready',
  installed_from_store: 'not_connected',
  commerce_not_entitled: 'plan_locked',
  // Messaging channels
  duplicate_bot: 'duplicate_account',
  different_bot_requires_disconnect: 'different_account',
  account_claim_failed: 'operation_abandoned',
  state_transition_failed: 'operation_abandoned',
  provider_operation_failed: 'operation_abandoned',
  operation_not_queued: 'operation_abandoned',
  unknown_operation: 'operation_abandoned',
  set_webhook_failed: 'webhook_failed',
  webhook_url_mismatch: 'webhook_failed',
  webhook_verify_failed: 'webhook_failed',
  webhook_repair_failed: 'webhook_failed',
  repair_failed: 'webhook_failed',
  not_installed: 'not_connected',
  no_integration: 'not_connected',
  no_token: 'not_connected',
  worker_offline: 'channels_worker_offline',
  whatsapp_delivery_failed: 'delivery_failed',
  x_poll_401: 'credential_rejected',
  x_poll_402: 'x_credits_exhausted',
  x_poll_403: 'x_dm_permission_missing',
  x_poll_429: 'rate_limited',
  // Mailboxes: the same codes after `gmail_` and `yahoo_`
  mail_not_configured: 'not_configured',
  mail_not_connected: 'not_connected',
  mail_invalid_state: 'mail_link_expired',
  mail_insufficient_scope: 'mail_permission_missing',
  mail_account_already_connected: 'mail_account_in_use',
  mail_admin_policy_enforced: 'mail_admin_blocked',
  mail_rate_limited: 'rate_limited',
  mail_timeout: 'provider_unreachable',
  mail_network_error: 'provider_unreachable',
  mail_imap_error: 'mail_provider_error',
  mail_smtp_error: 'mail_send_failed',
  mail_watch_renewal_failed: 'mail_watch_failed',
  mail_unexpected_error: 'mail_provider_error',
  send_outcome_unknown: 'mail_outcome_unknown',
  attachment_unreadable: 'mail_attachment_unreadable',
  missing_params: 'mail_link_expired',
  // The Email Inbox's own (server/services/email/inbox.ts, enforceModule)
  module_status_unavailable: 'plan_unreadable',
  email_not_connected: 'not_connected',
  email_rate_limited: 'rate_limited',
  email_provider_error: 'mail_provider_error',
  email_inbox_unexpected_error: 'mail_provider_error',
  // Stores
  commerce_not_connected: 'store_switched_off',
  commerce_permission_denied: 'store_authentication_error',
  commerce_live_unavailable: 'store_offline',
  commerce_timeout: 'store_timeout',
  commerce_invalid_response: 'store_invalid_response',
  product_not_found: 'store_plugin_inactive',
  schema_unsupported: 'store_schema_unsupported',
  connector_outdated: 'store_plugin_outdated',
  protocol_mismatch: 'store_protocol_mismatch',
  catalog_syncing: 'store_catalog_syncing',
  check_rate_limited: 'store_check_rate_limited',
  sync_already_running: 'store_sync_running',
  catalog_too_large: 'store_catalog_too_large',
  // Its key is replaced by connecting it again from the shop.
  repair_required: 'store_authentication_error',
};

/**
 * The provider's own code: an HTTP status (`telegram_401`, `x_429`), or
 * Meta's number (`whatsapp_190`). Older rows say `bot_api_401`.
 */
const PROVIDER_CODE = /^(bot_api|telegram|bale|whatsapp|instagram|x|gmail|yahoo)_(\d{1,8})$/;

/**
 * Meta answers most refusals with HTTP 400 and says why in a number of its
 * own (WhatsApp's list: developers.facebook.com, "Cloud API error codes"). The
 * seven-digit ones are sub-codes of the Messenger Platform, which Instagram
 * shares.
 */
const META_KEYS: Readonly<Record<number, PluginErrorKey>> = {
  // The token: expired or withdrawn; without a permission or access to the account.
  190: 'credential_rejected',
  3: 'permission_missing',
  10: 'permission_missing',
  131005: 'permission_missing',
  // The number is not registered with the Cloud API, or cannot be yet.
  133010: 'number_not_registered',
  133006: 'number_not_verified',
  133005: 'registration_pin_invalid',
  133008: 'registration_rate_limited',
  133009: 'registration_rate_limited',
  133015: 'registration_rate_limited',
  133016: 'registration_rate_limited',
  // The account as a whole is held back: blocked for a rule or locked; its number's name; its payment.
  368: 'account_restricted',
  131031: 'account_restricted',
  131037: 'name_not_approved',
  131042: 'payment_required',
  // Meta itself is down for a moment.
  1: 'provider_unreachable',
  2: 'provider_unreachable',
  131000: 'provider_unreachable',
  131016: 'provider_unreachable',
  131057: 'provider_unreachable',
  133004: 'provider_unreachable',
  // Too much at once.
  4: 'rate_limited',
  17: 'rate_limited',
  32: 'rate_limited',
  613: 'rate_limited',
  80007: 'rate_limited',
  130429: 'rate_limited',
  131048: 'rate_limited',
  131056: 'rate_limited',
  // This one person, and waiting does not help: their country, or a test number's own list.
  130497: 'country_not_reached',
  131030: 'test_number_only',
  // This one message: the 24 hours are over, or this person cannot be reached.
  551: 'delivery_failed',
  131026: 'delivery_failed',
  131047: 'delivery_failed',
  1545041: 'delivery_failed',
  2018065: 'delivery_failed',
  2018108: 'delivery_failed',
  2018278: 'delivery_failed',
  2534022: 'delivery_failed',
  // The file of this one: its kind or its size.
  131053: 'file_not_accepted',
};

function keyOfProviderCode(provider: string, code: number): PluginErrorKey | null {
  if (provider === 'whatsapp' || provider === 'instagram') {
    if (META_KEYS[code]) return META_KEYS[code];
    if (code >= 200 && code <= 299) return 'permission_missing';
  }
  if (code === 401) return 'credential_rejected';
  if (code === 403) return 'provider_refused';
  if (code === 429) return 'rate_limited';
  if (code === 0 || (code >= 500 && code <= 599)) return 'provider_unreachable';
  return null;
}

/** Which entry of `plugins.errors` explains this code; null when none does. */
export function pluginErrorKeyOf(code: unknown): PluginErrorKey | null {
  if (typeof code !== 'string' || !code) return null;
  if (KEYS.has(code)) return code as PluginErrorKey;
  const alias = ALIASES[code];
  if (alias) return alias;
  const provider = PROVIDER_CODE.exec(code);
  if (provider) return keyOfProviderCode(provider[1], Number(provider[2]));
  const reply = REPLY_CODE.exec(code);
  if (reply) return REPLY_KEYS[reply[1]];
  const mail = /^(?:gmail|yahoo)_(.+)$/.exec(code);
  if (mail) return pluginErrorKeyOf(`mail_${mail[1]}`);
  return null;
}

/** What the worker itself says of a reply that did not go out: `telegram_blocked`, `whatsapp_file`. */
const REPLY_CODE = /^(?:telegram|bale|whatsapp|instagram|x)_(disconnected|blocked|window_closed|file)$/;
const REPLY_KEYS: Readonly<Record<string, PluginErrorKey>> = {
  disconnected: 'not_connected',
  blocked: 'delivery_failed',
  window_closed: 'delivery_failed',
  file: 'file_not_accepted',
};

const CONNECTION_KEYS: ReadonlySet<PluginErrorKey> = new Set<PluginErrorKey>([
  'credential_rejected',
  'invalid_credentials',
  'permission_missing',
  'number_not_registered',
  'number_not_verified',
  'instagram_login_token',
  'x_dm_permission_missing',
  'x_credits_exhausted',
  'x_access_withdrawn',
  'payment_required',
  'account_restricted',
  'name_not_approved',
]);

/**
 * Whether a refusal is about the connection itself (its token, a permission,
 * the number, the account at the provider) and so stops every message, unlike
 * one person who blocked the bot or whose 24 hours are over. Only such a code
 * is kept as the integration's `last_error_code`.
 */
export function isConnectionErrorCode(code: unknown): boolean {
  const key = pluginErrorKeyOf(code);
  return key !== null && CONNECTION_KEYS.has(key);
}
