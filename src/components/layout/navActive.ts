/**
 * Which menu item the open page belongs to: one rule for both shells and the
 * phone's bottom bar.
 */

/** Settings' Team & Departments page, where `/team` takes owners and admins. */
const TEAM_PAGE = /^\/settings\/(team|departments|team-departments)(\/|$)/;

/**
 * Whether the item at `itemPath` (`/inbox`; '' is the dashboard) is the one
 * open at `sub`, the path after the workspace's slug (artSubPath): that page
 * or one below it. Compared by whole segments and without the slug, so
 * `/team-chat`, `/ai-agent/settings` or a workspace called `team-shop` light
 * nothing of their own. The Team page is Team's, not Settings'.
 */
export function navItemActive(sub: string, itemPath: string): boolean {
  if (itemPath === '') return sub === '';
  if (TEAM_PAGE.test(sub)) return itemPath === '/team';
  return sub === itemPath || sub.startsWith(`${itemPath}/`);
}
