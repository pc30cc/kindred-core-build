/**
 * OAuth-style authorization-code + PKCE pairing (docs/commerce/SECURITY.md
 * §Pairing). No Consumer-Key/Secret copy-paste flow, no static global Web
 * Yar secret embedded in the plugin.
 *
 * Reuses the Telegram connector's "stage → externally verify → atomically
 * promote" shape (server/services/channels/telegram/setup.ts) for
 * credential issuance, and the existing plugin_secrets envelope
 * (server/services/commerce/credentials.ts) for storage.
 */
import { randomBytes, createHash } from 'node:crypto';
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import { checkOutboundUrl } from '../../../shared/net/hostGuard.js';
import { CommerceError } from '../../../shared/commerce/types.js';
import { resolvePluginAvailability } from '../plugins/availability.js';
import { installPlugin, setInstallationStatus } from '../plugins/state.js';
import { deleteCatalogueCopy, deleteInstallation, deleteSyncJobs, dropStoreData, resetSyncCursor } from './connectionData.js';
import { writeConnectionState } from './connectionState.js';
import { hasInstallationSecret, readInstallationSecret, revokeInstallationSecrets, storeInstallationSecret } from './credentials.js';
import { getProviderDescriptor, isKnownProvider, type ProviderDescriptor } from './connectors/registry.js';
import { OpenCartConnector, claimUpdateNudge, isOlderConnector } from './connectors/opencart.js';
import { writeCommerceAudit } from './audit.js';
import { dialectFromRedirectUri, isKnownProtocolVersion } from './pluginDialect.js';
import { StoreAnswerError, failedCheck, stateFields, type StoreCheck } from './storeAnswer.js';
import { TokenBucketLimiter } from './whmcs/guard.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';

const PAIRING_TTL_MS = 10 * 60 * 1000;
const AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000;

export class PairingError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'PairingError';
  }
}

/** The plugin cannot be connected to this workspace: the plan does not have it, or the platform stopped it. */
export class PairingUnavailableError extends PairingError {
  constructor(reason: string) {
    super(reason, 'this plugin cannot be connected to this workspace now');
    this.name = 'PairingUnavailableError';
  }
}

function base64url(input: Buffer): string {
  return input.toString('base64').replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

function sha256Base64Url(input: string): string {
  return base64url(createHash('sha256').update(input).digest());
}

/**
 * A shop or a billing system is often installed under a path
 * (https://example.com/shop, https://example.com/billing). The origin alone
 * cannot address its API, so the base URL is captured too — but it must live
 * on the very origin being paired, carry no query/fragment/credentials, and
 * use a plain path.
 */
export function normalizeStoreBaseUrl(storeOrigin: string, storeBaseUrl: string | null | undefined): string {
  const origin = new URL(storeOrigin).origin;
  if (!storeBaseUrl) return origin;
  let base: URL;
  try {
    base = new URL(storeBaseUrl);
  } catch {
    throw new PairingError('invalid_base_url', 'store_base_url must be a valid URL');
  }
  if (base.origin !== origin) throw new PairingError('invalid_base_url', 'store_base_url must be on store_origin');
  if (base.search || base.hash || base.username || base.password) {
    throw new PairingError('invalid_base_url', 'store_base_url must be a plain URL');
  }
  const path = base.pathname.replace(/\/+$/, '');
  if (path.length > 200 || !/^(\/[A-Za-z0-9._~-]+)*$/.test(path) || path.split('/').some((seg) => seg === '..' || seg === '.')) {
    throw new PairingError('invalid_base_url', 'store_base_url path is not allowed');
  }
  return `${origin}${path}`;
}

/** Step 1 — plugin registers its pairing intent server-to-server before opening the browser. */
export async function registerPairingRequest(
  config: ServerConfig,
  input: {
    state: string;
    codeChallenge: string;
    redirectUri: string;
    storeOrigin: string;
    provider?: string;
    /** WHMCS System URL, OpenCart store base URL, WooCommerce shop address (plugin 1.2.7+). */
    storeBaseUrl?: string | null;
    /** OpenCart: which store of the installation, and its version. */
    externalStoreId?: string | null;
    platformVersion?: string | null;
  },
): Promise<{ expiresAt: string }> {
  const provider = input.provider ?? 'woocommerce';
  if (!isKnownProvider(provider)) throw new PairingError('invalid_provider', 'unknown provider');
  if (!input.state || input.state.length < 16 || input.state.length > 200) {
    throw new PairingError('invalid_state', 'state must be 16-200 chars');
  }
  if (!input.codeChallenge || input.codeChallenge.length < 32) {
    throw new PairingError('invalid_challenge', 'code_challenge missing or too short');
  }

  let redirect: URL;
  let origin: URL;
  try {
    redirect = new URL(input.redirectUri);
    origin = new URL(input.storeOrigin);
  } catch {
    throw new PairingError('invalid_redirect', 'redirect_uri/store_origin must be valid URLs');
  }
  if (redirect.protocol !== 'https:') throw new PairingError('invalid_redirect', 'redirect_uri must be https');
  // Exact redirect validation: the callback must land back on the SAME
  // origin that is being paired — never an arbitrary third-party redirect.
  if (redirect.origin !== origin.origin) throw new PairingError('invalid_redirect', 'redirect_uri must match store_origin');

  const ssrf = await checkOutboundUrl(input.storeOrigin);
  if (ssrf.ok === false) throw new PairingError('unsafe_origin', `store_origin rejected: ${ssrf.reason}`);

  // A WooCommerce plugin older than 1.2.7 names no address: its shop is known
  // by its origin, as before.
  const normalizedBase = provider === 'woocommerce' && !input.storeBaseUrl ? null : normalizeStoreBaseUrl(origin.origin, input.storeBaseUrl);
  // OpenCart builds `<base>index.php?route=…` URLs, so its base keeps the
  // trailing slash.
  const baseUrl = provider === 'opencart' && normalizedBase ? `${normalizedBase}/` : normalizedBase;
  if (provider === 'opencart') {
    // One OpenCart install can serve several stores; each pairs on its own,
    // and every later call is scoped to exactly this store.
    if (!input.externalStoreId || !/^\d{1,9}$/.test(input.externalStoreId)) throw new PairingError('invalid_store', 'external_store_id required');
    if (!input.storeBaseUrl) throw new PairingError('invalid_store', 'store_url required');
  }

  const sb = getServiceClient(config);
  const expiresAt = new Date(Date.now() + PAIRING_TTL_MS).toISOString();
  const { error } = await sb.from('commerce_pairing_requests').insert({
    state: input.state,
    code_challenge: input.codeChallenge,
    redirect_uri: input.redirectUri,
    provider_type: provider,
    requested_origin: origin.origin,
    expires_at: expiresAt,
    ...(baseUrl ? { requested_base_url: baseUrl } : {}),
    ...(provider === 'opencart'
      ? { external_store_id: input.externalStoreId, platform_version: (input.platformVersion ?? '').slice(0, 20) || null }
      : {}),
  });
  if (error) throw new Error(`pairing register failed: ${error.message}`);
  return { expiresAt };
}

export interface PairingRequestView {
  state: string;
  redirectUri: string;
  requestedOrigin: string;
  providerType: string;
  /** The plugin's id in Plugins. */
  pluginId: string | null;
  storeUrl?: string | null;
  expiresAt: string;
  /** Too late, or used: `used` tells the two apart. */
  expired: boolean;
  used: boolean;
  alreadyAuthorized: boolean;
}

export async function getPairingRequest(config: ServerConfig, state: string): Promise<PairingRequestView | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('commerce_pairing_requests')
    .select('state, redirect_uri, requested_origin, provider_type, expires_at, authorized_at, consumed_at, requested_base_url')
    .eq('state', state)
    .maybeSingle();
  if (error) throw new Error(`pairing lookup failed: ${error.message}`);
  if (!data) return null;
  return {
    state: data.state,
    redirectUri: data.redirect_uri,
    requestedOrigin: data.requested_origin,
    providerType: data.provider_type,
    pluginId: getProviderDescriptor(String(data.provider_type))?.pluginId ?? null,
    storeUrl: (data as { requested_base_url?: string | null }).requested_base_url ?? null,
    expiresAt: data.expires_at,
    expired: new Date(data.expires_at).getTime() < Date.now() || !!data.consumed_at,
    used: !!data.consumed_at,
    alreadyAuthorized: !!data.authorized_at,
  };
}

/**
 * The store a request is for: `store_id` of the connection it will make.
 * the base URL the store named, which is on — and re-checked against — the
 * approved origin, or that origin itself: stable, unique per site, and no
 * plugin-side identifier is generated. It keeps two shops in two folders of
 * one host apart, as it does two OpenCart stores of one install (with the
 * numeric OpenCart store id alongside).
 */
function claimedStoreId(request: { requested_origin: string; requested_base_url?: string | null }): string {
  return String(request.requested_base_url || request.requested_origin);
}

/**
 * WooCommerce and WHMCS: one site per workspace (instance 'default'), so
 * connecting another one takes the place of the first. OpenCart: one
 * installation PER STORE — a multi-store shop connecting two stores to one
 * workspace must get two installations, two secrets and two connections.
 */
function installationKeyOf(descriptor: ProviderDescriptor, storeId: string): string {
  return descriptor.providerType === 'opencart' ? `store:${createHash('sha256').update(storeId).digest('hex').slice(0, 24)}` : 'default';
}

/** What approving a request does in one workspace, for the page to say before anyone presses the button. */
export interface PairingTarget {
  /** Why the plugin cannot be connected there now (shared/plugins/errorCodes.ts); null when it can. */
  blocked: string | null;
  /** The connected store this one takes the place of. */
  replaces: { name: string | null; url: string } | null;
  /** This very store is, or was, connected there: what the assistant may use stays as it was set. */
  reconnects: boolean;
}

async function pairingTargetOf(
  config: ServerConfig,
  workspaceId: string,
  request: { provider_type: string; requested_origin: string; requested_base_url?: string | null },
): Promise<PairingTarget> {
  const descriptor = getProviderDescriptor(String(request.provider_type ?? 'woocommerce'));
  if (!descriptor) throw new PairingError('invalid_provider', 'unknown provider');
  const storeId = claimedStoreId(request);
  const [availability, { data, error }] = await Promise.all([
    resolvePluginAvailability(config, workspaceId, descriptor.pluginId),
    getServiceClient(config)
      .from('commerce_connections')
      .select('store_id, store_name, revoked_at')
      .eq('workspace_id', workspaceId)
      .eq('provider_type', descriptor.providerType),
  ]);
  if (error) throw new Error(`commerce connection read failed: ${error.message}`);
  const stores = (data ?? []) as Array<{ store_id: string; store_name: string | null; revoked_at: string | null }>;
  const onlyOne = installationKeyOf(descriptor, storeId) === 'default';
  const replaced = onlyOne ? stores.find((store) => !store.revoked_at && store.store_id !== storeId) : undefined;
  return {
    blocked: availability.ok === false ? availability.reason : null,
    replaces: replaced ? { name: replaced.store_name ?? null, url: replaced.store_id } : null,
    reconnects: stores.some((store) => store.store_id === storeId),
  };
}

export async function describePairingTarget(config: ServerConfig, state: string, workspaceId: string): Promise<PairingTarget | null> {
  const { data, error } = await getServiceClient(config)
    .from('commerce_pairing_requests')
    .select('provider_type, requested_origin, requested_base_url')
    .eq('state', state)
    .maybeSingle();
  if (error) throw new Error(`pairing lookup failed: ${error.message}`);
  return data ? pairingTargetOf(config, workspaceId, data) : null;
}

const PERMISSION_KEYS = ['products', 'prices', 'stock', 'orders', 'order_status', 'tracking', 'customer_history', 'reviews'] as const;

/** Only known keys, only booleans — the consent screen's body is user input. */
export function sanitizePermissions(raw: Record<string, unknown> | null | undefined): Record<string, boolean> {
  const out: Record<string, boolean> = {};
  for (const key of PERMISSION_KEYS) if (typeof raw?.[key] === 'boolean') out[key] = raw[key] as boolean;
  return out;
}

/** Step 2 — an authenticated, authorized Web Yar user approves the pairing for a workspace. */
export async function approvePairingRequest(
  config: ServerConfig,
  input: { state: string; workspaceId: string; userId: string; permissions: Record<string, boolean> },
): Promise<{ redirectUrl: string; replaces: PairingTarget['replaces'] }> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('commerce_pairing_requests')
    .select('id, redirect_uri, expires_at, consumed_at, provider_type, requested_origin, requested_base_url')
    .eq('state', input.state)
    .maybeSingle();
  if (error) throw new Error(`pairing lookup failed: ${error.message}`);
  if (!data) throw new PairingError('not_found', 'pairing request not found');
  if (data.consumed_at) throw new PairingError('already_used', 'this pairing request was already completed');
  if (new Date(data.expires_at).getTime() < Date.now()) throw new PairingError('expired', 'pairing request expired');
  // Refused here, on the page, rather than after the shop's admin was told it is connected.
  const target = await pairingTargetOf(config, input.workspaceId, data);
  if (target.blocked) throw new PairingUnavailableError(target.blocked);

  const authorizationCode = base64url(randomBytes(32));
  const codeHash = createHash('sha256').update(authorizationCode).digest('hex');

  const { error: updateError } = await sb
    .from('commerce_pairing_requests')
    .update({
      workspace_id: input.workspaceId,
      authorized_by: input.userId,
      authorization_code_hash: codeHash,
      authorized_at: new Date().toISOString(),
      permissions: sanitizePermissions(input.permissions),
    })
    .eq('state', input.state)
    .is('consumed_at', null); // never re-authorize an already-consumed request
  if (updateError) throw new Error(`pairing approve failed: ${updateError.message}`);

  await writeCommerceAudit(config, {
    workspaceId: input.workspaceId,
    userId: input.userId,
    action: 'commerce.pairing.approved',
    entityType: 'commerce_pairing',
    entityId: data.id,
  });

  const redirect = new URL(data.redirect_uri);
  redirect.searchParams.set('code', authorizationCode);
  redirect.searchParams.set('state', input.state);
  return { redirectUrl: redirect.toString(), replaces: target.replaces };
}

export interface ExchangeResult {
  installationId: string;
  connectionId: string;
  installationSecret: string;
  workspaceId: string;
  storeId: string;
  protocolVersion: string;
  providerType: string;
  /** False for a live-queried provider (WHMCS): no catalogue sync is queued. */
  usesCatalogIndex: boolean;
}

/**
 * One store (provider, store_id) has one active connection across all
 * workspaces (148_commerce_platform.sql, commerce_connections_store_unique).
 * Nothing in pairing proves the caller controls the store: the register call
 * is public and the consent happens in the approver's own workspace. So
 * anyone could pair a shop's URL first, and the real owner's pairing then hit
 * the unique index (a 500), for good.
 *
 * A claim counts once it is PROVEN: a signed handshake with the store
 * succeeded (`last_success_at`), which only a store holding that
 * installation's secret can answer (the plugins check the signature on
 * /health). The proof is of that one pairing: the exchange starts every
 * connection without it, a store paired again included. When a pairing
 * reaches the exchange:
 *   - another workspace's proven claim on the store refuses it, as a clear
 *     `store_already_connected` instead of the 500;
 *   - another workspace's unproven claim is revoked (and its secret), so the
 *     store's real owner always gets through. A squatter can at most undo a
 *     pairing in the seconds before its first handshake (the first with its
 *     key: pairing again starts over); the owner's retry then wins and, once
 *     proven, stays.
 * The released plugins see no change: the exchange answers as before.
 */
export async function clearUnprovenStoreClaims(
  config: ServerConfig,
  input: { providerType: string; storeId: string; workspaceId: string },
): Promise<{ revoked: string[] }> {
  const sb = getServiceClient(config);
  const { data: holders, error } = await sb
    .from('commerce_connections')
    .select('id, workspace_id, installation_id, last_success_at, revoked_at')
    .eq('provider_type', input.providerType)
    .eq('store_id', input.storeId);
  if (error) throw new Error(`store claim lookup failed: ${error.message}`);

  const revoked: string[] = [];
  for (const holder of (holders ?? []) as StoreClaim[]) {
    // The workspace's own connection is the one this pairing updates.
    if (holder.workspace_id === input.workspaceId) continue;
    if (holder.revoked_at) {
      // Its key goes last: while that is on file, what the claim left was not all taken away.
      if (await hasInstallationSecret(config, holder.installation_id)) await clearClaimRemains(config, holder);
      continue;
    }
    if (holder.last_success_at) {
      throw new PairingError('store_already_connected', 'this store is connected to another workspace; disconnect it there first');
    }
    // Compare-and-set: a handshake that proves the claim meanwhile keeps it.
    const { data: lifted, error: liftError } = await sb
      .from('commerce_connections')
      .update({ revoked_at: new Date().toISOString(), health: 'disconnected', catalog_ready: false })
      .eq('id', holder.id)
      .is('revoked_at', null)
      .is('last_success_at', null)
      .select('id');
    if (liftError) throw new Error(`store claim revoke failed: ${liftError.message}`);
    if (!(lifted ?? []).length) {
      throw new PairingError('store_already_connected', 'this store is connected to another workspace; disconnect it there first');
    }
    revoked.push(holder.id);
    await clearClaimRemains(config, holder);
  }
  return { revoked };
}

interface StoreClaim {
  id: string;
  workspace_id: string;
  installation_id: string;
  last_success_at: string | null;
  revoked_at: string | null;
}

/** What a revoked claim leaves behind. Cut off before the key is gone, it is done again when the shop asks again. */
async function clearClaimRemains(config: ServerConfig, claim: StoreClaim): Promise<void> {
  publishCacheInvalidation([`widget:${claim.workspace_id}`]);
  await dropStoreData(config, { workspaceId: claim.workspace_id, connectionId: claim.id });
  await setInstallationStatus(config, claim.installation_id, 'uninstalled');
  await revokeInstallationSecrets(config, claim.installation_id);
  await writeCommerceAudit(config, {
    workspaceId: claim.workspace_id,
    userId: null,
    action: 'commerce.connection.unproven_claim_revoked',
    entityType: 'commerce_connection',
    entityId: claim.id,
  });
}

/**
 * What the assistant may use of a store connected for the first time. A
 * provider with its own permission model (WHMCS) starts from its defaults.
 * Otherwise the owner's consent-screen choice, when one was made; otherwise
 * the column default. The same store connected again keeps what was set.
 */
function firstPermissionsOf(descriptor: ProviderDescriptor, chosen: unknown): { permissions?: Record<string, boolean> } {
  if (descriptor.defaultPermissions) return { permissions: descriptor.defaultPermissions };
  return chosen && typeof chosen === 'object' && Object.keys(chosen).length ? { permissions: chosen as Record<string, boolean> } : {};
}

/** Step 3 — server-to-server code exchange using the PKCE verifier. */
export async function exchangePairingCode(
  config: ServerConfig,
  input: { state: string; code: string; codeVerifier: string },
): Promise<ExchangeResult> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('commerce_pairing_requests')
    .select('*')
    .eq('state', input.state)
    .maybeSingle();
  if (error) throw new Error(`pairing lookup failed: ${error.message}`);
  if (!data) throw new PairingError('not_found', 'pairing request not found');
  if (data.consumed_at) throw new PairingError('already_used', 'authorization code already used');
  const descriptor = getProviderDescriptor(String(data.provider_type ?? 'woocommerce'));
  if (!descriptor) throw new PairingError('invalid_provider', 'unknown provider');
  if (!data.authorized_at || !data.workspace_id || !data.authorized_by) {
    throw new PairingError('not_authorized', 'pairing was not approved');
  }
  if (new Date(data.expires_at).getTime() < Date.now()) throw new PairingError('expired', 'authorization code expired');
  if (Date.now() - new Date(data.authorized_at).getTime() > AUTHORIZATION_CODE_TTL_MS) {
    throw new PairingError('expired', 'authorization code expired');
  }

  const codeHash = createHash('sha256').update(input.code).digest('hex');
  if (codeHash !== data.authorization_code_hash) throw new PairingError('invalid_code', 'invalid authorization code');

  const computedChallenge = sha256Base64Url(input.codeVerifier);
  if (computedChallenge !== data.code_challenge) throw new PairingError('invalid_verifier', 'PKCE verification failed');

  // The store this pairing claims, checked before the code is consumed: a
  // store another workspace holds and has proven is refused here, and a claim
  // nobody ever proved is lifted.
  const storeId = claimedStoreId(data);
  await clearUnprovenStoreClaims(config, {
    providerType: descriptor.providerType,
    storeId,
    workspaceId: String(data.workspace_id),
  });

  // Single-use: consume atomically before creating anything. A concurrent
  // duplicate exchange loses this race and gets already_used.
  const { data: consumed, error: consumeError } = await sb
    .from('commerce_pairing_requests')
    .update({ consumed_at: new Date().toISOString() })
    .eq('id', data.id)
    .is('consumed_at', null)
    .select('id')
    .maybeSingle();
  if (consumeError) throw new Error(`pairing consume failed: ${consumeError.message}`);
  if (!consumed) throw new PairingError('already_used', 'authorization code already used');

  const install = () => installPlugin(config, data.workspace_id, descriptor.pluginId, data.authorized_by, installationKeyOf(descriptor, storeId));
  let installation = await install();
  // The connection this installation already has, working or not.
  const { data: previous, error: previousError } = await sb
    .from('commerce_connections')
    .select('id, store_id, revoked_at')
    .eq('workspace_id', data.workspace_id)
    .eq('installation_id', installation.id)
    .maybeSingle();
  if (previousError) throw new Error(`commerce connection read failed: ${previousError.message}`);
  const sameStore = previous?.store_id === storeId;
  if (previous && !sameStore) {
    // An installation is of one store. When the workspace pairs another one,
    // the former store's installation ends here with everything that belongs
    // to it (connectionData.ts). Product and customer numbers are small and
    // mean something else in the next shop. The contacts name a customer by
    // installation id and number, so the next store needs an id of its own;
    // and a sync or a handshake still busy with the former store has nothing
    // left to write to. The record of the assistant's calls stays.
    await deleteInstallation(config, { workspaceId: data.workspace_id, installationId: installation.id });
    installation = await install();
  }
  if (sameStore) {
    // Kept with its connection, and its next sync starts afresh: a job waiting
    // for its next try would keep that sync from being queued, and a run that
    // was cut off may have left its place in the middle of the catalogue. What
    // a disconnect could not delete goes now, before the store is a live one
    // again (sync.ts, pruneLeftProducts).
    const before = { workspaceId: data.workspace_id, connectionId: previous.id };
    await deleteSyncJobs(config, before);
    await (previous.revoked_at ? deleteCatalogueCopy : resetSyncCursor)(config, before);
  }
  const installationSecret = base64url(randomBytes(32));
  await storeInstallationSecret(config, installation.id, installationSecret);

  // Which build of the plugin is pairing (pluginDialect.ts): its callback URL
  // names its module code. Every later call to the store uses that dialect;
  // the handshake then records the protocol the store itself reports.
  const protocolVersion = dialectFromRedirectUri(String(data.redirect_uri ?? '')).protocol;
  const { data: connectionRow, error: connError } = await sb
    .from('commerce_connections')
    .upsert(
      {
        workspace_id: data.workspace_id,
        installation_id: installation.id,
        provider_type: descriptor.providerType,
        store_id: storeId,
        approved_origin: data.requested_origin,
        protocol_version: protocolVersion,
        capabilities: [],
        health: 'reconnecting',
        // A new key: whatever was proven with the last one says nothing about this one.
        rotated_at: new Date().toISOString(),
        catalog_ready: false,
        revoked_at: null,
        // Nothing has been heard from the store under this credential yet:
        // the handshake that follows proves it (clearUnprovenStoreClaims).
        last_seen_at: null,
        last_success_at: null,
        last_error_code: null,
        last_error_at: null,
        ...(descriptor.providerType === 'opencart' ? { external_store_id: data.external_store_id, platform_version: data.platform_version ?? null } : {}),
        ...(sameStore ? {} : firstPermissionsOf(descriptor, data.permissions)),
      },
      { onConflict: 'installation_id' },
    )
    .select('id')
    .single();
  if (connError) throw new Error(`connection create failed: ${connError.message}`);
  // A (re)paired connection starts with no capabilities: the widget's
  // track-order row (configSnapshot.ts getStoreOrders) reads it afresh.
  publishCacheInvalidation([`widget:${data.workspace_id}`]);

  await writeCommerceAudit(config, {
    workspaceId: data.workspace_id,
    userId: data.authorized_by,
    action: 'commerce.pairing.exchanged',
    entityType: 'commerce_connection',
    entityId: installation.id,
    newValue: { store_id: storeId, ...(previous && !sameStore ? { replaced_store_id: previous.store_id } : {}) },
  });

  return {
    installationId: installation.id,
    connectionId: connectionRow.id,
    installationSecret,
    workspaceId: data.workspace_id,
    storeId,
    protocolVersion,
    providerType: descriptor.providerType,
    usesCatalogIndex: descriptor.usesCatalogIndex,
  };
}

interface CheckedConnection {
  id: string;
  installation_id: string;
  approved_origin: string;
  store_id: string;
  provider_type: string | null;
  workspace_id: string;
  revoked_at: string | null;
  health: string;
  external_store_id: string | null;
  platform_version: string | null;
  protocol_version: string | null;
  rotated_at: string | null;
}

/** How long after our answer to the exchange the store is asked, and then again while it refuses. */
const FIRST_CHECK_DELAYS_MS = [500, 3_000, 10_000] as const;

/**
 * The first look at a store that has just been connected. The store gets its
 * key with our answer to the exchange and keeps it a moment after that; asked
 * too early it does not know us yet. Such a refusal is not written down but
 * asked about again: a directly queried store is not checked on a schedule,
 * and it would stay "needs attention" from the first minute. Until the last
 * try the connection reads `reconnecting`.
 */
export async function firstStoreCheck(
  config: ServerConfig,
  connectionId: string,
  delaysMs: readonly number[] = FIRST_CHECK_DELAYS_MS,
): Promise<void> {
  for (const [index, delay] of delaysMs.entries()) {
    await new Promise((resolve) => setTimeout(resolve, delay));
    const check = await runCapabilityHandshake(config, connectionId, { keepFailure: index === delaysMs.length - 1 });
    if (!check || (check.health !== 'authentication_error' && check.health !== 'offline')) return;
  }
}

/** However many answers of a store are not its own, it is asked itself once in ten minutes. */
const rechecks = new TokenBucketLimiter({ capacity: 1, refillPerSecond: 1 / 600, maxKeys: 5_000 });

/**
 * Something else answered the assistant in the store's place
 * (isForeignAnswer). A firewall may have refused the visitor's words alone, so
 * the store is not judged by that answer but asked itself, as patiently as
 * after a pairing: a check carries nobody's words.
 */
export function recheckStore(config: ServerConfig, connectionId: string): void {
  if (rechecks.take(connectionId)) void firstStoreCheck(config, connectionId).catch(() => {});
}

/**
 * Runs the capability handshake and writes what it found to the connection.
 * Called right after the exchange (`firstStoreCheck`), by "Check connection"
 * on either side, and periodically by the sync worker's heartbeat
 * reconciliation. Never throws: a failed handshake just leaves the connection
 * in a non-connected health state for the next attempt, unless `keepFailure`
 * is false: then the row stays as it was. Null: there is no such live
 * connection.
 */
export async function runCapabilityHandshake(
  config: ServerConfig,
  connectionId: string,
  opts: { workspaceId?: string; keepFailure?: boolean } = {},
): Promise<StoreCheck | null> {
  const sb = getServiceClient(config);
  let query = sb
    .from('commerce_connections')
    .select('id, installation_id, approved_origin, store_id, provider_type, workspace_id, revoked_at, health, external_store_id, platform_version, protocol_version, rotated_at')
    .eq('id', connectionId);
  // A dashboard caller names the workspace it is authorized for; the handshake
  // must then only ever touch that workspace's own connection.
  if (opts.workspaceId) query = query.eq('workspace_id', opts.workspaceId);
  const { data, error } = await query.maybeSingle();
  const connection = data as CheckedConnection | null;
  if (error || !connection || connection.revoked_at) return null;
  const descriptor = getProviderDescriptor(String(connection.provider_type ?? 'woocommerce'));
  if (!descriptor) return null;

  const keepFailure = opts.keepFailure !== false;
  const check = descriptor.providerType === 'opencart'
    ? await checkOpenCartStore(config, connection, keepFailure)
    : await checkStore(config, descriptor, connection, keepFailure);
  // A store whose health this handshake changed may gain or lose the
  // widget's track-order row (configSnapshot.ts getStoreOrders): drop that
  // answer now. An unchanged health (every periodic heartbeat) publishes
  // nothing.
  if (descriptor.family === 'store' && check.health !== connection.health) publishCacheInvalidation([`widget:${connection.workspace_id}`]);
  return check;
}

async function checkStore(
  config: ServerConfig,
  descriptor: ProviderDescriptor,
  connection: CheckedConnection,
  keepFailure: boolean,
): Promise<StoreCheck> {
  try {
    const secret = await readInstallationSecret(config, connection.installation_id);
    if (!secret) throw new CommerceError('commerce_permission_denied', 'no installation credential on file');

    const handshake = await descriptor.handshake(
      {
        origin: connection.approved_origin,
        baseUrl: String(connection.store_id || connection.approved_origin),
        installationId: connection.installation_id,
        secret,
        protocolVersion: connection.protocol_version ?? null,
      },
      {
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        installationId: connection.installation_id,
        capabilities: [],
        correlationId: `handshake-${connection.id}`,
        deadlineAt: Date.now() + 8000,
      },
    );

    const check: StoreCheck = !isKnownProtocolVersion(handshake.protocolVersion)
      ? { health: 'protocol_mismatch', error: 'protocol_mismatch' }
      : handshake.schemaOk === false ? { health: 'degraded', error: 'schema_unsupported' } : { health: 'connected', error: null };
    const now = new Date().toISOString();
    const providerFields = descriptor.usesCatalogIndex
      ? {
          woocommerce_version: handshake.woocommerceVersion ?? null,
          wordpress_version: handshake.wordpressVersion ?? null,
          hpos_enabled: handshake.hposEnabled ?? null,
          // NEVER raised here. `commerce_connections.catalog_ready` means "Web
          // Yar's own product index is usable", which only a completed sync can
          // establish (sync.ts). The handshake field of the same name is the
          // STORE answering a different question — "can I serve my catalogue?" —
          // and the connector plugin answers it with a constant true. Copying it
          // across raised the flag at pairing time, before a single product had
          // been indexed, so the `catalog_syncing` guard in gateway.ts and the
          // AI runner never fired and the assistant answered from an empty index
          // as though the catalogue were complete.
          //
          // The reverse still applies: a store that reports it CANNOT serve its
          // catalogue invalidates whatever we indexed from it, so that lowers
          // the flag immediately.
          ...(handshake.catalogReady === false ? { catalog_ready: false } : {}),
        }
      : { platform_version: handshake.platformVersion };
    await writeConnectionState(config, connection, {
      connector_version: handshake.connectorVersion,
      capabilities: handshake.capabilities,
      protocol_version: handshake.protocolVersion,
      last_seen_at: now,
      // An answer in no protocol of ours does not show that the store holds
      // this installation's secret (clearUnprovenStoreClaims).
      ...(check.health === 'protocol_mismatch' ? {} : { last_success_at: now }),
      ...(handshake.storeName !== undefined ? { store_name: handshake.storeName } : {}),
      ...providerFields,
      ...stateFields(check, now),
    });
    return check;
  } catch (err) {
    const check = failedCheck(err);
    if (keepFailure) await writeConnectionState(config, connection, stateFields(check, new Date().toISOString()));
    return check;
  }
}

/**
 * OpenCart handshake — the extension's signed `health`. Run at pairing and by
 * the (rate-limited) "check connection" action only; OpenCart connections are
 * never polled in the background. Also the clone guard: a store that now
 * reports a different base URL or store id than the one paired is marked
 * `stale_origin` and must be reconnected.
 */
async function checkOpenCartStore(config: ServerConfig, connection: CheckedConnection, keepFailure: boolean): Promise<StoreCheck> {
  const now = new Date().toISOString();
  try {
    const secret = await readInstallationSecret(config, connection.installation_id);
    if (!secret) throw new CommerceError('commerce_permission_denied', 'no installation credential on file');
    const tryVersion = async (platformVersion: string | null) => new OpenCartConnector({
      origin: connection.approved_origin,
      storeUrl: connection.store_id,
      externalStoreId: String(connection.external_store_id ?? '0'),
      installationId: connection.installation_id,
      secret,
      platformVersion,
      protocolVersion: connection.protocol_version ?? null,
    }).negotiateCapabilities({
      workspaceId: connection.workspace_id,
      connectionId: connection.id,
      installationId: connection.installation_id,
      capabilities: [],
      correlationId: `handshake-${connection.id}`,
      deadlineAt: Date.now() + 8000,
    });
    let handshake;
    try {
      handshake = await tryVersion(connection.platform_version);
    } catch (err) {
      // Unknown or changed major version: the other route shape, once.
      if (!(err instanceof CommerceError) || err.code !== 'commerce_invalid_response') throw err;
      handshake = await tryVersion(/^3\./.test(String(connection.platform_version ?? '')) ? '4.1' : '3.0').catch((other: unknown) => {
        // The shop does not know that one: what counts is its answer at the first.
        throw other instanceof StoreAnswerError && other.status === 404 ? err : other;
      });
    }

    const sameStore = handshake.storeId === String(connection.external_store_id ?? '')
      && !!handshake.storeUrl && normalizeBase(handshake.storeUrl) === normalizeBase(connection.store_id);
    const check: StoreCheck = !isKnownProtocolVersion(handshake.protocolVersion)
      ? { health: 'protocol_mismatch', error: 'protocol_mismatch' }
      : sameStore ? { health: 'connected', error: null } : { health: 'stale_origin', error: 'store_stale_origin' };
    await writeConnectionState(config, connection, {
      connector_version: handshake.connectorVersion,
      platform_version: handshake.platformVersion,
      capabilities: handshake.capabilities,
      protocol_version: handshake.protocolVersion,
      last_seen_at: now,
      ...(check.health === 'protocol_mismatch' ? {} : { last_success_at: now }),
      last_health_check_at: now,
      ...stateFields(check, now),
    });

    // An older extension that can update itself is asked to (in the
    // background; the store checks the signed release on its own).
    if (check.health === 'connected' && handshake.capabilities.includes('connector.update') && isOlderConnector(handshake.connectorVersion) && claimUpdateNudge(connection.installation_id)) {
      void requestOpenCartUpdate(config, connection, secret, handshake.platformVersion ?? connection.platform_version);
    }
    return check;
  } catch (err) {
    const check = failedCheck(err);
    if (keepFailure) await writeConnectionState(config, connection, { ...stateFields(check, now), last_health_check_at: now });
    return check;
  }
}

async function requestOpenCartUpdate(
  config: ServerConfig,
  connection: CheckedConnection,
  secret: string,
  platformVersion: string | null,
): Promise<void> {
  try {
    const result = await new OpenCartConnector({
      origin: connection.approved_origin,
      storeUrl: connection.store_id,
      externalStoreId: String(connection.external_store_id ?? '0'),
      installationId: connection.installation_id,
      secret,
      platformVersion,
      protocolVersion: connection.protocol_version ?? null,
    }).requestSelfUpdate({
      workspaceId: connection.workspace_id,
      connectionId: connection.id,
      installationId: connection.installation_id,
      capabilities: [],
      correlationId: `update-${connection.id}`,
      deadlineAt: Date.now() + 45_000,
    });
    if (result.status === 'updated' && result.to) {
      await writeConnectionState(config, connection, { connector_version: result.to });
    }
  } catch {
    // The next handshake (or the store's own admin-visit check) tries again.
  }
}

function normalizeBase(url: string): string {
  try {
    const u = new URL(url);
    return `${u.origin}${u.pathname.endsWith('/') ? u.pathname : `${u.pathname}/`}`.toLowerCase();
  } catch {
    return url;
  }
}
