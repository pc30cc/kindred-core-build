import { useQuery, useMutation, useQueryClient } from '@tanstack/react-query';
import { API_BASE } from '@/lib/api';
import type { WorkspaceBranding } from '@/types/models';

export function useBranding(workspaceId: string | undefined) {
  return useQuery({
    queryKey: ['branding', workspaceId],
    queryFn: async () => {
      const res = await fetch(`${API_BASE}/api/workspaces/${workspaceId}/branding`, { credentials: 'include' });
      const json = await res.json();
      if (!res.ok) throw new Error(json.error || `Load failed: ${res.status}`);
      return json.branding as WorkspaceBranding;
    },
    enabled: !!workspaceId,
  });
}

type BrandingUpdates = Partial<WorkspaceBranding> & Record<string, unknown>;

/**
 * Saves run one after the other and each answer is the stored row, so a save
 * may be a function of what is stored: a JSON column is replaced whole, and
 * its next value is built from the one the save before it left.
 */
export function useUpdateBranding() {
  const qc = useQueryClient();
  return useMutation({
    scope: { id: 'workspace-branding' },
    mutationFn: async ({ workspaceId, updates: given }: {
      workspaceId: string;
      updates: BrandingUpdates | ((stored: WorkspaceBranding) => BrandingUpdates);
    }) => {
      let updates = given;
      if (typeof updates === 'function') {
        const stored = qc.getQueryData<WorkspaceBranding>(['branding', workspaceId]);
        if (!stored) throw new Error('branding_not_loaded');
        updates = updates(stored);
      }
      const res = await fetch(`${API_BASE}/api/workspaces/${workspaceId}/branding`, {
        credentials: 'include',
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(updates),
      });
      const json = await res.json();
      if (!res.ok) throw Object.assign(new Error(json.error || `Update failed: ${res.status}`), { status: res.status, details: json.details });
      return json.branding as WorkspaceBranding | null;
    },
    onSuccess: (branding, { workspaceId }) => {
      if (branding) qc.setQueryData(['branding', workspaceId], branding);
      void qc.invalidateQueries({ queryKey: ['branding', workspaceId] });
    },
  });
}
