/**
 * A store switched off in Panel → Plugins.
 *
 * "Off" is the status of the connection's own installation row (`disabled`,
 * services/plugins/pause.ts). Everything about a store begins by reading its
 * connection, so the status comes along in that same query, as
 * `installation:workspace_plugin_installations(status)`: no second read, and
 * no cache between the switch and the sync worker, which hears no cache bus.
 *
 * While a store is off nothing is read from it and nothing is answered from
 * it. Its events are still acknowledged, and then dropped: a 401 or 403 would
 * make the shop report a refused key.
 */
export interface InstallationStatus {
  installation?: { status?: string | null } | null;
}

export function isSwitchedOff(connection: InstallationStatus): boolean {
  return connection.installation?.status === 'disabled';
}
