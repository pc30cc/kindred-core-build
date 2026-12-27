/**
 * A call's row as a route answers it. Who shows a screen in the call stays on
 * the server (`call_sessions.screen_share`, migration 454): it names a
 * connection of the room, and a client reads what it needs of it from
 * `GET …/screen-share` (screenShare.ts).
 */
export function callRowForClient<T extends object>(row: T): Omit<T, 'screen_share'> {
  const { screen_share: _serverOnly, ...rest } = row as T & { screen_share?: unknown };
  return rest;
}
