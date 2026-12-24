/**
 * A plugin's name as people know it, from the texts (`plugins.<id>.name`),
 * for every plugin of the catalogue (server/plugins/registry.ts), the ones
 * still to come included. The id is the fallback for one added without a name.
 */
import type { TranslationKey } from '@/i18n';

type T = (key: TranslationKey) => string;

/** A channel's provider key is its plugin id, but for Yahoo Mail. */
const PLUGIN_OF_PROVIDER: Record<string, string> = { yahoo: 'yahoomail' };

export function pluginName(t: T, idOrProvider: string): string {
  const id = PLUGIN_OF_PROVIDER[idOrProvider] ?? idOrProvider;
  const key = `plugins.${id}.name`;
  const name = t(key as TranslationKey);
  return name === key ? id : name;
}

/** An account as its owner writes it: `@name`, but a phone number (WhatsApp) as it is. */
export function accountHandle(provider: string, username: string): string {
  return provider === 'whatsapp' ? username : `@${username}`;
}
