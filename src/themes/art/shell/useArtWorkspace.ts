/**
 * The active workspace as the Art header presents it: its name, its mark and
 * its website (none without a domain). Same sources as the classic sidebar's
 * workspace header (src/components/layout/AppSidebar.tsx), and the same query
 * keys, so both read one cache.
 */
import { useActiveWorkspace } from '@/hooks/useWorkspace';
import { useProfile } from '@/hooks/useProfile';
import { useWorkspaceSite } from '@/hooks/useWorkspaceSite';
import { useBranding } from '@/hooks/useBranding';
import { useBrandingContext } from '@/features/branding/BrandingContext';

export function useArtWorkspace() {
  const { workspace, workspaces } = useActiveWorkspace();
  const { data: profile } = useProfile();
  const { platformName } = useBrandingContext();
  const { data: branding } = useBranding(workspace?.id);
  const site = useWorkspaceSite(workspace);

  const name = workspace?.name || profile?.company_name || platformName || 'Workspace';

  return {
    workspace,
    workspaces,
    name,
    domain: site,
    logoUrl: (branding?.logo_url as string | null | undefined) || '',
  };
}
