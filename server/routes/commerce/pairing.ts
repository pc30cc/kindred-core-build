/**
 * Commerce pairing routes — authorization-code + PKCE (docs/commerce/SECURITY.md).
 *
 * /register and /exchange are called SERVER-TO-SERVER by the WordPress
 * plugin, before any installation credential exists — they are protected by
 * state/PKCE + SSRF validation + rate limiting, never by request signing
 * (there is nothing to sign with yet). /:state, /:state/workspaces/:workspaceId
 * and /:state/approve are called from the authenticated Web Yar frontend (the
 * "authorize" page).
 */
import { Router, type Request } from 'express';
import rateLimit from 'express-rate-limit';
import { z } from 'zod';
import { boundedRecord } from '../../lib/boundedZod.js';
import type { ServerConfig } from '../../config.js';
import { authorizeWorkspaceAccess } from '../../lib/workspaceAuth.js';
import {
  approvePairingRequest,
  describePairingTarget,
  exchangePairingCode,
  getPairingRequest,
  PairingError,
  PairingUnavailableError,
  registerPairingRequest,
  firstStoreCheck,
} from '../../services/commerce/pairing.js';
import { enqueueSyncJob } from '../../services/commerce/sync.js';

export const commercePairingRouter = Router();

function serverConfigOf(req: Request): ServerConfig {
  return (req as Request & { serverConfig: ServerConfig }).serverConfig;
}

/**
 * Every route has a budget of its own, per address and minute. Connecting one
 * store costs one register and one exchange (from the shop's server), one
 * approve, and a read of the page for each time it is opened plus one for each
 * workspace looked at: together they ran an honest owner with two shops into
 * a shared limit. A state is 24 random bytes or more, so the reads give a
 * guesser nothing at any rate; register writes a row and looks the shop's
 * name up, and stays low.
 */
const perMinute = (max: number) =>
  rateLimit({ windowMs: 60_000, max, standardHeaders: true, legacyHeaders: false, message: { error: 'rate_limited' } });
const SUBMITS_PER_MINUTE = 20;
const READS_PER_MINUTE = 120;

const registerSchema = z.object({
  state: z.string().min(16).max(200),
  codeChallenge: z.string().min(32).max(200),
  redirectUri: z.string().url().max(500),
  storeOrigin: z.string().url().max(300),
  // Optional so every WooCommerce plugin build ever shipped keeps pairing
  // exactly as before; the WHMCS addon and the OpenCart extension name
  // themselves and their base URL (OpenCart sends it as `storeUrl`).
  provider: z.enum(['woocommerce', 'whmcs', 'opencart']).optional(),
  storeBaseUrl: z.string().url().max(300).optional(),
  storeUrl: z.string().url().max(300).optional(),
  // OpenCart: which store of a multi-store install, and its version.
  externalStoreId: z.string().regex(/^\d{1,9}$/).optional(),
  platformVersion: z.string().max(20).optional(),
}).strict();

commercePairingRouter.post('/register', perMinute(SUBMITS_PER_MINUTE), async (req, res) => {
  const parsed = registerSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  try {
    // Destructured into a fresh object literal (not `parsed.data` directly):
    // with this repo's strictNullChecks:false, zod's inferred object type
    // marks every field optional (a known zod/TS interaction), which fails
    // assignability against registerPairingRequest's required-field
    // signature even though every field is validated non-empty above.
    const { state, codeChallenge, redirectUri, storeOrigin, provider, storeBaseUrl, storeUrl, externalStoreId, platformVersion } = parsed.data;
    const result = await registerPairingRequest(serverConfigOf(req), {
      state, codeChallenge, redirectUri, storeOrigin, provider, storeBaseUrl: storeBaseUrl ?? storeUrl, externalStoreId, platformVersion,
    });
    res.json({ ok: true, expiresAt: result.expiresAt });
  } catch (err) {
    if (err instanceof PairingError) return res.status(400).json({ error: err.code, message: err.message });
    console.error('[commerce.pairing] register failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

commercePairingRouter.get('/:state', perMinute(READS_PER_MINUTE), async (req, res) => {
  try {
    const view = await getPairingRequest(serverConfigOf(req), req.params.state);
    if (!view) return res.status(404).json({ error: 'not_found' });
    // code_challenge is intentionally never returned to the browser.
    res.json({
      redirectUri: view.redirectUri,
      requestedOrigin: view.requestedOrigin,
      providerType: view.providerType,
      pluginId: view.pluginId,
      storeUrl: view.storeUrl ?? null,
      expiresAt: view.expiresAt,
      expired: view.expired,
      used: view.used,
      alreadyAuthorized: view.alreadyAuthorized,
    });
  } catch (err) {
    console.error('[commerce.pairing] lookup failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

/** What approving would do in one workspace: whether it can, and which store gives way. */
commercePairingRouter.get('/:state/workspaces/:workspaceId', perMinute(READS_PER_MINUTE), async (req, res) => {
  const { state, workspaceId } = req.params;
  if (!z.string().uuid().safeParse(workspaceId).success) return res.status(400).json({ error: 'invalid_request' });
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  try {
    const target = await describePairingTarget(serverConfigOf(req), state, workspaceId);
    if (!target) return res.status(404).json({ error: 'not_found' });
    res.json(target);
  } catch (err) {
    console.error('[commerce.pairing] target lookup failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

const approveSchema = z.object({
  workspaceId: z.string().uuid(),
  permissions: boundedRecord(z.boolean(), 64).default({}),
}).strict();

/** Called by the authenticated Web Yar "authorize this store" page. */
commercePairingRouter.post('/:state/approve', perMinute(SUBMITS_PER_MINUTE), async (req, res) => {
  const config = serverConfigOf(req);
  const parsed = approveSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });

  // Only a workspace member with integration-management permission may
  // authorize a store (spec §79) — reuses canonical workspace RBAC
  // (authorizeWorkspaceAccess also fails closed with 500 on an RPC error),
  // never a bespoke check.
  const auth = await authorizeWorkspaceAccess(req, res, parsed.data.workspaceId, { manage: true });
  if (!auth) return; // response already sent

  try {
    const result = await approvePairingRequest(config, {
      state: req.params.state,
      workspaceId: parsed.data.workspaceId,
      userId: auth.userId,
      permissions: parsed.data.permissions,
    });
    res.json({ redirectUrl: result.redirectUrl, replaces: result.replaces });
  } catch (err) {
    if (err instanceof PairingUnavailableError) return res.status(403).json({ error: err.code, reason: err.code });
    if (err instanceof PairingError) return res.status(400).json({ error: err.code, message: err.message });
    console.error('[commerce.pairing] approve failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});

const exchangeSchema = z.object({
  state: z.string().min(16).max(200),
  code: z.string().min(16).max(400),
  codeVerifier: z.string().min(32).max(400),
}).strict();

commercePairingRouter.post('/exchange', perMinute(SUBMITS_PER_MINUTE), async (req, res) => {
  const parsed = exchangeSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });

  const config = serverConfigOf(req);
  try {
    const { state, code, codeVerifier } = parsed.data;
    const result = await exchangePairingCode(config, { state, code, codeVerifier });
    // Once the store has this answer, and with it its key: the handshake
    // determines capabilities/versions and moves health to 'connected', then
    // the bounded initial sync begins. Neither blocks the plugin's activation
    // request on a network round trip (spec §64 — pairing → handshake →
    // initial sync → catalog_ready).
    //
    // A live-queried provider (WHMCS, OpenCart) has no catalogue index, so nothing is
    // queued for it: no initial sync, no periodic reconciliation, no worker.
    const start = () => {
      void firstStoreCheck(config, result.connectionId)
        .then(() => (result.usesCatalogIndex
          ? enqueueSyncJob(config, result.workspaceId, result.connectionId, 'initial_sync')
          : null))
        .catch(() => {});
    };
    // A shop that stopped waiting has closed it already, and 'close' comes once.
    if (res.closed) start();
    else res.once('close', start);
    res.json({
      installationId: result.installationId,
      installationSecret: result.installationSecret, // returned exactly once
      workspaceId: result.workspaceId,
      // The connection row id, distinct from the installation id. The plugin
      // needs it to name its own connection in dashboard-shaped URLs; without
      // it, it could only send the installation id, which those routes do not
      // match.
      connectionId: result.connectionId,
      storeId: result.storeId,
      protocolVersion: result.protocolVersion,
      providerType: result.providerType,
    });
  } catch (err) {
    if (err instanceof PairingError) return res.status(400).json({ error: err.code, message: err.message });
    console.error('[commerce.pairing] exchange failed:', err);
    res.status(500).json({ error: 'internal_error' });
  }
});
