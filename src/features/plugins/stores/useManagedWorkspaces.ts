/** The workspaces of the signed-in person where they may connect a site: the owner's and the admins'. */
import { useQueries } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/AuthContext';
import { useWorkspaces } from '@/hooks/useWorkspace';
import { isWorkspaceAdmin, workspaceRoleQuery } from '@/hooks/useWorkspaceRole';
import { httpStatusOf } from '@/lib/queryRetry';

export function useManagedWorkspaces() {
  const { user } = useAuth();
  const all = useWorkspaces();
  const owns = (workspace: { owner_id: string }) => workspace.owner_id === user?.id;
  // The list does not say what a member is in each: only the others are asked about.
  const others = (all.data ?? []).filter((workspace) => !owns(workspace));
  const roles = useQueries({ queries: others.map(({ id }) => workspaceRoleQuery(id, user?.id)) });
  const managed = (all.data ?? []).filter(
    (workspace) => owns(workspace) || isWorkspaceAdmin(roles[others.indexOf(workspace)]?.data),
  );

  return {
    workspaces: managed,
    /** Not one, not even as a member: the workspace of a new account is still to be made. */
    none: all.data?.length === 0,
    loading: all.isPending || roles.some((role) => role.isPending),
    // A workspace whose role could not be read may be the one that is meant: without it, another would look like the
    // only choice. One that refuses this person (403: suspended there, or without a seat) has answered.
    failed: all.isLoadingError || roles.some((role) => role.isLoadingError && httpStatusOf(role.error) !== 403),
    retry: () => {
      if (all.isError) void all.refetch();
      for (const role of roles) if (role.isError) void role.refetch();
    },
  };
}
