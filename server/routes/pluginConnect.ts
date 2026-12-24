/**
 * Connecting a messaging channel, once its credential is known.
 *
 * Two routes end here: a pasted credential (POST /api/plugins/bot/:provider/
 * connect) and X's own sign-in page (./pluginXSignIn.ts). The answer is the
 * same for both: 200 with the account, 202 while the Channels Worker is still
 * at it (`operationId` is read with GET /api/plugins/operations/:id), or the
 * reason it was refused.
 */
import type { Request, Response } from 'express';
import { serverConfigOf } from '../lib/workspaceAuth.js';
import { redactSecrets } from '../lib/redactSecrets.js';
import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { resolvePluginAvailability } from '../services/plugins/availability.js';
import { getInstallation, installPlugin, setInstallationStatus } from '../services/plugins/state.js';
import { pluginCryptoReady } from '../services/plugins/secrets.js';
import {
  createIntegration,
  getIntegrationForInstallation,
  type ChannelIntegration,
} from '../services/channels/integrations.js';
import { TelegramConnectError, connectResultOf, requestTelegramConnect } from '../services/channels/telegram/setup.js';
import { InFlightOperationError, awaitOperation } from '../services/channels/operations.js';
import { botProvider } from '../../shared/channels/botProviders.js';

/**
 * The owner enters the callback address in the provider's own dashboard
 * (WhatsApp, Instagram). X has none: it is polled.
 */
export function hasManualWebhook(provider: string): boolean {
  return !botProvider(provider).supportsWebhookRegistration && !botProvider(provider).supportsPolling;
}

/** The channel's row, created on first use: its public id is part of the callback address. */
export async function ensureIntegration(
  config: ServerConfig,
  workspaceId: string,
  installationId: string,
  provider: string,
): Promise<ChannelIntegration> {
  return (
    (await getIntegrationForInstallation(config, installationId)) ??
    (await createIntegration(config, { workspaceId, installationId, provider }))
  );
}

/**
 * Provider operations are executed by the Channels Worker. When no worker has
 * reported a heartbeat recently, the operation would sit pending until the
 * route's await deadline and the reverse proxy would answer 502 with no
 * explanation. Detect it up front and say so.
 */
export async function channelsWorkerOffline(config: ServerConfig): Promise<boolean> {
  try {
    // CHANNELS_WORKER_HEARTBEAT=off — FAIL OPEN. With the beacon switched off
    // this table is empty by design, so the staleness check below would mean
    // "worker offline" forever and the routes that call this would answer
    // 503 permanently on a signal the operator deliberately silenced. The
    // trade is a worse error message when the worker really IS dead (the
    // operator waits out the 12-15s awaitOperation timeout instead of getting
    // an immediate, explanatory 503) — never refused work.
    if (config.channelsWorkerHeartbeatEnabled === false) return false;
    const staleBefore = new Date(Date.now() - 120_000).toISOString();
    const { data } = await getServiceClient(config)
      .from('channel_worker_heartbeats')
      .select('worker_id,last_seen_at')
      .gte('last_seen_at', staleBefore)
      .limit(1);
    return !(data && data.length > 0);
  } catch {
    // Never block the action on the liveness probe itself.
    return false;
  }
}

const statusOf = (code: string): number =>
  code === 'duplicate_bot' ? 409 : code === 'not_configured' ? 503 : 502;

/** Connects the workspace's account at `provider` with `credential`, and answers the request. */
export async function connectChannel(
  req: Request,
  res: Response,
  input: { workspaceId: string; provider: string; credential: string; userId: string },
): Promise<void> {
  const { workspaceId, provider, credential, userId } = input;
  const failed = (status: number, reason: string, details?: string) =>
    void res.status(status).json({ error: 'connect_failed', reason, ...(details ? { details } : {}) });

  try {
    const config = serverConfigOf(req);
    if (!pluginCryptoReady(config)) {
      return failed(503, 'encryption_not_configured', 'PLUGIN_SECRETS_MASTER_KEY is not set on this server');
    }
    const missingChannelEnv = [
      config.channelsWebhookSigningKey ? null : 'CHANNELS_WEBHOOK_SIGNING_KEY',
      config.publicChannelsBaseUrl ? null : 'PUBLIC_CHANNELS_BASE_URL',
    ].filter(Boolean);
    if (missingChannelEnv.length) {
      return failed(503, 'channels_not_configured', `Missing server configuration: ${missingChannelEnv.join(', ')}`);
    }

    const availability = await resolvePluginAvailability(config, workspaceId, provider);
    if (availability.ok === false) {
      return void res.status(403).json({ error: 'Plugin unavailable', reason: availability.reason });
    }

    // Nobody would carry the connect out: say so now instead of leaving the
    // owner in front of "connecting" with a credential staged for nothing.
    if (await channelsWorkerOffline(config)) return failed(503, 'channels_worker_offline');

    const installation =
      (await getInstallation(config, workspaceId, provider)) ??
      (await installPlugin(config, workspaceId, provider, userId));
    // A plugin that is switched off is switched on by the connect itself, once
    // it has succeeded (applyConnectSuccess).
    if (installation.status === 'uninstalled') {
      await setInstallationStatus(config, installation.id, 'installed');
    }

    const integration = await ensureIntegration(config, workspaceId, installation.id, provider);

    // Core cannot reach the provider: the handshake is executed by the
    // Channels Worker. We wait a bounded time so the UI stays synchronous when
    // the worker is healthy, and report "in progress" when it is not.
    const operation = await requestTelegramConnect(config, integration, credential, userId);
    const settled = await awaitOperation(config, operation.id);

    if (settled?.status === 'failed') {
      const reason = settled.error_code || 'provider_operation_failed';
      return void res.status(statusOf(reason)).json({
        error: 'connect_failed',
        reason,
        details: settled.error_message || reason,
        operationId: operation.id,
      });
    }

    const result = settled ? connectResultOf(settled) : null;
    if (!result) {
      // Queued and verifiable, but the worker has not answered yet. Never
      // claim a connection that the provider has not confirmed.
      return void res.status(202).json({
        ok: false,
        pending: true,
        workspace_id: workspaceId,
        operationId: operation.id,
        reason: 'worker_pending',
      });
    }

    res.json({
      ok: true,
      workspace_id: workspaceId,
      hasToken: true,
      bot: result.bot,
      verifiedAt: result.verifiedAt,
      webhookUrl: result.webhookUrl,
      operationId: operation.id,
    });
  } catch (err) {
    if (err instanceof InFlightOperationError) return failed(409, 'operation_in_flight', err.message);
    if (err instanceof TelegramConnectError) {
      console.error(`[plugins] ${provider} connect failed: ${err.code}: ${err.message}`);
      // `message` is already token-redacted by the setup service.
      return failed(statusOf(err.code), err.code, err.message);
    }
    const message = redactSecrets(err instanceof Error ? err.message : 'unknown error') ?? 'unknown error';
    console.error(`[plugins] ${provider} connect failed:`, message);
    failed(502, 'unexpected_error', message);
  }
}
