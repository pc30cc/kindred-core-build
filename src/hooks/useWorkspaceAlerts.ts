/**
 * Operational alerts for the active workspace.
 * Cheap by design: one server-computed request per minute, no realtime.
 */
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  dismissWorkspaceAlerts,
  fetchWorkspaceAlerts,
  type WorkspaceAlertsResponse,
} from '@/lib/workspace-alerts-api';

export function useWorkspaceAlerts(workspaceId: string | undefined) {
  return useQuery<WorkspaceAlertsResponse>({
    queryKey: ['workspace-alerts', workspaceId],
    queryFn: () => fetchWorkspaceAlerts(workspaceId!),
    enabled: !!workspaceId,
    refetchInterval: 60_000,
    staleTime: 45_000,
    retry: 1,
  });
}

/** The workspace's AI credit is used up, so its assistant answers nobody (owners and admins are told). */
export function useAiCreditUsedUp(workspaceId: string | undefined): boolean {
  const { data } = useWorkspaceAlerts(workspaceId);
  return Array.isArray(data?.alerts) && data.alerts.some((a) => a.kind === 'ai_credit_empty');
}

/** Marks one alert (or every dismissible alert) as read for the current user. */
export function useDismissWorkspaceAlerts(workspaceId: string | undefined) {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (payload: { alertId?: string; all?: boolean }) =>
      dismissWorkspaceAlerts(workspaceId!, payload),
    onSuccess: () => {
      qc.invalidateQueries({ queryKey: ['workspace-alerts', workspaceId] });
    },
  });
}