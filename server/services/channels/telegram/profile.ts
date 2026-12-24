/**
 * THE BOT'S PROFILE AT THE PROVIDER, one change after the other.
 *
 * Only one `profile_sync` is open per account (operations.ts). A save of the
 * messages or the menu starts one too, for the list of commands the app shows
 * by itself, so the name saved a moment later would be refused and the list of
 * a second save never sent. Whoever comes second waits for the first.
 */
import type { ServerConfig } from '../../../config.js';
import { botProvider } from '../../../../shared/channels/botProviders.js';
import { getInstallationById } from '../../plugins/state.js';
import { getIntegrationForInstallation } from '../integrations.js';
import { awaitOperation, InFlightOperationError, latestOperation, type ProviderOperation } from '../operations.js';
import { resolveTelegramReplyLocale } from './runtime.js';
import { buildTelegramCommandList, parseTelegramSettings } from './settings.js';
import { requestTelegramProfileSync, type TelegramProfilePatch } from './setup.js';

/** Waits until the change of the profile that is on its way has ended. */
async function awaitOpenSync(config: ServerConfig, installationId: string, timeoutMs: number, intervalMs?: number): Promise<void> {
  const integration = await getIntegrationForInstallation(config, installationId);
  const open = integration && (await latestOperation(config, integration.id, 'profile_sync'));
  if (open) await awaitOperation(config, open.id, timeoutMs, intervalMs);
}

/** Changes the name and the descriptions, after whatever is on its way. */
export async function changeBotProfile(
  config: ServerConfig,
  installationId: string,
  patch: TelegramProfilePatch,
  requestedBy: string,
): Promise<ProviderOperation> {
  const change = () => requestTelegramProfileSync(config, installationId, patch, requestedBy);
  try {
    return await change();
  } catch (err) {
    if (!(err instanceof InFlightOperationError)) throw err;
    await awaitOpenSync(config, installationId, 12_000);
    return change();
  }
}

const TURNS = 5;
/** Who already waits to send an account's list. The settings are read after the wait, so one is enough. */
const waiting = new Set<string>();

/**
 * Gives the provider the commands by the names they are saved with now: after
 * a connect, and after every save. Never throws: the bot answers without it,
 * and the next save sends it again.
 */
export async function sendCommandList(config: ServerConfig, installationId: string, requestedBy: string | null): Promise<void> {
  try {
    for (let turn = 0; turn < TURNS; turn += 1) {
      const installation = await getInstallationById(config, installationId);
      if (!installation || !botProvider(installation.plugin_id).supportsCommands) return;
      const { fallbackLocale } = await resolveTelegramReplyLocale(config, null);
      const commands = buildTelegramCommandList(parseTelegramSettings(installation.settings), fallbackLocale);
      try {
        await requestTelegramProfileSync(config, installationId, { commands }, requestedBy);
        return;
      } catch (err) {
        if (!(err instanceof InFlightOperationError)) throw err;
      }
      if (waiting.has(installationId)) return;
      waiting.add(installationId);
      await awaitOpenSync(config, installationId, 60_000, 2_000).finally(() => waiting.delete(installationId));
    }
  } catch (err) {
    console.warn('[channels] the list of commands was not sent:', err instanceof Error ? err.message : err);
  }
}
