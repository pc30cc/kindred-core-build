/**
 * Who reads the workspace's data and changes none of it.
 *
 * `viewer` is offered to owners as "read-only access" (Staff access, in the
 * three languages), so a viewer never creates, changes or deletes a record
 * the workspace shares (a contact, a canned response), and never makes the
 * workspace call an outside service (a store check, an AI test). What is
 * their own stays theirs: their profile, notifications, dismissed notices
 * and team chat.
 *
 * One rule for both sides: the server refuses it with `write: true`
 * (server/lib/workspaceAuth.ts), the panel does not offer the buttons.
 */
export const READ_ONLY_ROLES = ['viewer'] as const;

/** False for no role: a platform admin has none, and a role still being read is not a refusal. */
export function isReadOnlyRole(role: string | null | undefined): boolean {
  return !!role && (READ_ONLY_ROLES as readonly string[]).includes(role);
}
