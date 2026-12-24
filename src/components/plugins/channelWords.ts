/** The state of a channel's connection in the panel's words, instead of the server's. */
import type { TranslationKey } from '@/i18n';

const STATES = ['connected', 'pending', 'error', 'disconnected'];

/** A state the panel has no word for reads as an error, never as connected. */
export function channelStateKey(state: string): TranslationKey {
  return `plugins.runtime.state.${STATES.includes(state) ? state : 'error'}` as TranslationKey;
}
