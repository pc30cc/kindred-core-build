/**
 * SEO GSC INSIGHTS SERVICE
 *
 * The single consumption boundary for Google Search Console in the backend.
 * Mirrors server/services/seo/performance/index.ts's shape, adapted for a
 * per-workspace OAuth connection instead of a platform-singleton API key.
 *
 * Storage:
 *   - `seo_gsc_oauth_states`   short-lived, single-use token of a consent, bound
 *                              to the member and workspace it was started for.
 *   - `seo_gsc_connections`    one Google account link per workspace. The
 *                              refresh token is stored as an AES-256-GCM
 *                              envelope (server/lib/pluginCrypto.ts) — the
 *                              plaintext value is decrypted only in-process,
 *                              on demand, and NEVER returned to the browser
 *                              or logged.
 *   - `seo_gsc_properties`     Search Console site(s) linked under a
 *                              connection.
 *   - `seo_gsc_query_cache`    short-TTL cache of Search Analytics results.
 *
 * Access tokens are never persisted — only the refresh token is stored.
 * Each data call mints/reuses a short-lived in-memory access token (best
 * effort, per server process; a restart just costs one extra refresh call).
 */
import { randomUUID } from 'node:crypto';
import type { ServerConfig } from '../../../config.js';
import { getServiceClient } from '../../../supabase.js';
import { randomToken, sha256Hex } from '../../invitations/tokens.js';
import { encryptPluginSecret, decryptPluginSecret, isPluginCryptoConfigured, type SecretEnvelope } from '../../../lib/pluginCrypto.js';
import { resolveGscLimits } from '../gscLimits.js';
import { getGoogleOAuthConfig } from './oauthConfig.js';
import { buildGoogleAuthUrl, createGoogleAdapter, type GoogleAdapter, type GoogleSiteEntry } from './providers/google.js';
import {
  GscAccessTokenRefusedError,
  GscError,
  type GscConnectionInfo,
  type GscErrorCode,
  type GscPropertyInfo,
  type GscSearchAnalyticsQuery,
  type GscSearchAnalyticsResult,
} from './types.js';

const OAUTH_STATE_TTL_MS = 15 * 60 * 1000;

/** How long a stored Search Analytics result stays at least; longer when the plan refreshes less often. */
const QUERY_CACHE_KEEP_MS = 48 * 60 * 60 * 1000;

/**
 * Failures that pass on their own. They fail the call that met them and are
 * never written on the connection: the grant is still good, and a connection
 * that reads as broken asks the owner to go through Google's consent again.
 */
const PASSING_FAILURES: ReadonlySet<string> = new Set<GscErrorCode>([
  'gsc_timeout', 'gsc_network_error', 'gsc_rate_limited', 'gsc_provider_error',
]);

export function isGscPlatformConfigured(): boolean {
  return getGoogleOAuthConfig() !== null;
}

function adapter(options?: Parameters<typeof createGoogleAdapter>[1]): GoogleAdapter {
  const cfg = getGoogleOAuthConfig();
  if (!cfg) throw new GscError('gsc_not_configured');
  return createGoogleAdapter(cfg, options);
}

// ─── OAuth consent flow ─────────────────────────────────────────────────

export interface StartOAuthResult {
  url: string;
}

export async function startGscOAuth(
  config: ServerConfig,
  workspaceId: string,
  userId: string,
): Promise<StartOAuthResult> {
  const cfg = getGoogleOAuthConfig();
  if (!cfg) throw new GscError('gsc_not_configured');
  if (!isPluginCryptoConfigured(config.pluginSecretsMasterKey)) throw new GscError('gsc_not_configured');

  const token = randomToken(32);
  const sb = getServiceClient(config);
  const { error } = await sb.from('seo_gsc_oauth_states').insert({
    token,
    workspace_id: workspaceId,
    initiated_by: userId,
    expires_at: new Date(Date.now() + OAUTH_STATE_TTL_MS).toISOString(),
  });
  if (error) throw new GscError('gsc_provider_error');

  return { url: buildGoogleAuthUrl(cfg, token) };
}

interface OAuthStateRow {
  workspace_id: string;
  initiated_by: string | null;
  consumed_at: string | null;
  expires_at: string;
}

async function loadOAuthState(config: ServerConfig, state: string): Promise<OAuthStateRow | null> {
  if (!state) return null;
  const { data, error } = await getServiceClient(config)
    .from('seo_gsc_oauth_states')
    .select('workspace_id, initiated_by, consumed_at, expires_at')
    .eq('token', state)
    .maybeSingle();
  return error ? null : (data as OAuthStateRow | null);
}

function isUsable(row: OAuthStateRow): boolean {
  return !row.consumed_at && new Date(row.expires_at).getTime() >= Date.now();
}

/**
 * The workspace a consent was started for, and whether its state can still be
 * finished; null for an unknown state. It connects nothing: it tells the
 * callback which workspace's page the browser goes back to.
 */
export async function readGscOAuthState(
  config: ServerConfig,
  state: string,
): Promise<{ workspaceId: string; usable: boolean } | null> {
  const row = await loadOAuthState(config, state);
  return row && { workspaceId: row.workspace_id, usable: isUsable(row) };
}

/**
 * Finishes a Search Console connect with the code Google handed back. A
 * consent belongs to the member who started it and to the workspace it was
 * started for: the state is used up only by that member, signed in, in that
 * workspace. Fails closed on any other state (unknown, used, expired).
 */
export async function completeGscOAuth(
  config: ServerConfig,
  workspaceId: string,
  userId: string,
  code: string,
  state: string,
): Promise<void> {
  const row = await loadOAuthState(config, state);
  if (!row || !isUsable(row) || !userId || row.initiated_by !== userId || row.workspace_id !== workspaceId) {
    throw new GscError('gsc_invalid_state');
  }

  const sb = getServiceClient(config);
  // Mark used before doing anything else, so a retried or duplicated
  // completion can never replay the same code twice.
  const { error: consumeError, count } = await sb
    .from('seo_gsc_oauth_states')
    .update({ consumed_at: new Date().toISOString() }, { count: 'exact' })
    .eq('token', state)
    .eq('initiated_by', userId)
    .is('consumed_at', null);
  if (consumeError || !count) throw new GscError('gsc_invalid_state');

  const ga = adapter();
  const tokens = await ga.exchangeCodeForTokens(code);
  if (!tokens.refreshToken) {
    // Google only omits this when the account already granted this exact
    // scope without `prompt=consent` taking effect — practically shouldn't
    // happen given buildGoogleAuthUrl always forces consent, but fail
    // closed rather than storing a connection that can never be refreshed.
    throw new GscError('gsc_auth_failed');
  }
  // Google silently drops scopes the user unticked on the consent screen, so
  // verify Search Console access was actually granted BEFORE storing a
  // connection that would only fail later with a confusing 403.
  if (tokens.scope && !/auth\/webmasters(\.readonly)?/.test(tokens.scope)) {
    throw new GscError(
      'gsc_insufficient_scope',
      undefined,
      `Granted scopes: ${tokens.scope}`,
    );
  }
  const email = await ga.fetchAccountEmail(tokens.accessToken);

  const envelope = encryptPluginSecret(tokens.refreshToken, config.pluginSecretsMasterKey);
  const { error: upsertError } = await sb.from('seo_gsc_connections').upsert(
    {
      workspace_id: workspaceId,
      google_account_email: email,
      scope: tokens.scope || 'https://www.googleapis.com/auth/webmasters.readonly',
      refresh_token_envelope: envelope,
      status: 'active',
      last_error: null,
      connected_by: userId,
      updated_at: new Date().toISOString(),
    },
    { onConflict: 'workspace_id' },
  );
  if (upsertError) throw new GscError('gsc_provider_error');

  accessTokenCache.delete(workspaceId);
}

// ─── Connection status / disconnect ────────────────────────────────────

interface StoredConnectionRow {
  id: string;
  google_account_email: string | null;
  refresh_token_envelope: SecretEnvelope;
  status: 'active' | 'revoked' | 'error';
  last_error: string | null;
  created_at: string;
}

async function loadConnectionRow(config: ServerConfig, workspaceId: string): Promise<StoredConnectionRow | null> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('seo_gsc_connections')
    .select('id, google_account_email, refresh_token_envelope, status, last_error, created_at')
    .eq('workspace_id', workspaceId)
    .maybeSingle();
  if (error) throw new GscError('gsc_provider_error');
  return (data as StoredConnectionRow | null) ?? null;
}

export async function getConnectionInfo(config: ServerConfig, workspaceId: string): Promise<GscConnectionInfo> {
  const row = await loadConnectionRow(config, workspaceId);
  if (!row) return { connected: false, googleAccountEmail: null, status: null, lastError: null, connectedAt: null };
  // A row marked for a failure that has passed (they used to be stored) is a
  // working connection: its next call refreshes the token and clears the mark.
  const passed = row.status === 'error' && PASSING_FAILURES.has(row.last_error || '');
  const status = passed ? 'active' : row.status;
  return {
    connected: status === 'active',
    googleAccountEmail: row.google_account_email,
    status,
    lastError: passed ? null : row.last_error,
    connectedAt: row.created_at,
  };
}

/** Yes also when it cannot be told: the address is unknown when Google did not say it at connecting. */
async function accountUsedElsewhere(sb: ReturnType<typeof getServiceClient>, workspaceId: string, address: string | null): Promise<boolean> {
  if (!address) return true;
  const [mailbox, searchConsole] = await Promise.all([
    sb.from('channel_integrations').select('id').eq('provider', 'gmail').eq('external_account_id', address).limit(1),
    sb.from('seo_gsc_connections').select('id').eq('google_account_email', address).neq('workspace_id', workspaceId).limit(1),
  ]);
  return !!mailbox.error || !!searchConsole.error || (mailbox.data ?? []).length > 0 || (searchConsole.data ?? []).length > 0;
}

export async function disconnectGsc(config: ServerConfig, workspaceId: string): Promise<void> {
  const row = await loadConnectionRow(config, workspaceId);
  if (!row) return;
  const sb = getServiceClient(config);
  try {
    // Gmail (Plugins) connects through the same Google app, and Google takes
    // back everything an account gave an app when one of its tokens is
    // revoked: with the same address connected as a mailbox, or connected to
    // Search Console in another workspace, only our own copy of this key goes.
    if (!(await accountUsedElsewhere(sb, workspaceId, row.google_account_email))) {
      const refreshToken = decryptPluginSecret(row.refresh_token_envelope, config.pluginSecretsMasterKey);
      await adapter().revokeToken(refreshToken);
    }
  } catch {
    // Best-effort revoke; the local row is removed regardless below.
  }
  const { error } = await sb.from('seo_gsc_connections').delete().eq('workspace_id', workspaceId);
  accessTokenCache.delete(workspaceId);
  if (error) throw new GscError('gsc_provider_error');
}

// ─── Access-token cache (best-effort, in-process only) ─────────────────

const accessTokenCache = new Map<string, { accessToken: string; expiresAt: number }>();

async function getAccessToken(config: ServerConfig, workspaceId: string, row: StoredConnectionRow): Promise<string> {
  const cached = accessTokenCache.get(workspaceId);
  if (cached && cached.expiresAt > Date.now() + 30_000) return cached.accessToken;

  const ga = adapter();
  try {
    // Decrypting is inside the try now too — it used to throw straight past
    // this function's error handling (a raw, unclassified, unlogged 500),
    // most commonly when PLUGIN_SECRETS_MASTER_KEY has changed since this
    // refresh token was encrypted.
    const refreshToken = decryptPluginSecret(row.refresh_token_envelope, config.pluginSecretsMasterKey);
    const tokens = await ga.refreshAccessToken(refreshToken);
    accessTokenCache.set(workspaceId, {
      accessToken: tokens.accessToken,
      expiresAt: Date.now() + tokens.expiresInSeconds * 1000,
    });
    // Heal a previously-recorded `error`/`last_error` now that a refresh
    // actually succeeded (e.g. an operator fixed a bad client secret after
    // the first attempt) — otherwise getConnectionInfo's `connected` flag
    // would stay stuck false forever despite refreshes now working.
    if (row.status !== 'active' || row.last_error) {
      const sb = getServiceClient(config);
      await sb
        .from('seo_gsc_connections')
        .update({ status: 'active', last_error: null, updated_at: new Date().toISOString() })
        .eq('workspace_id', workspaceId);
    }
    return tokens.accessToken;
  } catch (err) {
    const revoked = err instanceof GscError && err.code === 'gsc_token_revoked';
    // Every user-facing "authentication failed" toast on an ALREADY-connected
    // workspace traces back to this one refresh call — logging it here (code
    // only, or the raw message for a non-GscError like a decrypt failure;
    // never the refresh token itself) is what makes that debuggable instead
    // of guesswork from the generic error a browser sees.
    console.error(`[gsc] token refresh failed for workspace ${workspaceId}: ${err instanceof GscError ? err.code : `unknown_error (${(err as Error)?.message || 'no message'})`}`);
    if (err instanceof GscError && PASSING_FAILURES.has(err.code)) throw err;
    await getServiceClient(config)
      .from('seo_gsc_connections')
      .update({
        status: revoked ? 'revoked' : 'error',
        last_error: err instanceof GscError ? err.code : 'unknown_error',
        updated_at: new Date().toISOString(),
      })
      .eq('workspace_id', workspaceId);
    throw err instanceof GscError
      ? err
      : new GscError('gsc_auth_failed', undefined, `Stored Google refresh token could not be used: ${(err as Error)?.message || 'unknown error'} (most often PLUGIN_SECRETS_MASTER_KEY changed since this account was connected — reconnect the Google account)`);

  }
}

async function resolveActiveConnection(config: ServerConfig, workspaceId: string): Promise<{ row: StoredConnectionRow; accessToken: string }> {
  const row = await loadConnectionRow(config, workspaceId);
  if (!row) throw new GscError('gsc_not_connected');
  // `revoked` is Google's own explicit signal (invalid_grant on refresh) —
  // that grant is gone for good until the user reconnects, so failing
  // closed without retrying is correct.
  //
  // `error` is NOT the same kind of terminal state: getAccessToken sets it
  // when Google refuses the client or the stored token cannot be read, e.g. a
  // platform misconfiguration (a wrong GOOGLE_OAUTH_CLIENT_SECRET) that an
  // operator may have since fixed. Short-circuiting here without
  // retrying used to permanently brick the connection — a stale `error`
  // status from one bad attempt kept every future call failing with the
  // exact same code forever, even after the real cause was fixed, with no
  // way out short of disconnecting and redoing the whole consent flow.
  // Let getAccessToken attempt a fresh refresh instead; it re-classifies
  // and re-persists the outcome (including flipping back to a working
  // state) on every call.
  if (row.status === 'revoked') throw new GscError('gsc_token_revoked');
  const accessToken = await getAccessToken(config, workspaceId, row);
  return { row, accessToken };
}

/**
 * One read of Google's data with the workspace's access token. A token Google
 * no longer takes (the access was withdrawn before it ran out) is dropped and
 * asked for anew, once: a withdrawn grant then says so by its own code, and a
 * second refusal stands.
 */
async function withAccessToken<T>(config: ServerConfig, workspaceId: string, read: (accessToken: string) => Promise<T>): Promise<T> {
  const { accessToken } = await resolveActiveConnection(config, workspaceId);
  try {
    return await read(accessToken);
  } catch (err) {
    if (!(err instanceof GscAccessTokenRefusedError)) throw err;
    // Another call may have fetched the next one already.
    if (accessTokenCache.get(workspaceId)?.accessToken === accessToken) accessTokenCache.delete(workspaceId);
  }
  return read((await resolveActiveConnection(config, workspaceId)).accessToken);
}

// ─── Properties ─────────────────────────────────────────────────────────

function toPropertyInfo(row: Record<string, unknown>): GscPropertyInfo {
  return {
    id: row.id as string,
    siteUrl: row.site_url as string,
    permissionLevel: (row.permission_level as string | null) ?? null,
    isPrimary: row.is_primary === true,
    websiteId: (row.website_id as string | null) ?? null,
    createdAt: row.created_at as string,
  };
}

export async function listProperties(config: ServerConfig, workspaceId: string): Promise<GscPropertyInfo[]> {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('seo_gsc_properties')
    .select('id, site_url, permission_level, is_primary, website_id, created_at')
    .eq('workspace_id', workspaceId)
    .order('created_at', { ascending: true });
  if (error) throw new GscError('gsc_provider_error');
  return (data || []).map(toPropertyInfo);
}

/** The sites the connected account can read, for the "pick a property" step: one it never verified has no data to show. */
export async function discoverAvailableSites(config: ServerConfig, workspaceId: string): Promise<GoogleSiteEntry[]> {
  const sites = await withAccessToken(config, workspaceId, (accessToken) => adapter().listSites(accessToken));
  return sites.filter((site) => site.permissionLevel !== 'siteUnverifiedUser');
}

export class GscLimitError extends GscError {
  constructor() { super('gsc_limit_reached'); }
}

export async function linkProperty(
  config: ServerConfig,
  workspaceId: string,
  siteUrl: string,
  websiteId: string | null,
): Promise<GscPropertyInfo> {
  const { row } = await resolveActiveConnection(config, workspaceId);

  const { limits } = await resolveGscLimits(config, workspaceId);
  const existing = await listProperties(config, workspaceId);
  if (existing.length >= limits.seo_gsc_max_properties) throw new GscLimitError();

  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('seo_gsc_properties')
    .insert({
      workspace_id: workspaceId,
      connection_id: row.id,
      site_url: siteUrl,
      website_id: websiteId,
      is_primary: existing.length === 0,
    })
    .select('id, site_url, permission_level, is_primary, website_id, created_at')
    .single();
  if (error || !data) throw new GscError('gsc_provider_error');
  return toPropertyInfo(data);
}

/**
 * Puts another site in the place of a linked property: the number linked stays
 * what it was, so a full plan can change its choice. The row gets a new id, so
 * nothing read for the site before is ever shown as this one's.
 */
export async function replaceProperty(
  config: ServerConfig,
  workspaceId: string,
  propertyId: string,
  siteUrl: string,
  websiteId: string | null,
): Promise<GscPropertyInfo> {
  await loadProperty(config, workspaceId, propertyId);
  const { row } = await resolveActiveConnection(config, workspaceId);
  const sb = getServiceClient(config);
  const { error: cacheError } = await sb.from('seo_gsc_query_cache').delete().eq('property_id', propertyId);
  if (cacheError) throw new GscError('gsc_provider_error');
  const { data, error } = await sb
    .from('seo_gsc_properties')
    .update({ id: randomUUID(), connection_id: row.id, site_url: siteUrl, permission_level: null, website_id: websiteId, created_at: new Date().toISOString() })
    .eq('workspace_id', workspaceId)
    .eq('id', propertyId)
    .select('id, site_url, permission_level, is_primary, website_id, created_at')
    .single();
  if (error || !data) throw new GscError('gsc_provider_error');
  return toPropertyInfo(data);
}

export async function unlinkProperty(config: ServerConfig, workspaceId: string, propertyId: string): Promise<void> {
  const sb = getServiceClient(config);
  const { error } = await sb.from('seo_gsc_properties').delete().eq('workspace_id', workspaceId).eq('id', propertyId);
  if (error) throw new GscError('gsc_provider_error');
}

export async function setPrimaryProperty(config: ServerConfig, workspaceId: string, propertyId: string): Promise<void> {
  const sb = getServiceClient(config);
  const { data: prop, error: findError } = await sb
    .from('seo_gsc_properties')
    .select('id')
    .eq('workspace_id', workspaceId)
    .eq('id', propertyId)
    .maybeSingle();
  if (findError) throw new GscError('gsc_provider_error');
  if (!prop) throw new GscError('gsc_property_not_found');

  const { error: clearError } = await sb.from('seo_gsc_properties').update({ is_primary: false }).eq('workspace_id', workspaceId);
  if (clearError) throw new GscError('gsc_provider_error');
  const { error: setError } = await sb.from('seo_gsc_properties').update({ is_primary: true }).eq('workspace_id', workspaceId).eq('id', propertyId);
  if (setError) throw new GscError('gsc_provider_error');
}

async function loadProperty(config: ServerConfig, workspaceId: string, propertyId: string) {
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from('seo_gsc_properties')
    .select('id, site_url')
    .eq('workspace_id', workspaceId)
    .eq('id', propertyId)
    .maybeSingle();
  if (error) throw new GscError('gsc_provider_error');
  if (!data) throw new GscError('gsc_property_not_found');
  return data as { id: string; site_url: string };
}

// ─── Search Analytics (cached) ──────────────────────────────────────────

function normalizedQueryHash(query: GscSearchAnalyticsQuery): string {
  const canonical = JSON.stringify({
    startDate: query.startDate,
    endDate: query.endDate,
    dimensions: [...query.dimensions].sort(),
    rowLimit: query.rowLimit ?? 500,
    startRow: query.startRow ?? 0,
  });
  return sha256Hex(canonical);
}

export async function querySearchAnalytics(
  config: ServerConfig,
  workspaceId: string,
  propertyId: string,
  query: GscSearchAnalyticsQuery,
  opts: { forceRefresh?: boolean } = {},
): Promise<GscSearchAnalyticsResult> {
  const property = await loadProperty(config, workspaceId, propertyId);
  const queryHash = normalizedQueryHash(query);
  const sb = getServiceClient(config);

  const { limits } = await resolveGscLimits(config, workspaceId);
  const ttlMs = Math.max(1, limits.seo_gsc_sync_frequency_hours) * 60 * 60 * 1000;

  if (!opts.forceRefresh) {
    const { data: cachedRow } = await sb
      .from('seo_gsc_query_cache')
      .select('rows, response_aggregation_type, fetched_at')
      .eq('property_id', propertyId)
      .eq('query_hash', queryHash)
      .maybeSingle();
    if (cachedRow && Date.now() - new Date(cachedRow.fetched_at as string).getTime() < ttlMs) {
      return {
        rows: (cachedRow.rows as GscSearchAnalyticsResult['rows']) || [],
        responseAggregationType: (cachedRow.response_aggregation_type as string | null) ?? null,
        cached: true,
        fetchedAt: cachedRow.fetched_at as string,
      };
    }
  }

  const result = await withAccessToken(config, workspaceId, (accessToken) => adapter().querySearchAnalytics(accessToken, property.site_url, {
    startDate: query.startDate,
    endDate: query.endDate,
    dimensions: query.dimensions,
    rowLimit: Math.min(Math.max(query.rowLimit ?? 500, 1), 5000),
    startRow: query.startRow ?? 0,
  }));

  const fetchedAt = new Date().toISOString();
  const { error: cacheError } = await sb.from('seo_gsc_query_cache').upsert(
    {
      property_id: propertyId,
      query_hash: queryHash,
      query_params: query as unknown as Record<string, unknown>,
      rows: result.rows,
      response_aggregation_type: result.responseAggregationType,
      fetched_at: fetchedAt,
    },
    { onConflict: 'property_id,query_hash' },
  );
  // The pages' date window moves every day, so yesterday's results are never
  // asked for again: those too old to be served leave with each new one.
  const { error: pruneError } = await sb
    .from('seo_gsc_query_cache')
    .delete()
    .eq('property_id', propertyId)
    .lt('fetched_at', new Date(Date.now() - Math.max(QUERY_CACHE_KEEP_MS, ttlMs)).toISOString());
  if (cacheError || pruneError) {
    console.error(`[gsc] query cache of property ${propertyId} not updated: ${(cacheError || pruneError)?.message}`);
  }

  return { rows: result.rows, responseAggregationType: result.responseAggregationType, cached: false, fetchedAt };
}
