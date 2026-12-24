/**
 * What a store's answer says about our connection to it
 * (commerce_connections.health and last_error_code).
 *
 * A check asks for nothing else, so whatever goes wrong there is about the
 * connection. A read the assistant makes is mostly refused for its question:
 * a customer who signed out, an order that is not theirs, a section the
 * merchant closed. Our plugins refuse those only after they have accepted our
 * key, so such an answer says that the connection works. What something else
 * answers in their place may be about the words of the question as well, so
 * the store is then asked itself (recheckStore in pairing.ts).
 */
import { CommerceError, type CommerceErrorCode } from '../../../shared/commerce/types.js';

/** An answer of the store other than the one asked for. */
export class StoreAnswerError extends CommerceError {
  constructor(
    code: CommerceErrorCode,
    readonly status: number,
    /** Our plugin's own word for it. Null: not our plugin's answer (isForeignAnswer). */
    readonly said: string | null,
    message = `store answered ${status}${said ? ` ${said}` : ''}`,
  ) {
    super(code, message);
  }
}

/**
 * Something else answered in our plugin's place: the web server, a firewall,
 * another plugin of the site, a redirect. Whatever it says, it did not look at
 * our key. An error of the server is no answer at all: the site is down.
 */
export function isForeignAnswer(err: unknown): boolean {
  return err instanceof StoreAnswerError && err.said === null && err.code !== 'commerce_live_unavailable';
}

/** The state an answer leaves the connection in. */
export interface StoreCheck {
  health: string;
  /** Why the store cannot be used as it is (shared/plugins/errorCodes.ts); null while it works. */
  error: string | null;
}

/** A check failed: the store did not answer, or refused. */
export function failedCheck(err: unknown): StoreCheck {
  const code = err instanceof CommerceError ? err.code : 'commerce_live_unavailable';
  // The site is there and our address on it is not: the plugin is switched off or was removed.
  const noSuchAddress = code === 'product_not_found' || code === 'resource_not_found'
    || (err instanceof StoreAnswerError && err.status === 404 && (err.said === null || code === 'commerce_invalid_response'));
  if (noSuchAddress) return { health: 'offline', error: 'store_plugin_inactive' };
  if (isForeignAnswer(err)) return { health: 'offline', error: 'commerce_invalid_response' };
  // Refused outright: the key is wrong, which waiting does not repair.
  if (code === 'commerce_permission_denied') return { health: 'authentication_error', error: code };
  return { health: 'offline', error: code };
}

/** A read failed. `degraded` is a store that did not answer this time; null, what says nothing about the connection. */
export function failedRead(err: unknown): StoreCheck | null {
  if (!(err instanceof CommerceError)) return null;
  if (err.code === 'commerce_live_unavailable' || err.code === 'commerce_timeout') return { health: 'degraded', error: err.code };
  // We refused it ourselves, with the same codes, or something else did: not the store's word.
  if (!(err instanceof StoreAnswerError) || err.said === null) return null;
  const refusesUs = err.code === 'commerce_not_connected'
    || err.code === 'protocol_mismatch'
    || (err.code === 'commerce_permission_denied' && err.status === 401);
  if (refusesUs) return failedCheck(err);
  // An older plugin, which says so before it looks at the key, or a question it could not take.
  if (err.code === 'connector_outdated' || err.code === 'commerce_invalid_response') return null;
  return { health: 'connected', error: null };
}

/** The columns of a state. An error is kept only as long as the state it explains. */
export function stateFields(check: StoreCheck, at: string) {
  return { health: check.health, last_error_code: check.error, last_error_at: check.error ? at : null };
}
