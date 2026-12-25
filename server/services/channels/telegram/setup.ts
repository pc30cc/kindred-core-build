/**
 * Messaging channel connection lifecycle — CORE SIDE ONLY.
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
 * WhatsApp and Instagram have no address for us to register: for them steps
 * 5 and 6 prepare the number or account at Meta (registration, subscription),
 * and the owner enters the address in Meta's dashboard (confirmManualWebhook).
 *
 * FAILURE SEMANTICS (unchanged, atomic replace):
 *   - the live credential is never deleted or overwritten before step 7
 *   - the ownership reservation is rolled back to its previous value
 *   - a webhook registered with the NEW token is undone and the OLD bot's
 *     webhook is re-registered — by the WORKER, which owns the socket
 *   - the integration never reports `connected` for a failed attempt
 *   - a disconnect wins over whatever was still under way
 */

import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { redactToken } from '../../../../shared/channels/redact.js';
import { deriveChannelWebhookSecret } from '../../../../shared/channels/webhookSecret.js';
import { BOT_PROVIDER_IDS, botProvider, findBotProvider, hasManualWebhook } from '../../../../shared/channels/botProviders.js';
import { sameAccountId } from '../../../../shared/channels/accountId.js';
import { pluginErrorKeyOf, type PluginErrorKey } from '../../../../shared/plugins/errorCodes.js';
import { INVALID_SIGNATURE, addressConfirmedAt, isChannelLinked } from '../../../../shared/plugins/state.js';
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
  getIntegrationByPublicId,
  getIntegrationForInstallation,
  markIntegrationError,
  newPublicIntegrationId,
  releaseProviderAccount,
  updateIntegration,
  updateIntegrationIfStill,
  type ChannelIntegration,
  type ChannelIntegrationPatch,
  type ChannelIntegrationStatus,
} from '../integrations.js';
import {
  InFlightOperationError,
  completeOperation,
  getOpenOperation,
  getOperation,
  isOperationAbandoned,
  latestOperation,
  requestProviderOperation,
  type ProviderOperation,
} from '../operations.js';
import { stopPollLoop } from '../jobs.js';
import { startXPolling } from '../x/polling.js';
import { getInstallationById, switchOnConnected } from '../../plugins/state.js';

/**
 * Credential slot names for a provider. Telegram and Bale keep SEPARATE
 * slots, so a workspace can run both bots at once.
 */
const keys = (provider: string) => botProvider(provider).secretKeys;

/**
 * Everything that exists only while a connect runs: the new credential, the
 * number's PIN, the copy of the old one. Kept after a failure, a success or a
 * disconnect, it would be a secret nobody looks after.
 */
async function dropStagedSecrets(config: ServerConfig, installationId: string, provider: string): Promise<void> {
  const { pending, previous, registrationPin } = keys(provider);
  for (const slot of [pending, previous, registrationPin]) {
    if (slot) await deletePluginSecret(config, installationId, slot).catch(() => {});
  }
}

/** X's sign-in keeps the owner's app for another try (../x/signIn.ts): not once it is connected, or let go. */
async function dropSignIn(config: ServerConfig, installationId: string, provider: string): Promise<void> {
  const { signIn } = keys(provider);
  if (signIn) await deletePluginSecret(config, installationId, signIn).catch(() => {});
}

/** Another address, where we register it (integrations.ts says why); nothing elsewhere. */
function anotherAddress(provider: string): ChannelIntegrationPatch {
  return botProvider(provider).supportsWebhookRegistration ? { public_integration_id: newPublicIntegrationId() } : {};
}

/** Keeps, or clears, the step a connect left open at the provider (channelProblemOf shows it): for `metadata`. */
function setupWarningMarks(integration: ChannelIntegration, warning: string | null): Record<string, unknown> {
  if (!warning && !integration.metadata?.setup_warning) return {};
  return { setup_warning: warning, setup_warning_at: warning ? new Date().toISOString() : null };
}

/** X has no push: a connected account is read by a self-rescheduling loop (../x/polling.ts). */
async function startPolling(
  config: ServerConfig,
  integration: ChannelIntegration,
  options: Parameters<typeof startXPolling>[2],
): Promise<void> {
  if (!findBotProvider(integration.provider)?.supportsPolling) return;
  await startXPolling(config, integration.id, options).catch((err) => {
    console.error('[channels] could not start reading messages:', err instanceof Error ? err.message : err);
  });
}

export class TelegramConnectError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'TelegramConnectError';
  }
}

export type TelegramConnectResult = {
  bot: { id: string | number; username: string | null; name: string | null };
  webhookUrl: string;
  verifiedAt: string;
  replacedPreviousToken: boolean;
  /** Connected, but this step at the provider is still open. */
  setupWarning: string | null;
};

/** Everything a failed attempt must restore, captured before staging. */
type ConnectSnapshot = {
  previous_account_id: string | null;
  previous_status: ChannelIntegrationStatus;
  /** An account was connected, so this attempt replaces its credential. */
  had_working_integration: boolean;
  /** The plugin was switched off, and connecting switches it on. Not said by a Core from before. */
  was_off?: boolean;
};

function snapshotOf(operation: ProviderOperation): ConnectSnapshot {
  const snapshot: Partial<ConnectSnapshot> = (operation.request as { snapshot?: Partial<ConnectSnapshot> } | null)?.snapshot ?? {};
  return {
    previous_account_id: snapshot.previous_account_id ?? null,
    previous_status: snapshot.previous_status ?? 'pending',
    had_working_integration: snapshot.had_working_integration === true,
    was_off: snapshot.was_off,
  };
}

/**
 * When this attempt connected the account; null while it has not. The row
 * carries the mark of the attempt from the same write that made it
 * `connected`, so an attempt whose end was never heard of (Core restarted, its
 * answer was lost) is told from one that failed.
 */
function connectedAtBy(operation: ProviderOperation, integration: ChannelIntegration): string | null {
  if (integration.status === 'disconnected') return null;
  const last = integration.metadata?.last_connect as { operation_id?: unknown; at?: unknown } | undefined;
  if (last?.operation_id === operation.id) return String(last.at);
  // Connected by a Core from before the mark. Only this attempt can have done
  // it: a row that had no account to lose is `pending` while an attempt is open.
  const byThisOne = integration.status === 'connected' && !snapshotOf(operation).had_working_integration;
  return byThisOne ? (integration.updated_at ?? new Date().toISOString()) : null;
}

// ── 1. Request: stage the credential and queue the provider work ──────

const isOpen = (operation: ProviderOperation | null) => operation?.status === 'pending' || operation?.status === 'running';

/**
 * The connect that is still under way, if there is one. One that nobody is
 * going to finish (its job ended without a word) is settled here like any
 * other failure, so it neither blocks the next one nor leaves a credential
 * behind; `settled` says that the row may have changed with it.
 */
export async function openConnect(
  config: ServerConfig,
  integration: ChannelIntegration,
): Promise<{ running: ProviderOperation | null; settled: boolean }> {
  const latest = await latestOperation(config, integration.id, 'connect');
  if (!isOpen(latest)) return { running: null, settled: false };
  if (!(await isOperationAbandoned(config, latest!))) return { running: latest, settled: false };
  // It may also have ended by itself just now, with a result of its own.
  const now = await getOperation(config, latest!.id);
  if (isOpen(now)) await applyConnectFailure(config, now!, { errorCode: 'operation_abandoned' });
  return { running: null, settled: true };
}

/**
 * Starts a verified connect / atomic token replacement. Returns immediately
 * with the operation to poll: the provider handshake happens in the Worker.
 */
export async function requestTelegramConnect(
  config: ServerConfig,
  integration: ChannelIntegration,
  botToken: string,
  requestedBy?: string | null,
  options: { registrationPin?: string | null } = {},
): Promise<ProviderOperation> {
  if (!config.channelsWebhookSigningKey) {
    throw new TelegramConnectError('not_configured', 'CHANNELS_WEBHOOK_SIGNING_KEY is not configured');
  }
  if (!config.publicChannelsBaseUrl) {
    throw new TelegramConnectError('not_configured', 'PUBLIC_CHANNELS_BASE_URL is not configured');
  }

  // A connect that is still running reads the staged credential, so a second
  // press is refused before it could put another one in its place.
  if ((await openConnect(config, integration)).running) throw new InFlightOperationError('connect');

  const { installation_id: installationId, provider } = integration;
  const current = (await getIntegrationById(config, integration.id)) ?? integration;
  const slots = keys(provider);
  // An unreadable credential is not a missing one: a rollback decided on that
  // would take a working channel down.
  const hadToken = await hasPluginSecret(config, installationId, slots.live);
  const installation = await getInstallationById(config, installationId).catch(() => null);
  const snapshot: ConnectSnapshot = {
    previous_account_id: current.external_account_id,
    previous_status: current.status,
    had_working_integration: hadToken && isChannelLinked(current),
    ...(installation ? { was_off: installation.status === 'disabled' } : {}),
  };
  // The Worker resolves no credential for a disconnected integration, so the
  // row is reopened first. What it was connected to, or tried with, may still
  // know its address.
  const reopens = !snapshot.had_working_integration && snapshot.previous_status !== 'pending';

  return requestProviderOperation(config, {
    provider,
    operation: 'connect',
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    installationId,
    requestedBy: requestedBy ?? null,
    // The credential and the PIN are NOT here: only the state a rollback
    // needs, and whether there is a PIN to read.
    request: { snapshot, has_registration_pin: !!options.registrationPin },
    // A connect must not be silently retried against the provider: the
    // operator sees the failure and decides.
    maxAttempts: 1,
    // What is staged belongs to THIS operation: it is written once the
    // operation exists, so a second Connect that is refused while one is open
    // leaves the first one's alone. Write-only slots, the live one is untouched.
    staging: {
      stage: async () => {
        try {
          await storePluginSecret(config, installationId, slots.pending, botToken);
          if (options.registrationPin) await storePluginSecret(config, installationId, slots.registrationPin!, options.registrationPin);
        } catch (err) {
          throw new TelegramConnectError(
            'credential_store_failed',
            redactToken(err instanceof Error ? err.message : String(err)).slice(0, 300),
          );
        }
        if (reopens) {
          await updateIntegration(config, integration.id, {
            status: 'pending',
            last_error_code: null,
            last_error_at: null,
            ...anotherAddress(provider),
          });
        }
      },
      discard: async () => {
        await dropStagedSecrets(config, installationId, provider);
        if (reopens) await updateIntegration(config, integration.id, { status: snapshot.previous_status }).catch(() => {});
      },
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
  // One that is over (another run of its job was quicker) claims nothing more.
  if (operation?.operation !== 'connect' || !isOpen(operation)) {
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

  if (integration.status === 'disconnected') {
    await reject('operation_abandoned', 'The channel was disconnected while it was being connected');
  }

  const snapshot = snapshotOf(operation);
  const liveAccountId = snapshot.previous_account_id ?? integration.external_account_id;
  if (snapshot.had_working_integration && liveAccountId && !sameAccountId(liveAccountId, String(input.botId))) {
    await reject(
      'different_bot_requires_disconnect',
      'This channel is connected to a different account. Disconnect it before connecting another one.',
    );
  }

  try {
    await claimProviderAccount(config, integration, String(input.botId));
  } catch (err) {
    if (err instanceof DuplicateProviderAccountError) {
      await reject('duplicate_bot', 'This account is already connected to another workspace');
    }
    await reject(
      'account_claim_failed',
      redactToken(err instanceof Error ? err.message : String(err)).slice(0, 300),
    );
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
  // Let go while the repair waited: the credential still kept for the clean-up
  // is the former bot's, and the address already the next one's.
  if (!isChannelLinked(integration)) throw new TelegramConnectError('not_connected', 'No account is connected');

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
  /** Exactly as the provider writes it: X and Instagram ids do not fit a JavaScript number. */
  botId: string | number;
  username: string | null;
  firstName: string | null;
  webhookUrl: string;
  setupWarning?: string | null;
};

/**
 * What the row says once the account is connected. What it knows of the
 * account it held before is no news of another one: with it, a number whose
 * messages do not arrive yet would read "active, confirmed by Meta".
 */
function connectedRow(
  integration: ChannelIntegration,
  operation: ProviderOperation,
  report: ConnectSuccessReport,
  at: string,
): ChannelIntegrationPatch {
  const { had_working_integration: renewed } = snapshotOf(operation);
  const manual = hasManualWebhook(integration.provider);
  const before = integration.metadata?.last_account_id;
  const anotherAccount = !renewed && typeof before === 'string' && !sameAccountId(before, String(report.botId));
  const forgetAddress = manual && anotherAccount;
  return {
    status: 'connected',
    external_account_id: String(report.botId),
    display_name: report.firstName,
    username: report.username,
    ...(manual ? {} : { webhook_registered_at: at, webhook_verified_at: at }),
    ...(forgetAddress ? { webhook_registered_at: null, webhook_verified_at: null } : {}),
    ...(renewed ? {} : { last_inbound_at: null, last_outbound_at: null }),
    last_error_code: null,
    last_error_at: null,
    metadata: {
      ...integration.metadata,
      ...setupWarningMarks(integration, report.setupWarning ?? null),
      ...(forgetAddress ? { webhook_confirmed_at: null } : {}),
      ...(renewed ? {} : { connected_at: at }),
      last_connect: { operation_id: operation.id, at },
    },
  };
}

/**
 * What follows once the account is connected, for whoever gets to it: the
 * report that connected it, the same report sent again, or the one that finds
 * the attempt left open. Safe to repeat.
 */
async function finishConnect(
  config: ServerConfig,
  operation: ProviderOperation,
  integration: ChannelIntegration,
  connectedAt: string,
): Promise<void> {
  const { installation_id: installationId, provider } = integration;
  const snapshot = snapshotOf(operation);
  await dropStagedSecrets(config, installationId, provider);
  await dropSignIn(config, installationId, provider);

  // Connecting a channel switches it on. Only here, not when the attempt
  // starts: a failed attempt must not switch on a channel that was off. And
  // only one that was off then: whoever pressed Off meanwhile meant it.
  const installation = await getInstallationById(config, installationId).catch(() => null);
  const isOff = installation?.status === 'disabled';
  const wasOff = snapshot.was_off ?? isOff;
  if (installation && wasOff) {
    await switchOnConnected(config, installation, operation.requested_by).catch((err) => {
      console.error('[channels] could not switch the connected plugin on:', err instanceof Error ? err.message : err);
    });
  }

  // An account that was connected and on all along is read from where it
  // stopped: signing in again is how a withdrawn access is put right.
  if (!isOff || wasOff) {
    await startPolling(config, integration, {
      goOn: snapshot.had_working_integration && !wasOff,
      from: new Date(connectedAt).getTime(),
    });
  }

  const setupWarning = integration.metadata?.setup_warning;
  await completeOperation(config, operation.id, {
    status: 'succeeded',
    result: {
      bot: { id: integration.external_account_id, username: integration.username, name: integration.display_name },
      webhook_url: buildWebhookUrl(config, provider, integration.public_integration_id),
      verified_at: connectedAt,
      replaced_previous_token: snapshot.had_working_integration,
      setup_warning: typeof setupWarning === 'string' ? setupWarning : null,
    },
  });
}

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
  if (integration.status === 'disconnected') {
    await applyConnectFailure(config, operation, { errorCode: 'operation_abandoned' });
    return { ok: false, rollback: true, errorCode: 'operation_abandoned' };
  }
  // The same report again: the staged credential is live already.
  const connectedBefore = connectedAtBy(operation, integration);
  if (connectedBefore) {
    await finishConnect(config, operation, integration, connectedBefore);
    return { ok: true, verifiedAt: connectedBefore };
  }
  const installationId = integration.installation_id;
  const slots = keys(integration.provider);
  const verifiedAt = new Date().toISOString();
  const row = connectedRow(integration, operation, report, verifiedAt);

  // Taken for missing, it would be deleted with a failure below.
  const hadLiveToken = await hasPluginSecret(config, installationId, slots.live);

  try {
    if (!report.botId) throw new Error('the provider reported no account id');
    if (hadLiveToken) {
      await copyPluginSecret(config, installationId, slots.live, slots.previous);
    }
    const promoted = await copyPluginSecret(config, installationId, slots.pending, slots.live);
    if (!promoted) throw new Error('staged credential is missing');

    const committed = await updateIntegrationIfStill(config, integration, row);
    if (!committed) throw new Error('the integration was changed meanwhile');
  } catch (err) {
    // The row may have been written although the answer was lost.
    const now = await getIntegrationById(config, integration.id).catch(() => null);
    const connectedAt = now && connectedAtBy(operation, now);
    if (connectedAt) {
      await finishConnect(config, operation, now, connectedAt);
      return { ok: true, verifiedAt: connectedAt };
    }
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

  await finishConnect(config, operation, { ...integration, ...row }, verifiedAt);
  return { ok: true, verifiedAt };
}

/**
 * Local rollback for a failed connect. What was staged never survives, a
 * connected account stays exactly as it was, and the claim is let go so a
 * retry (or another workspace) can have the account. The reason is the
 * operation's; the row carries it only when nothing is connected.
 *
 * An attempt that did connect its account is finished instead: what failed
 * was only the word of it.
 */
export async function applyConnectFailure(
  config: ServerConfig,
  operation: ProviderOperation,
  failure: { errorCode: string; errorMessage?: string },
): Promise<void> {
  const snapshot = snapshotOf(operation);
  const integration = operation.integration_id ? await getIntegrationById(config, operation.integration_id) : null;
  const connectedAt = integration && connectedAtBy(operation, integration);
  if (connectedAt) return finishConnect(config, operation, integration, connectedAt);

  if (integration) {
    await dropStagedSecrets(config, integration.installation_id, integration.provider);
    // Best effort: the next connect re-derives ownership from the DB.
    if (snapshot.had_working_integration && integration.status !== 'disconnected') {
      if (integration.external_account_id !== snapshot.previous_account_id) {
        await updateIntegration(config, integration.id, { external_account_id: snapshot.previous_account_id }).catch(() => {});
      }
    } else {
      await releaseProviderAccount(config, integration.id).catch(() => {});
      // Disconnected meanwhile: that is the row's state now, and no error.
      if (integration.status !== 'disconnected') {
        const status = snapshot.previous_status === 'disconnected' ? 'disconnected' : 'error';
        await markIntegrationError(config, integration, failure.errorCode, status).catch(() => {});
      }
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
  bot?: { id: string | number; username?: string | null; name?: string | null };
  webhook_url?: unknown;
  verified_at?: unknown;
  replaced_previous_token?: unknown;
  setup_warning?: string | null;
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
    setupWarning: result.setup_warning ?? null,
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
 * operation fails permanently). Callers must not delete it themselves.
 *
 * An address the owner entered in the provider's dashboard stays valid, with
 * what is known about it: connecting again needs nothing done there.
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
      await dropStagedSecrets(config, installationId, provider);
      await dropSignIn(config, installationId, provider);
    }
    return { integration: false, operation: null };
  }

  const slots = keys(integration.provider);
  const address = integration.public_integration_id;
  const manual = hasManualWebhook(integration.provider);
  await dropStagedSecrets(config, installationId, integration.provider);
  await dropSignIn(config, installationId, integration.provider);
  await updateIntegration(config, integration.id, {
    status: 'disconnected',
    external_account_id: null,
    ...(manual ? {} : { webhook_registered_at: null, webhook_verified_at: null }),
    last_inbound_at: null,
    last_outbound_at: null,
    last_error_code: null,
    last_error_at: null,
    ...anotherAddress(integration.provider),
    metadata: {
      ...integration.metadata,
      ...setupWarningMarks(integration, null),
      // Whether what is known here still counts for the next one (connectedRow).
      last_account_id: integration.external_account_id ?? integration.metadata?.last_account_id ?? null,
      // A message that arrived proves the address as well as Meta's own call.
      ...(manual ? { webhook_confirmed_at: addressConfirmedAt(integration) ?? integration.last_inbound_at } : {}),
    },
  });
  if (findBotProvider(integration.provider)?.supportsPolling) {
    await stopPollLoop(getServiceClient(config), integration.id, 'x_poll_dm_events').catch(() => {});
  }

  // A credential that cannot be looked for may well be there: the request
  // fails, and asking again finishes it.
  if (!(await hasPluginSecret(config, installationId, slots.live))) return { integration: true, operation: null };

  const operation = await requestProviderOperation(config, {
    provider: integration.provider,
    operation: 'disconnect',
    workspaceId: integration.workspace_id,
    integrationId: integration.id,
    installationId,
    requestedBy: requestedBy ?? null,
    // The Worker takes away this address only: the bot may have another by then.
    request: { public_integration_id: address },
    // Over a minute of tries: an outage must not leave a webhook behind.
    maxAttempts: 5,
  }).catch((err: unknown) => (err instanceof InFlightOperationError ? 'in_flight' as const : null));

  // A disconnect is running already: it still needs the credential, and
  // destroys it when it is done.
  if (operation === 'in_flight') {
    return { integration: true, operation: await getOpenOperation(config, integration.id, 'disconnect') };
  }
  if (!operation) {
    // Could not even queue the cleanup: destroy the credential now rather
    // than leaving a usable one behind.
    await deletePluginSecret(config, installationId, slots.live).catch(() => {});
    return { integration: true, operation: null };
  }
  return { integration: true, operation };
}

/**
 * Credential destruction happens once the provider webhook is gone (or
 * provably un-removable).
 *
 * The account may have been connected again while the Worker was at it. Then
 * what is staged belongs to that attempt and stays, and once it is live
 * nothing here is this disconnect's to delete.
 */
export async function applyDisconnectResult(
  config: ServerConfig,
  operation: ProviderOperation,
  report: { webhookRemoved: boolean; errorCode?: string | null; errorMessage?: string | null },
): Promise<void> {
  // Unread or not deleted: the report fails, and is made again. A credential
  // is not left behind for a passing trouble.
  const integration = operation.integration_id ? await getIntegrationById(config, operation.integration_id) : null;
  if (operation.installation_id && !(integration && isChannelLinked(integration))) {
    await deletePluginSecret(config, operation.installation_id, keys(operation.provider).live);
    if (!integration || integration.status === 'disconnected') {
      await dropStagedSecrets(config, operation.installation_id, operation.provider);
    }
  }
  const webhookLeft = report.errorCode && botProvider(operation.provider).supportsWebhookRegistration;
  if (webhookLeft && integration?.status === 'disconnected') {
    await markIntegrationError(config, integration, 'webhook_delete_failed', 'disconnected').catch(() => {});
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

/** The integration with an account behind it: without one there is nothing to repair, check or rename. */
async function connectedIntegration(config: ServerConfig, installationId: string): Promise<ChannelIntegration> {
  const integration = await getIntegrationForInstallation(config, installationId);
  if (!integration || !isChannelLinked(integration)) {
    throw new TelegramConnectError('not_connected', 'No account is connected');
  }
  return integration;
}

export async function requestTelegramWebhookRepair(
  config: ServerConfig,
  installationId: string,
  requestedBy?: string | null,
): Promise<ProviderOperation> {
  const integration = await connectedIntegration(config, installationId);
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

/** Refusals that say nothing about the connection itself: only the repair failed. */
const NOT_THE_CONNECTION: ReadonlySet<PluginErrorKey> = new Set<PluginErrorKey>([
  'provider_unreachable',
  'rate_limited',
  'service_not_ready',
  'operation_abandoned',
]);

/**
 * Where the address is ours (Telegram, Bale) a repair registers it again. For
 * the others it checks the credential, takes up the step still open at Meta,
 * and starts reading X again.
 */
export async function applyWebhookRepairResult(
  config: ServerConfig,
  operation: ProviderOperation,
  report: {
    repaired: boolean;
    webhookUrl?: string | null;
    /** The step at the provider that is still open after the repair. */
    setupWarning?: string | null;
    errorCode?: string | null;
    errorMessage?: string | null;
  },
): Promise<void> {
  const integration = operation.integration_id ? await getIntegrationById(config, operation.integration_id) : null;
  if (!integration || !isChannelLinked(integration)) {
    await completeOperation(config, operation.id, { status: 'failed', errorCode: 'operation_abandoned' });
    return;
  }

  if (report.repaired) {
    const now = new Date().toISOString();
    // The App secret is not what was checked here: only the next message
    // from Meta can show that it is right.
    const signatureRefused = integration.last_error_code === INVALID_SIGNATURE;
    const marks = setupWarningMarks(integration, report.setupWarning ?? null);
    await updateIntegrationIfStill(config, integration, {
      status: 'connected',
      ...(botProvider(integration.provider).supportsWebhookRegistration
        ? { webhook_registered_at: now, webhook_verified_at: now }
        : {}),
      ...(signatureRefused ? {} : { last_error_code: null, last_error_at: null }),
      ...(Object.keys(marks).length ? { metadata: { ...integration.metadata, ...marks } } : {}),
    });
    // One that is switched off is read again when it is switched on.
    const installation = await getInstallationById(config, integration.installation_id).catch(() => null);
    if (installation?.status !== 'disabled') await startPolling(config, integration, { goOn: true });
    await completeOperation(config, operation.id, {
      status: 'succeeded',
      result: { repaired: true, webhook_url: report.webhookUrl ?? null },
    });
    return;
  }

  const errorCode = report.errorCode || 'webhook_repair_failed';
  if (!NOT_THE_CONNECTION.has(pluginErrorKeyOf(errorCode)!)) {
    await markIntegrationError(config, integration, errorCode).catch(() => {});
  }
  await completeOperation(config, operation.id, {
    status: 'failed',
    errorCode,
    errorMessage: report.errorMessage ?? undefined,
  });
}

/**
 * The provider has called the callback address and proved it knows the verify
 * token (Meta's challenge, answered by the Gateway): the step the owner does
 * in the provider's dashboard is done, whether an account is connected yet or
 * not.
 */
export async function confirmManualWebhook(
  config: ServerConfig,
  input: { provider: string; publicIntegrationId: string },
): Promise<boolean> {
  if (!hasManualWebhook(input.provider)) return false;
  const integration = await getIntegrationByPublicId(config, input.publicIntegrationId);
  if (!integration || integration.provider !== input.provider) return false;
  const now = new Date().toISOString();
  await updateIntegration(config, integration.id, {
    webhook_registered_at: now,
    webhook_verified_at: now,
    metadata: {
      ...integration.metadata,
      webhook_confirmed_at: now,
      // Entered before the next account is connected, it counts for that one:
      // connectedRow forgets it only when the account is another than before.
      ...(isChannelLinked(integration) ? {} : { last_account_id: null }),
    },
  });
  return true;
}

/**
 * Diagnostics compare what the provider believes with what Core expects. The
 * provider half is read by the Worker; the expectation half is computed here.
 */
export async function requestTelegramDiagnostics(
  config: ServerConfig,
  installationId: string,
): Promise<ProviderOperation> {
  const integration = await connectedIntegration(config, installationId);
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
    registered?: boolean | null;
    subscribed?: boolean | null;
  },
): Promise<void> {
  await completeOperation(config, operation.id, {
    status: 'succeeded',
    result: {
      webhook_url: report.webhookUrl ?? null,
      pending_update_count: report.pendingUpdateCount ?? 0,
      last_error_message: report.lastErrorMessage ? redactToken(report.lastErrorMessage).slice(0, 300) : null,
      last_error_at: report.lastErrorAt ?? null,
      registered: report.registered ?? null,
      subscribed: report.subscribed ?? null,
    },
  });
}

/** What a finished webhook-probe operation stores in `result` (see above). */
type WebhookProbeResult = {
  webhook_url?: string | null;
  pending_update_count?: number;
  last_error_message?: string | null;
  last_error_at?: string | null;
  registered?: boolean | null;
  subscribed?: boolean | null;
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
    /** The callback address is entered in the provider's dashboard, not registered by us. */
    managesWebhookExternally: hasManualWebhook(integration.provider),
    /** Messages are fetched on a timer; there is no callback address. */
    polls: findBotProvider(integration.provider)?.supportsPolling === true,
    webhookVerifiedAt: hasManualWebhook(integration.provider) ? addressConfirmedAt(integration) : integration.webhook_verified_at,
    /** null while the Worker has not answered yet — never a guess. */
    probeStatus: operation?.status ?? 'unavailable',
    probeError: operation?.status === 'failed' ? operation.error_code : null,
    webhookUrl: probe?.webhook_url ?? null,
    expectedWebhookUrl: expectedUrl,
    webhookMatches: !!expectedUrl && !!probe && probe.webhook_url === expectedUrl,
    pendingUpdateCount: probe?.pending_update_count ?? 0,
    lastErrorMessage: probe?.last_error_message ?? null,
    lastErrorAt: probe?.last_error_at ?? null,
    /** WhatsApp: the number is registered with the Cloud API; null when it was not said or does not apply. */
    numberRegistered: probe?.registered ?? null,
    /** WhatsApp, Instagram: the account is subscribed to the owner's app at Meta; null likewise. */
    accountSubscribed: probe?.subscribed ?? null,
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
  const integration = await connectedIntegration(config, installationId);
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
