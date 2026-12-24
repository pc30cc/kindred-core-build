import { useQuery } from '@tanstack/react-query';
import { API_BASE } from '@/lib/apiBase';
import type { Workspace } from '@/types/models';

/**
 * The website of a workspace, as both shells' workspace menus show and link
 * it: its own domain, or none. Never the signed-in person's website (a member
 * can have one of their own) nor the slug, which is no address.
 */
export function useWorkspaceSite(workspace: Pick<Workspace, 'id' | 'website_domain'> | null | undefined): string {
  const { data: primaryDomain } = useQuery({
    queryKey: ['workspace-primary-domain', workspace?.id],
    enabled: !!workspace,
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/workspaces/${workspace!.id}/primary-domain`, { credentials: 'include' });
      if (!res.ok) return null;
      const { domain } = await res.json();
      return (domain as string | null) ?? null;
    },
    staleTime: 60_000,
  });
  return primaryDomain || workspace?.website_domain || '';
}
