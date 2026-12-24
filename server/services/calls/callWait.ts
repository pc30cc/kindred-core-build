/**
 * How long a call waited for its answer, worked out from its own times when it
 * is read: nothing stores it (`call_sessions.wait_seconds` stays at its
 * default). From the moment it was made to the moment it was answered: the
 * earlier of `started_at` (the room's start, written again when the room is
 * opened anew during the call) and `connected_at` (the visitor in it). One
 * nobody answered waited until it was over, and one still waiting has no
 * figure yet.
 */
import { isTerminalCallState } from './callStateGuards.js';

export interface CallWaitTimes {
  state?: unknown;
  created_at?: unknown;
  started_at?: unknown;
  connected_at?: unknown;
  ended_at?: unknown;
}

const at = (value: unknown): number => (typeof value === 'string' && value ? Date.parse(value) : NaN);

export function callWaitSeconds(call: CallWaitTimes): number | null {
  const answers = [call.started_at, call.connected_at].map(at).filter((time) => !Number.isNaN(time));
  const until = answers.length ? Math.min(...answers) : isTerminalCallState(call.state) ? at(call.ended_at) : NaN;
  const seconds = Math.round((until - at(call.created_at)) / 1000);
  return Number.isNaN(seconds) ? null : Math.max(0, seconds);
}
