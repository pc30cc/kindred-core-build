/**
 * Seats the plan has paused (simple billing phase 4, design §5): the
 * server's answer, read as is. See src/components/members/SeatLocked.tsx.
 */
import { useQuery } from '@tanstack/react-query';
import { API_BASE as RESOLVED_API_BASE } from '@/lib/apiBase';

const API_BASE = RESOLVED_API_BASE;

/** A member row of GET /api/workspace-members, as far as the pause goes. */
export interface SeatLockable {
  seat_locked?: boolean | null;
}

/** Whether the server says this member's seat is paused by the plan. */
export function isSeatLocked(member: SeatLockable | null | undefined): boolean {
  return member?.seat_locked === true;
}

export interface OwnSeat {
  user_id?: string;
  role: string | null;
  seat_locked: boolean;
  /** The server refused: the person is suspended here, or no member any more. */
  lost?: 'suspended' | 'removed';
}

/** The server's refusal (server/lib/workspaceAuth.ts) in the panel's words. */
const LOST: Record<string, OwnSeat['lost']> = {
  membership_suspended: 'suspended',
  'Not a workspace member': 'removed',
};
/** While access is lost, how often the server is asked whether it came back. */
const LOST_RECHECK_MS = 60_000;

/**
 * GET /api/workspace-members/me: the caller's own seat in the workspace —
 * the one workspace read a paused member still gets. Unreadable (a failure,
 * not a refusal) keeps the last answer.
 */
export function useOwnSeat(workspaceId: string | null | undefined) {
  return useQuery({
    queryKey: ['workspace-own-seat', workspaceId],
    queryFn: async (): Promise<OwnSeat> => {
      const res = await fetch(`${API_BASE}/api/workspace-members/me?workspaceId=${workspaceId}`, {
        credentials: 'include',
        cache: 'no-store',
      });
      if (res.ok) return (await res.json()) as OwnSeat;
      const { error } = (await res.json().catch(() => ({}))) as { error?: string };
      const lost = res.status === 403 && error ? LOST[error] : undefined;
      if (lost) return { role: null, seat_locked: false, lost };
      throw Object.assign(new Error(error || `API error: ${res.status}`), { status: res.status });
    },
    refetchInterval: (query) => (query.state.data?.lost ? LOST_RECHECK_MS : false),
    enabled: !!workspaceId,
    staleTime: 60_000,
  });
}
