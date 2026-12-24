/**
 * useGeoEnrichmentRealtime — refresh canonical network profiles when the
 * server finishes geo enrichment.
 *
 * Geo resolution runs asynchronously AFTER ingestion, so a conversation or
 * call can be rendered before its country/city exists. Rather than adding a
 * second realtime system, this reuses the existing operator-only visitors
 * channel (`ws:<id>:visitors`) and the existing `visitor.upsert` envelope:
 * the enrichment step now sets `patch.geo_enriched`, and any surface that
 * shows network data invalidates its cached profiles when that arrives.
 *
 * Polling fallback is unchanged — when realtime is disabled, subscribe is a
 * no-op and the 60s React Query staleTime still refreshes profiles.
 */
import { useEffect } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { keepSubscribed } from '@/realtime/keepSubscribed';
import { invalidateThrottled } from '@/realtime/invalidationThrottle';

/**
 * One geo_enriched event arrives per new visitor session — most of whom never
 * start a conversation — and each used to refetch the network profiles AND
 * the whole conversation list on every open Inbox and Call Center page. Geo
 * is decorative and already arrives asynchronously, so these refreshes are
 * batched generously.
 */
const PROFILE_REFRESH_WINDOW_MS = 5_000;
const CONVERSATIONS_REFRESH_WINDOW_MS = 10_000;

interface GeoVisitorEvent {
  kind?: string;
  workspace_id?: string;
  patch?: { geo_enriched?: boolean };
}

export function useGeoEnrichmentRealtime(workspaceId: string | undefined) {
  const qc = useQueryClient();

  useEffect(() => {
    if (!workspaceId) return;
    return keepSubscribed(workspaceId, `ws:${workspaceId}:visitors`, {
      onEvent: (raw) => {
        const payload = raw as GeoVisitorEvent | null;
        if (!payload || payload.kind !== 'visitor.upsert') return;
        if (payload.workspace_id && payload.workspace_id !== workspaceId) return;
        if (!payload.patch?.geo_enriched) return;
        invalidateThrottled(qc, ['visitor-network', workspaceId], PROFILE_REFRESH_WINDOW_MS);
        invalidateThrottled(qc, ['visitor-network', 'batch', workspaceId], PROFILE_REFRESH_WINDOW_MS);
        // Inbox embeds the batched profiles inside its conversations
        // query, so that cache has to be refreshed too.
        invalidateThrottled(qc, ['conversations', workspaceId], CONVERSATIONS_REFRESH_WINDOW_MS);
      },
    });
  }, [workspaceId, qc]);
}
