/** The workspaces of the signed-in person where they may connect a site: the owner's and the admins'. */
import { useQueries } from '@tanstack/react-query';
import { useAuth } from '@/features/auth/AuthContext';
import { useWorkspaces } from '@/hooks/useWorkspace';
import { isWorkspaceAdmin, workspaceRoleQuery } from '@/hooks/useWorkspaceRole';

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
    loading: all.isLoading || roles.some((role) => role.isLoading),
    // One role that could not be read matters only when it leaves nothing to choose.
    failed: all.isError || (managed.length === 0 && roles.some((role) => role.isError)),
    retry: () => {
      if (all.isError) void all.refetch();
      for (const role of roles) if (role.isError) void role.refetch();
    },
  };
}
