/**
 * Telegram connection lifecycle — CORE SIDE ONLY.
 *
 * PROVIDER NETWORK ISOLATION: this module performs NO provider network I/O.
 * It is intentionally free of any `channels/providers/**` import so it can run
 * inside a restricted network (Iran) where `api.telegram.org` is unreachable.
 * Every provider call below is expressed as a durable OPERATION executed by
 * the Channels Worker on the unrestricted network, which reports facts back
 * through `/internal/channels/operation-result`.
 *
 * The connect flow keeps EXACTLY the guarantees it had when Core made the
 * calls itself, only the executor changed:
 *
 *   Core   1. stage the new token in the pending slot (never overwrites live)
 *   Core   2. create a `connect` operation + job
 *   Worker 3. getMe (identity)
 *   Core   4. ownership reservation (DB RPC + unique index) — BEFORE any
 *             provider mutation, via /connect-preflight. A disconnect that is
 *             still open is named there, and the Worker finishes it first.
 *   Worker 5. setWebhook(secret_token)
 *   Worker 6. getWebhookInfo — the provider CONFIRMS the exact URL
 *   Core   7. atomic promotion (ciphertext copy) + `connected`
 *
 * FAILURE SEMANTICS (unchanged, atomic replace):
 *   - the live credential is never deleted or overwritten before step 7
 *   - the ownership reservation is rolled back to its previous value
 *   - a webhook registered with the NEW token is undone and the OLD bot's
 *     webhook is re-registered — by the WORKER, which owns the socket
 *   - the integration never reports `connected` for a failed attempt, and a
 *     disconnected one stays disconnected
 */

import type { SupabaseClient } from '@supabase/supabase-js';
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { redactToken } from '../../../../shared/channels/redact.js';
import { deriveChannelWebhookSecret } from '../../../../shared/channels/webhookSecret.js';
import { BOT_PROVIDER_IDS, botProvider, findBotProvider } from '../../../../shared/channels/botProviders.js';
import {
  copyPluginSecret,
  deletePluginSecret,
  hasPluginSecret,
  storePluginSecret,
} from '../../plugins/secrets.js';
import {
  DuplicateProviderAccountError,
  buildWebhookUrl,
  claimProviderAccount,
  getIntegrationById,
  getIntegrationForInstallation,
  isSameProviderAccount,
  markIntegrationError,
  releaseProviderAccount,
  updateIntegration,
  type ChannelIntegration,
} from '../integrations.js';
import {
  InFlightOperationError,
  completeOperation,
  getOpenOperation,
  getOperation,
  requestProviderOperation,
  type ProviderOperation,
} from '../operations.js';
import { seedPollLoop } from '../jobs.js';

/**
 * Credential slot names for a provider. Telegram and Bale keep SEPARATE
 * slots, so a workspace can run both bots at once.
 */
const keys = (provider: string) => botProvider(provider).secretKeys;

export class TelegramConnectError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'TelegramConnectError';
  }
}

export type TelegramConnectResult = {
  /** The provider's own account id, as text: X and Instagram ids do not fit a number. */
  bot: { id: string; username: string | null; name: string | null };
  webhookUrl: string;
  verifiedAt: string;
  replacedPreviousToken: boolean;
};

/** Everything a failed attempt must restore, captured before staging. */
type ConnectSnapshot = {
  previous_account_id: string | null;
  previous_status: string;
  had_working_integration: boolean;
};

function snapshotOf(operation: ProviderOperation): ConnectSnapshot {
  const snapshot: Partial<ConnectSnapshot> = (operation.request as { snapshot?: Partial<ConnectSnapshot> } | null)?.snapshot ?? {};
  return {
    previous_account_id: snapshot.previous_account_id ?? null,
    previous_status: snapshot.previous_status ?? 'pending',
    had_working_integration: snapshot.had_working_integration === true,
  };
}

// ── 1. Request: stage the credential and queue the provider work ──────

/**
 * Starts a verified connect / atomic token replacement. Returns immediately
 * with the operation to poll: the provider handshake happens in the Worker.
 */
export async function requestTelegramConnect(
  config: ServerConfig,
  integration: ChannelIntegration,
  botToken: string,
  requestedBy?: string | null,
): Promise<ProviderOperation> {
  if (!config.channelsWebhookSigningKey) {
    throw new TelegramConnectError('not_configured', 'CHANNELS_WEBHOOK_SIGNING_KEY is not configured');
  }
  if (!config.publicChannelsBaseUrl) {
    throw new TelegramConnectError('not_configured', 'PUBLIC_CHANNELS_BASE_URL is not configured');
  }

  const slots = keys(integration.provider);
  // An unreadable credential is not a missing one: a rollback decided on that
  // would take a working channel down.
  const hadToken = await hasPluginSecret(config, integration.installation_id, slots.live);

  return requestProviderOperation(config, {
    provider: integration.provider,
    operation: 'connect',
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    installationId: integration.installation_id,
    requestedBy: requestedBy ?? null,
    // The credential is NOT here — only the state a rollback needs. Without a
    // live credential an account id on the row is what an earlier attempt
    // claimed and never finished: nothing to go back to.
    request: {
      snapshot: {
        previous_account_id: hadToken ? integration.external_account_id : null,
        previous_status: integration.status,
        had_working_integration: hadToken && integration.status === 'connected',
      } satisfies ConnectSnapshot,
    },
    // A connect must not be silently retried against the provider: the
    // operator sees the failure and decides.
    maxAttempts: 1,
    // The staged credential belongs to THIS operation: it is written once the
    // operation exists, so a second Connect that is refused while one is open
    // leaves the first one's alone. Write-only slot, the live one is untouched.
    staging: {
      stage: async () => {
        try {
          await storePluginSecret(config, integration.installation_id, slots.pending, botToken);
        } catch (err) {
          throw new TelegramConnectError(
            'credential_store_failed',
            redactToken(err instanceof Error ? err.message : String(err)).slice(0, 300),
          );
        }
      },
      discard: () => deletePluginSecret(config, integration.installation_id, slots.pending),
    },
  });
}

// ── 2. Preflight: ownership is decided by the DB, before any mutation ──

export type ConnectPreflight = {
  webhookUrl: string;
  secretToken: string;
  hasPreviousToken: boolean;
  /**
   * A disconnect the Worker has not carried out yet. It comes first: it still
   * needs the old credential, and until it is done the old bot's webhook
   * posts to this integration.
   */
  openDisconnectId: string | null;
};

/**
 * The Worker reports the bot identity it read from the provider; Core decides
 * — against the database — whether this workspace may own that bot, and only
 * then hands back the ingress URL + derived webhook secret.
 *
 * A workspace that lost the race is rejected here, with ZERO provider-side
 * side effects, exactly as before.
 *
 * BOT REPLACEMENT RULE: an integration that is live on Bot A may rotate the
 * token of Bot A freely, but may NOT be silently repointed at Bot B — the
 * old bot would keep a registered webhook and its conversations would be
 * orphaned. Switching bots requires an explicit disconnect first.
 */
export async function connectPreflight(
  config: ServerConfig,
  input: { operationId: string; botId: string },
): Promise<ConnectPreflight> {
  const operation = await getOperation(config, input.operationId);
  if (!operation || operation.operation !== 'connect') {
    throw new TelegramConnectError('unknown_operation', 'connect operation not found');
  }
  const integration = operation.integration_id ? await getIntegrationById(config, operation.integration_id) : null;
  if (!integration) throw new TelegramConnectError('no_integration', 'integration not found');

  const reject = async (code: string, message: string): Promise<never> => {
    // Roll the attempt back here: the Worker has made no provider mutation
    // yet, so nothing outside Core has to be undone.
    await applyConnectFailure(config, operation, { errorCode: code, errorMessage: message }).catch(() => {});
    throw new TelegramConnectError(code, message);
  };

  const snapshot = snapshotOf(operation);
  const liveAccountId = snapshot.previous_account_id ?? integration.external_account_id;
  if (snapshot.had_working_integration && liveAccountId && !isSameProviderAccount(liveAccountId, input.botId)) {
    await reject(
      'different_bot_requires_disconnect',
      'This integration is connected to a different Telegram bot. Disconnect it before connecting another bot.',
    );
  }

  try {
    await claimProviderAccount(config, integration, input.botId);
  } catch (err) {
    if (err instanceof DuplicateProviderAccountError) {
      await reject('duplicate_bot', 'This Telegram bot is already connected to another workspace');
    }
    await reject(
      'account_claim_failed',
      redactToken(err instanceof Error ? err.message : String(err)).slice(0, 300),
    );
  }

  // From here on the provider may deliver, and a disconnected channel's
  // messages are refused for good. A disconnect that came after this connect
  // was asked for is left standing.
  if (snapshot.previous_status === 'disconnected' && integration.status === 'disconnected') {
    await updateIntegration(config, integration.id, { status: 'pending' });
  }

  return {
    webhookUrl: buildWebhookUrl(config, integration.provider, integration.public_integration_id),
    secretToken: deriveChannelWebhookSecret(
      config.channelsWebhookSigningKey!,
      integration.provider,
      integration.public_integration_id,
    ),
    hasPreviousToken: snapshot.had_working_integration,
    openDisconnectId: (await getOpenOperation(config, integration.id, 'disconnect'))?.id ?? null,
  };
}

/**
 * Ingress contract for operations on an ALREADY-OWNED bot (webhook repair,
 * reconnect). It must never run the connect preflight: ownership is already
 * decided, there is no staged credential, and claiming the account again
 * would corrupt a healthy integration's reservation.
 */
export async function providerWebhookContract(
  config: ServerConfig,
  input: { operationId: string },
): Promise<{ webhookUrl: string; secretToken: string; integrationId: string }> {
  if (!config.channelsWebhookSigningKey) {
    throw new TelegramConnectError('not_configured', 'CHANNELS_WEBHOOK_SIGNING_KEY is not configured');
  }
  if (!config.publicChannelsBaseUrl) {
    throw new TelegramConnectError('not_configured', 'PUBLIC_CHANNELS_BASE_URL is not configured');
  }

  const operation = await getOperation(config, input.operationId);
  if (!operation) throw new TelegramConnectError('unknown_operation', 'operation not found');
  if (operation.operation === 'connect') {
    // Connect must go through the ownership preflight, never this shortcut.
    throw new TelegramConnectError('invalid_operation', 'connect requires the ownership preflight');
  }
  const integration = operation.integration_id ? await getIntegrationById(config, operation.integration_id) : null;
  if (!integration) throw new TelegramConnectError('no_integration', 'integration not found');

  const hasToken = await hasPluginSecret(config, integration.installation_id, keys(integration.provider).live).catch(
    () => false,
  );
  if (!hasToken) throw new TelegramConnectError('no_token', 'integration has no live credential');

  return {
    integrationId: integration.id,
    webhookUrl: buildWebhookUrl(config, operation.provider, integration.public_integration_id),
    secretToken: deriveChannelWebhookSecret(
      config.channelsWebhookSigningKey,
      operation.provider,
      integration.public_integration_id,
    ),
  };
}


// ── 3. Result: Core owns every canonical write ────────────────────────

export type ConnectSuccessReport = {
  /** As the provider wrote it: never through a number, which rounds long ids. */
  botId: string;
  username: string | null;
  firstName: string | null;
  webhookUrl: string;
};

/**
 * Promotion. The staged ciphertext is copied into the live slot WITHOUT ever
 * being decrypted, after the live one is backed up, so a failing state
 * transition restores the exact previous credential.
 *
 * Returns a rollback instruction when the transition failed: the Worker owns
 * the socket, so it — not Core — undoes the provider-side webhook.
 */
export async function applyConnectSuccess(
  config: ServerConfig,
  operation: ProviderOperation,
  report: ConnectSuccessReport,
): Promise<{ ok: true; verifiedAt: string } | { ok: false; rollback: true; errorCode: string }> {
  const integration = operation.integration_id ? await getIntegrationById(config, operation.integration_id) : null;
  if (!integration) {
    await completeOperation(config, operation.id, { status: 'failed', errorCode: 'no_integration' });
    return { ok: false, rollback: true, errorCode: 'no_integration' };
  }
  const installationId = integration.installation_id;
  const slots = keys(integration.provider);
  const verifiedAt = new Date().toISOString();

  const hadLiveToken = await hasPluginSecret(config, installationId, slots.live).catch(() => false);

  try {
    if (!report.botId) throw new Error('the provider reported no account id');
    if (hadLiveToken) {
      await copyPluginSecret(config, installationId, slots.live, slots.previous);
    }
    const promoted = await copyPluginSecret(config, installationId, slots.pending, slots.live);
    if (!promoted) throw new Error('staged credential is missing');

    await updateIntegration(config, integration.id, {
      status: 'connected',
      external_account_id: report.botId,
      display_name: report.firstName,
      username: report.username,
      webhook_registered_at: verifiedAt,
      webhook_verified_at: verifiedAt,
      last_error_code: null,
      last_error_at: null,
    });
  } catch (err) {
    // Restore the exact previous credential, then let the Worker undo the
    // provider-side webhook.
    if (hadLiveToken) {
      await copyPluginSecret(config, installationId, slots.previous, slots.live).catch(() => {});
    } else {
      await deletePluginSecret(config, installationId, slots.live).catch(() => {});
    }
    await applyConnectFailure(config, operation, {
      errorCode: 'state_transition_failed',
      errorMessage: err instanceof Error ? err.message : String(err),
    });
    return { ok: false, rollback: true, errorCode: 'state_transition_failed' };
  }

  await deletePluginSecret(config, installationId, slots.pending).catch(() => {});
  await deletePluginSecret(config, installationId, slots.previous).catch(() => {});

  // X has no push webhook on accessible API tiers, so a freshly connected
  // integration needs its inbox kept fresh by the Worker's self-rescheduling
  // poll loop (see `worker/channels/index.ts`, job type `x_poll_dm_events`)
  // — seed the first tick here, once, right after the credential is live.
  // A reconnect replaces the loop rather than starting a second one beside it.
  if (findBotProvider(integration.provider)?.supportsPolling) {
    const sb = getServiceClient(config);
    await xPollStart(sb, integration.id, report.botId, verifiedAt).then((start) => seedPollLoop(sb, {
      provider: integration.provider,
      jobType: 'x_poll_dm_events',
      workspaceId: integration.workspace_id,
      integrationId: integration.id,
      payload: { self_user_id: report.botId, ...start },
    })).catch((err) => {
      console.error('[channels] failed to seed x poll job:', err instanceof Error ? err.message : err);
    });
  }

  await completeOperation(config, operation.id, {
    status: 'succeeded',
    result: {
      bot: { id: report.botId, username: report.username, name: report.firstName },
      webhook_url: report.webhookUrl,
      verified_at: verifiedAt,
      replaced_previous_token: hadLiveToken,
    },
  });

  return { ok: true, verifiedAt };
}

/**
 * Where the reading of an X inbox starts. X keeps a month of messages: a new
 * connection takes those written from now on. New keys for the account a loop
 * is reading already go on where that loop is, however long the old keys had
 * been refused.
 */
async function xPollStart(
  sb: SupabaseClient,
  integrationId: string,
  selfUserId: string,
  connectedAt: string,
): Promise<{ since: string | null; last_event_id: string | null }> {
  const { data, error } = await sb
    .from('channel_jobs')
    .select('payload')
    .eq('integration_id', integrationId)
    .eq('job_type', 'x_poll_dm_events')
    .in('status', ['pending', 'running'])
    .order('created_at', { ascending: false })
    .limit(1);
  if (error) console.error('[channels] x poll state read failed:', error.message);
  const running = (data as Array<{ payload: Record<string, unknown> | null }> | null)?.[0]?.payload;
  if (running && running.self_user_id === selfUserId) {
    return { since: (running.since as string) ?? null, last_event_id: (running.last_event_id as string) ?? null };
  }
  // X dates a message to the second.
  return { since: new Date(Math.floor(Date.parse(connectedAt) / 1000) * 1000).toISOString(), last_event_id: null };
}

/**
 * Local rollback for a failed connect. The staged credential never survives,
 * a previously working integration is never degraded, and ownership is
 * released so a retry (or another workspace) can claim the bot.
 */
export async function applyConnectFailure(
  config: ServerConfig,
  operation: ProviderOperation,
  failure: { errorCode: string; errorMessage?: string },
): Promise<void> {
  const snapshot = snapshotOf(operation);
  const integration = operation.integration_id ? await getIntegrationById(config, operation.integration_id) : null;

  if (integration) {
    const slots = keys(integration.provider);
    await deletePluginSecret(config, integration.installation_id, slots.pending).catch(() => {});
    await deletePluginSecret(config, integration.installation_id, slots.previous).catch(() => {});

    // Disconnected while this connect waited: the later decision stands, and
    // there is nothing to go back to.
    const disconnectedSince = integration.status === 'disconnected' && snapshot.previous_status !== 'disconnected';
    const wasDisconnected = snapshot.previous_status === 'disconnected';

    // Ownership restore: back to the previous account, or released entirely.
    try {
      if (snapshot.previous_account_id && !disconnectedSince && !wasDisconnected) {
        await updateIntegration(config, integration.id, {
          external_account_id: snapshot.previous_account_id,
        });
      } else if (integration.external_account_id) {
        await releaseProviderAccount(config, integration.id);
      }
    } catch {
      /* best effort — the next connect re-derives ownership from the DB */
    }

    if (disconnectedSince) {
      // Its row already says what the owner asked for.
    } else if (snapshot.had_working_integration || wasDisconnected) {
      // A failed replacement must not degrade a working integration, and a
      // channel that was disconnected takes in nothing again.
      await updateIntegration(config, integration.id, {
        status: wasDisconnected ? 'disconnected' : 'connected',
        last_error_code: failure.errorCode.slice(0, 120),
        last_error_at: new Date().toISOString(),
      }).catch(() => {});
    } else {
      await markIntegrationError(config, integration.id, failure.errorCode).catch(() => {});
    }
  }

  await completeOperation(config, operation.id, {
    status: 'failed',
    errorCode: failure.errorCode,
    errorMessage: failure.errorMessage,
  });
}

/** What a finished connect operation stores in `result` (see completeOperation above). */
type ConnectOperationResult = {
  /** Operations finished by earlier builds hold a number. */
  bot?: { id: string | number; username?: string | null; name?: string | null };
  webhook_url?: unknown;
  verified_at?: unknown;
  replaced_previous_token?: unknown;
};

/** Shapes a finished connect operation for the HTTP layer. */
export function connectResultOf(operation: ProviderOperation): TelegramConnectResult | null {
  const result = operation.result as ConnectOperationResult | null;
  if (operation.status !== 'succeeded' || !result?.bot) return null;
  return {
    bot: { id: String(result.bot.id), username: result.bot.username ?? null, name: result.bot.name ?? null },
    webhookUrl: String(result.webhook_url ?? ''),
    verifiedAt: String(result.verified_at ?? ''),
    replacedPreviousToken: result.replaced_previous_token === true,
  };
}

// ── Disconnect ────────────────────────────────────────────────────────

/**
 * Canonical disconnect.
 *
 * Local acceptance is invalidated IMMEDIATELY and synchronously — the
 * integration flips to `disconnected` and ownership is released, so ingest is
 * refused and another workspace may claim the bot even if the provider is
 * unreachable from here. Removing the provider webhook needs the credential,
 * so the credential is destroyed only once the Worker reports back (or the
 * operation fails permanently).
 *
 * Conversations and messages are historical data and are PRESERVED.
 */
export async function requestTelegramDisconnect(
  config: ServerConfig,
  installationId: string,
  requestedBy?: string | null,
): Promise<{ integration: boolean; operation: ProviderOperation | null }> {
  const integration = await getIntegrationForInstallation(config, installationId);

  if (!integration) {
    // No integration row means the provider is unknown here: purge EVERY bot
    // credential slot so nothing usable can survive a disconnect.
    for (const provider of BOT_PROVIDER_IDS) {
      await deletePluginSecret(config, installationId, keys(provider).live).catch(() => {});
      await deletePluginSecret(config, installationId, keys(provider).pending).catch(() => {});
    }
    return { integration: false, operation: null };
  }

  const slots = keys(integration.provider);
  await deletePluginSecret(config, installationId, slots.pending).catch(() => {});
  await releaseProviderAccount(config, integration.id).catch(() => {});
  await updateIntegration(config, integration.id, {
    status: 'disconnected',
    webhook_registered_at: null,
    webhook_verified_at: null,
    last_error_code: null,
    last_error_at: null,
  });

  // A credential that cannot be looked for may well be there: the request
  // fails, and asking again finishes it.
  if (!(await hasPluginSecret(config, installationId, slots.live))) return { integration: true, operation: null };

  try {
    const operation = await requestProviderOperation(config, {
      provider: integration.provider,
      operation: 'disconnect',
      workspaceId: integration.workspace_id,
      integrationId: integration.id,
      installationId,
      requestedBy: requestedBy ?? null,
      maxAttempts: 3,
    });
    return { integration: true, operation };
  } catch (err) {
    // An earlier disconnect is on its way and needs the credential.
    if (err instanceof InFlightOperationError) {
      return { integration: true, operation: await getOpenOperation(config, integration.id, 'disconnect') };
    }
    // Could not even queue the cleanup: destroy the credential now rather
    // than leaving a usable one behind.
    await deletePluginSecret(config, installationId, slots.live).catch(() => {});
    return { integration: true, operation: null };
  }
}

/**
 * Credential destruction happens once the provider webhook is gone (or
 * provably un-removable). Only the live slot is this operation's: the staged
 * one went when the disconnect was asked for, and what is there by now is a
 * later connect's. So is the live one once the channel is connected again.
 */
export async function applyDisconnectResult(
  config: ServerConfig,
  operation: ProviderOperation,
  report: { webhookRemoved: boolean; errorCode?: string | null; errorMessage?: string | null },
): Promise<void> {
  const integration = operation.integration_id ? await getIntegrationById(config, operation.integration_id) : null;
  const connectedAgain = integration?.status === 'connected';
  if (operation.installation_id && !connectedAgain) {
    await deletePluginSecret(config, operation.installation_id, keys(operation.provider).live);
  }
  if (operation.integration_id && report.errorCode && !connectedAgain) {
    await updateIntegration(config, operation.integration_id, {
      last_error_code: 'webhook_delete_failed',
      last_error_at: new Date().toISOString(),
    }).catch(() => {});
  }
  await completeOperation(config, operation.id, {
    status: 'succeeded',
    result: {
      webhook_removed: report.webhookRemoved,
      webhook_error: report.errorMessage ? redactToken(report.errorMessage).slice(0, 300) : null,
    },
  });
}

// ── Webhook repair / diagnostics / profile ────────────────────────────

export async function requestTelegramWebhookRepair(
  config: ServerConfig,
  installationId: string,
  requestedBy?: string | null,
): Promise<ProviderOperation> {
  const integration = await getIntegrationForInstallation(config, installationId);
  if (!integration) throw new TelegramConnectError('no_integration', 'Telegram is not connected');
  if (!config.channelsWebhookSigningKey || !config.publicChannelsBaseUrl) {
    throw new TelegramConnectError('not_configured', 'Channels ingress is not configured');
  }
  return requestProviderOperation(config, {
    provider: integration.provider,
    operation: 'webhook_repair',
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    installationId,
    requestedBy: requestedBy ?? null,
    maxAttempts: 3,
  });
}

export async function applyWebhookRepairResult(
  config: ServerConfig,
  operation: ProviderOperation,
  report: { repaired: boolean; webhookUrl?: string | null; errorCode?: string | null; errorMessage?: string | null },
): Promise<void> {
  if (!operation.integration_id) return;
  // Disconnected while the repair waited: how the repair ended says nothing
  // about a channel its owner has closed.
  const disconnected = (await getIntegrationById(config, operation.integration_id))?.status === 'disconnected';

  if (report.repaired) {
    const now = new Date().toISOString();
    if (!disconnected) {
      await updateIntegration(config, operation.integration_id, {
        status: 'connected',
        webhook_registered_at: now,
        webhook_verified_at: now,
        last_error_code: null,
        last_error_at: null,
      });
    }
    await completeOperation(config, operation.id, {
      status: 'succeeded',
      result: { repaired: true, webhook_url: report.webhookUrl ?? null },
    });
    return;
  }

  if (!disconnected) {
    await markIntegrationError(config, operation.integration_id, report.errorCode || 'webhook_repair_failed').catch(
      () => {},
    );
  }
  await completeOperation(config, operation.id, {
    status: 'failed',
    errorCode: report.errorCode || 'webhook_repair_failed',
    errorMessage: report.errorMessage ?? undefined,
  });
}

/**
 * Diagnostics compare what the provider believes with what Core expects. The
 * provider half is read by the Worker; the expectation half is computed here.
 */
export async function requestTelegramDiagnostics(
  config: ServerConfig,
  installationId: string,
): Promise<ProviderOperation> {
  const integration = await getIntegrationForInstallation(config, installationId);
  if (!integration) throw new TelegramConnectError('no_integration', 'Telegram is not connected');
  return requestProviderOperation(config, {
    provider: integration.provider,
    operation: 'diagnostics',
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    installationId,
    maxAttempts: 2,
  });
}

export async function applyDiagnosticsResult(
  config: ServerConfig,
  operation: ProviderOperation,
  report: {
    webhookUrl?: string | null;
    pendingUpdateCount?: number | null;
    lastErrorMessage?: string | null;
    lastErrorAt?: string | null;
  },
): Promise<void> {
  await completeOperation(config, operation.id, {
    status: 'succeeded',
    result: {
      webhook_url: report.webhookUrl ?? null,
      pending_update_count: report.pendingUpdateCount ?? 0,
      last_error_message: report.lastErrorMessage ? redactToken(report.lastErrorMessage).slice(0, 300) : null,
      last_error_at: report.lastErrorAt ?? null,
    },
  });
}

/** What a finished webhook-probe operation stores in `result` (see above). */
type WebhookProbeResult = {
  webhook_url?: string | null;
  pending_update_count?: number;
  last_error_message?: string | null;
  last_error_at?: string | null;
};

/** Core-side half of a diagnostics answer: never needs the provider. */
export async function telegramDiagnosticsView(
  config: ServerConfig,
  installationId: string,
  operation: ProviderOperation | null,
) {
  const integration = await getIntegrationForInstallation(config, installationId);
  if (!integration) return { connected: false as const, reason: 'no_integration' };

  const hasToken = await hasPluginSecret(config, installationId, keys(integration.provider).live).catch(() => false);
  if (!hasToken) return { connected: false as const, reason: 'no_token' };

  const expectedUrl = config.publicChannelsBaseUrl
    ? buildWebhookUrl(config, integration.provider, integration.public_integration_id)
    : null;
  const probe = (operation?.status === 'succeeded' ? (operation.result as WebhookProbeResult | null) : null) ?? null;

  return {
    connected: integration.status === 'connected',
    /** null while the Worker has not answered yet — never a guess. */
    probeStatus: operation?.status ?? 'unavailable',
    probeError: operation?.status === 'failed' ? operation.error_code : null,
    webhookUrl: probe?.webhook_url ?? null,
    expectedWebhookUrl: expectedUrl,
    webhookMatches: !!expectedUrl && !!probe && probe.webhook_url === expectedUrl,
    pendingUpdateCount: probe?.pending_update_count ?? 0,
    lastErrorMessage: probe?.last_error_message ?? null,
    lastErrorAt: probe?.last_error_at ?? null,
    lastInboundAt: integration.last_inbound_at,
    lastOutboundAt: integration.last_outbound_at,
    integrationStatus: integration.status,
  };
}

export type TelegramCommandPatch = { command: string; description: string };

export type TelegramProfilePatch = {
  name?: string | null;
  shortDescription?: string | null;
  description?: string | null;
  commands?: TelegramCommandPatch[] | null;
};

/** APPLY-ON-DEMAND bot branding. Never runs implicitly. */
export async function requestTelegramProfileSync(
  config: ServerConfig,
  installationId: string,
  patch: TelegramProfilePatch,
  requestedBy?: string | null,
): Promise<ProviderOperation> {
  const integration = await getIntegrationForInstallation(config, installationId);
  if (!integration) throw new TelegramConnectError('no_integration', 'Telegram is not connected');
  const hasToken = await hasPluginSecret(config, installationId, keys(integration.provider).live).catch(() => false);
  if (!hasToken) throw new TelegramConnectError('no_token', 'the bot is not connected');

  return requestProviderOperation(config, {
    provider: integration.provider,
    operation: 'profile_sync',
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    installationId,
    requestedBy: requestedBy ?? null,
    request: {
      profile: {
        name: patch.name ?? null,
        short_description: patch.shortDescription ?? null,
        description: patch.description ?? null,
        commands: patch.commands ?? null,
      },
    },
    maxAttempts: 3,
  });
}

export async function applyProfileSyncResult(
  config: ServerConfig,
  operation: ProviderOperation,
  report: { applied: string[]; name?: string | null },
): Promise<void> {
  if (operation.integration_id) {
    const integration = await getIntegrationById(config, operation.integration_id);
    if (integration) {
      await updateIntegration(config, integration.id, {
        display_name: report.name ?? integration.display_name,
        metadata: {
          ...(integration.metadata ?? {}),
          profile_synced_at: new Date().toISOString(),
          profile_synced_fields: report.applied,
        },
      });
    }
  }
  await completeOperation(config, operation.id, {
    status: 'succeeded',
    result: { applied: report.applied },
  });
}
