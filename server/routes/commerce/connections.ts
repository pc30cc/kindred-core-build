/**
 * Workspace-authenticated Commerce connection management — the backend for
 * the stores' pages in Plugins (WooCommerce, WHMCS, OpenCart). Every route
 * goes through authorizeWorkspaceAccess; every DB query is scoped by
 * workspaceId. No route here ever returns a decrypted secret.
 */
import { Router, type Request, type Response } from 'express';
import rateLimit, { ipKeyGenerator } from 'express-rate-limit';
import { z } from 'zod';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { authorizeWorkspaceAccess } from '../../lib/workspaceAuth.js';
import { checkEntitlementFromDB, checkModuleAccess } from '../../middleware/featureGating.js';
import { getPluginDefinition } from '../../plugins/registry.js';
import { isUnreadableEntitlementReason } from '../../services/billing/entitlementParse.js';
import { disconnectConnection, updateConnectionPermissions } from '../../services/commerce/lifecycle.js';
import { runCapabilityHandshake } from '../../services/commerce/pairing.js';
import type { StoreCheck } from '../../services/commerce/storeAnswer.js';
import { enqueueSyncJob } from '../../services/commerce/sync.js';
import { isDirectProvider } from '../../services/commerce/providers.js';
import { isOlderConnector } from '../../services/commerce/connectors/opencart.js';
import { getProviderDescriptor } from '../../services/commerce/connectors/registry.js';
import { dialectForProtocol } from '../../services/commerce/pluginDialect.js';
import { isSwitchedOff, type InstallationStatus } from '../../services/commerce/storeSwitch.js';
import { getPlatformEditionOrNull } from '../../services/platformRegion.js';
import { storeProblemOf } from '../../../shared/plugins/state.js';

export const commerceConnectionsRouter = Router({ mergeParams: true });

/**
 * "Check connection" makes a live call to the merchant's server, so it is
 * bounded twice: per caller (this limiter) and per connection (the
 * single-flight map below — ten clicks while one check is running share that
 * one check instead of starting ten).
 */
const testLimiter = rateLimit({
  windowMs: 60_000,
  max: 6,
  standardHeaders: true,
  legacyHeaders: false,
  message: { error: 'check_rate_limited' },
  keyGenerator: (req) => `${req.params.workspaceId}:${req.params.connectionId}:${ipKeyGenerator(req.ip ?? '')}`,
});
const MAX_INFLIGHT_CHECKS = 200;
const inflightChecks = new Map<string, Promise<StoreCheck | null>>();

function checkOnce(config: ServerConfig, workspaceId: string, connectionId: string): Promise<StoreCheck | null> {
  const key = `${workspaceId}:${connectionId}`;
  const existing = inflightChecks.get(key);
  if (existing) return existing;
  if (inflightChecks.size >= MAX_INFLIGHT_CHECKS) return runCapabilityHandshake(config, connectionId, { workspaceId });
  const p = runCapabilityHandshake(config, connectionId, { workspaceId }).finally(() => inflightChecks.delete(key));
  inflightChecks.set(key, p);
  return p;
}

function serverConfigOf(req: Request): ServerConfig {
  return (req as Request & { serverConfig: ServerConfig }).serverConfig;
}

/** What the browser gets of a connection's row: never the installation's id. */
const RESPONSE_FIELDS = [
  'id', 'provider_type', 'store_id', 'store_name', 'external_store_id', 'approved_origin',
  'protocol_version', 'connector_version', 'platform_version', 'woocommerce_version', 'wordpress_version', 'hpos_enabled',
  'capabilities', 'permissions', 'health', 'catalog_ready', 'direct_live_read',
  'last_seen_at', 'last_success_at', 'last_event_at', 'last_live_read_at', 'last_sync_at', 'last_health_check_at',
  'last_error_code', 'last_error_at', 'created_at', 'rotated_at',
];

/** The protocol the International edition shows for either plugin dialect (the stored value stays as it is). */
export const INTERNATIONAL_PROTOCOL_LABEL = 'commerce/1';

/**
 * A connection as the browser sees it. `plugin_edition` says whether the
 * store runs the previous (Iran-named) build of the plugin or the current
 * one: the International edition's panel asks such a store to install its
 * own plugin, since the previous build gets no updates there. In the
 * International edition the protocol is shown without the dialect's name;
 * the Iran edition's response is unchanged apart from the added field.
 */
export function presentConnection(
  row: Record<string, unknown>,
  edition: 'iran' | 'international' | null,
): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const field of RESPONSE_FIELDS) if (field in row) out[field] = row[field];
  const legacy = dialectForProtocol(typeof row.protocol_version === 'string' ? row.protocol_version : null).id === 'legacy';
  out.plugin_edition = legacy ? 'previous' : 'current';
  if (edition === 'international' && 'protocol_version' in out) out.protocol_version = INTERNATIONAL_PROTOCOL_LABEL;
  // An error explains a state; a store that works has none, whatever its row still carries.
  if (row.health === 'connected') Object.assign(out, { last_error_code: null, last_error_at: null });
  return out;
}

type StoreRow = Record<string, unknown> & InstallationStatus & {
  id: string;
  provider_type: string;
  connector_version: string | null;
  health: string;
  last_error_code: string | null;
  last_sync_at: string | null;
  last_success_at: string | null;
  last_error_at: string | null;
  created_at: string;
  rotated_at: string | null;
};

/** By then the first check of a store that was just connected (firstStoreCheck) is over. */
const FIRST_CHECK_MS = 60_000;

/**
 * It has not answered to its key yet: its first check failed, or never ended
 * (Core restarted meanwhile). What it can do is not known before that, so the
 * assistant does not ask it, and a store that is read live has no schedule.
 */
function needsFirstCheck(row: StoreRow): boolean {
  return !row.last_success_at && !isSwitchedOff(row)
    && Date.now() - new Date(row.last_error_at ?? row.rotated_at ?? row.created_at).getTime() > FIRST_CHECK_MS;
}

/**
 * What the plan has for stores now. The connected ones are listed, and can be
 * disconnected, whatever it says. An answer that could not be read is not a
 * "no".
 */
async function storePlanOf(config: ServerConfig, workspaceId: string) {
  const ask = async (check: typeof checkModuleAccess, key: string) => {
    const answer = await check(config.supabaseUrl, config.supabaseServiceRoleKey, workspaceId, key, {
      selfHostBillingUnlimited: config.selfHostBillingUnlimited,
    });
    return answer.allowed || isUnreadableEntitlementReason(answer.reason);
  };
  const [entitled, orders, customer_history] = await Promise.all([
    ask(checkModuleAccess, 'commerce'),
    ask(checkEntitlementFromDB, 'commerce_orders'),
    ask(checkEntitlementFromDB, 'commerce_customer_history'),
  ]);
  return { entitled, features: { orders, customer_history } };
}

/** How the store works now, beside its row: the switch, its version, its catalogue. */
async function storeStateOf(config: ServerConfig, workspaceId: string, row: StoreRow) {
  const descriptor = getProviderDescriptor(row.provider_type);
  const latest = (descriptor && getPluginDefinition(descriptor.pluginId)?.version) ?? null;
  const catalogue = descriptor?.usesCatalogIndex ? await catalogueOf(config, workspaceId, row) : { product_count: null, sync: null };
  return {
    paused: isSwitchedOff(row),
    problem: storeProblemOf(row.health, row.last_error_code),
    latest_version: latest,
    outdated: !!latest && isOlderConnector(row.connector_version, latest),
    ...catalogue,
  };
}

async function catalogueOf(config: ServerConfig, workspaceId: string, row: StoreRow) {
  const sb = getServiceClient(config);
  const [products, jobs] = await Promise.all([
    sb.from('commerce_products').select('id', { count: 'exact', head: true }).eq('workspace_id', workspaceId).eq('connection_id', row.id),
    sb.from('commerce_sync_jobs')
      .select('status, leased_by, last_error_code, last_error_at, updated_at')
      .eq('workspace_id', workspaceId)
      .eq('connection_id', row.id)
      .order('created_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
  ]);
  if (products.error || jobs.error) throw new Error((products.error ?? jobs.error).message);
  return { product_count: products.count ?? 0, sync: presentSync(jobs.data as SyncJobState | null, row.last_sync_at) };
}

interface SyncJobState {
  status: string;
  leased_by: string | null;
  last_error_code: string | null;
  last_error_at: string | null;
  updated_at: string | null;
}

/** The latest sync in the panel's words. */
function presentSync(job: SyncJobState | null, lastSyncAt: string | null) {
  if (!job) return null;
  if (job.status === 'succeeded') return { status: 'completed', error: null, at: lastSyncAt ?? job.updated_at };
  if (job.status === 'queued') return { status: 'queued', error: null, at: job.updated_at };
  if (job.status === 'running') {
    // `running` with nobody on it is a failed run waiting for its next try (sync.ts, failJob).
    return job.leased_by
      ? { status: 'running', error: null, at: job.updated_at }
      : { status: 'queued', error: job.last_error_code, at: job.last_error_at ?? job.updated_at };
  }
  return { status: 'failed', error: job.last_error_code, at: job.last_error_at ?? job.updated_at };
}

commerceConnectionsRouter.get('/:workspaceId/commerce/connections', async (req, res) => {
  const { workspaceId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId);
  if (!auth) return;
  const config = serverConfigOf(req);
  try {
    const [plan, edition, stores] = await Promise.all([
      storePlanOf(config, workspaceId),
      getPlatformEditionOrNull(config),
      getServiceClient(config)
        .from('commerce_connections')
        .select('*, installation:workspace_plugin_installations(status)')
        .eq('workspace_id', workspaceId)
        .is('revoked_at', null)
        .order('created_at', { ascending: false }),
    ]);
    if (stores.error) throw new Error(stores.error.message);
    const rows = (stores.data ?? []) as unknown as StoreRow[];
    for (const row of rows) if (needsFirstCheck(row)) void checkOnce(config, workspaceId, row.id).catch(() => {});
    const connections = await Promise.all(rows.map(async (row) => ({
      ...presentConnection(row, edition),
      ...(await storeStateOf(config, workspaceId, row)),
    })));
    res.json({ ...plan, connections });
  } catch (err) {
    console.error('[commerce] connections read failed:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'internal_error' });
  }
});

commerceConnectionsRouter.post('/:workspaceId/commerce/connections/:connectionId/disconnect', async (req, res) => {
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true });
  if (!auth) return;
  const connectionId = z.string().uuid().safeParse(req.params.connectionId);
  if (!connectionId.success) return res.status(400).json({ error: 'invalid_connection_id' });
  try {
    await disconnectConnection(serverConfigOf(req), req.params.workspaceId, connectionId.data, auth.userId);
    res.json({ ok: true });
  } catch (err) {
    console.error('[commerce] disconnect failed:', err);
    res.status(500).json({ error: 'disconnect_failed' });
  }
});

/**
 * A connection's key is made while the store pairs and lives on both sides;
 * nothing delivers another one to a paired store. A new key therefore means
 * disconnecting the store and pairing it again, and this route, which older
 * open panels still offer, changes nothing and says so.
 */
commerceConnectionsRouter.post('/:workspaceId/commerce/connections/:connectionId/rotate', async (req, res) => {
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true });
  if (!auth) return;
  res.status(409).json({ error: 'repair_required' });
});

type ConnectedStore = InstallationStatus & { provider_type: string; last_health_check_at: string | null };

/** The working store a request is about. Null: there is none here, or it is switched off, and the request has been answered. */
async function connectedStore(req: Request, res: Response): Promise<ConnectedStore | null> {
  const { data, error } = await getServiceClient(serverConfigOf(req))
    .from('commerce_connections')
    .select('provider_type, last_health_check_at, installation:workspace_plugin_installations(status)')
    .eq('id', req.params.connectionId)
    .eq('workspace_id', req.params.workspaceId) // tenant scoping
    .is('revoked_at', null)
    .maybeSingle();
  if (error) {
    res.status(500).json({ error: 'internal_error' });
    return null;
  }
  const store = data as unknown as ConnectedStore | null;
  if (!store) {
    res.status(409).json({ error: 'not_connected' });
    return null;
  }
  if (isSwitchedOff(store)) {
    res.status(409).json({ error: 'plugin_paused' });
    return null;
  }
  return store;
}

/** Manual "check connection" for a direct (never-polled) store: once a minute, across replicas. */
const MANUAL_CHECK_MIN_INTERVAL_MS = 60_000;

commerceConnectionsRouter.post('/:workspaceId/commerce/connections/:connectionId/test', testLimiter, async (req, res) => {
  const { workspaceId, connectionId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { write: true });
  if (!auth) return;
  const store = await connectedStore(req, res);
  if (!store) return;
  // A direct store is never polled; its manual check is also bounded across
  // replicas (the per-caller limiter above is per process).
  if (isDirectProvider(store.provider_type)) {
    const last = store.last_health_check_at ? new Date(store.last_health_check_at).getTime() : 0;
    if (Date.now() - last < MANUAL_CHECK_MIN_INTERVAL_MS) {
      return res.status(429).json({ error: 'check_rate_limited', retryAfterSeconds: Math.ceil((MANUAL_CHECK_MIN_INTERVAL_MS - (Date.now() - last)) / 1000) });
    }
  }
  // Workspace-scoped: the handshake only ever touches this workspace's own
  // connection.
  const check = await checkOnce(serverConfigOf(req), workspaceId, connectionId);
  if (!check) return res.status(409).json({ error: 'not_connected' });
  // What the check itself found, stamped with when: the panel shows this
  // instead of guessing a live state from an old row.
  const checkedAt = new Date().toISOString();
  // Not 502: Cloudflare, in front of the API, answers an origin's 502 with a
  // page of its own, and the reason would never arrive.
  if (check.error) return res.status(424).json({ error: check.error, health: check.health, checkedAt });
  res.json({ ok: true, health: check.health, checkedAt });
});

commerceConnectionsRouter.post('/:workspaceId/commerce/connections/:connectionId/sync', async (req, res) => {
  const { workspaceId, connectionId } = req.params;
  const auth = await authorizeWorkspaceAccess(req, res, workspaceId, { manage: true });
  if (!auth) return;
  const store = await connectedStore(req, res);
  if (!store) return;
  if (getProviderDescriptor(store.provider_type)?.usesCatalogIndex === false) {
    return res.status(400).json({ error: 'sync_not_applicable' });
  }
  try {
    const job = await enqueueSyncJob(serverConfigOf(req), workspaceId, connectionId, 'manual_resync');
    if (!job) return res.status(409).json({ error: 'sync_already_running' });
    res.json({ ok: true, jobId: job.id });
  } catch (err) {
    console.error('[commerce] sync not queued:', err instanceof Error ? err.message : err);
    res.status(500).json({ error: 'internal_error' });
  }
});

const permissionsSchema = z.object({
  products: z.boolean().optional(),
  prices: z.boolean().optional(),
  stock: z.boolean().optional(),
  orders: z.boolean().optional(),
  order_status: z.boolean().optional(),
  tracking: z.boolean().optional(),
  customer_history: z.boolean().optional(),
  // Nothing reads it: a panel loaded before it was withdrawn still sends it.
  coupons: z.boolean().optional(),
  // Separate switch for public reviews (read live by direct connectors).
  reviews: z.boolean().optional(),
  // WHMCS sections (shared/commerce/whmcs.ts WHMCS_CONNECTION_PERMISSIONS).
  // `orders` above is shared by both providers.
  catalog: z.boolean().optional(),
  announcements: z.boolean().optional(),
  knowledgebase: z.boolean().optional(),
  networkstatus: z.boolean().optional(),
  services: z.boolean().optional(),
  domains: z.boolean().optional(),
  invoices: z.boolean().optional(),
  tickets: z.boolean().optional(),
}).strict();

commerceConnectionsRouter.patch('/:workspaceId/commerce/connections/:connectionId/permissions', async (req, res) => {
  const auth = await authorizeWorkspaceAccess(req, res, req.params.workspaceId, { manage: true });
  if (!auth) return;
  const parsed = permissionsSchema.safeParse(req.body);
  if (!parsed.success) return res.status(400).json({ error: 'invalid_request' });
  try {
    await updateConnectionPermissions(serverConfigOf(req), req.params.workspaceId, req.params.connectionId, auth.userId, parsed.data);
    res.json({ ok: true });
  } catch (err) {
    console.error('[commerce] permissions not saved:', err instanceof Error ? err.message : err);
    res.status(400).json({ error: 'update_failed' });
  }
});
