/**
 * Whether the signed-in person still has the workspace they are looking at.
 *
 * 'suspended' and 'removed' are the server's own words (GET
 * /api/workspace-members/me, and the list of workspaces no longer naming it).
 * They are asked for again whenever access is in doubt (lib/accessWatch.ts),
 * with the role, so an open page follows a change within seconds: the shell
 * shows WorkspaceAccessNotice in place of the page, or the new role's menu.
 */
import { useEffect, useRef } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { onAccessDoubt } from '@/lib/accessWatch';
import { useOwnSeat } from '@/hooks/useOwnSeat';
import { refreshEffectiveEntitlements } from '@/hooks/useEntitlements';
import { renegotiateClientRealtime } from '@/realtime/resolveClientRealtimeProvider';

export type LostAccess = 'suspended' | 'removed';

interface Known { id: string; slug: string; name?: string | null }

export function useWorkspaceAccess({ workspace, workspaces, notFound, slug }: {
  workspace: Known | null;
  workspaces: readonly Known[];
  notFound: boolean;
  slug: string | undefined;
}): { lost: LostAccess | null; name: string | null } {
  const queryClient = useQueryClient();
  const { data: seat } = useOwnSeat(workspace?.id);

  useEffect(() => onAccessDoubt('rights', () => {
    for (const key of ['workspaces', 'workspace-role', 'workspace-own-seat']) {
      void queryClient.invalidateQueries({ queryKey: [key] });
    }
  }), [queryClient]);

  // The workspace this address showed a moment ago: gone from the list, it is
  // one the person was taken out of, not a wrong address.
  const shown = useRef<Known | null>(null);
  if (workspace) shown.current = workspace;
  const was = shown.current?.slug === slug ? shown.current : null;
  const left = notFound && !!was && !workspaces.some((w) => w.id === was.id);

  const lost: LostAccess | null = left ? 'removed' : (workspace && seat?.lost) || null;

  // Access came back: what was refused meanwhile is read again.
  const id = workspace?.id ?? (left ? was?.id : undefined);
  const lostIn = useRef<string | null>(null);
  useEffect(() => {
    if (!id) return;
    if (lost) { lostIn.current = id; return; }
    if (lostIn.current !== id || !seat) return;
    lostIn.current = null;
    void refreshEffectiveEntitlements(id);
    renegotiateClientRealtime(id);
    void queryClient.invalidateQueries();
  }, [id, lost, seat, queryClient]);

  return { lost, name: was?.name ?? null };
}
