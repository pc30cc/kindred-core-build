/**
 * The page before the oldest message a client holds, in thread order
 * (created_at, id): what the Inbox's and the team chat's threads read when
 * someone asks for earlier messages.
 */

const THREAD_TS = /^\d{4}-\d{2}-\d{2}[T ]\d{2}:\d{2}:\d{2}(\.\d{1,6})?(Z|[+-]\d{2}(:?\d{2})?)$/;
const THREAD_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * `?before=<created_at>&before_id=<id>`: the oldest message a client holds,
 * exactly as the thread gave it (`older`). Null without one, 'invalid' when
 * malformed. The text is kept as sent (a Date would drop the microseconds).
 */
export function parseThreadBefore(rawBefore: unknown, rawId: unknown): { createdAt: string; id: string } | null | 'invalid' {
  if (rawBefore === undefined && rawId === undefined) return null;
  if (typeof rawBefore !== 'string' || typeof rawId !== 'string') return 'invalid';
  if (!THREAD_TS.test(rawBefore) || !Number.isFinite(Date.parse(rawBefore)) || !THREAD_ID.test(rawId)) return 'invalid';
  return { createdAt: rawBefore, id: rawId };
}

/** The rows before (created_at, id) in thread order, as a PostgREST `or`. */
function olderThan(createdAt: string, id: string): string {
  return `created_at.lt."${createdAt}",and(created_at.eq."${createdAt}",id.lt.${id})`;
}

/**
 * A thread read narrowed to the rows before (created_at, id): the plain
 * `created_at <= before` bound lets Postgres range-scan the thread-order
 * index (migration 304) from that row back, the `or` keeps the exact
 * keyset. The text is the client's own, microseconds kept.
 */
export function beforeRow<Q extends { lte(column: string, value: string): Q; or(filters: string): Q }>(query: Q, createdAt: string, id: string): Q {
  return query.lte('created_at', createdAt).or(olderThan(createdAt, id));
}
