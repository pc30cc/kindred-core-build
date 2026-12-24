/**
 * THE STATE OF A PLUGIN IN A WORKSPACE — one word, decided in one place.
 *
 * GET /api/plugins/catalog sends it, and the Plugins list, a plugin's own
 * page and the attention banner only read it, so they cannot disagree.
 *
 * What is really connected comes first. An installation row alone never means
 * "active": it can exist with nothing connected (a set-up that was begun, a
 * mailbox whose consent was cancelled) and, for rows written before plugins
 * could be removed for real, it can say "uninstalled" while the mailbox or
 * the store is still connected.
 *
 * PURE module (no I/O), shared by the server and the panel.
 */

import { isConnectionErrorCode, pluginErrorKeyOf } from './errorCodes.js';

export const PLUGIN_STATES = [
  /** Announced, cannot be set up yet. */
  'coming_soon',
  /** Not offered here (switched off by the platform, or not configured). */
  'unavailable',
  /** The platform has it in maintenance. */
  'maintenance',
  /** The plan does not have it. */
  'locked',
  /** Can be set up. */
  'available',
  /** Set-up was begun, nothing is connected yet. */
  'setup',
  /** Connected and working. */
  'active',
  /** Connected, but something needs the owner. */
  'attention',
  /** Connected, switched off by the workspace. */
  'paused',
  /** Connected, but the plan no longer has it: nothing is received or sent. */
  'stopped',
] as const;
export type PluginState = (typeof PLUGIN_STATES)[number];

/** Why a plugin cannot be set up (or connected again) right now. */
export const PLUGIN_BLOCK_REASONS = [
  'coming_soon',
  'disabled_by_platform',
  'maintenance_mode',
  'not_installable',
  'not_configured',
  'plan_locked',
  'plan_unreadable',
] as const;
export type PluginBlockReason = (typeof PLUGIN_BLOCK_REASONS)[number];

/** One connected account: a bot, a page, a mailbox or a store. */
export interface PluginAccount {
  /** The store connection, for a plugin that holds several; null for the rest. */
  connectionId: string | null;
  /** How the customer knows it: @bot, an e-mail address, a shop's host. */
  label: string | null;
  /** Its own name (the bot's, the page's, the shop's), when there is one. */
  name: string | null;
  connectedAt: string | null;
  lastActivityAt: string | null;
  /** Switched off by the workspace. */
  paused: boolean;
  /** An error code the panel has words for; null while all is well. */
  problem: string | null;
  /** The same for something it works on with, worth telling its owner (channelWarningOf). */
  warning?: string | null;
}

export function pluginStateOf(input: {
  accounts: readonly PluginAccount[];
  blocked: PluginBlockReason | null;
  /** The plan in force stops what is connected. */
  planStopped: boolean;
  /** An installation exists and was not removed. */
  started: boolean;
}): PluginState {
  const { accounts, blocked } = input;
  if (accounts.length > 0) {
    if (input.planStopped) return 'stopped';
    if (accounts.every((account) => account.paused)) return 'paused';
    if (accounts.some((account) => !account.paused && account.problem)) return 'attention';
    return 'active';
  }
  switch (blocked) {
    case null:
      return input.started ? 'setup' : 'available';
    case 'coming_soon':
      return 'coming_soon';
    case 'maintenance_mode':
      return 'maintenance';
    case 'plan_locked':
      return 'locked';
    default:
      return 'unavailable';
  }
}

/** Whether something is connected, whatever became of it since. */
export function isPluginConnected(state: PluginState): boolean {
  return state === 'active' || state === 'attention' || state === 'paused' || state === 'stopped';
}

type ChannelRow = {
  status: string;
  external_account_id: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  last_error_code: string | null;
  last_error_at: string | null;
  metadata?: Record<string, unknown> | null;
};

/**
 * Whether a channel integration still holds an account. A connect that failed
 * leaves the row on `error` with no account claimed; a connection that broke
 * later keeps its account until it is disconnected.
 */
export function isChannelLinked(row: Pick<ChannelRow, 'status' | 'external_account_id'>): boolean {
  return row.status === 'connected' || (row.status === 'error' && !!row.external_account_id);
}

/** The step only the owner can do, in the provider's own dashboard, is still open. */
export const WEBHOOK_NOT_CONFIRMED = 'webhook_not_confirmed';

/**
 * When Meta called the address its owner entered there, with the right verify
 * token; null while it has not. The column `webhook_verified_at` does not say
 * it: until 2026-12 a connect wrote it before Meta had called at all.
 */
export function addressConfirmedAt(row: Pick<ChannelRow, 'metadata'>): string | null {
  const at = row.metadata?.webhook_confirmed_at;
  return typeof at === 'string' ? at : null;
}

/** Meta's webhooks arrive with a signature our App secret does not explain, and are refused. */
export const INVALID_SIGNATURE = 'invalid_signature';

/**
 * What is wrong with a connected channel, or null.
 *
 * `connected` alone hides four cases. A credential withdrawn at the provider
 * leaves the row `connected`, with the refusal newer than the last message
 * that went out; one visitor who blocked the bot is not that. Webhooks with a
 * wrong signature are refused until the App secret is put right. Where the
 * callback address is entered at the provider by hand (WhatsApp, Instagram),
 * nothing arrives until that is done, however valid the credential is. A
 * connect may have left a step open there (`metadata.setup_warning`), which a
 * message that arrives settles. X is read by us, so a reading that fails
 * (`x_poll_…`) is a problem until one succeeds, and an account still on the
 * old keys (`metadata.x_old_keys`) has to sign in before X stops taking them.
 */
export function channelProblemOf(row: ChannelRow, options: { manualWebhook: boolean }): string | null {
  const code = row.last_error_code;
  if (row.status === 'error') return code || 'unexpected_error';
  if (code === INVALID_SIGNATURE) return code;
  if (isConnectionErrorCode(code) && isAfter(row.last_error_at, row.last_outbound_at)) return pluginErrorKeyOf(code);
  if (code?.startsWith('x_poll_')) return pluginErrorKeyOf(code);
  if (options.manualWebhook && !addressConfirmedAt(row) && !row.last_inbound_at) return WEBHOOK_NOT_CONFIRMED;
  const { setup_warning: warning, setup_warning_at: since } = row.metadata ?? {};
  if (typeof warning === 'string' && typeof since === 'string' && isAfter(since, row.last_inbound_at)) return warning;
  if (row.metadata?.x_old_keys === true) return 'x_keys_retiring';
  return null;
}

/**
 * What the owner of a mailbox should know although it can be read and
 * answered from, or null: new mail comes late (Yahoo has not let us look for
 * a while) or unannounced (Google does not renew its alerts).
 */
export function channelWarningOf(row: Pick<ChannelRow, 'status' | 'last_error_code'>): string | null {
  if (row.status !== 'connected') return null;
  const key = pluginErrorKeyOf(row.last_error_code);
  return key === 'mail_poll_failed' || key === 'mail_watch_failed' ? key : null;
}

function isAfter(a: string | null, b: string | null): boolean {
  if (!a) return false;
  return !b || new Date(a).getTime() > new Date(b).getTime();
}

/**
 * What is wrong with a connected store, or null: its `health` and
 * `last_error_code` in commerce_connections. `degraded` is one slow answer,
 * which passes by itself, unless the store said that it cannot read some of
 * its own sections. `offline` covers a site that is down and one that did
 * answer, where our plugin is off or a firewall stands in the way: there the
 * last error says which.
 */
export function storeProblemOf(health: string | null | undefined, lastErrorCode?: string | null): string | null {
  const why = pluginErrorKeyOf(lastErrorCode);
  if (health === 'degraded') return why === 'store_schema_unsupported' ? why : null;
  if (health === 'offline' && why) return why;
  return !health || health === 'connected' || health === 'reconnecting' ? null : `store_${health}`;
}

/** Newest of the given times, for "last activity". */
export function latestTime(...times: Array<string | null | undefined>): string | null {
  let latest: string | null = null;
  for (const time of times) if (time && isAfter(time, latest)) latest = time;
  return latest;
}
