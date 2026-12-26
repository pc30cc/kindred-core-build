/**
 * The relay abroad (Cloudflare Realtime TURN) as Super Admin stores it, in
 * `app_runtime_config.call_rtc_endpoints.foreign_relay`: reading, merging a
 * save, sealing the key's secret. deploy/iran-relay/README.md, "The relay
 * abroad", says why it exists and how a call uses it.
 *
 * It is no part of CallRtcConfig on purpose: that object travels to browsers
 * and into token bodies whole, and nothing here may.
 */
import { createHash } from 'node:crypto';
import {
  PLUGIN_SECRET_ALGORITHM,
  decryptPluginSecret,
  encryptPluginSecret,
  isPluginCryptoConfigured,
} from '../../lib/pluginCrypto.js';

/**
 * The ways out for a caller the relay is for. `own` is our TURN server
 * (`turn.urls`, WebYar's in Iran); the others are Cloudflare's, one per
 * transport. A token carries ONE of them, never two: a phone prefers UDP to
 * TCP to TLS, and LiveKit settles on the first that answers, so with a UDP
 * path that answers and then dies beside a healthy TLS one the call keeps
 * reconnecting to the dead one (measured, 2026-12-26).
 */
export const RELAY_ROUTES = ['own', 'cf-udp', 'cf-tls', 'cf-tcp'] as const;
export type RelayRoute = (typeof RELAY_ROUTES)[number];
export type CloudflareRoute = Exclude<RelayRoute, 'own'>;

/** Today's relay first; Cloudflare takes over when it is down or a call through it failed. */
export const DEFAULT_RELAY_ORDER: readonly RelayRoute[] = ['own', 'cf-tls', 'cf-udp', 'cf-tcp'];

/** Cloudflare's documented address and ports (53 is left out: browsers refuse it). */
export const CLOUDFLARE_TURN_URLS: Record<CloudflareRoute, readonly string[]> = {
  'cf-udp': ['turn:turn.cloudflare.com:3478?transport=udp', 'turn:turn.cloudflare.com:443?transport=udp'],
  'cf-tls': ['turns:turn.cloudflare.com:443?transport=tcp', 'turns:turn.cloudflare.com:5349?transport=tcp'],
  'cf-tcp': ['turn:turn.cloudflare.com:80?transport=tcp', 'turn:turn.cloudflare.com:3478?transport=tcp'],
};

export interface ForeignRelay {
  enabled: boolean;
  key_id: string;
  /** The TURN key's secret, decrypted. Never leaves the server. */
  api_token: string;
  order: RelayRoute[];
}

/** What Super Admin's browser gets. */
export interface ForeignRelayView {
  enabled: boolean;
  key_id: string | null;
  api_token_present: boolean;
  /** The first 12 hex digits of its SHA-256; null when none is stored or it cannot be decrypted. */
  api_token_fingerprint: string | null;
  order: RelayRoute[];
}

export interface ForeignRelayPatch {
  enabled?: boolean;
  key_id?: string | null;
  /** Write-only: absent keeps the stored one, '' removes it. */
  api_token?: string;
  order?: RelayRoute[];
}

function record(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value) ? value as Record<string, unknown> : {};
}

/** Known routes, each once. Nothing usable is the default order. */
export function normalizeRelayOrder(raw: unknown): RelayRoute[] {
  const out: RelayRoute[] = [];
  for (const item of Array.isArray(raw) ? raw : []) {
    if ((RELAY_ROUTES as readonly unknown[]).includes(item) && !out.includes(item as RelayRoute)) out.push(item as RelayRoute);
  }
  return out.length > 0 ? out : [...DEFAULT_RELAY_ORDER];
}

function openToken(stored: Record<string, unknown>, masterKey: string | undefined): string | null {
  const sealed = record(stored.api_token_enc);
  if (typeof sealed.ciphertext !== 'string' || sealed.algorithm !== PLUGIN_SECRET_ALGORITHM) return null;
  try {
    return decryptPluginSecret(sealed as unknown as Parameters<typeof decryptPluginSecret>[0], masterKey) || null;
  } catch {
    console.warn('[calls] the Cloudflare TURN key cannot be decrypted (PLUGIN_SECRETS_MASTER_KEY missing or changed)');
    return null;
  }
}

/** The relay as minting needs it, on or off (the call check tries it before it is turned on); null without a readable key. */
export function parseForeignRelay(raw: unknown, masterKey: string | undefined): ForeignRelay | null {
  const stored = record(raw);
  if (typeof stored.key_id !== 'string' || !stored.key_id) return null;
  const token = openToken(stored, masterKey);
  return token ? { enabled: stored.enabled === true, key_id: stored.key_id, api_token: token, order: normalizeRelayOrder(stored.order) } : null;
}

export function foreignRelayView(raw: unknown, masterKey: string | undefined): ForeignRelayView {
  const stored = record(raw);
  const present = typeof record(stored.api_token_enc).ciphertext === 'string';
  const token = present ? openToken(stored, masterKey) : null;
  return {
    enabled: stored.enabled === true,
    key_id: typeof stored.key_id === 'string' && stored.key_id ? stored.key_id : null,
    api_token_present: present,
    api_token_fingerprint: token ? createHash('sha256').update(token, 'utf8').digest('hex').slice(0, 12) : null,
    order: normalizeRelayOrder(stored.order),
  };
}

/**
 * A save merged onto the stored block, with the names of what it changed
 * (never a value). Keys it does not know are kept. Throws a sentence the
 * Super Admin can read.
 */
export function mergeForeignRelay(
  raw: unknown,
  patch: ForeignRelayPatch,
  masterKey: string | undefined,
): { value: Record<string, unknown>; changed: string[] } {
  const stored = record(raw);
  const value: Record<string, unknown> = { ...stored };
  if (patch.enabled !== undefined) value.enabled = patch.enabled;
  if (patch.key_id !== undefined) value.key_id = patch.key_id?.trim() || null;
  if (patch.order !== undefined) value.order = normalizeRelayOrder(patch.order);
  let tokenChanged = false;
  if (patch.api_token !== undefined) {
    const token = patch.api_token.trim();
    if (!token) {
      tokenChanged = 'api_token_enc' in stored;
      delete value.api_token_enc;
    } else {
      if (!isPluginCryptoConfigured(masterKey)) throw new Error('The Cloudflare TURN key needs PLUGIN_SECRETS_MASTER_KEY');
      const { algorithm, key_version, nonce, ciphertext, auth_tag } = encryptPluginSecret(token, masterKey);
      value.api_token_enc = { algorithm, key_version, nonce, ciphertext, auth_tag };
      tokenChanged = true;
    }
  }
  if (value.enabled === true && (!value.key_id || !value.api_token_enc)) {
    throw new Error('The relay abroad needs its Cloudflare key ID and secret before it can be turned on.');
  }
  const changed = ['enabled', 'key_id', 'order']
    .filter((field) => JSON.stringify(stored[field]) !== JSON.stringify(value[field]))
    .map((field) => `foreign_relay.${field}`);
  if (tokenChanged) changed.push('foreign_relay.api_token');
  return { value, changed };
}
