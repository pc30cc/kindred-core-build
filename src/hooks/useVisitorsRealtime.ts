/**
 * Visitor Intelligence realtime subscription.
 *
 * Subscribes to the operator-only channel `ws:<workspace_id>:visitors`
 * and patches the cached live-list / map-marker queries when
 * `visitor.upsert` / `visitor.remove` events arrive.
 *
 * Polling fallback: when the resolved provider is `polling`/`disabled`,
 * subscribe is a safe no-op and the existing 10–15 s React Query refetch
 * keeps the UI fresh — same behavior as before this hook existed.
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { keepSubscribed } from '@/realtime/keepSubscribed';
import { rtWarn } from '@/realtime/debug';
import { invalidateThrottled } from '@/realtime/invalidationThrottle';
import type { VisitorIntelItem, MapMarker } from '@/lib/visitors-api';

/**
 * Visitor events come in bursts (a traffic spike, or visitors beyond the
 * loaded page who each count as "unknown"), and every one used to refetch the
 * full live list AND the map from every open dashboard.
 */
const LIST_REFRESH_WINDOW_MS = 2_000;

interface VisitorEventPayload {
  kind: 'visitor.upsert' | 'visitor.remove';
  workspace_id: string;
  session_id: string;
  patch?: {
    status?: VisitorIntelItem['status'];
    current_page?: string | null;
    last_activity_at?: string;
    visitor_id?: string;
  };
  occurred_at: string;
}

export function useVisitorsRealtime(workspaceId: string | undefined) {
  const qc = useQueryClient();

  useEffect(() => {
    if (!workspaceId) return;
    return keepSubscribed(workspaceId, `ws:${workspaceId}:visitors`, {
      onEvent: (raw) => {
        if (!raw || typeof raw !== 'object') return;
        const payload = raw as unknown as VisitorEventPayload;
        if (payload.workspace_id && payload.workspace_id !== workspaceId) return;
        if (payload.kind !== 'visitor.upsert' && payload.kind !== 'visitor.remove') return;

        if (payload.kind === 'visitor.remove') {
          applyRemove(qc, workspaceId, payload.session_id);
          return;
        }

        // visitor.upsert: try to patch in-place; if session is unknown,
        // invalidate so the next refetch pulls the full normalized row.
        const matched = applyUpsertPatch(qc, workspaceId, payload);
        if (!matched) {
          invalidateThrottled(qc, ['visitor-intel-live', workspaceId], LIST_REFRESH_WINDOW_MS);
          invalidateThrottled(qc, ['visitor-intel-map', workspaceId], LIST_REFRESH_WINDOW_MS);
        }

        // Always refresh the per-visitor detail cache if the drawer is open.
        invalidateThrottled(qc, ['visitor-intel-detail', workspaceId, payload.session_id]);
      },
      onStatus: (status, info) => {
        if (status === 'error') rtWarn('visitors', 'status=error', { reason: info?.reason });
      },
    });
  }, [workspaceId, qc]);
}

// ─────────────────────────────────────────────────────────────────────
// Cache helpers
// ─────────────────────────────────────────────────────────────────────

function applyRemove(qc: ReturnType<typeof useQueryClient>, wsId: string, sessionId: string) {
  const liveQueries = qc.getQueriesData<{ items: VisitorIntelItem[] }>({
    queryKey: ['visitor-intel-live', wsId],
  });
  for (const [key, data] of liveQueries) {
    if (!data?.items) continue;
    const next = data.items.filter((i) => i.id !== sessionId);
    if (next.length !== data.items.length) qc.setQueryData(key, { ...data, items: next });
  }

  const mapQueries = qc.getQueriesData<{ markers: MapMarker[]; total: number }>({
    queryKey: ['visitor-intel-map', wsId],
  });
  for (const [key, data] of mapQueries) {
    if (!data?.markers) continue;
    const next = data.markers.filter((m) => m.id !== sessionId);
    if (next.length !== data.markers.length) {
      qc.setQueryData(key, { ...data, markers: next, total: Math.max(0, (data.total ?? 0) - 1) });
    }
  }
}

function applyUpsertPatch(
  qc: ReturnType<typeof useQueryClient>,
  wsId: string,
  payload: VisitorEventPayload,
): boolean {
  let matchedAny = false;

  const liveQueries = qc.getQueriesData<{ items: VisitorIntelItem[] }>({
    queryKey: ['visitor-intel-live', wsId],
  });
  for (const [key, data] of liveQueries) {
    if (!data?.items) continue;
    const idx = data.items.findIndex((i) => i.id === payload.session_id);
    if (idx < 0) continue;
    matchedAny = true;
    const next = data.items.slice();
    const prev = next[idx];
    next[idx] = {
      ...prev,
      status: payload.patch?.status ?? prev.status,
      current_page: payload.patch?.current_page ?? prev.current_page,
      last_activity_at: payload.patch?.last_activity_at ?? prev.last_activity_at,
    };
    // Re-sort by last_activity_at desc so newly active visitors bubble up.
    next.sort(
      (a, b) =>
        new Date(b.last_activity_at).getTime() - new Date(a.last_activity_at).getTime(),
    );
    qc.setQueryData(key, { ...data, items: next });
  }

  const mapQueries = qc.getQueriesData<{ markers: MapMarker[]; total: number }>({
    queryKey: ['visitor-intel-map', wsId],
  });
  for (const [key, data] of mapQueries) {
    if (!data?.markers) continue;
    const idx = data.markers.findIndex((m) => m.id === payload.session_id);
    if (idx < 0) continue;
    matchedAny = true;
    const next = data.markers.slice();
    next[idx] = {
      ...next[idx],
      status: payload.patch?.status ?? next[idx].status,
      current_page: payload.patch?.current_page ?? next[idx].current_page,
    };
    qc.setQueryData(key, { ...data, markers: next });
  }

  return matchedAny;
}
