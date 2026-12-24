/**
 * A store installation's credential: a thin wrapper over the EXISTING
 * plugin_secrets envelope (server/services/plugins/secrets.ts). No new
 * encryption or storage was built for this — see
 * docs/commerce/ARCHITECTURE.md's reuse table.
 *
 * The key is made once, at pairing, and the store keeps the other copy.
 * Nothing can hand a store another one later, so a key is only ever replaced
 * by pairing again.
 */
import { z } from 'zod';
import type { ServerConfig } from '../../config.js';
import { deletePluginSecret, hasPluginSecret, readPluginSecret, storePluginSecret } from '../plugins/secrets.js';

const SECRET_KEY = 'commerce_installation_secret';
/** Written by a rotation that no longer exists; a disconnect leaves no key behind. */
const LEFTOVER_KEYS = ['commerce_installation_secret_pending', 'commerce_installation_secret_previous'];

export async function storeInstallationSecret(config: ServerConfig, installationId: string, secret: string): Promise<void> {
  await storePluginSecret(config, installationId, SECRET_KEY, secret);
}

const installationIdSchema = z.string().uuid();

/**
 * Null: there is no such key. Whoever sends a signed request names the
 * installation before anything is checked, so what is no id at all belongs to
 * nobody either; asked for it, the database would only answer with an error.
 */
export async function readInstallationSecret(config: ServerConfig, installationId: string): Promise<string | null> {
  if (!installationIdSchema.safeParse(installationId).success) return null;
  return readPluginSecret(config, installationId, SECRET_KEY);
}

/** Whether there is a key, also one that can no longer be read. */
export async function hasInstallationSecret(config: ServerConfig, installationId: string): Promise<boolean> {
  return hasPluginSecret(config, installationId, SECRET_KEY);
}

export async function revokeInstallationSecrets(config: ServerConfig, installationId: string): Promise<void> {
  await Promise.all([SECRET_KEY, ...LEFTOVER_KEYS].map((key) => deletePluginSecret(config, installationId, key)));
}
