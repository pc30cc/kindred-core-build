/**
 * What a workspace role may do in calls, set per role: the platform's values
 * (Super Admin → Voice & Video) and the workspace's own over them (Settings →
 * Providers), both rows of `role_permissions`.
 *
 * The four actions (start a voice or a video call, record, transfer) are kept
 * by the call routes; the others decide who the visitor queue may offer a call
 * to. The owner and admins may always take the four actions, and a role that
 * cannot reach them at all (its routes refuse it whatever is saved) never can:
 * those cells are fixed, shown as such and not savable.
 *
 * One module, so the server, the Super Admin's table and the workspace's card
 * name the same roles, values and fixed cells.
 */
export const CALL_PERMISSION_KEYS = [
  'can_start_audio_call',
  'can_start_video_call',
  'can_receive_audio_call',
  'can_receive_video_call',
  'can_record_calls',
  'can_transfer_calls',
  'can_join_queue_calls',
  'can_manage_call_queue',
] as const;
export type CallPermissionKey = (typeof CALL_PERMISSION_KEYS)[number];

/** The roles with a column of their own: the owner, admins, the team roles, viewers. */
export const CALL_PERMISSION_ROLES = [
  'owner',
  'admin',
  'team_lead',
  'agent',
  'support_agent',
  'sales_agent',
  'viewer',
] as const;
export type CallPermissionRole = (typeof CALL_PERMISSION_ROLES)[number];

/** The keys a call route checks before it acts. */
export const CALL_ACTION_KEYS = [
  'can_start_audio_call',
  'can_start_video_call',
  'can_record_calls',
  'can_transfer_calls',
] as const satisfies readonly CallPermissionKey[];
export type CallActionKey = (typeof CALL_ACTION_KEYS)[number];

const OPERATOR_DEFAULTS: readonly CallPermissionKey[] = [
  'can_start_audio_call',
  'can_start_video_call',
  'can_receive_audio_call',
  'can_receive_video_call',
  'can_record_calls',
  'can_transfer_calls',
  'can_join_queue_calls',
];

/** What a role may do while no row says otherwise. */
const DEFAULTS: Record<CallPermissionRole, readonly CallPermissionKey[]> = {
  owner: CALL_PERMISSION_KEYS,
  admin: CALL_PERMISSION_KEYS,
  team_lead: OPERATOR_DEFAULTS,
  agent: OPERATOR_DEFAULTS,
  support_agent: OPERATOR_DEFAULTS,
  // Calls a chat's visitor, and is not a call-centre operator
  // (services/callCenter/callOwnership.ts OPERATOR_ROLES).
  sales_agent: ['can_start_audio_call', 'can_start_video_call', 'can_record_calls'],
  viewer: [],
};

export function isCallPermissionRole(role: unknown): role is CallPermissionRole {
  return (CALL_PERMISSION_ROLES as readonly unknown[]).includes(role);
}

/** The value of a (role, key) that no row sets. */
export function defaultCallPermission(role: string, key: CallPermissionKey): boolean {
  return isCallPermissionRole(role) && DEFAULTS[role].includes(key);
}

/** The value of a (role, key) that no setting changes, or null when it can be set. */
export function fixedCallPermission(role: string, key: CallPermissionKey): boolean | null {
  if (!(CALL_ACTION_KEYS as readonly string[]).includes(key)) return null;
  if (role === 'owner' || role === 'admin') return true;
  if (role === 'viewer') return false;
  if (role === 'sales_agent' && key === 'can_transfer_calls') return false;
  return null;
}
