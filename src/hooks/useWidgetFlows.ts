/**
 * The workspace's guided flows (Widget → Guided flows, and what starts one:
 * a topic, a contact card, a smart action) and what visitors chose in them.
 */
import { useEffect, useRef } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { AiAgentApiError } from '@/lib/ai-agent/client';
import { contentTranslationsKey } from '@/lib/content-translations-api';
import { widgetFlowsApi, type FlowDetail, type FlowRunsOf, type FlowSummary, type WidgetFlowsList } from '@/lib/widget-flows-api';
import type { FlowDocument } from '../../shared/widgetFlows';

export const widgetFlowsKey = (workspaceId: string | undefined) => ['widget-flows', workspaceId] as const;
const flowKey = (workspaceId: string | undefined, id: string | null) => ['widget-flow', workspaceId, id] as const;
const revisionsKey = (workspaceId: string | undefined, id: string) => ['widget-flow-revisions', workspaceId, id] as const;

/** A refusal is an answer: asking again gives the same one. */
const retry = (failures: number, err: unknown) => failures < 2 && !(err instanceof AiAgentApiError && err.status >= 400 && err.status < 500);

export function useWidgetFlows(workspaceId: string | undefined, options: { enabled?: boolean } = {}) {
  return useQuery({
    queryKey: widgetFlowsKey(workspaceId),
    queryFn: ({ signal }) => widgetFlowsApi.list(workspaceId!, signal),
    enabled: !!workspaceId && options.enabled !== false,
    retry,
  });
}

/** One flow with its draft, for the editor: read when it opens and never again under the person's hands. */
export function useWidgetFlow(workspaceId: string | undefined, id: string | null) {
  return useQuery({
    queryKey: flowKey(workspaceId, id),
    queryFn: ({ signal }) => widgetFlowsApi.read(workspaceId!, id!, signal),
    enabled: !!workspaceId && !!id,
    gcTime: 0,
    refetchOnWindowFocus: false,
    refetchOnReconnect: false,
    retry,
  });
}

export function useFlowRevisions(workspaceId: string | undefined, id: string) {
  return useQuery({
    queryKey: revisionsKey(workspaceId, id),
    queryFn: ({ signal }) => widgetFlowsApi.revisions(workspaceId!, id, signal),
    enabled: !!workspaceId,
    retry,
  });
}

export type FlowChange =
  | { do: 'create'; name: string; draft?: FlowDocument }
  | { do: 'save'; id: string; version: number; name?: string; draft?: FlowDocument }
  | { do: 'publish'; id: string; version: number }
  | { do: 'restore'; id: string; version: number; revision: number }
  | { do: 'pause' | 'resume'; id: string }
  | { do: 'duplicate'; id: string; name: string };

/** Every change is a button of the page: nothing here saves by itself. */
export function useWidgetFlowChanges(workspaceId: string | undefined) {
  const qc = useQueryClient();
  const reread = () => {
    void qc.invalidateQueries({ queryKey: widgetFlowsKey(workspaceId) });
    void qc.invalidateQueries({ queryKey: ['widget-flow-revisions', workspaceId] });
    // Its texts are the workspace's to translate.
    void qc.invalidateQueries({ queryKey: contentTranslationsKey(workspaceId) });
  };
  const show = (change: (flows: FlowSummary[]) => FlowSummary[]) =>
    qc.setQueryData<WidgetFlowsList>(widgetFlowsKey(workspaceId), (now) => now && { ...now, flows: change(now.flows) });

  const change = useMutation({
    mutationFn: (what: FlowChange): Promise<FlowDetail> => {
      const ws = workspaceId!;
      switch (what.do) {
        case 'create': return widgetFlowsApi.create(ws, { name: what.name, ...(what.draft ? { draft: what.draft } : {}) });
        case 'save': return widgetFlowsApi.save(ws, what.id, {
          expected_version: what.version, ...(what.name === undefined ? {} : { name: what.name }), ...(what.draft ? { draft: what.draft } : {}),
        });
        case 'publish': return widgetFlowsApi.publish(ws, what.id, what.version);
        case 'restore': return widgetFlowsApi.restore(ws, what.id, { revision: what.revision, expected_version: what.version });
        case 'duplicate': return widgetFlowsApi.duplicate(ws, what.id, what.name);
        default: return widgetFlowsApi[what.do](ws, what.id);
      }
    },
    onSuccess: (flow) => show((flows) => (flows.some((f) => f.id === flow.id) ? flows.map((f) => (f.id === flow.id ? flow : f)) : [...flows, flow])),
    // After a refusal too: somebody else's change is what is there now.
    onSettled: reread,
  });
  const remove = useMutation({
    mutationFn: (id: string) => widgetFlowsApi.remove(workspaceId!, id),
    onSuccess: (_ok, id) => show((flows) => flows.filter((f) => f.id !== id)),
    onSettled: reread,
  });
  return { change, remove };
}

/**
 * What a visitor chose in one conversation, or everything of one contact,
 * newest first. `refreshToken`: read again when it changes (the thread's
 * summary row was written or rewritten).
 */
export function useFlowRuns(workspaceId: string | undefined, of: FlowRunsOf, refreshToken?: string) {
  const read = useQuery({
    queryKey: ['widget-flow-runs', workspaceId, of],
    queryFn: ({ signal }) => widgetFlowsApi.runs(workspaceId!, of, signal),
    enabled: !!workspaceId,
    retry,
  });
  const { refetch } = read;
  const token = useRef(refreshToken);
  useEffect(() => {
    if (token.current === refreshToken) return;
    token.current = refreshToken;
    void refetch();
  }, [refreshToken, refetch]);
  return read;
}
