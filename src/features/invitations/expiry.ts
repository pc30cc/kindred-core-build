/**
 * An end further away than this is no end: an invitation made with "No expiry"
 * is stored 100 years ahead (server/routes/workspaceInvitations.ts,
 * NO_EXPIRY_TTL_MS). Every other one ends within 30 days.
 */
const NO_EXPIRY_AFTER_MS = 10 * 365 * 24 * 60 * 60 * 1000;

/** When an invitation ends, or null when it has no end. */
export function invitationEnd(expiresAt: string | null | undefined): Date | null {
  if (!expiresAt) return null;
  const at = new Date(expiresAt);
  return at.getTime() - Date.now() > NO_EXPIRY_AFTER_MS ? null : at;
}
