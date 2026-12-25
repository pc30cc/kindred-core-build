/**
 * Channel integration records — the join between a workspace plugin
 * installation and a concrete provider account (e.g. one Telegram bot).
 *
 * CANONICAL LIFECYCLE (must match the DB CHECK constraint in
 * 048_plugin_platform_and_channels.sql exactly):
 *
 *     pending → connected → disconnected
 *        └──────→ error ──────┘
 *
 * `public_integration_id` is a random, non-guessable id that appears in the
 * webhook URL path. It is the ONLY identifier the provider ever sees, and it
 * is what the Gateway uses to derive the expected webhook secret without a
 * database lookup. Where WE register that address (Telegram, Bale), a bot
 * that is let go takes it along: the row gets another one, so nothing the
 * provider still delivers for that bot can reach the row again. Where the
 * owner typed it into the provider's dashboard (WhatsApp, Instagram), it stays.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { roundedAccountId, sameAccountId } from '../../../shared/channels/accountId.js';
import { isConnectionErrorCode } from '../../../shared/plugins/errorCodes.js';
import { INVALID_SIGNATURE, isChannelLinked } from '../../../shared/plugins/state.js';

/** The only integration statuses the database will accept. */
export const CHANNEL_INTEGRATION_STATUSES = ['pending', 'connected', 'disconnected', 'error'] as const;
export type ChannelIntegrationStatus = (typeof CHANNEL_INTEGRATION_STATUSES)[number];

/** Every column of public.channel_integrations, and nothing else. */
export const CHANNEL_INTEGRATION_COLUMNS = [
  'id',
  'workspace_id',
  'installation_id',
  'provider',
  'public_integration_id',
  'external_account_id',
  'display_name',
  'username',
  'status',
  'webhook_registered_at',
  'webhook_verified_at',
  'last_inbound_at',
  'last_outbound_at',
  'last_error_code',
  'last_error_at',
  'metadata',
  'created_at',
  'updated_at',
] as const;

export type ChannelIntegration = {
  id: string;
  public_integration_id: string;
  workspace_id: string;
  installation_id: string;
  provider: string;
  status: ChannelIntegrationStatus;
  external_account_id: string | null;
  display_name: string | null;
  username: string | null;
  webhook_registered_at: string | null;
  webhook_verified_at: string | null;
  last_inbound_at: string | null;
  last_outbound_at: string | null;
  last_error_code: string | null;
  last_error_at: string | null;
  metadata: Record<string, unknown>;
  created_at?: string;
  updated_at?: string;
};

/** Columns a service is allowed to patch. Anything else is a contract bug. */
export const CHANNEL_INTEGRATION_MUTABLE_COLUMNS = [
  'public_integration_id',
  'status',
  'external_account_id',
  'display_name',
  'username',
  'webhook_registered_at',
  'webhook_verified_at',
  'last_inbound_at',
  'last_outbound_at',
  'last_error_code',
  'last_error_at',
  'metadata',
] as const;

export type ChannelIntegrationPatch = Partial<
  Pick<ChannelIntegration, (typeof CHANNEL_INTEGRATION_MUTABLE_COLUMNS)[number]>
>;

/**
 * Since when the account is connected. The row itself is as old as the first
 * attempt, which is all that a connection from before 2026-12 can say.
 */
export function connectedSince(row: Pick<ChannelIntegration, 'metadata' | 'created_at'>): string | null {
  const at = row.metadata?.connected_at;
  return typeof at === 'string' ? at : (row.created_at ?? null);
}

/**
 * What the row says once a mailbox is connected. Signed in again, the same
 * mailbox goes on where it was; another one starts without the times and the
 * `readingMarks` of the one before.
 */
export function connectedMailbox(integration: ChannelIntegration, email: string, readingMarks: readonly string[]) {
  const same = isChannelLinked(integration) && integration.external_account_id === email;
  const metadata = { ...integration.metadata };
  if (!same) {
    for (const mark of readingMarks) delete metadata[mark];
    metadata.connected_at = new Date().toISOString();
  }
  return {
    status: 'connected',
    external_account_id: email,
    display_name: email,
    username: email,
    ...(same ? {} : { last_inbound_at: null, last_outbound_at: null }),
    last_error_code: null,
    last_error_at: null,
    metadata,
  } satisfies ChannelIntegrationPatch;
}

export function newPublicIntegrationId(): string {
  return randomBytes(24).toString('base64url');
}

export class DuplicateProviderAccountError extends Error {
  constructor(readonly provider: string) {
    super(`${provider} account is already connected to another workspace`);
    this.name = 'DuplicateProviderAccountError';
  }
}

type NewIntegration = { workspaceId: string; installationId: string; provider: string };

/**
 * An installation starts with one integration, which therefore takes its id:
 * of two requests that create it at once, the second gets the row of the first.
 */
export async function createIntegration(
  config: ServerConfig,
  input: NewIntegration,
  id: string = input.installationId,
): Promise<ChannelIntegration> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('channel_integrations')
    .insert({
      id,
      public_integration_id: newPublicIntegrationId(),
      workspace_id: input.workspaceId,
      installation_id: input.installationId,
      provider: input.provider,
      status: 'pending' satisfies ChannelIntegrationStatus,
    })
    .select('*')
    .single();
  if (error?.code === '23505') {
    const existing = await getIntegrationById(config, id);
    if (existing) return existing;
  }
  if (error) throw new Error(`integration create failed: ${error.message}`);
  return data as ChannelIntegration;
}

/**
 * The row to connect a mailbox on whose emails are copied to us: they hang on
 * it, so each mailbox has a row of its own. Another one connected later does
 * not bring the former one's emails back into the list; that one itself does.
 * `former` are the rows that still hold another mailbox of the installation.
 */
export async function integrationForMailbox(
  config: ServerConfig,
  input: NewIntegration,
  email: string,
): Promise<{ integration: ChannelIntegration; former: ChannelIntegration[] }> {
  const { data, error } = await getServiceClient(config)
    .from('channel_integrations')
    .select('*')
    .eq('installation_id', input.installationId);
  if (error) throw new Error(`integration read failed: ${error.message}`);
  const rows = (data ?? []) as ChannelIntegration[];
  const addressOf = (row: ChannelIntegration) => (row.external_account_id ?? row.username ?? '').toLowerCase();
  const integration =
    rows.find((row) => addressOf(row) === email.toLowerCase()) ??
    rows.find((row) => !addressOf(row)) ??
    (await createIntegration(config, input, rows.length ? randomUUID() : undefined));
  return { integration, former: rows.filter((row) => row.id !== integration.id && row.external_account_id) };
}

export async function getIntegrationByPublicId(
  config: ServerConfig,
  publicIntegrationId: string,
): Promise<ChannelIntegration | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('channel_integrations')
    .select('*')
    .eq('public_integration_id', publicIntegrationId)
    .maybeSingle();
  if (error) throw new Error(`integration read failed: ${error.message}`);
  return (data as ChannelIntegration | null) ?? null;
}

export async function getIntegrationById(
  config: ServerConfig,
  integrationId: string,
): Promise<ChannelIntegration | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('channel_integrations')
    .select('*')
    .eq('id', integrationId)
    .maybeSingle();
  if (error) throw new Error(`integration read failed: ${error.message}`);
  return (data as ChannelIntegration | null) ?? null;
}

/**
 * The installation's current integration: the one that holds a provider
 * account, else the newest. An installation has one, except a Yahoo mailbox
 * that was connected with several addresses, which has one per address
 * (yahoo/oauth.ts); only the connected one holds its account.
 */
export async function getIntegrationForInstallation(
  config: ServerConfig,
  installationId: string,
): Promise<ChannelIntegration | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('channel_integrations')
    .select('*')
    .eq('installation_id', installationId)
    .order('external_account_id', { ascending: true, nullsFirst: false })
    .order('created_at', { ascending: false })
    .limit(1)
    .maybeSingle();
  if (error) throw new Error(`integration read failed: ${error.message}`);
  return (data as ChannelIntegration | null) ?? null;
}

/**
 * Whether this workspace's integration takes no replies any more:
 * disconnected, or removed. False when it cannot be told.
 */
export async function isIntegrationOff(config: ServerConfig, workspaceId: string, integrationId: string): Promise<boolean> {
  const { data, error } = await getServiceClient(config)
    .from('channel_integrations')
    .select('status')
    .eq('id', integrationId)
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) {
    console.warn('[channels] integration status read failed:', error.message);
    return false;
  }
  return !data || (data as { status?: string }).status === 'disconnected';
}

export async function updateIntegration(
  config: ServerConfig,
  integrationId: string,
  patch: ChannelIntegrationPatch,
): Promise<void> {
  const { error } = await updateQuery(config, integrationId, patch);
  if (error) throw new Error(`integration update failed: ${error.message}`);
}

/**
 * The same, but only while the row still has the status it was read with.
 * False when it has not: somebody (a disconnect) was faster, and their change
 * stands.
 */
export async function updateIntegrationIfStill(
  config: ServerConfig,
  integration: ChannelIntegration,
  patch: ChannelIntegrationPatch,
): Promise<boolean> {
  const { data, error } = await updateQuery(config, integration.id, patch).eq('status', integration.status).select('id');
  if (error) throw new Error(`integration update failed: ${error.message}`);
  return (data ?? []).length > 0;
}

function updateQuery(config: ServerConfig, integrationId: string, patch: ChannelIntegrationPatch) {
  const row: Record<string, unknown> = { updated_at: new Date().toISOString() };
  for (const key of CHANNEL_INTEGRATION_MUTABLE_COLUMNS) {
    if (patch[key] !== undefined) row[key] = patch[key];
  }
  return getServiceClient(config).from('channel_integrations').update(row).eq('id', integrationId);
}

/**
 * Reserves a provider account for this integration BEFORE any provider-side
 * mutation happens.
 *
 * The DB is the only arbiter: `claim_channel_provider_account` takes a row
 * lock and relies on the partial unique index
 * `channel_integrations_account_unique` (now covering EVERY row that still
 * holds an account id, disconnected included — disconnect releases ownership
 * by nulling the column). Two concurrent connects of the same bot therefore
 * cannot both win, and a workspace whose bot was taken over by another
 * workspace is rejected before setWebhook is ever called.
 */
export async function claimProviderAccount(
  config: ServerConfig,
  integration: ChannelIntegration,
  externalAccountId: string,
): Promise<'claimed' | 'owned'> {
  const sb = getServiceClient(config);
  // An account whose id was stored rounded is not seen by the index: this one
  // row is looked for by hand. Its own row takes the exact id with the claim.
  const rounded = roundedAccountId(externalAccountId);
  if (rounded) {
    const { data: holder, error: readError } = await sb
      .from('channel_integrations')
      .select('id')
      .eq('provider', integration.provider)
      .eq('external_account_id', rounded)
      .neq('id', integration.id)
      .limit(1)
      .maybeSingle();
    if (readError) throw new Error(`provider account claim failed: ${readError.message}`);
    if (holder) throw new DuplicateProviderAccountError(integration.provider);
  }
  const { data, error } = await sb.rpc('claim_channel_provider_account', {
    _integration_id: integration.id,
    _provider: integration.provider,
    _external_account_id: externalAccountId,
  });
  if (error) {
    if (error.code === '23505') throw new DuplicateProviderAccountError(integration.provider);
    throw new Error(`provider account claim failed: ${error.message}`);
  }
  const outcome = String(data ?? '');
  if (outcome === 'conflict') throw new DuplicateProviderAccountError(integration.provider);
  if (outcome === 'missing') throw new Error('provider account claim failed: integration missing');
  return outcome === 'owned' ? 'owned' : 'claimed';
}

/** Whether the stored id names this account, exactly or as earlier builds rounded it. */
export const isSameProviderAccount = sameAccountId;

/**
 * Puts the exact id in place of its rounded form, if that is what is stored.
 * Best effort: when another workspace holds the exact id, the unique index
 * refuses the change and the row stays as it was.
 */
export async function correctRoundedAccountId(
  config: ServerConfig,
  integrationId: string,
  accountId: string,
): Promise<void> {
  const rounded = roundedAccountId(accountId);
  if (!rounded) return;
  const { error } = await getServiceClient(config)
    .from('channel_integrations')
    .update({ external_account_id: accountId, updated_at: new Date().toISOString() })
    .eq('id', integrationId)
    .eq('external_account_id', rounded);
  if (error) console.warn(`[channels] integration ${integrationId}: account id not corrected: ${error.message}`);
}

/**
 * Releases ownership so another workspace may legitimately claim the bot. A
 * disconnect does it in the write that sets the status: cut short between the
 * two, the account would be kept by a row that says it has none.
 */
export async function releaseProviderAccount(
  config: ServerConfig,
  integrationId: string,
): Promise<void> {
  const sb = getServiceClient(config);
  const { error } = await sb.rpc('release_channel_provider_account', { _integration_id: integrationId });
  if (error) throw new Error(`provider account release failed: ${error.message}`);
}


/**
 * Marks an integration as failed without ever storing provider credentials.
 * One that was disconnected meanwhile stays disconnected.
 */
export async function markIntegrationError(
  config: ServerConfig,
  integration: ChannelIntegration,
  errorCode: string,
  status: 'error' | 'disconnected' = 'error',
): Promise<void> {
  await updateIntegrationIfStill(config, integration, {
    status,
    last_error_code: errorCode.slice(0, 120),
    last_error_at: new Date().toISOString(),
  });
}

/**
 * A message went out, so whatever refused the ones before it is over. Two
 * things it says nothing about stay: webhooks refused for their signature
 * (metaSignature.ts), and what a repair found broken (`error`).
 */
export async function recordOutboundSuccess(config: ServerConfig, integrationId: string): Promise<void> {
  const integration = await getIntegrationById(config, integrationId);
  const settled =
    integration?.status === 'connected' &&
    !!integration.last_error_code &&
    integration.last_error_code !== INVALID_SIGNATURE;
  await updateIntegration(config, integrationId, {
    last_outbound_at: new Date().toISOString(),
    ...(settled ? { last_error_code: null, last_error_at: null } : {}),
  });
}

/**
 * A message was refused. Only what is about the connection itself is kept on
 * the integration: one person who cannot be reached says nothing about it.
 */
export async function recordOutboundRefusal(
  config: ServerConfig,
  integrationId: string,
  errorCode: string | null | undefined,
): Promise<void> {
  if (!isConnectionErrorCode(errorCode)) return;
  const integration = await getIntegrationById(config, integrationId);
  if (!integration || integration.status === 'disconnected') return;
  await updateIntegration(config, integrationId, {
    last_error_code: errorCode.slice(0, 120),
    last_error_at: new Date().toISOString(),
  });
}

/**
 * Canonical webhook URL. Built ONLY from PUBLIC_CHANNELS_BASE_URL — never
 * from a request Host/Origin/X-Forwarded-Host header.
 */
export function buildWebhookUrl(
  config: ServerConfig,
  provider: string,
  publicIntegrationId: string,
): string {
  if (!config.publicChannelsBaseUrl) {
    throw new Error('PUBLIC_CHANNELS_BASE_URL is not configured');
  }
  return `${config.publicChannelsBaseUrl}/hooks/${provider}/${publicIntegrationId}`;
}
