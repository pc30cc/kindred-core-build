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
import { isProviderStopped, planLockedBody } from '../services/billing/planStops.js';
import { UPSTREAM_FAILURE_STATUS } from '../services/billing/account/index.js';
import { PLUGIN_REGISTRY, getPluginDefinition } from '../plugins/registry.js';
import { getPlatformEditionOrNull } from '../services/platformRegion.js';
import { isChannelAllowedInEdition } from '../../shared/edition.js';
import {
  getInstallation,
  installPlugin,
  listPlatformState,
  toCatalogEntry,
  updateInstallationSettings,
  updatePlatformState,
} from '../services/plugins/state.js';
import { providerOfPluginId } from '../services/plugins/accounts.js';
import { isPluginConfigured, resolvePluginAvailability } from '../services/plugins/availability.js';
import { listPluginCatalog } from '../services/plugins/catalog.js';
import { removePlugin, setPluginEnabled } from '../services/plugins/lifecycle.js';
import { hasPluginSecret } from '../services/plugins/secrets.js';
import { botProvider, hasManualWebhook, isBotProvider } from '../../shared/channels/botProviders.js';
import { addressConfirmedAt, channelProblemOf } from '../../shared/plugins/state.js';
import { deriveChannelWebhookSecret } from '../../shared/channels/webhookSecret.js';
import { resolveAppBaseUrl } from '../services/invitations/tokens.js';
import {
  startGmailOAuth,
  handleGmailOAuthCallback,
  getGmailConnectionInfo,
  disconnectGmail,
} from '../services/channels/gmail/oauth.js';
import { isGmailError } from '../services/channels/gmail/types.js';
import { getGmailPlatformEnvStatus } from '../services/channels/gmail/oauthConfig.js';
import {
  parseMailOAuthState,
  findMailOAuthState,
  isUsableMailOAuthState,
  readMailOAuthState,
  type MailOAuthProvider,
  type MailOAuthReturn,
} from '../services/channels/mailOAuthState.js';
import { getYahooPlatformEnvStatus } from '../services/channels/yahoo/oauthConfig.js';
import {
  startYahooOAuth,
  handleYahooOAuthCallback,
  getYahooConnectionInfo,
  disconnectYahoo,
} from '../services/channels/yahoo/oauth.js';
import { isYahooError } from '../services/channels/yahoo/types.js';

import { buildWebhookUrl, getIntegrationById, getIntegrationForInstallation } from '../services/channels/integrations.js';
import { isMetaSignedDialect, resolveMetaAppSecrets } from '../services/channels/metaSignature.js';
import {
  TelegramConnectError,
  openConnect,
  requestTelegramDiagnostics,
  requestTelegramDisconnect,
  requestTelegramWebhookRepair,
  telegramDiagnosticsView,
} from '../services/channels/telegram/setup.js';
import { InFlightOperationError, awaitOperation, getOperation } from '../services/channels/operations.js';
import { changeBotProfile, sendCommandList } from '../services/channels/telegram/profile.js';
import { buildTelegramCommandList, defaultTelegramSettings, parseTelegramSettings, sanitizeTelegramSettingsForSave, resolveTelegramHandlingMode } from '../services/channels/telegram/settings.js';
import { resolveTelegramReplyLocale } from '../services/channels/telegram/runtime.js';

import { isAutoAnswerAllowedForWorkspace } from '../services/ai-agent/platformGuards.js';
import { getOrCreateSettings } from '../services/ai-agent/settings.js';

import { getServiceClient } from '../supabase.js';
import { queueMetrics } from '../services/channels/jobs.js';
import { requeueFailedJobs } from '../services/channels/outbound.js';
import { xSignInView } from '../services/channels/x/signIn.js';
import { channelsWorkerOffline, connectChannel, ensureIntegration } from './pluginConnect.js';
import { pluginXSignInRouter } from './pluginXSignIn.js';

export const pluginsRouter = Router();
pluginsRouter.use('/x/oauth', pluginXSignInRouter);

const MANAGE_ROLES = ['owner', 'admin'];

/** Requests on `adminPluginsRouter` carry the Super Admin id set by its guard. */
type PlatformAdminRequest = Request & { platformAdminId?: string };

/** Workspace guard: real JWT + membership + manage-level role. */
async function requireManager(req: Request, res: Response, workspaceId: string) {
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return null;
  if (!auth.isAdmin && !MANAGE_ROLES.includes(auth.role ?? '')) {
    res.status(403).json({ error: 'insufficient_permissions' });
    return null;
  }
  return auth;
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
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  // Plugin catalog is an owner/admin surface (matches the sidebar gating).
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    res.json({ items: await listPluginCatalog(serverConfigOf(req), workspaceId) });
  } catch (err) {
    console.error('[plugins] catalog failed:', err);
    res.status(500).json({ error: 'unexpected_error' });
  }
});

// ── Install / uninstall ───────────────────────────────────────────────

const installSchema = z.object({
  workspace_id: z.string().uuid(),
  plugin_id: z.string().min(1).max(64),
});

pluginsRouter.post('/install', async (req, res) => {
  const parsed = installSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  const { workspace_id: workspaceId, plugin_id: pluginId } = parsed.data;

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    const availability = await resolvePluginAvailability(config, workspaceId, pluginId);
    if (availability.ok === false) return res.status(403).json({ error: availability.reason, reason: availability.reason });
    // A store connects itself from the shop's own admin (routes/commerce/pairing.ts),
    // which writes its installation: a row made here would stand for nothing.
    if (availability.def.category === 'commerce') return res.status(400).json({ error: 'installed_from_store' });

    const existing = await getInstallation(config, workspaceId, pluginId);
    // Setting up again what is only switched off does not switch it on.
    const installation =
      existing && existing.status !== 'uninstalled'
        ? existing
        : await installPlugin(config, workspaceId, pluginId, auth.userId);
    // WhatsApp and Instagram: the owner enters our callback address and verify
    // token at Meta, so both have to exist before anything is connected.
    if (isBotProvider(pluginId) && hasManualWebhook(pluginId) && isPluginConfigured(config, pluginId)) {
      await ensureIntegration(config, workspaceId, installation.id, pluginId);
    }
    res.json({ installation: { id: installation.id, pluginId, status: installation.status } });
  } catch (err) {
    console.error('[plugins] install failed:', err);
    res.status(500).json({ error: 'unexpected_error' });
  }
});

const switchSchema = installSchema.extend({ connection_id: z.string().uuid().nullish() });

/**
 * POST /enable, /disable — the workspace's own on/off switch: nothing is
 * received or sent while a plugin is off, and everything it has is kept.
 * `connection_id` switches one store of a plugin that holds several.
 * Switching off is always allowed; switching on asks what a set-up asks.
 */
for (const enabled of [true, false]) {
  pluginsRouter.post(enabled ? '/enable' : '/disable', async (req, res) => {
    const parsed = switchSchema.safeParse(req.body);
    if (!parsed.success || !getPluginDefinition(parsed.data.plugin_id)) return res.status(400).json({ error: 'invalid_request' });
    const { workspace_id: workspaceId, plugin_id: pluginId, connection_id: connectionId } = parsed.data;

    const auth = await requireManager(req, res, workspaceId);
    if (!auth) return;

    try {
      const config = serverConfigOf(req);
      if (enabled) {
        const availability = await resolvePluginAvailability(config, workspaceId, pluginId);
        if (availability.ok === false) return res.status(403).json({ error: availability.reason, reason: availability.reason });
      }
      const result = await setPluginEnabled(config, { workspaceId, pluginId, enabled, userId: auth.userId, connectionId });
      if (result.ok === false) return res.status(409).json({ error: result.reason });
      res.json({ ok: true });
    } catch (err) {
      console.error('[plugins] switch failed:', err);
      res.status(500).json({ error: 'unexpected_error' });
    }
  });
}

/**
 * Remove: everything the plugin has connected is ended first. Allowed in
 * every state, so a plugin the plan, the platform or the marketplace no
 * longer offers can still be taken off.
 */
pluginsRouter.post('/uninstall', async (req, res) => {
  const parsed = installSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  const { workspace_id: workspaceId, plugin_id: pluginId } = parsed.data;

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    await removePlugin(serverConfigOf(req), { workspaceId, pluginId, userId: auth.userId });
    res.json({ ok: true });
  } catch (err) {
    console.error('[plugins] uninstall failed:', err);
    res.status(500).json({ error: 'unexpected_error' });
  }
});

/**
 * How a provider operation is doing (a connect, a repair, a check that was
 * answered 202): the panel asks until it has ended, instead of guessing.
 */
pluginsRouter.get('/operations/:operationId', async (req, res) => {
  const workspaceId = String(req.query.workspace_id || '');
  const operationId = String(req.params.operationId || '');
  if (!z.string().uuid().safeParse(operationId).success || !workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  try {
    const config = serverConfigOf(req);
    let operation = await getOperation(config, operationId);
    if (!operation || operation.workspace_id !== workspaceId) return res.status(404).json({ error: 'not_found' });
    if (operation.operation === 'connect' && operation.integration_id && (operation.status === 'pending' || operation.status === 'running')) {
      // One that nobody is going to finish ends here, or its page would wait for good.
      const integration = await getIntegrationById(config, operation.integration_id);
      if (integration && !(await openConnect(config, integration)).running) operation = (await getOperation(config, operationId)) ?? operation;
    }
    res.json({
      id: operation.id,
      operation: operation.operation,
      status: operation.status,
      errorCode: operation.status === 'failed' ? operation.error_code : null,
    });
  } catch (err) {
    console.error('[plugins] operation read failed:', err);
    res.status(500).json({ error: 'unexpected_error' });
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

/** Answers a check, a repair, a disconnect or a new profile that could not even be started. */
function refuseChannelWork(res: Response, provider: string, err: unknown, code: string): void {
  if (err instanceof InFlightOperationError) return void res.status(409).json({ error: 'operation_in_flight' });
  if (err instanceof TelegramConnectError) {
    return void res.status(err.code === 'not_configured' ? 503 : 409).json({ error: err.code });
  }
  console.error(`[plugins] ${provider} ${code}:`, redactSecrets(err instanceof Error ? err.message : String(err)));
  res.status(500).json({ error: code });
}

const telegramConnectSchema = z.object({
  workspace_id: z.string().uuid(),
  bot_token: z.string().min(20).max(200).regex(/^\d{6,}:[A-Za-z0-9_-]{20,}$/, 'Invalid bot token format'),
});

/** In one piece, as it goes into a request header; the form asks for the same (CredentialForm.tsx). */
const metaAccessToken = z.string().trim().regex(/^[\x21-\x7e]{20,512}$/);

/**
 * WhatsApp Cloud is not a bot-token provider: a connection is a phone number
 * id, the WhatsApp Business account it belongs to and a permanent access
 * token. They are stored in the SAME encrypted credential slot as a JSON
 * envelope, so the whole credential lifecycle (stage → promote → destroy)
 * stays provider-neutral. The PIN is not one of them: it registers the number
 * once, and is kept only while the connect runs.
 */
const whatsappConnectSchema = z.object({
  workspace_id: z.string().uuid(),
  phone_number_id: z.string().min(5).max(64).regex(/^\d+$/, 'Invalid phone number id'),
  access_token: metaAccessToken,
  business_account_id: z.string().min(5).max(64).regex(/^\d+$/, 'Invalid business account id'),
  pin: z.string().regex(/^\d{6}$/, 'Invalid PIN').optional().nullable(),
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
  access_token: metaAccessToken,
  page_id: z.string().max(64).regex(/^\d*$/, 'Invalid Page id').optional().nullable(),
  /** Optional Meta App Secret: enables X-Hub-Signature-256 webhook verification. */
  app_secret: z.string().max(256).optional().nullable(),
});

/** Normalizes a connect body into the credential string for `provider`, and what goes beside it. */
function parseConnectCredential(
  provider: string,
  body: unknown,
): { workspaceId: string; credential: string; registrationPin?: string | null } | null {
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
        business_account_id: parsed.data.business_account_id,
        ...(parsed.data.app_secret?.trim() ? { app_secret: parsed.data.app_secret.trim() } : {}),
      }),
      registrationPin: parsed.data.pin,
    };
  }
  // Nothing is pasted for X: it is connected on its own sign-in page (./pluginXSignIn.ts).
  if (botProvider(provider).credentialKind === 'x_dm') return null;
  const parsed = telegramConnectSchema.safeParse(body);
  if (!parsed.success) return null;
  return { workspaceId: parsed.data.workspace_id, credential: parsed.data.bot_token };
}

pluginsRouter.post(botPaths('connect'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;
  const parsed = parseConnectCredential(provider, req.body);
  if (!parsed) return res.status(400).json({ error: 'invalid_credentials' });

  const auth = await requireManager(req, res, parsed.workspaceId);
  if (!auth) return;
  await connectChannel(req, res, { ...parsed, provider, userId: auth.userId });
});

pluginsRouter.get(botPaths('status'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;
  const workspaceId = String(req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    let installation = await getInstallation(config, workspaceId, provider);
    if (!installation || installation.status === 'uninstalled') {
      return res.json({ installed: false });
    }
    let integration = await getIntegrationForInstallation(config, installation.id);
    const connect = integration ? await openConnect(config, integration).catch(() => null) : null;
    if (connect?.settled) {
      // Why it failed, or that it had connected after all, is said now and not with the next look.
      installation = (await getInstallation(config, workspaceId, provider)) ?? installation;
      integration = await getIntegrationForInstallation(config, installation.id);
    }
    const bot = botProvider(provider);
    const manualWebhook = hasManualWebhook(provider);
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
      defaults: defaultTelegramSettings(),
      aiAvailable,
      aiAgent: aiAgentDiagnostics,
      hasToken: await hasPluginSecret(config, installation.id, bot.secretKeys.live),
      // A connect the worker has not finished yet (the page was left meanwhile).
      connecting: connect?.running ? { operationId: connect.running.id } : null,
      // Only for a provider with a sign-in page of its own (X).
      signIn: bot.secretKeys.signIn ? await xSignInView(config, installation.id) : null,

      integration: integration
        ? {
            status: integration.status,
            botUsername: integration.username,
            botName: integration.display_name,
            webhookRegisteredAt: integration.webhook_registered_at,
            webhookVerifiedAt: manualWebhook ? addressConfirmedAt(integration) : integration.webhook_verified_at,
            lastInboundAt: integration.last_inbound_at,
            lastOutboundAt: integration.last_outbound_at,
            lastErrorCode: integration.last_error_code,
            lastErrorAt: integration.last_error_at,
            // X has no callback URL at all (it is polled, not pushed — see
            // `supportsPolling`), so neither field applies there.
            webhookUrl:
              config.publicChannelsBaseUrl && !bot.supportsPolling
                ? buildWebhookUrl(config, provider, integration.public_integration_id)
                : null,
            // Providers whose callback URL is registered in their OWN
            // dashboard (WhatsApp Cloud) need the verify token shown once so
            // the operator can paste it into the Meta app configuration.
            verifyToken:
              manualWebhook && config.channelsWebhookSigningKey
                ? deriveChannelWebhookSecret(
                    config.channelsWebhookSigningKey,
                    provider,
                    integration.public_integration_id,
                  )
                : null,
            managesWebhookExternally: manualWebhook,
            problem: channelProblemOf(integration, { manualWebhook }),
            // Whether Meta's signature is checked; the App secret itself is never answered.
            signatureChecked: isMetaSignedDialect(bot.dialect)
              ? (await resolveMetaAppSecrets(config, integration).catch(() => [])).length > 0
              : undefined,
          }
        : null,
    });
  } catch (err) {
    console.error(`[plugins] ${provider} status failed:`, err);
    res.status(500).json({ error: 'unexpected_error' });
  }
});

pluginsRouter.post(botPaths('diagnostics'), async (req, res) => {
  const provider = botProviderOf(req, res);
  if (!provider) return;

  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, workspaceId, provider);
    if (!installation || installation.status === 'uninstalled') return res.status(404).json({ error: 'not_installed' });
    if (await channelsWorkerOffline(config)) return res.status(503).json({ error: 'channels_worker_offline' });

    // Provider probe runs in the worker; Core only compares what comes back.
    let operation = null as Awaited<ReturnType<typeof requestTelegramDiagnostics>> | null;
    try {
      operation = await awaitOperation(config, (await requestTelegramDiagnostics(config, installation.id)).id, 12_000);
    } catch (probeErr) {
      if (!(probeErr instanceof InFlightOperationError)) throw probeErr;
    }
    res.json(await telegramDiagnosticsView(config, installation.id, operation));
  } catch (err) {
    refuseChannelWork(res, provider, err, 'diagnostics_failed');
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
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  if (!(await refuseIfStopped(req, res, workspaceId, provider))) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, workspaceId, provider);
    if (!installation || installation.status === 'uninstalled') return res.status(404).json({ error: 'not_installed' });
    if (await channelsWorkerOffline(config)) return res.status(503).json({ error: 'channels_worker_offline' });

    const operation = await requestTelegramWebhookRepair(config, installation.id, auth.userId);
    const settled = await awaitOperation(config, operation.id, 15_000);
    if (!settled || settled.status === 'pending' || settled.status === 'running') {
      return res.status(202).json({ ok: false, pending: true, operationId: operation.id });
    }
    if (settled.status === 'failed') {
      return res
        .status(UPSTREAM_FAILURE_STATUS)
        .json({ error: 'repair_failed', reason: settled.error_code || 'repair_failed', operationId: operation.id });
    }
    res.json({ ok: true, operationId: operation.id });
  } catch (err) {
    refuseChannelWork(res, provider, err, 'repair_failed');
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
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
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
    refuseChannelWork(res, provider, err, 'disconnect_failed');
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
    if (!installation || installation.status === 'uninstalled') return res.status(404).json({ error: 'not_installed' });
    if (await channelsWorkerOffline(config)) return res.status(503).json({ error: 'channels_worker_offline' });

    const { fallbackLocale } = await resolveTelegramReplyLocale(config, null);
    const operation = await changeBotProfile(config, installation.id, {
      name: parsed.data.name,
      shortDescription: parsed.data.short_description,
      description: parsed.data.description,
      commands: buildTelegramCommandList(parseTelegramSettings(installation.settings), fallbackLocale),
    }, auth.userId);
    const settled = await awaitOperation(config, operation.id, 15_000);
    if (settled?.status === 'failed') {
      return res
        .status(UPSTREAM_FAILURE_STATUS)
        .json({ error: 'profile_update_failed', reason: settled.error_code, operationId: operation.id });
    }
    if (settled?.status !== 'succeeded') {
      return res.status(202).json({ ok: false, pending: true, operationId: operation.id });
    }
    res.json({ ok: true, applied: settled.result?.applied ?? [], operationId: operation.id });
  } catch (err) {
    refuseChannelWork(res, provider, err, 'profile_update_failed');
  }
});

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === 'object' && value !== null && !Array.isArray(value);

/**
 * A save holds only what was changed, down to one text of one language: the
 * rest of what is saved stays. `saved` is complete, so a key it does not have
 * is not a setting.
 */
function mergeSettings(saved: unknown, change: unknown): unknown {
  if (change === undefined) return saved;
  if (!isRecord(saved)) return change;
  if (!isRecord(change)) return saved;
  return Object.fromEntries(Object.entries(saved).map(([key, value]) => [key, mergeSettings(value, change[key])]));
}

const settingsSchema = z.object({
  workspace_id: z.string().uuid(),
  plugin_id: z.string().min(1).max(64),
  settings: z.record(z.unknown()),
});

pluginsRouter.put('/settings', async (req, res) => {
  const parsed = settingsSchema.safeParse(req.body);
  // Only messengers have settings of their own here.
  if (!parsed.success || !isBotProvider(parsed.data.plugin_id)) return res.status(400).json({ error: 'invalid_request' });
  const { workspace_id: workspaceId, plugin_id: pluginId, settings } = parsed.data;

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  if (!(await refuseIfStopped(req, res, workspaceId, pluginId))) return;

  try {
    const config = serverConfigOf(req);
    const installation = await getInstallation(config, workspaceId, pluginId);
    if (!installation || installation.status === 'uninstalled') return res.status(404).json({ error: 'not_installed' });

    // AI first falls back to the team when the plan has no AI any more.
    const saved = await sanitizeTelegramSettingsForSave(
      config,
      workspaceId,
      parseTelegramSettings(mergeSettings(parseTelegramSettings(installation.settings), settings)),
      pluginId,
    );
    await updateInstallationSettings(config, installation.id, saved);

    // The list of commands the app shows by itself (Telegram's "Menu" button)
    // lives at the provider: it gets the names just saved.
    void sendCommandList(config, installation.id, auth.userId);

    res.json({ ok: true, settings: saved });
  } catch (err) {
    console.error('[plugins] settings update failed:', err);
    res.status(500).json({ error: 'unexpected_error' });
  }
});

// ── Activity log (workspace surface) ──────────────────────────────────

/** The `channel_jobs` columns the activity logs select. */
type ChannelJobLogRow = {
  id: string;
  provider: string;
  job_type: string;
  operation: string | null;
  status: string;
  attempt_count: number;
  last_error: string | null;
  created_at: string;
  updated_at: string | null;
  workspace_id: string | null;
};

/** `operation` names the kind of a `provider_operation` (operations.ts); nothing else of a payload is read. */
const JOB_LOG_COLUMNS =
  'id,provider,job_type,operation:payload->>operation,status,attempt_count,last_error,created_at,updated_at,workspace_id';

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

/** The loops that read X and Yahoo Mail run every minute and would fill the log by themselves. */
const POLL_JOB_TYPES_SQL = '(x_poll_dm_events,yahoo_poll_inbox)';

/** Shapes a job row into a provider-neutral, credential-free log entry. */
function jobLogEntry(row: ChannelJobLogRow) {
  return {
    id: row.id,
    kind: 'job' as const,
    provider: row.provider,
    type: row.job_type,
    operation: row.operation ?? null,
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
    operation: null,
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
    return res.status(400).json({ error: 'invalid_request' });
  }

  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;

  try {
    const sb = getServiceClient(serverConfigOf(req));
    const provider = providerOfPluginId(pluginId);
    const [jobs, inbound] = await Promise.all([
      sb
        .from('channel_jobs')
        .select(JOB_LOG_COLUMNS)
        .eq('workspace_id', workspaceId)
        .eq('provider', provider)
        .not('job_type', 'in', POLL_JOB_TYPES_SQL)
        .order('updated_at', { ascending: false })
        .limit(60),
      sb
        .from('channel_inbound_events')
        .select('id,provider,status,last_error,created_at,processed_at,workspace_id')
        .eq('workspace_id', workspaceId)
        .eq('provider', provider)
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
    res.status(500).json({ error: 'unexpected_error' });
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
    const requeued = await requeueFailedJobs(serverConfigOf(req), parsed.data.job_ids);
    console.info(`[plugins] platform admin ${(req as PlatformAdminRequest).platformAdminId} requeued ${requeued} channel jobs`);
    res.json({ ok: true, requeued });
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
    const provider = providerOfPluginId(pluginId);
    const [jobs, inbound] = await Promise.all([
      sb
        .from('channel_jobs')
        .select(JOB_LOG_COLUMNS)
        .eq('provider', provider)
        .not('job_type', 'in', POLL_JOB_TYPES_SQL)
        .order('updated_at', { ascending: false })
        .limit(100),
      sb
        .from('channel_inbound_events')
        .select('id,provider,status,last_error,created_at,processed_at,workspace_id')
        .eq('provider', provider)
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
      return UPSTREAM_FAILURE_STATUS;
    default:
      return 500;
  }
}

/**
 * A mailbox failure as the panel hears it: the code alone, which it has the
 * words for (shared/plugins/errorCodes.ts). What Google said goes to the log.
 */
function sendGmailError(res: Response, err: unknown) {
  if (isGmailError(err)) {
    console.error(`[gmail] ${err.code}${err.detail ? `: ${redactSecrets(err.detail).slice(0, 300)}` : ''}`);
    return res.status(gmailErrorStatus(err.code)).json({ error: err.code });
  }
  console.error('[plugins] gmail unexpected error:', err);
  res.status(500).json({ error: 'gmail_unexpected_error' });
}

// A provider that refuses the consent (user cancelled, redirect_uri or scope
// not accepted by the app registration, …) comes back with `error` instead
// of `code`/`state`. Keep its OAuth error code — the only clue to what is
// wrong — instead of collapsing everything into `missing_params`.
function oauthProviderDenial(query: Request['query'], provider: 'gmail' | 'yahoo'): string {
  const raw = typeof query.error === 'string' ? query.error.toLowerCase().replace(/[^a-z0-9_]/g, '').slice(0, 64) : '';
  return raw ? `${provider}_${raw}` : 'missing_params';
}

/** The page a mailbox connect was started from, and returns to. */
function mailReturnOf(req: Request): MailOAuthReturn {
  return req.body?.return_to === 'plugins' ? 'plugins' : 'email';
}

/** The panel page of a workspace (or, with none known, of whichever one opens) that finishes the connect. */
async function mailReturnUrl(
  config: ReturnType<typeof serverConfigOf>,
  provider: MailOAuthProvider,
  returnTo: MailOAuthReturn,
  workspaceId: string | null,
): Promise<string> {
  const appBaseUrl = await resolveAppBaseUrl(config);
  let slug: string | null = null;
  if (workspaceId) {
    const { data } = await getServiceClient(config).from('workspaces').select('slug').eq('id', workspaceId).maybeSingle();
    slug = (data as { slug?: string } | null)?.slug ?? null;
  }
  const page = returnTo === 'plugins' ? `plugins/${provider === 'yahoo' ? 'yahoomail' : provider}` : 'email';
  return `${appBaseUrl}/${slug || 'app'}/${page}`;
}

/**
 * The provider's redirect back, for both mailboxes.
 *
 * The connect is finished by the panel, with the signed-in member's own
 * session (POST /{gmail,yahoo}/oauth/complete below): this unauthenticated
 * callback only hands the code on. Bound to nobody, a state let anyone who
 * started a connect send the consent link to someone else and connect THEIR
 * mailbox to the starter's workspace (services/channels/mailOAuthState.ts).
 */
async function finishMailConsent(req: Request, res: Response, provider: MailOAuthProvider): Promise<void> {
  const config = serverConfigOf(req);
  const code = typeof req.query.code === 'string' ? req.query.code : '';
  const state = typeof req.query.state === 'string' ? req.query.state : '';
  const { returnTo } = parseMailOAuthState(state);
  const started = state ? await findMailOAuthState(config, provider, state).catch(() => null) : null;
  // Refused, late or opened twice: back to where it was started all the same.
  const back = () => mailReturnUrl(config, provider, returnTo, started?.workspace_id ?? null);

  if (!code || !isUsableMailOAuthState(started)) {
    const reason = !code ? oauthProviderDenial(req.query, provider) : `${provider}_invalid_state`;
    const detail = typeof req.query.error_description === 'string' ? ` (${req.query.error_description.slice(0, 300)})` : '';
    console.error(`[${provider}] oauth callback refused: ${reason}${detail}`);
    return res.redirect(`${await back()}?${new URLSearchParams({ [provider]: 'error', reason }).toString()}`);
  }

  return res.redirect(`${await back()}?${new URLSearchParams({ mail_oauth: provider, state, code }).toString()}`);
}

pluginsRouter.get('/gmail/connection', async (req, res) => {
  const workspaceId = String(req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const connection = await getGmailConnectionInfo(serverConfigOf(req), workspaceId);
    res.json({ connection, platformConfigured: isPluginConfigured(serverConfigOf(req), 'gmail') });
  } catch (err) {
    sendGmailError(res, err);
  }
});

pluginsRouter.post('/gmail/oauth/start', async (req, res) => {
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  try {
    const availability = await resolvePluginAvailability(serverConfigOf(req), workspaceId, 'gmail');
    if (availability.ok === false) return res.status(403).json({ error: availability.reason, reason: availability.reason });
    const result = await startGmailOAuth(serverConfigOf(req), workspaceId, auth.userId, mailReturnOf(req));
    res.json(result);
  } catch (err) {
    sendGmailError(res, err);
  }
});

// NOT workspace-scoped — Google requires one fixed, pre-registered
// redirect_uri; the workspace travels inside the signed, single-use `state`
// token instead (see handleGmailOAuthCallback).
pluginsRouter.get('/gmail/oauth/callback', (req, res) => finishMailConsent(req, res, 'gmail'));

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
    sendGmailError(res, err);
  }
});

pluginsRouter.post('/gmail/disconnect', async (req, res) => {
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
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
      return UPSTREAM_FAILURE_STATUS;
    default:
      return 500;
  }
}

/** As sendGmailError: the code alone, and what Yahoo said in the log. */
function sendYahooError(res: Response, err: unknown) {
  if (isYahooError(err)) {
    console.error(`[yahoo] ${err.code}${err.detail ? `: ${redactSecrets(err.detail).slice(0, 300)}` : ''}`);
    return res.status(yahooErrorStatus(err.code)).json({ error: err.code });
  }
  console.error('[plugins] yahoo unexpected error:', err);
  res.status(500).json({ error: 'yahoo_unexpected_error' });
}

pluginsRouter.get('/yahoo/connection', async (req, res) => {
  const workspaceId = String(req.query.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  try {
    const connection = await getYahooConnectionInfo(serverConfigOf(req), workspaceId);
    res.json({ connection, platformConfigured: isPluginConfigured(serverConfigOf(req), 'yahoomail') });
  } catch (err) {
    sendYahooError(res, err);
  }
});

pluginsRouter.post('/yahoo/oauth/start', async (req, res) => {
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  try {
    const availability = await resolvePluginAvailability(serverConfigOf(req), workspaceId, 'yahoomail');
    if (availability.ok === false) return res.status(403).json({ error: availability.reason, reason: availability.reason });
    const result = await startYahooOAuth(serverConfigOf(req), workspaceId, auth.userId, mailReturnOf(req));
    res.json(result);
  } catch (err) {
    sendYahooError(res, err);
  }
});

// NOT workspace-scoped — same reasoning as Gmail's callback above.
pluginsRouter.get('/yahoo/oauth/callback', (req, res) => finishMailConsent(req, res, 'yahoo'));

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
    sendYahooError(res, err);
  }
});

pluginsRouter.post('/yahoo/disconnect', async (req, res) => {
  const workspaceId = String(req.body?.workspace_id || '');
  if (!workspaceId) return res.status(400).json({ error: 'invalid_request' });
  const auth = await requireManager(req, res, workspaceId);
  if (!auth) return;
  try {
    await disconnectYahoo(serverConfigOf(req), workspaceId);
    res.json({ ok: true });
  } catch (err) {
    sendYahooError(res, err);
  }
});
