// ============================================================
// SUPER-ADMIN FINANCE API (/api/admin/billing): payment gateways
//
// Finance -> Gateways (which gateways are on, their currencies and display)
// and the Providers screen (each gateway's platform-wide credentials). Every
// route re-verifies platform admin identity from the first-party session
// before touching service-role data.
//
// Billing v2's finance routes (currencies, exchange rates, tax, coupons,
// metered items, its invoices, payments, customers, audit and reset) were
// removed in phase 7 (docs/billing/SIMPLE_BILLING.md). The simple billing's
// Super Admin routes are in adminSimpleBilling.ts and adminBillingLocks.ts.
// ============================================================

import { Router, type Response } from 'express';
import { z } from 'zod';
import { boundedArray } from '../lib/boundedZod.js';
import type { ServerConfig } from '../config.js';
import { requirePlatformAdmin } from '../lib/workspaceAuth.js';
import {
  BillingConfigError,
  getStoredGateway, listGateways, upsertGateway,
  getProviderCredentials, upsertProviderCredentials,
} from '../services/billing/config/index.js';
import {
  assertCurrencyAllowed,
  assertProviderAllowed,
  editionErrorResponse,
  getPlatformEdition,
} from '../services/billing/edition.js';
import { isProviderAllowedInEdition, isRialCurrency } from '../../shared/edition.js';
import { normalizeGatewayDisplayName } from '../../shared/simpleBillingAdmin.js';
import { getProvider, resolveNamedBillingConfig } from '../services/billing/index.js';
import { resolveAppBaseUrl } from '../services/auth-email.js';
import { resolvePublicApiOrigin } from '../services/billing/callbackUrl.js';
import { gatewayReturnsByPost } from '../services/billing/providerBinding.js';
import { keepStoredRuntimeSecrets, redactRuntimeConfigValue } from '../lib/secretRedaction.js';
import { getServiceClient } from '../supabase.js';
import { readForRecord, recordAdminChange } from '../services/auditLog.js';

export const adminBillingRouter = Router();

function cfg(req: object): ServerConfig {
  return (req as { serverConfig?: ServerConfig }).serverConfig as ServerConfig;
}

function fail(res: Response, e: unknown) {
  const editionError = editionErrorResponse(e);
  if (editionError) return res.status(editionError.status).json(editionError.body);
  if (e instanceof BillingConfigError) {
    return res.status(e.status).json({ error: e.code, message: e.message });
  }
  if (e instanceof z.ZodError) {
    return res.status(400).json({ error: 'invalid_input', details: e.flatten().fieldErrors });
  }
  return res.status(500).json({ error: 'internal_error', message: e instanceof Error ? e.message : String(e) });
}

// ─── Gateways ──────────────────────────────────────────────────────────────

/**
 * A gateway as the browser may see it: without `config`, which is the
 * server's (connection settings never reach a browser, see credentialView).
 */
function gatewayView<T extends object>(gateway: T): Omit<T, 'config'> {
  const { config: _config, ...view } = gateway as T & { config?: unknown };
  return view;
}

adminBillingRouter.get('/gateways', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  try {
    // No Iranian gateway is listed (or switchable on) in the International edition.
    const edition = await getPlatformEdition(cfg(req));
    const gateways = await listGateways(cfg(req));
    res.json({
      gateways: gateways
        .filter((g) => isProviderAllowedInEdition(g.provider_name, edition))
        .map((g) => gatewayView(edition === 'iran' ? g : { ...g, currencies: (g.currencies || []).filter((c) => !isRialCurrency(c)) })),
    });
  } catch (e) { fail(res, e); }
});

// Operational state ONLY — no `config`/credentials. Finance -> Gateways
// governs enabled/disabled, test marker, currencies and display; provider
// connection settings belong exclusively to the Providers screen below.
// `display_name` is the name customers see (normalizeGatewayDisplayName):
// a name the Super Admin chose, whatever the gateway is called.
adminBillingRouter.put('/gateways', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  try {
    const body = z
      .object({
        provider_name: z.string().min(2),
        display_name: z.record(z.unknown()).optional(),
        is_active: z.boolean().optional(),
        is_test: z.boolean().optional(),
        currencies: boundedArray(z.string().length(3), 200).optional(),
        countries: boundedArray(z.string().length(2), 300).optional(),
        sort_order: z.number().int().optional(),
      })
      .parse(req.body);
    let displayName: Record<string, string> | undefined;
    if (body.display_name !== undefined) {
      const normalized = normalizeGatewayDisplayName(body.display_name);
      if ('problem' in normalized) return res.status(400).json({ error: normalized.problem });
      displayName = normalized.names;
    }
    const edition = await getPlatformEdition(cfg(req));
    assertProviderAllowed(edition, body.provider_name);
    for (const code of body.currencies ?? []) assertCurrencyAllowed(edition, code);
    const before = await readForRecord(() => getStoredGateway(cfg(req), body.provider_name));
    const gateway = await upsertGateway(cfg(req), { ...body, display_name: displayName } as Parameters<typeof upsertGateway>[1]);
    await recordAdminChange(cfg(req), getServiceClient(cfg(req)), {
      actorId,
      ip: req.ip,
      action: 'admin.gateway.updated',
      entityType: 'billing_gateway',
      before: before && gatewayView(before),
      after: gatewayView(gateway),
      about: { gateway: body.provider_name },
    });
    res.json({ gateway: gatewayView(gateway) });
  } catch (e) { fail(res, e); }
});

// ─── Providers (the ONE canonical credential source, keyed by provider_name) ──
//
// Platform-wide connection settings (Merchant ID, API key, ...) for a
// billing provider — independent of Finance -> Gateways' operational state
// and independent of which provider is currently the default. See
// database/migrations/137_billing_provider_credentials.sql.

/**
 * A gateway's settings as the Providers screen may see them: every
 * credential (API keys, merchant ids, webhook secrets) left out and named in
 * `secretKeysSet`, the same promise as every other provider screen
 * (redactRuntimeConfigValue). These used to come back whole.
 */
function credentialView(providerName: string, stored: Record<string, unknown> | null | undefined) {
  const { value, secretKeysSet } = redactRuntimeConfigValue(stored ?? {});
  return { provider_name: providerName, config: (value ?? {}) as Record<string, unknown>, secretKeysSet };
}

adminBillingRouter.get('/providers/:providerName', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  try {
    assertProviderAllowed(await getPlatformEdition(cfg(req)), req.params.providerName);
    const credentials = await getProviderCredentials(cfg(req), req.params.providerName);
    res.json(credentialView(req.params.providerName, credentials?.config));
  } catch (e) { fail(res, e); }
});

adminBillingRouter.put('/providers/:providerName', async (req, res) => {
  const actorId = await requirePlatformAdmin(req, res);
  if (!actorId) return;
  try {
    const body = z.object({ config: z.record(z.unknown()) }).parse(req.body);
    assertProviderAllowed(await getPlatformEdition(cfg(req)), req.params.providerName);
    // The form never receives the stored credentials, so a credential the
    // save leaves blank or out keeps the stored one (keepStoredRuntimeSecrets);
    // everything else is the save's own. Validation sees the merged result.
    const stored = await getProviderCredentials(cfg(req), req.params.providerName);
    const merged = keepStoredRuntimeSecrets(stored?.config ?? {}, body.config) as Record<string, unknown>;
    // Credentials of the wrong environment (a live Paddle key on the sandbox
    // gateway, a sandbox key on the live one) are refused with a message the
    // Super Admin can act on; `error` is what the Providers screen shows.
    const problem = getProvider(req.params.providerName)?.validateConfig?.({
      ...merged,
      provider: req.params.providerName,
    });
    if (problem) return res.status(400).json({ error: problem, code: 'invalid_provider_credentials' });
    const credentials = await upsertProviderCredentials(cfg(req), req.params.providerName, merged);
    await recordAdminChange(cfg(req), getServiceClient(cfg(req)), {
      actorId,
      ip: req.ip,
      action: 'admin.gateway_credentials.updated',
      entityType: 'billing_gateway',
      before: stored?.config,
      after: credentials.config,
      about: { gateway: req.params.providerName },
    });
    res.json(credentialView(credentials.provider_name, credentials.config));
  } catch (e) { fail(res, e); }
});

/** Platform-wide settings are read for this placeholder workspace (no workspace override applies). */
const NO_WORKSPACE = '00000000-0000-0000-0000-000000000000';

/**
 * The Providers screen's Test button for a billing gateway: runs the
 * gateway's own connection test (testConnection) with the SAVED settings,
 * exactly as a checkout would resolve them. Answers { success, error }; the
 * error is the gateway's own message (a wrong merchant id, a key without a
 * permission), never a secret. The Iranian gateways' probes send the
 * callback a real checkout sends (this platform's app address, or the API's
 * return hop for a gateway that posts its result), so a domain the terminal
 * does not allow fails here.
 */
adminBillingRouter.post('/providers/:providerName/test', async (req, res) => {
  if (!(await requirePlatformAdmin(req, res))) return;
  try {
    const config = cfg(req);
    assertProviderAllowed(await getPlatformEdition(config), req.params.providerName);
    const resolved = await resolveNamedBillingConfig(config.supabaseUrl, config.supabaseServiceRoleKey, NO_WORKSPACE, req.params.providerName);
    if (!resolved) return res.status(404).json({ error: 'Unknown provider' });
    // The callback a real checkout would send: the app's billing page, or the
    // API's return hop for a gateway that posts its result (SEP, IDPay, PayPing).
    const base = gatewayReturnsByPost(req.params.providerName)
      ? await resolvePublicApiOrigin(config.supabaseUrl, config.supabaseServiceRoleKey).then((o) => `${o}/api/billing/account-return`).catch(() => '')
      : await resolveAppBaseUrl(config).then((b) => (b ? `${b}/billing` : '')).catch(() => '');
    const probe = /^https:\/\//i.test(base) ? { probe_callback_url: base } : {};
    const result = await resolved.provider.testConnection({ ...resolved.config, ...probe, provider: req.params.providerName });
    res.json({ success: result.success, latency_ms: result.latencyMs, ...(result.error ? { error: result.error } : {}) });
  } catch (e) { fail(res, e); }
});
