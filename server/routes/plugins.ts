/**
 * Plugin Platform API.
 *
 * Two surfaces, both authorization-gated before any service-role query:
 *   - /api/plugins/*        workspace operators (JWT + workspace membership)
 *   - /api/plugins/admin/*  platform Super Admin only
 *
 * Credentials are write-only: a bot token can be submitted but never read
 * back. Every response returns `hasToken` instead of the value.
 */

import { Router, type Request, type Response } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import { authorizeWorkspaceAccess, requirePlatformAdmin, serverConfigOf } from '../lib/workspaceAuth.js';
import { redactSecrets } from '../lib/redactSecrets.js';
import { checkChannelAccess, checkModuleAccess } from '../middleware/featureGating.js';
import { isProviderStopped, planLockedBody, planStopsActive } from '../services/billing/planStops.js';
import { PLUGIN_REGISTRY, getPluginDefinition } from '../plugins/registry.js';
import { getPlatformEditionOrNull } from '../services/platformRegion.js';
import { isChannelAllowedInEdition, isIranianChannel } from '../../shared/edition.js';
import {
  getInstallation,
  getPlatformState,
  installPlugin,
  listInstallations,
  listPlatformState,
  setInstallationStatus,
  toCatalogEntry,
  updateInstallationSettings,
  updatePlatformState,
} from '../services/plugins/state.js';
import { uninstallPlugin } from '../services/plugins/uninstall.js';
import {
  hasPluginSecret,
  pluginCryptoReady,
} from '../services/plugins/secrets.js';
import { botProvider, isBotProvider } from '../../shared/channels/botProviders.js';
import { deriveChannelWebhookSecret } from '../../shared/channels/webhookSecret.js';
import { resolveAppBaseUrl } from '../services/invitations/tokens.js';
import {
  startGmailOAuth,
  handleGmailOAuthCallback,
  getGmailConnectionInfo,
  disconnectGmail,
  isGmailPlatformConfigured,
} from '../services/channels/gmail/oauth.js';
import { isGmailError } from '../services/channels/gmail/types.js';
import { getGmailPlatformEnvStatus } from '../services/channels/gmail/oauthConfig.js';
import { readMailOAuthState } from '../services/channels/mailOAuthState.js';
import { getYahooPlatformEnvStatus } from '../services/channels/yahoo/oauthConfig.js';
import {
  startYahooOAuth,
  handleYahooOAuthCallback,
  getYahooConnectionInfo,
  disconnectYahoo,
  isYahooPlatformConfigured,
} from '../services/channels/yahoo/oauth.js';
import { isYahooError } from '../services/channels/yahoo/types.js';

import {
  buildWebhookUrl,
  createIntegration,
  getIntegrationById,
  getIntegrationForInstallation,
} from '../services/channels/integrations.js';
import {
  TelegramConnectError,
  connectResultOf,
  requestTelegramConnect,
  requestTelegramDiagnostics,
  requestTelegramDisconnect,
  requestTelegramProfileSync,
  requestTelegramWebhookRepair,
  telegramDiagnosticsView,
} from '../services/channels/telegram/setup.js';
import { InFlightOperationError, awaitOperation, getOperation } from '../services/channels/operations.js';
import { parseTelegramSettings, sanitizeTelegramSettingsForSave, resolveTelegramHandlingMode, buildTelegramCommandList } from '../services/channels/telegram/settings.js';
import { resolveTelegramReplyLocale } from '../services/channels/telegram/runtime.js';

import { isAutoAnswerAllowedForWorkspace } from '../services/ai-agent/platformGuards.js';
import { getOrCreateSettings } from '../services/ai-agent/settings.js';

import { getServiceClient } from '../supabase.js';
import { queueMetrics } from '../services/channels/jobs.js';

export const pluginsRouter = Router();

const MANAGE_ROLES = ['owner', 'admin'];

/** Requests on `adminPluginsRouter` carry the Super Admin id set by its guard. */
type PlatformAdminRequest = Request & { platformAdminId?: string };

/** Workspace guard: real JWT + membership + manage-level role. */
async function requireManager(req: Request, res: Response, workspaceId: string) {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return null;
  if (!auth.isAdmin && !MANAGE_ROLES.includes(auth.role ?? '')) {
    res.status(403).json({ error: 'Insufficient workspace role' });
    return null;
  }
  return auth;
}

/**
 * Plan gate for a plugin.
 *
 * Channel plugins (Telegram, and the upcoming WhatsApp/SMS/Instagram) are sold
 * as plan CHANNELS, so they must be checked with `check_channel_access` — the
 * same key the Super Admin Plans screen toggles. Only non-channel plugins fall
 * back to a module entitlement.
 */
async function isPluginAllowedByPlan(
  config: ReturnType<typeof serverConfigOf>,
  def: { planChannelKey: string | null; planModuleKey: string | null },
  workspaceId: string,
): Promise<boolean> {
  if (def.planChannelKey) {
    const entitlement = await checkChannelAccess(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      workspaceId,
      def.planChannelKey,
    );
    return entitlement.allowed === true;
  }
  if (def.planModuleKey) {
    const entitlement = await checkModuleAccess(
      config.supabaseUrl,
      config.supabaseServiceRoleKey,
      workspaceId,
      def.planModuleKey,
    );
    return entitlement.allowed === true;
  }
  return true;
}

/**
 * Is this plugin part of the platform's edition? Bale (an Iranian messenger)
 * is listed and usable in the Iranian edition only; an unknown edition lists
 * everything, as before.
 */
async function pluginAllowedInEdition(config: ReturnType<typeof serverConfigOf>, pluginId: string): Promise<boolean> {
  if (!isIranianChannel(pluginId)) return true;
  const edition = await getPlatformEditionOrNull(config);
  return isChannelAllowedInEdition(pluginId, edition ?? 'iran');
}

/** A plugin is usable only when platform state AND the plan both allow it. */
async function resolveAvailability(req: Request, workspaceId: string, pluginId: string) {
  const config = serverConfigOf(req);
  const def = getPluginDefinition(pluginId);
  if (!def) return { ok: false as const, reason: 'unknown_plugin' };

  // Iranian-only channels (Bale) do not exist outside the Iranian edition.
  if (!(await pluginAllowedInEdition(config, pluginId))) return { ok: false as const, reason: 'not_available_in_edition' };

  const state = await getPlatformState(config, pluginId);
  if (!state.enabled) return { ok: false as const, reason: 'disabled_by_platform' };
  if (state.maintenance_mode) return { ok: false as const, reason: 'maintenance_mode' };
  if (!state.installable || !def.workspaceInstallable) return { ok: false as const, reason: 'not_installable' };

  const planAllowed = await isPluginAllowedByPlan(config, def, workspaceId);
  if (!planAllowed) return { ok: false as const, reason: 'plan_locked' };
  return { ok: true as const, def, state };
}

/**
 * A channel the plan no longer has is STOPPED, settings kept (simple billing
 * phase 4, design §6): it can be viewed, disconnected and uninstalled, but
 * not reconfigured, repaired or re-branded until the plan has it again.
 * Writes 403 `plan_locked` and returns false while billing locks are on and
 * the plan says no; true otherwise (and when the plan cannot be read).
 */
async function refuseIfStopped(req: Request, res: Response, workspaceId: string, pluginId: string): Promise<boolean> {
  if (await isProviderStopped(serverConfigOf(req), workspaceId, pluginId)) {
    res.status(403).json(planLockedBody());
    return false;
  }
  return true;
}

// ── Catalog ───────────────────────────────────────────────────────────

pluginsRouter.get('/catalog', async (req, res) => {
  const workspaceId = String(req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  // Plugin catalog is an owner/admin surface (matches the sidebar gating).
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    const [states, installations] = await Promise.all([
      listPlatformState(config),
      listInstallations(config, workspaceId),
    ]);
    const stateById = new Map(states.map((s) => [s.plugin_id, s]));
    const installedById = new Map(installations.map((i) => [i.plugin_id, i]));
    const edition = (await getPlatformEditionOrNull(config)) ?? 'iran';
    // `stopped`: installed, but the plan no longer has it and billing locks
    // are on, so it receives and sends nothing (settings kept).
    const stopsActive = await planStopsActive(config);

    const items = await Promise.all(
      PLUGIN_REGISTRY.filter((def) => {
        const state = stateById.get(def.id)!;
        return state.marketplace_visible && state.rollout_status !== 'hidden' && isChannelAllowedInEdition(def.id, edition);
      }).map(async (def) => {
        const state = stateById.get(def.id)!;
        const entry = toCatalogEntry(def, state);
        const planAllowed = await isPluginAllowedByPlan(config, def, workspaceId);
        const installation = installedById.get(def.id) ?? null;
        const installed = !!installation && installation.status !== 'uninstalled';
        return {
          ...entry,
          planAllowed,
          stopped: stopsActive && installed && !planAllowed,
          installed,
          installationStatus: installation?.status ?? null,
          installationId: installation?.id ?? null,
        };
      }),
    );

    items.sort((a, b) => Number(b.featured) - Number(a.featured) || a.sortOrder - b.sortOrder || a.id.localeCompare(b.id));
    res.json({ items });
  } catch (err) {
    console.error('[plugins] catalog failed:', err);
    res.status(500).json({ error: 'Failed to load plugin catalog' });
  }
});

// ── Install / uninstall ───────────────────────────────────────────────

const installSchema = z.object({
  workspace_id: z.string().uuid(),
  plugin_id: z.string().min(1).max(64),
});

pluginsRouter.post('/install', async (req, res) => {
  const parsed = installSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
  const { workspace_id: workspaceId, plugin_id: pluginId } = parsed.data;

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const availability = await resolveAvailability(req, workspaceId, pluginId);
    if (!availability.ok) return res.status(403).json({ error: 'Plugin unavailable', reason: availability.reason });

    const config = serverConfigOf(req);
    const installation = await installPlugin(config, workspaceId, pluginId, auth.userId);
    res.json({ installation: { id: installation.id, pluginId, status: installation.status } });
  } catch (err) {
    console.error('[plugins] install failed:', err);
    res.status(500).json({ error: 'Failed to install plugin' });
  }
});

pluginsRouter.post('/uninstall', async (req, res) => {
  const parsed = installSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
  const { workspace_id: workspaceId, plugin_id: pluginId } = parsed.data;

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    await uninstallPlugin(serverConfigOf(req), workspaceId, pluginId, auth.userId);
    res.json({ ok: true });
  } catch (err) {
    console.error('[plugins] uninstall failed:', err);
    res.status(500).json({ error: 'Failed to uninstall plugin' });
  }
});

// ── Bot channel configuration (Telegram, Bale) ────────────────────────
//
// Telegram and Bale share ONE implementation: Bale speaks the Telegram Bot
// API on its own host. The historical `/telegram/*` paths keep working and
// every provider is also reachable at `/bot/:provider/*`.

/** Resolves and validates the bot provider addressed by the request. */
function botProviderOf(req: Request, res: Response): string | null {
  const provider = String(req.params?.provider || 'telegram');
  if (!isBotProvider(provider)) {
    res.status(404).json({ error: 'unknown_provider' });
    return null;
  }
  return provider;
}

const botPaths = (suffix: string) => [`/telegram/${suffix}`, `/bot/:provider/${suffix}`];


const telegramConnectSchema = z.object({
  workspace_id: z.string().uuid(),
  bot_token: z.string().min(20).max(200).regex(/^\d{6,}:[A-Za-z0-9_-]{20,}$/, 'Invalid bot token format'),
});

/**
 * WhatsApp Cloud is not a bot-token provider: a connection is a phone number
 * id plus a permanent access token (optionally the WABA id). Both are stored
 * in the SAME encrypted credential slot as a JSON envelope, so the whole
 * credential lifecycle (stage → promote → destroy) stays provider-neutral.
 */
const whatsappConnectSchema = z.object({
  workspace_id: z.string().uuid(),
  phone_number_id: z.string().min(5).max(64).regex(/^\d+$/, 'Invalid phone number id'),
  access_token: z.string().min(20).max(512),
  business_account_id: z.string().max(64).optional().nullable(),
  /** Optional Meta App Secret: enables X-Hub-Signature-256 webhook verification. */
  app_secret: z.string().max(256).optional().nullable(),
});

/**
 * Instagram Messaging is a Graph provider too: the connection is the IG
 * professional account id plus a long-lived Page/IG access token (optionally
 * the linked Page id), stored as one JSON envelope in the same encrypted
 * credential slot every other channel uses.
 */
const instagramConnectSchema = z.object({
  workspace_id: z.string().uuid(),
  ig_account_id: z.string().min(5).max(64).regex(/^\d+$/, 'Invalid Instagram account id'),
  access_token: z.string().min(20).max(512),
  page_id: z.string().max(64).optional().nullable(),
  /** Optional Meta App Secret: enables X-Hub-Signature-256 webhook verification. */
  app_secret: z.string().max(256).optional().nullable(),
});

/**
 * X (Twitter) Direct Messages authenticate with OAuth 1.0a User Context: an
 * app key/secret pair plus a per-account access token/secret pair, which
 * (unlike an OAuth2 user-context bearer token) never silently expires — the
 * same reason WhatsApp/Instagram use a long-lived credential pasted once.
 */
const xConnectSchema = z.object({
  workspace_id: z.string().uuid(),
  api_key: z.string().min(10).max(128),
  api_secret: z.string().min(10).max(128),
  access_token: z.string().min(10).max(128),
  access_token_secret: z.string().min(10).max(128),
});

/** Normalizes a connect body into the credential string for `provider`. */
function parseConnectCredential(
  provider: string,
  body: unknown,
): { workspaceId: string; credential: string } | null {
  if (botProvider(provider).credentialKind === 'instagram_graph') {
    const parsed = instagramConnectSchema.safeParse(body);
    if (!parsed.success) return null;
    return {
      workspaceId: parsed.data.workspace_id,
      credential: JSON.stringify({
        ig_account_id: parsed.data.ig_account_id,
        access_token: parsed.data.access_token,
        page_id: parsed.data.page_id || null,
        ...(parsed.data.app_secret?.trim() ? { app_secret: parsed.data.app_secret.trim() } : {}),
      }),
    };
  }
  if (botProvider(provider).credentialKind === 'whatsapp_cloud') {
    const parsed = whatsappConnectSchema.safeParse(body);
    if (!parsed.success) return null;
    return {
      workspaceId: parsed.data.workspace_id,
      credential: JSON.stringify({
        phone_number_id: parsed.data.phone_number_id,
        access_token: parsed.data.access_token,
        business_account_id: parsed.data.business_account_id || null,
        ...(parsed.data.app_secret?.trim() ? { app_secret: parsed.data.app_secret.trim() } : {}),
      }),
    };
  }
  if (botProvider(provider).credentialKind === 'x_dm') {
    const parsed = xConnectSchema.safeParse(body);
    if (!parsed.success) return null;
    return {
      workspaceId: parsed.data.workspace_id,
      credential: JSON.stringify({
        api_key: parsed.data.api_key,
        api_secret: parsed.data.api_secret,
        access_token: parsed.data.access_token,
        access_token_secret: parsed.data.access_token_secret,
      }),
    };
  }
  const parsed = telegramConnectSchema.safeParse(body);
  if (!parsed.success) return null;
  return { workspaceId: parsed.data.workspace_id, credential: parsed.data.bot_token };
}

pluginsRouter.post(botPaths('connect'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;
  const parsed = parseConnectCredential(provider, req.body);
  if (!parsed) return res.status(400).json({ error: 'Invalid credentials' });
  const { workspaceId, credential: botToken } = parsed;

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    if (!pluginCryptoReady(config)) {
      return res.status(503).json({
        error: 'telegram_connect_failed',
        reason: 'encryption_not_configured',
        details: 'PLUGIN_SECRETS_MASTER_KEY is not set on this server',
      });
    }
    const missingChannelEnv = [
      config.channelsWebhookSigningKey ? null : 'CHANNELS_WEBHOOK_SIGNING_KEY',
      config.publicChannelsBaseUrl ? null : 'PUBLIC_CHANNELS_BASE_URL',
    ].filter(Boolean);
    if (missingChannelEnv.length) {
      return res.status(503).json({
        error: 'telegram_connect_failed',
        reason: 'channels_not_configured',
        details: `Missing server configuration: ${missingChannelEnv.join(', ')}`,
      });
    }


    const availability = await resolveAvailability(req, workspaceId, provider);
    if (!availability.ok) return res.status(403).json({ error: 'Plugin unavailable', reason: availability.reason });

    const installation =
      (await getInstallation(config, workspaceId, provider)) ??
      (await installPlugin(config, workspaceId, provider, auth.userId));
    if (installation.status !== 'installed') {
      await setInstallationStatus(config, installation.id, 'installed');
    }

    const integration =
      (await getIntegrationForInstallation(config, installation.id)) ??
      (await createIntegration(config, {
        workspaceId,
        installationId: installation.id,
        provider,
      }));

    // Core cannot reach Telegram: the handshake is executed by the Channels
    // Worker. We wait a bounded time so the UI stays synchronous when the
    // worker is healthy, and reports "in progress" when it is not.
    const operation = await requestTelegramConnect(config, integration, botToken, auth.userId);
    const settled = await awaitOperation(config, operation.id);

    if (settled?.status === 'failed') {
      const reason = settled.error_code || 'telegram_connect_failed';
      const status = reason === 'duplicate_bot' ? 409 : reason === 'not_configured' ? 503 : 502;
      return res.status(status).json({
        error: 'telegram_connect_failed',
        reason,
        details: settled.error_message || reason,
        operationId: operation.id,
      });
    }

    const result = settled ? connectResultOf(settled) : null;
    if (!result) {
      // Queued and verifiable, but the worker has not answered yet. Never
      // claim a connection that the provider has not confirmed.
      return res.status(202).json({
        ok: false,
        pending: true,
        operationId: operation.id,
        reason: 'worker_pending',
      });
    }

    res.json({
      ok: true,
      hasToken: true,
      bot: result.bot,
      verifiedAt: result.verifiedAt,
      webhookUrl: result.webhookUrl,
      operationId: operation.id,
    });
  } catch (err) {
    if (err instanceof InFlightOperationError) {
      return res
        .status(409)
        .json({ error: 'telegram_connect_failed', reason: 'operation_in_flight', details: err.message });
    }
    if (err instanceof TelegramConnectError) {
      const status = err.code === 'duplicate_bot' ? 409 : err.code === 'not_configured' ? 503 : 502;
      console.error(`[plugins] telegram connect failed: ${err.code}: ${err.message}`);
      // `message` is already token-redacted by the setup service.
      return res
        .status(status)
        .json({ error: 'telegram_connect_failed', reason: err.code, details: err.message });
    }
    const message = redactSecrets(err instanceof Error ? err.message : 'unknown error') ?? 'unknown error';
    console.error('[plugins] telegram connect failed:', message);
    res
      .status(502)
      .json({ error: 'telegram_connect_failed', reason: 'unexpected_error', details: message });
  }

});

pluginsRouter.get(botPaths('status'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;
  const workspaceId = String(req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, workspaceId, provider);
    if (!installation || installation.status === 'uninstalled') {
      return res.json({ installed: false });
    }
    const integration = await getIntegrationForInstallation(config, installation.id);
    const telegramSettings = parseTelegramSettings(installation.settings);
    const { aiAvailable } = await resolveTelegramHandlingMode(config, workspaceId, telegramSettings.handlingMode, provider);
    // Why an "enabled" AI can still stay silent: the assistant is gated by the
    // platform kill switch and by the workspace AI Agent mode, independently of
    // the Telegram handling mode. Surface both so the operator sees the cause.
    const aiAgentDiagnostics = await (async () => {
      try {
        const [platformGate, agentSettings] = await Promise.all([
          isAutoAnswerAllowedForWorkspace(config, workspaceId),
          getOrCreateSettings(config, workspaceId),
        ]);
        return {
          platformAllowed: platformGate.allowed === true,
          platformReason: platformGate.allowed === true ? null : platformGate.reason,
          agentEnabled: !!agentSettings?.enabled && agentSettings?.mode !== 'off',
          agentMode: agentSettings?.mode ?? null,
        };
      } catch {
        return null;
      }
    })();
    res.json({
      installed: true,
      status: installation.status,
      // Merged with defaults so the UI never has to guess at missing keys.
      // `bot_token` never lives in this object — it is stored separately,
      // encrypted, and never read back (see `hasToken` below).
      settings: telegramSettings,
      aiAvailable,
      aiAgent: aiAgentDiagnostics,
      hasToken: await hasPluginSecret(config, installation.id, botProvider(provider).secretKeys.live),

      integration: integration
        ? {
            status: integration.status,
            botUsername: integration.username,
            botName: integration.display_name,
            webhookRegisteredAt: integration.webhook_registered_at,
            webhookVerifiedAt: integration.webhook_verified_at,
            lastInboundAt: integration.last_inbound_at,
            lastOutboundAt: integration.last_outbound_at,
            lastErrorCode: integration.last_error_code,
            lastErrorAt: integration.last_error_at,
            // X has no callback URL at all (it is polled, not pushed — see
            // `supportsPolling`), so neither field applies there.
            webhookUrl:
              config.publicChannelsBaseUrl && !botProvider(provider).supportsPolling
                ? buildWebhookUrl(config, provider, integration.public_integration_id)
                : null,
            // Providers whose callback URL is registered in their OWN
            // dashboard (WhatsApp Cloud) need the verify token shown once so
            // the operator can paste it into the Meta app configuration.
            verifyToken:
              !botProvider(provider).supportsWebhookRegistration &&
              !botProvider(provider).supportsPolling &&
              config.channelsWebhookSigningKey
                ? deriveChannelWebhookSecret(
                    config.channelsWebhookSigningKey,
                    provider,
                    integration.public_integration_id,
                  )
                : null,
            managesWebhookExternally: !botProvider(provider).supportsWebhookRegistration && !botProvider(provider).supportsPolling,
          }
        : null,
    });
  } catch (err) {
    console.error('[plugins] telegram status failed:', err);
    res.status(500).json({ error: 'Failed to load Telegram status' });
  }
});

/**
 * Provider operations are executed by the Channels Worker. When no worker has
 * reported a heartbeat recently, the operation would sit pending until the
 * route's await deadline and the reverse proxy would answer 502 with no
 * explanation. Detect it up front and say so.
 */
async function channelsWorkerOffline(req: Request): Promise<boolean> {
  try {
    const config = serverConfigOf(req);
    // CHANNELS_WORKER_HEARTBEAT=off — FAIL OPEN. With the beacon switched off
    // this table is empty by design, so the staleness check below would mean
    // "worker offline" forever and the two routes that call this would answer
    // 503 permanently on a signal the operator deliberately silenced. The
    // trade is a worse error message when the worker really IS dead (the
    // operator waits out the 12-15s awaitOperation timeout instead of getting
    // an immediate, explanatory 503) — never refused work.
    if (config.channelsWorkerHeartbeatEnabled === false) return false;
    const sb = getServiceClient(config);
    const staleBefore = new Date(Date.now() - 120_000).toISOString();
    const { data } = await sb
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

pluginsRouter.post(botPaths('diagnostics'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;

  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, workspaceId, provider);
    if (!installation) return res.status(404).json({ error: 'Telegram is not installed' });
    if (await channelsWorkerOffline(req)) {
      return res
        .status(503)
        .json({ error: 'worker_offline', reason: 'channels_worker_offline' });
    }

    // Provider probe runs in the worker; Core only compares what comes back.
    let operation = null as Awaited<ReturnType<typeof requestTelegramDiagnostics>> | null;
    try {
      operation = await awaitOperation(config, (await requestTelegramDiagnostics(config, installation.id)).id, 12_000);
    } catch (probeErr) {
      if (!(probeErr instanceof InFlightOperationError)) throw probeErr;
    }
    res.json(await telegramDiagnosticsView(config, installation.id, operation));
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    console.error('[plugins] telegram diagnostics failed:', message);
    res.status(502).json({ error: 'Diagnostics failed', details: message });
  }
});

/**
 * Reconnect / repair: re-registers the webhook with the SAME stored
 * credential. Used when diagnostics report drift (wrong URL, provider-side
 * reset) without asking the operator to paste the token again.
 */
pluginsRouter.post(botPaths('reconnect'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  if (!(await refuseIfStopped(req, res, workspaceId, provider))) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, workspaceId, provider);
    if (!installation) return res.status(404).json({ error: 'not_installed' });
    if (await channelsWorkerOffline(req)) {
      return res
        .status(503)
        .json({ error: 'repair_failed', reason: 'channels_worker_offline' });
    }


    const operation = await requestTelegramWebhookRepair(config, installation.id, auth.userId);
    const settled = await awaitOperation(config, operation.id, 15_000);
    if (!settled || settled.status === 'pending' || settled.status === 'running') {
      return res.status(202).json({ ok: false, pending: true, operationId: operation.id });
    }
    if (settled.status === 'failed') {
      return res
        .status(502)
        .json({ error: 'repair_failed', reason: settled.error_code || 'repair_failed', operationId: operation.id });
    }
    res.json({ ok: true, operationId: operation.id });
  } catch (err) {
    console.error('[plugins] telegram reconnect failed:', err);
    res.status(502).json({ error: 'repair_failed', reason: 'unexpected_error' });
  }
});

/**
 * Disconnect: removes the provider webhook and the stored credential but
 * KEEPS the installation and all conversation history.
 */
pluginsRouter.post(botPaths('disconnect'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, workspaceId, provider);
    if (!installation) return res.json({ ok: true });

    // Local acceptance stops immediately; the provider webhook is removed by
    // the worker, which then triggers credential destruction in Core.
    const { operation } = await requestTelegramDisconnect(config, installation.id, auth.userId);
    res.json({ ok: true, operationId: operation?.id ?? null });
  } catch (err) {
    console.error('[plugins] telegram disconnect failed:', err);
    res.status(502).json({ error: 'disconnect_failed' });
  }
});

/**
 * How an operation answered with 202 (connect, reconnect, profile) went on:
 * the panel asks until it is settled. Only this workspace's own ones.
 */
pluginsRouter.get(botPaths('operation'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;
  const parsed = z
    .object({ workspace_id: z.string().uuid(), operation_id: z.string().uuid() })
    .safeParse(req.query);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
  const auth = await requireManager(req, res, parsed.data.workspace_id);
  if (!auth) return;

  try {
    const operation = await getOperation(serverConfigOf(req), parsed.data.operation_id);
    if (!operation || operation.workspace_id !== parsed.data.workspace_id || operation.provider !== provider) {
      return res.status(404).json({ error: 'not_found' });
    }
    res.json({ status: operation.status, reason: operation.error_code, details: operation.error_message });
  } catch (err) {
    console.error('[plugins] bot operation read failed:', err);
    res.status(500).json({ error: 'operation_read_failed' });
  }
});

/**
 * Bot branding: name and descriptions, with the /command menu beside them.
 * The menu is the saved settings' (as PUT /settings publishes it), never the
 * caller's: older panels still send a list, which is not read.
 */
const telegramProfileSchema = z.object({
  workspace_id: z.string().uuid(),
  name: z.string().min(1).max(64).optional(),
  short_description: z.string().max(120).optional(),
  description: z.string().max(512).optional(),
});

pluginsRouter.post(botPaths('profile'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;
  const parsed = telegramProfileSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_profile' });
  const auth = await requireManager(req, res, parsed.data.workspace_id);
  if (!auth) return;
  if (!(await refuseIfStopped(req, res, parsed.data.workspace_id, provider))) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, parsed.data.workspace_id, provider);
    if (!installation) return res.status(404).json({ error: 'not_installed' });

    const { fallbackLocale } = await resolveTelegramReplyLocale(config, null);
    const operation = await requestTelegramProfileSync(config, installation.id, {
      name: parsed.data.name,
      shortDescription: parsed.data.short_description,
      description: parsed.data.description,
      commands: buildTelegramCommandList(parseTelegramSettings(installation.settings), fallbackLocale),
    }, auth.userId);
    const settled = await awaitOperation(config, operation.id, 15_000);
    if (settled?.status === 'failed') {
      return res
        .status(502)
        .json({ error: 'profile_update_failed', reason: settled.error_code, operationId: operation.id });
    }
    if (settled?.status !== 'succeeded') {
      return res.status(202).json({ ok: false, pending: true, operationId: operation.id });
    }
    res.json({ ok: true, applied: settled.result?.applied ?? [], operationId: operation.id });
  } catch (err) {
    const message = err instanceof Error ? err.message : 'unknown error';
    console.error('[plugins] telegram profile failed:', message);
    res.status(502).json({ error: 'profile_update_failed' });
  }
});

const settingsSchema = z.object({
  workspace_id: z.string().uuid(),
  plugin_id: z.string().min(1).max(64),
  settings: z.record(z.unknown()),
});

pluginsRouter.put('/settings', async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });
  const { workspace_id: workspaceId, plugin_id: pluginId, settings } = parsed.data;

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  if (!(await refuseIfStopped(req, res, workspaceId, pluginId))) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, workspaceId, pluginId);
    if (!installation) return res.status(404).json({ error: 'Plugin is not installed' });
    // Settings never carry credentials.
    delete settings.bot_token;

    let toPersist: Record<string, unknown> = settings;
    if (isBotProvider(pluginId)) {
      // Deep-merge onto the existing (already-defaulted) settings so a
      // partial save (e.g. only the `fa` locale) never wipes other locales,
      // and downgrade ai_first → human_only when the AI entitlement is gone.
      const merged = parseTelegramSettings({ ...parseTelegramSettings(installation.settings), ...settings });
      toPersist = await sanitizeTelegramSettingsForSave(config, workspaceId, merged, pluginId);
    }

    await updateInstallationSettings(config, installation.id, toPersist);

    // Telegram's NATIVE command list (the "Menu" button next to the input)
    // lives on the provider, not in our settings row. Re-sync it on every
    // save so retired/disabled entries disappear from the client instead of
    // lingering until someone opens the branding form.
    if (isBotProvider(pluginId)) {
      void (async () => {
        try {
          const parsedSettings = parseTelegramSettings(toPersist);
          const { fallbackLocale } = await resolveTelegramReplyLocale(config, null);
          await requestTelegramProfileSync(config, installation.id, {
            commands: buildTelegramCommandList(parsedSettings, fallbackLocale),
          }, auth.userId);
        } catch (syncErr) {
          console.warn(
            '[plugins] telegram command sync skipped:',
            syncErr instanceof Error ? syncErr.message : syncErr,
          );
        }
      })();
    }

    res.json({ ok: true, settings: isBotProvider(pluginId) ? toPersist : undefined });

  } catch (err) {
    console.error('[plugins] settings update failed:', err);
    res.status(500).json({ error: 'Failed to update plugin settings' });
  }
});

// ── Activity log (workspace surface) ──────────────────────────────────

/** The `channel_jobs` columns the activity logs select. */
type ChannelJobLogRow = {
  id: string;
  provider: string;
  job_type: string;
  status: string;
  attempt_count: number;
  last_error: string | null;
  created_at: string;
  updated_at: string | null;
  workspace_id: string | null;
};

/** The `channel_inbound_events` columns the activity logs select. */
type InboundEventLogRow = {
  id: string;
  provider: string;
  status: string;
  last_error: string | null;
  created_at: string;
  processed_at: string | null;
  workspace_id: string | null;
};

/**
 * The name a plugin's jobs, events and integrations carry: Yahoo Mail's
 * plugin is `yahoomail`, its provider `yahoo` (planStops.ts planTargetOf
 * reads it the other way round).
 */
const providerOfPlugin = (pluginId: string): string => (pluginId === 'yahoomail' ? 'yahoo' : pluginId);

/** Shapes a job row into a provider-neutral, credential-free log entry. */
function jobLogEntry(row: ChannelJobLogRow) {
  return {
    id: row.id,
    kind: 'job' as const,
    provider: row.provider,
    type: row.job_type,
    status: row.status,
    attempts: row.attempt_count,
    error: row.last_error ? redactSecrets(String(row.last_error)).slice(0, 500) : null,
    workspaceId: row.workspace_id ?? null,
    at: row.updated_at ?? row.created_at,
  };
}

/** Inbound events never expose the raw provider payload (PII + tokens). */
function inboundLogEntry(row: InboundEventLogRow) {
  return {
    id: row.id,
    kind: 'inbound' as const,
    provider: row.provider,
    type: 'inbound_event',
    status: row.status,
    attempts: null as number | null,
    error: row.last_error ? redactSecrets(String(row.last_error)).slice(0, 500) : null,
    workspaceId: row.workspace_id ?? null,
    at: row.processed_at ?? row.created_at,
  };
}

/**
 * Recent channel activity for ONE workspace + plugin. Read-only and
 * deliberately payload-free: operators need status and failure reasons, not
 * message contents, on an observability screen.
 */
pluginsRouter.get('/logs', async (req, res) => {
  const workspaceId = String(req.query.workspace_id || '');
  const pluginId = String(req.query.plugin_id || '');
  if (!/^[0-9a-f-]{36}$/i.test(workspaceId) || !getPluginDefinition(pluginId)) {
    return res.status(400).json({ error: 'Invalid request' });
  }

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const sb = getServiceClient(serverConfigOf(req));
    const [jobs, inbound] = await Promise.all([
      sb
        .from('channel_jobs')
        .select('id,provider,job_type,status,attempt_count,last_error,created_at,updated_at,workspace_id')
        .eq('workspace_id', workspaceId)
        .eq('provider', providerOfPlugin(pluginId))
        .order('updated_at', { ascending: false })
        .limit(60),
      sb
        .from('channel_inbound_events')
        .select('id,provider,status,last_error,created_at,processed_at,workspace_id')
        .eq('workspace_id', workspaceId)
        .eq('provider', providerOfPlugin(pluginId))
        .order('created_at', { ascending: false })
        .limit(60),
    ]);
    if (jobs.error) throw new Error(jobs.error.message);
    if (inbound.error) throw new Error(inbound.error.message);

    const items = [...(jobs.data ?? []).map(jobLogEntry), ...(inbound.data ?? []).map(inboundLogEntry)]
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .slice(0, 100);
    res.json({ items });
  } catch (err) {
    console.error('[plugins] workspace logs failed:', err);
    res.status(500).json({ error: 'Failed to load plugin logs' });
  }
});

// ── Super Admin surface ───────────────────────────────────────────────


export const adminPluginsRouter = Router();

adminPluginsRouter.use(async (req, res, next) => {
  const adminId = await requirePlatformAdmin(req, res);
  if (!adminId) return;
  (req as PlatformAdminRequest).platformAdminId = adminId;
  next();
});

adminPluginsRouter.get('/', async (req, res) => {
  try {
    const states = await listPlatformState(serverConfigOf(req));
    const stateById = new Map(states.map((s) => [s.plugin_id, s]));
    const edition = (await getPlatformEditionOrNull(serverConfigOf(req))) ?? 'iran';
    res.json({
      // Super Admin edits the RAW platform state, so the switches must mirror
      // the stored row — not the effective value the marketplace computes
      // (which also folds in `workspaceInstallable` and `enabled`, making a
      // coming-soon plugin's switch look permanently off).
      // Bale is not listed outside the Iranian edition.
      items: PLUGIN_REGISTRY.filter((def) => isChannelAllowedInEdition(def.id, edition)).map((def) => ({
        ...toCatalogEntry(def, stateById.get(def.id)!),
        installable: stateById.get(def.id)!.installable,
        policy: stateById.get(def.id)!.policy,
      })),
    });

  } catch (err) {
    console.error('[plugins] admin list failed:', err);
    res.status(500).json({ error: 'Failed to load plugins' });
  }
});

const adminStateSchema = z.object({
  enabled: z.boolean().optional(),
  marketplace_visible: z.boolean().optional(),
  installable: z.boolean().optional(),
  maintenance_mode: z.boolean().optional(),
  featured: z.boolean().optional(),
  sort_order: z.number().int().min(0).max(9999).optional(),
  rollout_status: z.enum(['hidden', 'coming_soon', 'beta', 'public']).optional(),
  policy: z.record(z.unknown()).optional(),
});

adminPluginsRouter.patch('/:pluginId', async (req, res) => {
  const pluginId = String(req.params.pluginId);
  if (!getPluginDefinition(pluginId)) return res.status(404).json({ error: 'Unknown plugin' });

  const parsed = adminStateSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });

  try {
    const state = await updatePlatformState(
      serverConfigOf(req),
      pluginId,
      parsed.data,
      (req as PlatformAdminRequest).platformAdminId,
    );
    res.json({ state });
  } catch (err) {
    console.error('[plugins] admin update failed:', err);
    res.status(500).json({ error: 'Failed to update plugin state' });
  }
});


// ── Super Admin: runtime observability & intervention ─────────────────

/**
 * Every channel integration across all workspaces, with the operational
 * fields the runtime panel needs. Credentials are never included.
 */
/**
 * GET /admin/gmail/env-status — granular, secret-free view of the Gmail
 * deployment env vars, for the Super Admin plugin page's setup instructions.
 * Never returns a secret value, only whether each var is present.
 */
adminPluginsRouter.get('/gmail/env-status', async (req, res) => {
  res.json(getGmailPlatformEnvStatus());
});

/** GET /admin/yahoo/env-status — same secret-free contract as Gmail's. */
adminPluginsRouter.get('/yahoo/env-status', async (req, res) => {
  res.json(getYahooPlatformEnvStatus());
});

adminPluginsRouter.get('/channels/integrations', async (req, res) => {
  try {
    const sb = getServiceClient(serverConfigOf(req));
    const { data, error } = await sb
      .from('channel_integrations')
      .select(
        'id,workspace_id,installation_id,provider,status,username,display_name,external_account_id,' +
          'webhook_registered_at,webhook_verified_at,last_inbound_at,last_outbound_at,last_error_code,last_error_at,created_at',
      )
      .order('created_at', { ascending: false })
      .limit(500);
    if (error) throw new Error(error.message);
    res.json({ items: data ?? [] });
  } catch (err) {
    console.error('[plugins] admin integrations failed:', err);
    res.status(500).json({ error: 'Failed to load integrations' });
  }
});

/** The `channel_worker_heartbeats` columns the health panel selects. */
type WorkerHeartbeatRow = {
  worker_id: string;
  worker_kind: string;
  last_seen_at: string;
  code_version: string | null;
};

/** Queue depth, lag, dead-letter count and worker liveness. */
adminPluginsRouter.get('/channels/health', async (req, res) => {
  try {
    const sb = getServiceClient(serverConfigOf(req));
    // 150s window: worker heartbeat cadence is 45s, so a live worker always
    // lands at least three beats inside it (no flapping on one missed tick).
    const staleBefore = new Date(Date.now() - 150_000).toISOString();

    const [metrics, heartbeats, failures] = await Promise.all([
      queueMetrics(sb),
      sb
        .from('channel_worker_heartbeats')
        .select('worker_id,worker_kind,last_seen_at,code_version')
        .order('last_seen_at', { ascending: false })
        .limit(50),
      sb
        .from('channel_jobs')
        .select('id,provider,job_type,attempt_count,last_error,updated_at')
        .eq('status', 'failed')
        .order('updated_at', { ascending: false })
        .limit(20),
    ]);

    const workers = ((heartbeats.data ?? []) as WorkerHeartbeatRow[]).map((w) => ({
      ...w,
      alive: w.last_seen_at > staleBefore,
    }));

    res.json({
      queue: metrics,
      workers,
      workersAlive: workers.filter((w) => w.alive).length,
      deadLetters: failures.data ?? [],
    });
  } catch (err) {
    console.error('[plugins] admin channels health failed:', err);
    res.status(500).json({ error: 'Failed to load channels health' });
  }
});

const retryChannelJobsSchema = z.object({
  job_ids: boundedArray(z.string().uuid(), 100, 1),
});

/**
 * Requeue selected dead-letter jobs after the underlying runtime issue is
 * repaired. This is deliberately admin-triggered and bounded; a deploy must
 * never replay failed provider events implicitly.
 */
adminPluginsRouter.post('/channels/jobs/retry', async (req, res) => {
  const parsed = retryChannelJobsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'Invalid request' });

  try {
    const sb = getServiceClient(serverConfigOf(req));
    const { data, error } = await sb
      .from('channel_jobs')
      .update({
        status: 'pending',
        attempt_count: 0,
        available_at: new Date().toISOString(),
        claim_token: null,
        claim_expires_at: null,
        last_error: null,
        updated_at: new Date().toISOString(),
      })
      .in('id', parsed.data.job_ids)
      .eq('status', 'failed')
      .select('id');
    if (error) throw new Error(error.message);

    console.info(
      `[plugins] platform admin ${(req as PlatformAdminRequest).platformAdminId} requeued ${(data ?? []).length} channel jobs`,
    );
    res.json({ ok: true, requeued: (data ?? []).length });
  } catch (err) {
    console.error('[plugins] admin channel job retry failed:', err);
    res.status(500).json({ error: 'Failed to retry channel jobs' });
  }
});

/**
 * Emergency stop: force-disconnects one integration, a bot or a mailbox
 * (removes the provider webhook and the credential). Kept admin-only and explicitly audited.
 */
adminPluginsRouter.post('/channels/integrations/:integrationId/disconnect', async (req, res) => {
  const integrationId = String(req.params.integrationId || '');
  try {
    const config = serverConfigOf(req);
    const integration = await getIntegrationById(config, integrationId);
    if (!integration) return res.status(404).json({ error: 'Unknown integration' });

    const adminId = (req as PlatformAdminRequest).platformAdminId;
    if (integration.provider === 'gmail') await disconnectGmail(config, integration.workspace_id);
    else if (integration.provider === 'yahoo') await disconnectYahoo(config, integration.workspace_id);
    else if (isBotProvider(integration.provider)) await requestTelegramDisconnect(config, integration.installation_id, adminId ?? null);
    else return res.status(400).json({ error: 'Unsupported provider' });
    console.warn(
      `[plugins] platform admin ${adminId} force-disconnected integration ${integrationId}`,
    );
    res.json({ ok: true });
  } catch (err) {
    console.error('[plugins] admin force disconnect failed:', err);
    res.status(502).json({ error: 'Failed to disconnect integration' });
  }
});

/**
 * Platform-wide activity for ONE plugin. Same payload-free contract as the
 * workspace surface, plus the workspace id so an admin can correlate.
 */
adminPluginsRouter.get('/:pluginId/logs', async (req, res) => {
  const pluginId = String(req.params.pluginId);
  if (!getPluginDefinition(pluginId)) return res.status(404).json({ error: 'Unknown plugin' });

  try {
    const sb = getServiceClient(serverConfigOf(req));
    const [jobs, inbound] = await Promise.all([
      sb
        .from('channel_jobs')
        .select('id,provider,job_type,status,attempt_count,last_error,created_at,updated_at,workspace_id')
        .eq('provider', providerOfPlugin(pluginId))
        .order('updated_at', { ascending: false })
        .limit(100),
      sb
        .from('channel_inbound_events')
        .select('id,provider,status,last_error,created_at,processed_at,workspace_id')
        .eq('provider', providerOfPlugin(pluginId))
        .order('created_at', { ascending: false })
        .limit(100),
    ]);
    if (jobs.error) throw new Error(jobs.error.message);
    if (inbound.error) throw new Error(inbound.error.message);

    const items = [...(jobs.data ?? []).map(jobLogEntry), ...(inbound.data ?? []).map(inboundLogEntry)]
      .sort((a, b) => String(b.at).localeCompare(String(a.at)))
      .slice(0, 150);
    res.json({ items });
  } catch (err) {
    console.error('[plugins] admin logs failed:', err);
    res.status(500).json({ error: 'Failed to load plugin logs' });
  }
});

// ── Gmail (OAuth email channel) ─────────────────────────────────────────
//
// Gmail (and, in a later phase, Yahoo Mail) connects via an OAuth2 browser
// redirect instead of a pasted credential, so it doesn't fit the
// paste-a-token `botPaths('connect')` flow above. Mirrors
// server/routes/seo.ts's GSC oauth/start + oauth/callback pair (see
// server/services/channels/gmail/oauth.ts's header comment) but plugs into
// the channel-plugin installation/integration lifecycle so Gmail shows up
// in the same Plugins marketplace as every other channel.

function gmailErrorStatus(code: string): number {
  switch (code) {
    case 'gmail_not_configured':
    case 'gmail_not_connected':
      return 409;
    case 'gmail_invalid_state':
    case 'gmail_auth_failed':
    case 'gmail_token_revoked':
    case 'gmail_insufficient_scope':
      return 401;
    case 'gmail_account_already_connected':
      return 409;
    case 'gmail_rate_limited':
      return 429;
    case 'gmail_timeout':
    case 'gmail_network_error':
      return 502;
    default:
      return 500;
  }
}

function sendGmailError(res: Response, err: unknown) {
  if (isGmailError(err)) {
    return res.status(gmailErrorStatus(err.code)).json({ error: err.code, message: err.message, detail: err.detail });
  }
  console.error('[plugins] gmail unexpected error:', err);
  res.status(500).json({ error: 'gmail_unexpected_error', detail: (err as Error)?.message });
}

// A provider that refuses the consent (user cancelled, redirect_uri or scope
// not accepted by the app registration, …) comes back with `error` instead
// of `code`/`state`. Keep its OAuth error code — the only clue to what is
// wrong — instead of collapsing everything into `missing_params`.
function oauthProviderDenial(query: Request['query'], provider: 'gmail' | 'yahoo'): string {
  const raw = typeof query.error === 'string' ? query.error.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 64) : '';
  return raw ? `${provider}_${raw}` : 'missing_params';
}

pluginsRouter.get('/gmail/connection', async (req, res) => {
  const workspaceId = String(req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const connection = await getGmailConnectionInfo(serverConfigOf(req), workspaceId);
    res.json({ connection, platformConfigured: isGmailPlatformConfigured() });
  } catch (err) {
    sendGmailError(res, err);
  }
});

pluginsRouter.post('/gmail/oauth/start', async (req, res) => {
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  try {
    const availability = await resolveAvailability(req, workspaceId, 'gmail');
    if (!availability.ok) return res.status(403).json({ error: 'Plugin unavailable', reason: availability.reason });
    const result = await startGmailOAuth(serverConfigOf(req), workspaceId, auth.userId);
    res.json(result);
  } catch (err) {
    sendGmailError(res, err);
  }
});

// NOT workspace-scoped — Google requires one fixed, pre-registered
// redirect_uri; the workspace travels inside the signed, single-use `state`
// token instead (see handleGmailOAuthCallback).
pluginsRouter.get('/gmail/oauth/callback', async (req, res) => {
  const config = serverConfigOf(req);
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const appBaseUrl = await resolveAppBaseUrl(config);

  if (!code || !state) {
    const reason = oauthProviderDenial(req.query, 'gmail');
    console.error(`[gmail] oauth callback without code/state: ${reason}${typeof req.query.error_description === 'string' ? ` (${req.query.error_description.slice(0, 300)})` : ''}`);
    return res.redirect(`${appBaseUrl}/app/email?gmail=error&reason=${encodeURIComponent(reason)}`);
  }
  // The connect is finished by the panel, with the signed-in member's own
  // session (POST /gmail/oauth/complete below): this unauthenticated
  // callback only hands the code on. Bound to nobody, a state let anyone who
  // started a connect send the consent link to someone else and connect
  // THEIR mailbox to the starter's workspace (services/channels/mailOAuthState.ts).
  const pending = await readMailOAuthState(config, 'gmail', state).catch(() => null);
  if (!pending) {
    console.error('[gmail] oauth callback with an unknown, used or expired state');
    return res.redirect(`${appBaseUrl}/app/email?gmail=error&reason=gmail_invalid_state`);
  }
  const sb = getServiceClient(config);
  const { data: ws } = await sb.from('workspaces').select('slug').eq('id', pending.workspace_id).maybeSingle();
  const slug = (ws as { slug?: string } | null)?.slug;
  const base = slug ? `${appBaseUrl}/${slug}` : `${appBaseUrl}/app`;
  const params = new URLSearchParams({ mail_oauth: 'gmail', state, code });
  return res.redirect(`${base}/email?${params.toString()}`);
});

/**
 * Finishes a Gmail connect from the panel, as the signed-in member who started
 * it (the state's `initiated_by`), in the workspace the state names.
 */
pluginsRouter.post('/gmail/oauth/complete', async (req, res) => {
  const config = serverConfigOf(req);
  const code = typeof req.body?.code === 'string' ? req.body.code : '';
  const state = typeof req.body?.state === 'string' ? req.body.state : '';
  if (!code || !state || code.length > 2048 || state.length > 512) return res.status(400).json({ error: 'missing_params' });
  const pending = await readMailOAuthState(config, 'gmail', state).catch(() => null);
  if (!pending) return res.status(401).json({ error: 'gmail_invalid_state' });
  const auth = await requireManager(req, res, pending.workspace_id);
  if (!auth) return;
  try {
    const { workspaceId } = await handleGmailOAuthCallback(config, code, state, auth.userId);
    res.json({ ok: true, workspace_id: workspaceId });
  } catch (err) {
    // Only the normalized code reaches the panel; the reason stays in the log.
    console.error(`[gmail] oauth completion failed: ${isGmailError(err) ? err.code : (err as Error)?.message || 'no message'}`);
    sendGmailError(res, err);
  }
});

pluginsRouter.post('/gmail/disconnect', async (req, res) => {
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  try {
    await disconnectGmail(serverConfigOf(req), workspaceId);
    res.json({ ok: true });
  } catch (err) {
    sendGmailError(res, err);
  }
});

// ── Yahoo Mail (OAuth email channel, phase 2) ───────────────────────────
//
// Same OAuth2-redirect shape as Gmail above, but its own app/credentials
// (server/services/channels/yahoo/oauthConfig.ts) — Yahoo has no equivalent
// of GSC's already-configured Google Client to reuse.

function yahooErrorStatus(code: string): number {
  switch (code) {
    case 'yahoo_not_configured':
    case 'yahoo_not_connected':
      return 409;
    case 'yahoo_invalid_state':
    case 'yahoo_auth_failed':
    case 'yahoo_token_revoked':
      return 401;
    case 'yahoo_account_already_connected':
      return 409;
    case 'yahoo_timeout':
    case 'yahoo_network_error':
      return 502;
    default:
      return 500;
  }
}

function sendYahooError(res: Response, err: unknown) {
  if (isYahooError(err)) {
    return res.status(yahooErrorStatus(err.code)).json({ error: err.code, message: err.message, detail: err.detail });
  }
  console.error('[plugins] yahoo unexpected error:', err);
  res.status(500).json({ error: 'yahoo_unexpected_error', detail: (err as Error)?.message });
}

pluginsRouter.get('/yahoo/connection', async (req, res) => {
  const workspaceId = String(req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const connection = await getYahooConnectionInfo(serverConfigOf(req), workspaceId);
    res.json({ connection, platformConfigured: isYahooPlatformConfigured() });
  } catch (err) {
    sendYahooError(res, err);
  }
});

pluginsRouter.post('/yahoo/oauth/start', async (req, res) => {
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  try {
    const availability = await resolveAvailability(req, workspaceId, 'yahoomail');
    if (!availability.ok) return res.status(403).json({ error: 'Plugin unavailable', reason: availability.reason });
    const result = await startYahooOAuth(serverConfigOf(req), workspaceId, auth.userId);
    res.json(result);
  } catch (err) {
    sendYahooError(res, err);
  }
});

// NOT workspace-scoped — same reasoning as Gmail's callback above.
pluginsRouter.get('/yahoo/oauth/callback', async (req, res) => {
  const config = serverConfigOf(req);
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const appBaseUrl = await resolveAppBaseUrl(config);

  if (!code || !state) {
    const reason = oauthProviderDenial(req.query, 'yahoo');
    console.error(`[yahoo] oauth callback without code/state: ${reason}${typeof req.query.error_description === 'string' ? ` (${req.query.error_description.slice(0, 300)})` : ''}`);
    return res.redirect(`${appBaseUrl}/app/email?yahoo=error&reason=${encodeURIComponent(reason)}`);
  }
  // The connect is finished by the panel, with the signed-in member's own
  // session (POST /yahoo/oauth/complete below): this unauthenticated
  // callback only hands the code on. Bound to nobody, a state let anyone who
  // started a connect send the consent link to someone else and connect
  // THEIR mailbox to the starter's workspace (services/channels/mailOAuthState.ts).
  const pending = await readMailOAuthState(config, 'yahoo', state).catch(() => null);
  if (!pending) {
    console.error('[yahoo] oauth callback with an unknown, used or expired state');
    return res.redirect(`${appBaseUrl}/app/email?yahoo=error&reason=yahoo_invalid_state`);
  }
  const sb = getServiceClient(config);
  const { data: ws } = await sb.from('workspaces').select('slug').eq('id', pending.workspace_id).maybeSingle();
  const slug = (ws as { slug?: string } | null)?.slug;
  const base = slug ? `${appBaseUrl}/${slug}` : `${appBaseUrl}/app`;
  const params = new URLSearchParams({ mail_oauth: 'yahoo', state, code });
  return res.redirect(`${base}/email?${params.toString()}`);
});

/**
 * Finishes a Yahoo connect from the panel, as the signed-in member who started
 * it (the state's `initiated_by`), in the workspace the state names.
 */
pluginsRouter.post('/yahoo/oauth/complete', async (req, res) => {
  const config = serverConfigOf(req);
  const code = typeof req.body?.code === 'string' ? req.body.code : '';
  const state = typeof req.body?.state === 'string' ? req.body.state : '';
  if (!code || !state || code.length > 2048 || state.length > 512) return res.status(400).json({ error: 'missing_params' });
  const pending = await readMailOAuthState(config, 'yahoo', state).catch(() => null);
  if (!pending) return res.status(401).json({ error: 'yahoo_invalid_state' });
  const auth = await requireManager(req, res, pending.workspace_id);
  if (!auth) return;
  try {
    const { workspaceId } = await handleYahooOAuthCallback(config, code, state, auth.userId);
    res.json({ ok: true, workspace_id: workspaceId });
  } catch (err) {
    // Only the normalized code reaches the panel; the reason stays in the log.
    console.error(`[yahoo] oauth completion failed: ${isYahooError(err) ? err.code : (err as Error)?.message || 'no message'}`);
    sendYahooError(res, err);
  }
});

pluginsRouter.post('/yahoo/disconnect', async (req, res) => {
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'workspace_id is required' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  try {
    await disconnectYahoo(serverConfigOf(req), workspaceId);
    res.json({ ok: true });
  } catch (err) {
    sendYahooError(res, err);
  }
});
