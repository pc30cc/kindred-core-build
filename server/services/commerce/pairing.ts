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
import { installPlugin, setInstallationStatus } from '../plugins/state.js';
import { revokeInstallationSecrets, storeInstallationSecret } from './credentials.js';
import { getProviderDescriptor, isKnownProvider } from './connectors/registry.js';
import { OpenCartConnector, claimUpdateNudge, isOlderConnector } from './connectors/opencart.js';
import { writeCommerceAudit } from './audit.js';
import { dialectFromRedirectUri, isKnownProtocolVersion } from './pluginDialect.js';
import { publishCacheInvalidation } from '../../lib/cacheBus.js';

const PAIRING_TTL_MS = 10 * 60 * 1000;
const AUTHORIZATION_CODE_TTL_MS = 5 * 60 * 1000;

export class PairingError extends Error {
  constructor(readonly code: string, message: string) {
    super(message);
    this.name = 'PairingError';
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
  storeUrl?: string | null;
  expiresAt: string;
  expired: boolean;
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
    storeUrl: (data as { requested_base_url?: string | null }).requested_base_url ?? null,
    expiresAt: data.expires_at,
    expired: new Date(data.expires_at).getTime() < Date.now() || !!data.consumed_at,
    alreadyAuthorized: !!data.authorized_at,
  };
}

const PERMISSION_KEYS = ['products', 'prices', 'stock', 'orders', 'order_status', 'tracking', 'customer_history', 'coupons', 'reviews'] as const;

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
): Promise<{ redirectUrl: string }> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('commerce_pairing_requests')
    .select('state, redirect_uri, expires_at, consumed_at, authorized_at')
    .eq('state', input.state)
    .maybeSingle();
  if (error) throw new Error(`pairing lookup failed: ${error.message}`);
  if (!data) throw new PairingError('not_found', 'pairing request not found');
  if (data.consumed_at) throw new PairingError('already_used', 'this pairing request was already completed');
  if (new Date(data.expires_at).getTime() < Date.now()) throw new PairingError('expired', 'pairing request expired');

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
    entityId: input.state,
  });

  const redirect = new URL(data.redirect_uri);
  redirect.searchParams.set('code', authorizationCode);
  redirect.searchParams.set('state', input.state);
  return { redirectUrl: redirect.toString() };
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
 *     pairing in the seconds before its first handshake; the owner's retry
 *     then wins and, once proven, stays.
 * The released plugins see no change: the exchange answers as before.
 */
export async function clearUnprovenStoreClaims(
  config: ServerConfig,
  input: { providerType: string; storeId: string; workspaceId: string },
): Promise<{ revoked: string[] }> {
  const sb = getServiceClient(config);
  const { data: holders, error } = await sb
    .from('commerce_connections')
    .select('id, workspace_id, installation_id, last_success_at')
    .eq('provider_type', input.providerType)
    .eq('store_id', input.storeId)
    .is('revoked_at', null);
  if (error) throw new Error(`store claim lookup failed: ${error.message}`);

  const revoked: string[] = [];
  for (const holder of (holders ?? []) as Array<{ id: string; workspace_id: string; installation_id: string; last_success_at: string | null }>) {
    // The workspace's own connection is the one this pairing updates.
    if (holder.workspace_id === input.workspaceId) continue;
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
    publishCacheInvalidation([`widget:${holder.workspace_id}`]);
    await revokeInstallationSecrets(config, holder.installation_id);
    await setInstallationStatus(config, holder.installation_id, 'uninstalled');
    await sb.from('commerce_sync_jobs').delete().eq('connection_id', holder.id).in('status', ['queued', 'running']);
    await writeCommerceAudit(config, {
      workspaceId: holder.workspace_id,
      userId: null,
      action: 'commerce.connection.unproven_claim_revoked',
      entityType: 'commerce_connection',
      entityId: holder.id,
    });
  }
  return { revoked };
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

  // The store this pairing claims (see storeId below), checked before the
  // code is consumed: a store another workspace holds and has proven is
  // refused here, and a claim nobody ever proved is lifted.
  const claimedStoreId = String(data.requested_base_url || data.requested_origin);
  await clearUnprovenStoreClaims(config, {
    providerType: descriptor.providerType,
    storeId: claimedStoreId,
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

  // WooCommerce: one site per workspace installation (instance 'default').
  // OpenCart: one installation PER STORE — a multi-store shop connecting two
  // stores to one workspace must get two installations, two secrets and two
  // connections, or the second pairing would silently take over the first.
  const instanceKey = descriptor.providerType === 'opencart'
    ? `store:${createHash('sha256').update(String(data.requested_base_url ?? data.requested_origin)).digest('hex').slice(0, 24)}`
    : 'default';
  const install = () => installPlugin(config, data.workspace_id, descriptor.pluginId, data.authorized_by, instanceKey);
  let installation = await install();

  // An installation is of one store. When the workspace pairs another one, the
  // former store's installation ends here with everything that belongs to it
  // (foreign keys, ON DELETE CASCADE): the connection, its product index, sync
  // position and jobs, recorded deletions, signed-in customers. Product and
  // customer numbers are small and mean something else in the next shop. The
  // contacts name a customer by installation id and number, so the next store
  // needs an id of its own; and a sync or a handshake still busy with the
  // former store has nothing left to write to. The record of the assistant's
  // calls stays. The same store paired again keeps its installation and its
  // connection.
  const { data: formerStore, error: formerStoreError } = await sb
    .from('commerce_connections')
    .select('id')
    .eq('installation_id', installation.id)
    .neq('store_id', claimedStoreId)
    .maybeSingle();
  if (formerStoreError) throw new Error(`former store lookup failed: ${formerStoreError.message}`);
  if (formerStore) {
    const { error: endError } = await sb
      .from('workspace_plugin_installations')
      .delete()
      .eq('id', installation.id)
      .eq('workspace_id', data.workspace_id);
    if (endError) throw new Error(`former store removal failed: ${endError.message}`);
    installation = await install();
  }

  const installationSecret = base64url(randomBytes(32));
  await storeInstallationSecret(config, installation.id, installationSecret, 'live');

  // One store (address) = one active connection. store_id is the base URL the
  // store named, which is on — and re-checked against — the approved origin,
  // or that origin itself: stable, unique per site, and no plugin-side
  // identifier is generated. It keeps two shops in two folders of one host
  // apart, as it does two OpenCart stores of one install (with the numeric
  // OpenCart store id alongside).
  const storeId = claimedStoreId;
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
        catalog_ready: false,
        revoked_at: null,
        // Nothing has been heard from the store under this credential yet:
        // the handshake that follows proves it (clearUnprovenStoreClaims).
        last_seen_at: null,
        last_success_at: null,
        last_error_code: null,
        last_error_at: null,
        ...(descriptor.providerType === 'opencart' ? { external_store_id: data.external_store_id, platform_version: data.platform_version ?? null } : {}),
        // A provider with its own permission model (WHMCS) starts from its
        // defaults. Otherwise the owner's consent-screen choice, when one was
        // made; otherwise the column default.
        ...(descriptor.defaultPermissions
          ? { permissions: descriptor.defaultPermissions }
          : data.permissions && typeof data.permissions === 'object' && Object.keys(data.permissions).length
            ? { permissions: data.permissions }
            : {}),
      },
      { onConflict: 'installation_id' },
    )
    .select('id')
    .single();
  if (connError) throw new Error(`connection create failed: ${connError.message}`);
  // A store paired again keeps its connection row, and with it the place of a
  // catalogue walk that its disconnection cut short: the first sync of this
  // pairing starts from page 1. Not worth failing a pairing over: the next
  // full sync reads every page anyway.
  const { error: cursorError } = await sb.from('commerce_sync_cursors').delete().eq('connection_id', connectionRow.id);
  if (cursorError) console.warn('[commerce.pairing] old sync cursor kept', { connectionId: connectionRow.id, error: cursorError.message });
  // A (re)paired connection starts with no capabilities: the widget's
  // track-order row (configSnapshot.ts getStoreOrders) reads it afresh.
  publishCacheInvalidation([`widget:${data.workspace_id}`]);

  await writeCommerceAudit(config, {
    workspaceId: data.workspace_id,
    userId: data.authorized_by,
    action: 'commerce.pairing.exchanged',
    entityType: 'commerce_connection',
    entityId: installation.id,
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

/**
 * Runs the capability handshake and flips the connection to a usable state.
 * Called once right after exchange, and periodically by the sync worker's
 * heartbeat reconciliation. Never throws — a failed handshake just leaves
 * the connection in a non-connected health state for the next attempt.
 * Answers the health it recorded; null when there was no live connection to
 * check (unknown, another workspace's, or disconnected).
 */
export async function runCapabilityHandshake(
  config: ServerConfig,
  connectionId: string,
  opts: { workspaceId?: string } = {},
): Promise<string | null> {
  const sb = getServiceClient(config);
  let query = sb
    .from('commerce_connections')
    .select('id, installation_id, approved_origin, store_id, provider_type, workspace_id, revoked_at, health, external_store_id, platform_version, protocol_version')
    .eq('id', connectionId);
  // A dashboard caller names the workspace it is authorized for; the handshake
  // must then only ever touch that workspace's own connection.
  if (opts.workspaceId) query = query.eq('workspace_id', opts.workspaceId);
  const { data: connection, error } = await query.maybeSingle();
  if (error || !connection || connection.revoked_at) return null;
  // A store whose health this handshake changed may gain or lose the
  // widget's track-order row (configSnapshot.ts getStoreOrders): drop that
  // answer now. An unchanged health (every periodic heartbeat) publishes
  // nothing.
  const healthWritten = (health: string, family: string | undefined) => {
    if (family === 'store' && health !== connection.health) publishCacheInvalidation([`widget:${connection.workspace_id}`]);
  };
  if (connection.provider_type === 'opencart') {
    const health = await runOpenCartHandshake(config, connection as Parameters<typeof runOpenCartHandshake>[1]);
    healthWritten(health, 'store');
    return health;
  }

  const descriptor = getProviderDescriptor(String(connection.provider_type ?? 'woocommerce'));
  if (!descriptor) return null;

  try {
    const { readInstallationSecret } = await import('./credentials.js');
    const secret = await readInstallationSecret(config, connection.installation_id);
    if (!secret) {
      await writeHandshake(sb, connectionId, { health: 'authentication_error' });
      healthWritten('authentication_error', descriptor.family);
      return 'authentication_error';
    }

    const handshake = await descriptor.handshake(
      {
        origin: connection.approved_origin,
        baseUrl: String(connection.store_id || connection.approved_origin),
        installationId: connection.installation_id,
        secret,
        protocolVersion: (connection as { protocol_version?: string | null }).protocol_version ?? null,
      },
      {
        workspaceId: connection.workspace_id,
        connectionId: connection.id,
        installationId: connection.installation_id,
        capabilities: [],
        correlationId: `handshake-${connectionId}`,
        deadlineAt: Date.now() + 8000,
      },
    );

    const health = !isKnownProtocolVersion(handshake.protocolVersion)
      ? 'protocol_mismatch'
      : handshake.schemaOk === false ? 'degraded' : 'connected';
    const now = new Date().toISOString();
    const common = {
      connector_version: handshake.connectorVersion,
      capabilities: handshake.capabilities,
      protocol_version: handshake.protocolVersion,
      health,
      last_seen_at: now,
      // An answer in no protocol of ours does not show that the store holds
      // this installation's secret (clearUnprovenStoreClaims).
      ...(health === 'protocol_mismatch' ? {} : { last_success_at: now }),
      ...(handshake.storeName !== undefined ? { store_name: handshake.storeName } : {}),
      ...(health === 'connected'
        ? { last_error_code: null, last_error_at: null }
        : handshake.schemaOk === false ? { last_error_code: 'schema_unsupported', last_error_at: now } : {}),
    };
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
    await writeHandshake(sb, connectionId, { ...common, ...providerFields });
    healthWritten(health, descriptor.family);
    return health;
  } catch (err) {
    const code = err instanceof CommerceError ? err.code : 'commerce_live_unavailable';
    // A billing connection that is refused outright has a credential
    // problem, not an outage; the store family keeps its original
    // `offline` so nothing about WooCommerce health reporting changes.
    const health = descriptor.family === 'billing' && code === 'commerce_permission_denied' ? 'authentication_error' : 'offline';
    await writeHandshake(sb, connectionId, { health, last_error_code: code, last_error_at: new Date().toISOString() });
    healthWritten(health, descriptor.family);
    return health;
  }
}

/** What a handshake saw. A connection that was ended while it ran stays as it was ended. */
function writeHandshake(sb: ReturnType<typeof getServiceClient>, connectionId: string, patch: Record<string, unknown>) {
  return sb.from('commerce_connections').update(patch).eq('id', connectionId).is('revoked_at', null);
}

/**
 * OpenCart handshake — the extension's signed `health`. Run at pairing and by
 * the (rate-limited) "check connection" action only; OpenCart connections are
 * never polled in the background. Also the clone guard: a store that now
 * reports a different base URL or store id than the one paired is marked
 * `stale_origin` and must be reconnected.
 */
async function runOpenCartHandshake(
  config: ServerConfig,
  connection: { id: string; installation_id: string; approved_origin: string; workspace_id: string; store_id: string; external_store_id: string | null; platform_version: string | null; protocol_version?: string | null },
): Promise<string> {
  const sb = getServiceClient(config);
  const now = new Date().toISOString();
  try {
    const { readInstallationSecret } = await import('./credentials.js');
    const secret = await readInstallationSecret(config, connection.installation_id);
    if (!secret) {
      await writeHandshake(sb, connection.id, { health: 'authentication_error', last_health_check_at: now });
      return 'authentication_error';
    }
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
      handshake = await tryVersion(/^3\./.test(String(connection.platform_version ?? '')) ? '4.1' : '3.0');
    }

    const sameStore = handshake.storeId === String(connection.external_store_id ?? '')
      && !!handshake.storeUrl && normalizeBase(handshake.storeUrl) === normalizeBase(connection.store_id);
    const health = !isKnownProtocolVersion(handshake.protocolVersion) ? 'protocol_mismatch' : sameStore ? 'connected' : 'stale_origin';
    await writeHandshake(sb, connection.id, {
      connector_version: handshake.connectorVersion,
      platform_version: handshake.platformVersion,
      capabilities: handshake.capabilities,
      protocol_version: handshake.protocolVersion,
      health,
      last_seen_at: now,
      ...(health === 'protocol_mismatch' ? {} : { last_success_at: now }),
      ...(health === 'connected' ? { last_error_code: null, last_error_at: null } : {}),
      last_health_check_at: now,
    });

    // An older extension that can update itself is asked to (in the
    // background; the store checks the signed release on its own).
    if (health === 'connected' && handshake.capabilities.includes('connector.update') && isOlderConnector(handshake.connectorVersion) && claimUpdateNudge(connection.installation_id)) {
      void requestOpenCartUpdate(sb, connection, secret, handshake.platformVersion ?? connection.platform_version);
    }
    return health;
  } catch (err) {
    await writeHandshake(sb, connection.id, {
      health: 'offline',
      last_error_code: err instanceof CommerceError ? err.code : 'commerce_live_unavailable',
      last_error_at: now,
      last_health_check_at: now,
    });
    return 'offline';
  }
}

async function requestOpenCartUpdate(
  sb: ReturnType<typeof getServiceClient>,
  connection: { id: string; installation_id: string; approved_origin: string; workspace_id: string; store_id: string; external_store_id: string | null; protocol_version?: string | null },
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
      await sb.from('commerce_connections').update({ connector_version: result.to }).eq('id', connection.id);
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
