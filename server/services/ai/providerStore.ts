/**
 * THE PLATFORM'S AI PROVIDERS — encrypted store (migration 307,
 * `ai_platform_providers`).
 *
 * One row per AI vendor the AI Runtime supports (shared/ai/modelCatalog.ts
 * CATALOG_PROVIDERS), each with its own key. This module is the only reader
 * and writer of that table, following the email provider store
 * (server/services/email/providerConfigStore.ts):
 *
 *   - a key is encrypted on save (AES-256-GCM, PLUGIN_SECRETS_MASTER_KEY,
 *     server/lib/pluginCrypto.ts); without the master key a new key is
 *     refused, never stored in clear;
 *   - a browser only ever sees whether a key is set and its fingerprint
 *     (secretFingerprint: a short hash of a high-entropy API key, enough to
 *     tell two keys apart, useless to rebuild one);
 *   - a key left blank on save keeps the stored one; removing it is its own
 *     action (removePlatformProviderKey), which also turns the vendor off;
 *   - every write leaves an audit_logs row naming the vendor and the fields
 *     that changed, never a value;
 *   - decrypted keys stay in this process (the routing snapshot, server/
 *     services/ai/catalogRoute.ts) and go only to the AI Runtime inside an
 *     AIConfig, as before.
 *
 * Before 307 is applied every read reports `missing` (the resolver then uses
 * the legacy `default_ai_provider`) and every write throws
 * AiMigrationRequiredError (the routes answer 409 migration_required).
 *
 * The legacy plaintext `default_ai_provider` is read here too
 * (readLegacyDefaultProvider) for "Move the current key here"; it is never
 * blanked here (docs/operations/AI_MODELS.md, owner decision 7).
 */
import type { ServerConfig } from '../../config.js';
import { getServiceClient } from '../../supabase.js';
import {
  PLUGIN_SECRET_ALGORITHM,
  decryptPluginSecret,
  encryptPluginSecret,
  isPluginCryptoConfigured,
  secretFingerprint,
} from '../../lib/pluginCrypto.js';
import { redactSecrets } from '../../lib/redactSecrets.js';
import { insertAuditLogRows } from '../auditLog.js';
import { isRelationMissing } from '../billing/entitlementParse.js';
import { isMissingColumnError } from '../../lib/missingColumn.js';
import { catalogProvider, isCatalogProvider } from '../../../shared/ai/modelCatalog.js';
import type { AIConfig } from '../../../shared/ai/types.js';

export const AI_PROVIDERS_TABLE = 'ai_platform_providers';

/** 307 is not applied on this database yet: every new write answers 409 migration_required. */
export class AiMigrationRequiredError extends Error {
  readonly code = 'migration_required';
  constructor() {
    super('migration_required: apply database/migrations/307_ai_model_routing.sql');
    this.name = 'AiMigrationRequiredError';
  }
}

/** True when the error is 307's tables or columns missing (not any other failure). */
export function isAiCatalogSchemaMissing(error: unknown): boolean {
  const e = error as { code?: string; message?: string; details?: string } | null | undefined;
  if (!e) return false;
  if (isRelationMissing(e, 'ai_platform_providers') || isRelationMissing(e, 'ai_model_health')) return true;
  return isMissingColumnError(e, ['lifecycle', 'selectable', 'workspace_selectable', 'capabilities', 'provider_seen_at', 'source']);
}

interface StoredEnvelope {
  algorithm: string;
  key_version?: number;
  nonce: string;
  ciphertext: string;
  auth_tag: string;
}

function isEnvelope(value: unknown): value is StoredEnvelope {
  const v = value as Partial<StoredEnvelope> | null;
  return !!v && typeof v === 'object' && typeof v.algorithm === 'string' && typeof v.nonce === 'string'
    && typeof v.ciphertext === 'string' && typeof v.auth_tag === 'string';
}

export interface ProviderRow {
  provider: string;
  enabled: boolean;
  api_key_enc: unknown;
  api_key_fingerprint: string | null;
  base_url: string | null;
  org_id: string | null;
  options: Record<string, unknown> | null;
  last_test_at: string | null;
  last_test_ok: boolean | null;
  last_test_error: string | null;
  last_test_latency_ms: number | null;
  models_synced_at: string | null;
  updated_at: string | null;
  updated_by: string | null;
}

/** A provider no test has spoken of since its key or address changed. */
const NOT_TESTED = { last_test_at: null, last_test_ok: null, last_test_error: null, last_test_latency_ms: null };

const COLUMNS = 'provider, enabled, api_key_enc, api_key_fingerprint, base_url, org_id, options, last_test_at, last_test_ok, last_test_error, last_test_latency_ms, models_synced_at, updated_at, updated_by';

/** What a browser may see of a provider: never a key, encrypted or not. */
export interface ProviderAdminView {
  provider: string;
  enabled: boolean;
  secretSet: boolean;
  fingerprint: string | null;
  /** The stored key cannot be decrypted with this server's master key. */
  keyUnreadable: boolean;
  baseUrl: string | null;
  orgId: string | null;
  options: Record<string, unknown>;
  lastTest: { at: string; ok: boolean; error: string | null; latencyMs: number | null } | null;
  modelsSyncedAt: string | null;
  updatedAt: string | null;
  updatedBy: string | null;
}

/** A provider as the routing uses it: the key in clear, in this process only. */
export interface ProviderSecretRow {
  provider: string;
  enabled: boolean;
  apiKey: string | null;
  keyState: 'none' | 'ok' | 'unreadable';
  baseUrl: string | null;
  orgId: string | null;
  options: Record<string, unknown>;
}

function openKey(stored: unknown, masterKey: string | undefined): { key: string | null; state: ProviderSecretRow['keyState'] } {
  if (stored === null || stored === undefined) return { key: null, state: 'none' };
  if (!isEnvelope(stored) || stored.algorithm !== PLUGIN_SECRET_ALGORITHM) return { key: null, state: 'unreadable' };
  try {
    return { key: decryptPluginSecret(stored, masterKey), state: 'ok' };
  } catch {
    return { key: null, state: 'unreadable' };
  }
}

function sealKey(plaintext: string, masterKey: string | undefined): StoredEnvelope {
  // The envelope's own fingerprint is not stored inside it: the column
  // api_key_fingerprint carries it, so it can be shown without the envelope.
  const { algorithm, key_version, nonce, ciphertext, auth_tag } = encryptPluginSecret(plaintext, masterKey);
  return { algorithm, key_version, nonce, ciphertext, auth_tag };
}

function asObject(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
}

async function readRows(config: ServerConfig): Promise<{ ok: true; rows: ProviderRow[] } | { ok: false; missing: boolean; message: string }> {
  try {
    const { data, error } = await getServiceClient(config).from(AI_PROVIDERS_TABLE).select(COLUMNS).order('provider');
    if (error) return { ok: false, missing: isAiCatalogSchemaMissing(error), message: error.message };
    return { ok: true, rows: (data ?? []) as ProviderRow[] };
  } catch (err) {
    return { ok: false, missing: false, message: err instanceof Error ? err.message : String(err) };
  }
}

function adminView(row: ProviderRow, masterKey: string | undefined): ProviderAdminView {
  const opened = openKey(row.api_key_enc, masterKey);
  return {
    provider: row.provider,
    enabled: !!row.enabled,
    secretSet: opened.state !== 'none',
    fingerprint: opened.state === 'none' ? null : row.api_key_fingerprint ?? null,
    keyUnreadable: opened.state === 'unreadable',
    baseUrl: row.base_url ?? null,
    orgId: row.org_id ?? null,
    options: asObject(row.options),
    lastTest: row.last_test_at
      ? { at: row.last_test_at, ok: !!row.last_test_ok, error: row.last_test_error ?? null, latencyMs: row.last_test_latency_ms ?? null }
      : null,
    modelsSyncedAt: row.models_synced_at ?? null,
    updatedAt: row.updated_at ?? null,
    updatedBy: row.updated_by ?? null,
  };
}

/** Every configured provider, redacted. Throws AiMigrationRequiredError before 307. */
export async function listProvidersForAdmin(config: ServerConfig): Promise<ProviderAdminView[]> {
  const read = await readRows(config);
  if ('message' in read) {
    if (read.missing) throw new AiMigrationRequiredError();
    throw new Error(`ai_providers_read_failed: ${read.message}`);
  }
  return read.rows.map((row) => adminView(row, config.pluginSecretsMasterKey));
}

export type LoadedProviders =
  | { status: 'ok'; rows: ProviderSecretRow[] }
  | { status: 'missing' }
  | { status: 'error'; message: string };

/** The providers with their keys decrypted, for the routing snapshot only. */
export async function loadProviderSecrets(config: ServerConfig): Promise<LoadedProviders> {
  const read = await readRows(config);
  if ('message' in read) return read.missing ? { status: 'missing' } : { status: 'error', message: read.message };
  return {
    status: 'ok',
    rows: read.rows.map((row) => {
      const opened = openKey(row.api_key_enc, config.pluginSecretsMasterKey);
      if (opened.state === 'unreadable') {
        console.warn(`[ai] provider ${row.provider}: the stored key cannot be decrypted (PLUGIN_SECRETS_MASTER_KEY missing or changed)`);
      }
      return {
        provider: row.provider,
        enabled: !!row.enabled,
        apiKey: opened.key,
        keyState: opened.state,
        baseUrl: row.base_url ?? null,
        orgId: row.org_id ?? null,
        options: asObject(row.options),
      };
    }),
  };
}

/** True when the provider can be called: enabled, and a key (or none needed). */
export function providerUsable(row: ProviderSecretRow | undefined | null): boolean {
  if (!row || !row.enabled) return false;
  const meta = catalogProvider(row.provider);
  if (!meta) return false;
  if (meta.requiresBaseUrl && !row.baseUrl) return false;
  return row.keyState === 'ok' ? !!row.apiKey : meta.keyOptional && row.keyState === 'none';
}

/** The runtime config for one model on one provider. The key travels only to the AI Runtime. */
export function providerAiConfig(row: ProviderSecretRow, model: string): AIConfig {
  return {
    provider: row.provider,
    apiKey: row.apiKey ?? '',
    model,
    ...(row.baseUrl ? { baseUrl: row.baseUrl } : {}),
    ...(row.orgId ? { orgId: row.orgId } : {}),
    // Operator configuration (platform admins only), as the legacy default:
    // it may target a private, self-hosted endpoint.
    endpointScope: 'platform',
  };
}

export type ProviderWriteResult = { ok: true; changed: string[] } | { ok: false; error: string; field?: string; status: number };

const MAX_KEY_LENGTH = 1024;
const MAX_URL_LENGTH = 500;
const MAX_ORG_LENGTH = 200;

function validBaseUrl(value: string): boolean {
  try {
    const u = new URL(value);
    return u.protocol === 'https:' && !u.username && !u.password && !!u.hostname;
  } catch {
    return false;
  }
}

export interface ProviderInput {
  enabled?: unknown;
  apiKey?: unknown;
  baseUrl?: unknown;
  orgId?: unknown;
}

async function audit(
  config: ServerConfig,
  action: string,
  provider: string,
  actorId: string | null,
  details: Record<string, unknown>,
): Promise<void> {
  const { error } = await insertAuditLogRows(config, getServiceClient(config), {
    workspace_id: null,
    user_id: actorId,
    action,
    entity_type: AI_PROVIDERS_TABLE,
    entity_id: null,
    old_value: null,
    new_value: { provider, ...details },
  });
  if (error) console.warn(`[ai] ${action} for ${provider} was saved but not audited:`, error.message);
}

/**
 * Saves a provider from the Super Admin's card. A blank or absent key keeps
 * the stored one; a vendor cannot be turned on without what it needs (a key,
 * a base URL where the runtime has no default).
 */
export async function saveProvider(
  config: ServerConfig,
  provider: string,
  input: ProviderInput,
  actor: { userId: string },
): Promise<ProviderWriteResult> {
  if (!isCatalogProvider(provider)) return { ok: false, error: 'unknown_provider', field: 'provider', status: 400 };
  const meta = catalogProvider(provider)!;
  const sb = getServiceClient(config);
  const { data: prior, error: readError } = await sb.from(AI_PROVIDERS_TABLE).select(COLUMNS).eq('provider', provider).maybeSingle();
  if (readError) {
    if (isAiCatalogSchemaMissing(readError)) throw new AiMigrationRequiredError();
    return { ok: false, error: 'storage_error', status: 500 };
  }
  const before = (prior ?? null) as ProviderRow | null;
  const changed: string[] = [];
  const patch: Record<string, unknown> = {};

  if (input.apiKey !== undefined && input.apiKey !== null) {
    if (typeof input.apiKey !== 'string' || input.apiKey.length > MAX_KEY_LENGTH || /\s/.test(input.apiKey.trim())) {
      return { ok: false, error: 'invalid_field', field: 'apiKey', status: 400 };
    }
    const typed = input.apiKey.trim();
    if (typed) {
      if (!isPluginCryptoConfigured(config.pluginSecretsMasterKey)) {
        return { ok: false, error: 'encryption_unavailable', field: 'apiKey', status: 400 };
      }
      const fingerprint = secretFingerprint(typed);
      if (fingerprint !== before?.api_key_fingerprint || !before?.api_key_enc) changed.push('api_key');
      patch.api_key_enc = sealKey(typed, config.pluginSecretsMasterKey);
      patch.api_key_fingerprint = fingerprint;
    }
  }

  for (const [field, column, max] of [['baseUrl', 'base_url', MAX_URL_LENGTH], ['orgId', 'org_id', MAX_ORG_LENGTH]] as const) {
    const raw = input[field];
    if (raw === undefined) continue;
    if (raw !== null && typeof raw !== 'string') return { ok: false, error: 'invalid_field', field, status: 400 };
    const value = String(raw ?? '').trim();
    if (value.length > max) return { ok: false, error: 'invalid_field', field, status: 400 };
    if (field === 'baseUrl' && value && !validBaseUrl(value)) return { ok: false, error: 'invalid_field', field, status: 400 };
    if (field === 'orgId' && value && !meta.orgId) return { ok: false, error: 'invalid_field', field, status: 400 };
    if ((before?.[column] ?? '') !== value) changed.push(column);
    patch[column] = value || null;
  }

  if (input.enabled !== undefined) {
    if (typeof input.enabled !== 'boolean') return { ok: false, error: 'invalid_field', field: 'enabled', status: 400 };
    if (!!before?.enabled !== input.enabled) changed.push('enabled');
    patch.enabled = input.enabled;
  }

  // A stored key goes only where it went: a save that moves the endpoint
  // (another base URL, or back to the vendor's default) must carry the key
  // again, or the stored one would reach whatever host was typed (at the
  // Test button, the sync, and every customer conversation after). The
  // email provider store has the same rule.
  if (before?.api_key_enc && patch.api_key_enc === undefined && patch.base_url !== undefined
    && (before.base_url ?? null) !== (patch.base_url ?? null)) {
    return { ok: false, error: 'missing_field', field: 'apiKey', status: 400 };
  }

  const nextEnabled = patch.enabled !== undefined ? !!patch.enabled : !!before?.enabled;
  if (nextEnabled) {
    const hasKey = patch.api_key_enc !== undefined || !!before?.api_key_enc;
    const baseUrl = patch.base_url !== undefined ? patch.base_url : before?.base_url;
    if (!hasKey && !meta.keyOptional) return { ok: false, error: 'missing_field', field: 'apiKey', status: 400 };
    if (meta.requiresBaseUrl && !baseUrl) return { ok: false, error: 'missing_field', field: 'baseUrl', status: 400 };
  }

  // The last test spoke of the former key or address.
  if (changed.some((column) => column !== 'enabled')) {
    Object.assign(patch, NOT_TESTED);
  }

  const row = { provider, ...patch, updated_at: new Date().toISOString(), updated_by: actor.userId };
  const { error } = before
    ? await sb.from(AI_PROVIDERS_TABLE).update(row).eq('provider', provider)
    : await sb.from(AI_PROVIDERS_TABLE).insert({ enabled: false, ...row });
  if (error) {
    if (isAiCatalogSchemaMissing(error)) throw new AiMigrationRequiredError();
    return { ok: false, error: 'storage_error', status: 500 };
  }
  await audit(config, 'admin.ai_provider.changed', provider, actor.userId, { changed_fields: [...changed].sort() });
  return { ok: true, changed };
}

/** Removes a provider's key (an explicit action) and turns the vendor off. */
export async function removeProviderKey(config: ServerConfig, provider: string, actor: { userId: string }): Promise<ProviderWriteResult> {
  if (!isCatalogProvider(provider)) return { ok: false, error: 'unknown_provider', field: 'provider', status: 400 };
  const sb = getServiceClient(config);
  const { data, error } = await sb
    .from(AI_PROVIDERS_TABLE)
    .update({ api_key_enc: null, api_key_fingerprint: null, enabled: false, ...NOT_TESTED, updated_at: new Date().toISOString(), updated_by: actor.userId })
    .eq('provider', provider)
    .select('provider');
  if (error) {
    if (isAiCatalogSchemaMissing(error)) throw new AiMigrationRequiredError();
    return { ok: false, error: 'storage_error', status: 500 };
  }
  if (!data || (Array.isArray(data) && data.length === 0)) return { ok: false, error: 'not_found', status: 404 };
  await audit(config, 'admin.ai_provider.key_removed', provider, actor.userId, { changed_fields: ['api_key', 'enabled'] });
  return { ok: true, changed: ['api_key', 'enabled'] };
}

/** Stores a connection test's outcome (the error redacted and bounded). */
export async function recordProviderTest(
  config: ServerConfig,
  provider: string,
  result: { ok: boolean; error?: string | null; latencyMs?: number | null },
): Promise<void> {
  const error = result.error ? redactSecrets(result.error).slice(0, 1000) : null;
  await getServiceClient(config)
    .from(AI_PROVIDERS_TABLE)
    .update({
      last_test_at: new Date().toISOString(),
      last_test_ok: result.ok,
      last_test_error: result.ok ? null : error,
      last_test_latency_ms: result.latencyMs == null ? null : Math.max(0, Math.round(result.latencyMs)),
    })
    .eq('provider', provider);
}

export async function markProviderSynced(config: ServerConfig, provider: string, at: string = new Date().toISOString()): Promise<void> {
  await getServiceClient(config).from(AI_PROVIDERS_TABLE).update({ models_synced_at: at }).eq('provider', provider);
}

// ─── Legacy default_ai_provider ──────────────────────────────────────────

export interface LegacyProvider {
  provider: string;
  apiKey: string;
  model: string | null;
  baseUrl: string | null;
  orgId: string | null;
  /** The row's nested shape: { provider_name, config: {…} } (else flat). */
  nested: boolean;
  /** Its same-provider fallback_models as stored (routing.ts parseFallbackModels reads it). */
  fallbackModels: unknown;
}

/**
 * The legacy plaintext row, read as resolveAIConfig reads it (both shapes);
 * null when it has no key. A failed read throws: it is never "no row".
 */
export async function readLegacyDefaultProvider(config: ServerConfig): Promise<LegacyProvider | null> {
  return (await readLegacyRow(config))?.legacy ?? null;
}

/** The same with the row itself, for a write that must keep the rest of it. */
export async function readLegacyRow(
  config: ServerConfig,
): Promise<{ legacy: LegacyProvider; raw: Record<string, unknown>; updatedAt: string | null } | null> {
  const { data, error } = await getServiceClient(config)
    .from('app_runtime_config')
    .select('value, updated_at')
    .eq('key', 'default_ai_provider')
    .maybeSingle();
  if (error) throw new Error(`legacy_provider_read_failed: ${error.message}`);
  const row = data as { value?: unknown; updated_at?: string | null } | null;
  const raw = asObject(row?.value);
  const nested = !!raw.config && typeof raw.config === 'object';
  const c = nested ? asObject(raw.config) : raw;
  const apiKey = typeof c.api_key === 'string' ? c.api_key.trim() : '';
  if (!apiKey) return null;
  const provider = String(raw.provider || raw.provider_name || 'openai').trim().toLowerCase();
  const str = (v: unknown) => (typeof v === 'string' && v.trim() ? v.trim() : null);
  const legacy: LegacyProvider = {
    provider, apiKey, model: str(c.model), baseUrl: str(c.base_url) ?? str(c.endpoint), orgId: str(c.org_id), nested,
    fallbackModels: c.fallback_models ?? raw.fallback_models ?? null,
  };
  return { legacy, raw, updatedAt: row?.updated_at ?? null };
}

/**
 * "Move the current key here": the legacy key, encrypted into its provider's
 * row and the vendor turned on. The plaintext copy stays where it is (the
 * workers that cannot decrypt still read it); blanking it is a separate,
 * later step (docs/operations/AI_MODELS.md).
 */
export async function importLegacyKey(
  config: ServerConfig,
  actor: { userId: string },
): Promise<{ ok: true; legacy: LegacyProvider } | { ok: false; error: string; status: number }> {
  const legacy = await readLegacyDefaultProvider(config);
  if (!legacy) return { ok: false, error: 'legacy_missing', status: 404 };
  if (!isCatalogProvider(legacy.provider)) return { ok: false, error: 'unknown_provider', status: 400 };
  // An endpoint the store would not take (not https, credentials in it) is
  // refused, never dropped: dropped, the key would go to the vendor's
  // default endpoint instead (a gateway's key sent to the vendor itself).
  if (legacy.baseUrl && !validBaseUrl(legacy.baseUrl)) return { ok: false, error: 'legacy_base_url_invalid', status: 422 };
  const saved = await saveProvider(config, legacy.provider, {
    apiKey: legacy.apiKey,
    ...(legacy.baseUrl ? { baseUrl: legacy.baseUrl } : {}),
    ...(legacy.orgId && catalogProvider(legacy.provider)?.orgId ? { orgId: legacy.orgId } : {}),
    enabled: true,
  }, actor);
  if ('error' in saved) return { ok: false, error: saved.error, status: saved.status };
  await audit(config, 'admin.ai_provider.imported', legacy.provider, actor.userId, { from: 'default_ai_provider', model: legacy.model });
  return { ok: true, legacy };
}

/**
 * Blanks the legacy plaintext key in `default_ai_provider` (design §2.4: the
 * explicit, separate step after "Move the current key here"). Only the key
 * goes: the provider, the model the routing save mirrors, the row's shape
 * and every other field stay. After it, an app that cannot decrypt the
 * platform's keys (workers 17/22 and RESPOK's twins without
 * PLUGIN_SECRETS_MASTER_KEY) has no AI, and the legacy fallback behind the
 * routing chain is gone. Audited; the caller publishes 'all'.
 */
export async function removeLegacyPlaintextKey(
  config: ServerConfig,
  actor: { userId: string },
): Promise<{ ok: true; provider: string } | { ok: false; error: string; status: number }> {
  const sb = getServiceClient(config);
  const { data, error } = await sb.from('app_runtime_config').select('value').eq('key', 'default_ai_provider').maybeSingle();
  if (error) return { ok: false, error: 'storage_error', status: 500 };
  const raw = asObject((data as { value?: unknown } | null)?.value);
  const nested = !!raw.config && typeof raw.config === 'object';
  const c = nested ? asObject(raw.config) : raw;
  if (typeof c.api_key !== 'string' || !c.api_key.trim()) return { ok: false, error: 'legacy_missing', status: 404 };
  const { api_key: _dropped, ...rest } = c;
  const value = nested ? { ...raw, config: rest } : rest;
  const provider = String(raw.provider || raw.provider_name || 'openai').trim().toLowerCase();
  const { error: writeError } = await sb.from('app_runtime_config')
    .upsert({ key: 'default_ai_provider', value, updated_at: new Date().toISOString() }, { onConflict: 'key' });
  if (writeError) return { ok: false, error: 'storage_error', status: 500 };
  await audit(config, 'admin.ai_legacy_key.removed', provider, actor.userId, { from: 'default_ai_provider', changed_fields: ['api_key'] });
  return { ok: true, provider };
}
