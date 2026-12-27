/**
 * The workspace's guided flows and what visitors chose in them
 * (server/routes/widgetFlows.ts; docs/visitor-widget/P3B.md §4.2). Errors are
 * AiAgentApiError: `code` is the server's; `flow_invalid` names its problem
 * and place in the body, `flow_conflict` carries the flow as it is now,
 * `flow_not_publishable` everything that is in the way.
 */
import { AiAgentApiError, jsonFetch } from './ai-agent/client';
import {
  EMPTY_FLOW_DOCUMENT, FLOW_DOCUMENT_PROBLEMS, FLOW_LIMITS, FLOW_PUBLISH_PROBLEMS, FLOW_WARNINGS, readFlowDocument,
  type FlowAnswerLine, type FlowDocument, type FlowIssue, type FlowOutcome, type FlowValidation,
} from '../../shared/widgetFlows';

export type FlowStatus = 'draft' | 'live' | 'paused';

export interface FlowSummary {
  id: string;
  name: string;
  status: FlowStatus;
  steps: number;
  draft_version: number;
  live_revision: number | null;
  /** The draft is not what visitors get. */
  changed: boolean;
  updated_at: string;
}

export interface FlowDetail extends FlowSummary {
  draft: FlowDocument;
  /** The addresses of the draft's pictures, by their storage key. */
  images: Record<string, string>;
  validation: FlowValidation;
}

export interface WidgetFlowsList {
  /** False before migration 462b. */
  available: boolean;
  /** The plan has the flows. */
  planned: boolean;
  limit: number;
  flows: FlowSummary[];
  /** The questions of the AI's Q&A that start one; absent when none does. */
  questions?: Array<{ flow_id: string; question: string }>;
}

export interface FlowRevision { revision: number; created_at: string; by: string | null; steps: number; live: boolean }

/** One visitor's way through a flow, in the workspace's own words. */
export interface FlowRunView {
  id: string;
  conversation_id: string | null;
  flow_name: string;
  revision: number;
  status: 'active' | 'ended';
  outcome: FlowOutcome | null;
  lines: FlowAnswerLine[];
  updated_at: string;
}
export type FlowRunsOf = { conversationId: string } | { contactId: string };

/** `image_deleted` is the server's alone: only it knows the storage. */
export type FlowProblem = FlowIssue['problem'] | 'image_deleted';
export interface FlowDraftIssue { problem: FlowProblem; step?: string; at?: string }

export const FLOW_IMAGE_TYPES = ['image/png', 'image/jpeg', 'image/webp'] as const;
export interface UploadedFlowImage { key: string; url: string }

const base = (workspaceId: string) => `/api/widget-flows/${encodeURIComponent(workspaceId)}`;
const one = (workspaceId: string, id: string) => `${base(workspaceId)}/${encodeURIComponent(id)}`;
const send = <T>(method: string, url: string, body?: unknown) =>
  jsonFetch<T>(url, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }) });

/** Read as the editor could have saved it, whatever the answer holds. */
const flowOf = (flow: FlowDetail, workspaceId: string): FlowDetail => ({
  ...flow,
  draft: readFlowDocument(flow.draft, workspaceId) ?? { ...EMPTY_FLOW_DOCUMENT, steps: [] },
  images: flow.images ?? {},
});
const answered = async (workspaceId: string, answer: Promise<{ flow: FlowDetail }>) => flowOf((await answer).flow, workspaceId);

const refused = (code: string, status: number) => new AiAgentApiError({ message: code, status, code, body: null, url: 'images', method: 'POST' });

export const widgetFlowsApi = {
  list: async (workspaceId: string, signal?: AbortSignal): Promise<WidgetFlowsList> => {
    const { available, planned, limit, flows, questions } = await jsonFetch<WidgetFlowsList>(base(workspaceId), { signal });
    return { available: available === true, planned: planned === true, limit: Number(limit) || FLOW_LIMITS.flows, flows: flows ?? [], ...(questions ? { questions } : {}) };
  },
  read: (workspaceId: string, id: string, signal?: AbortSignal) => answered(workspaceId, jsonFetch(one(workspaceId, id), { signal })),
  create: (workspaceId: string, flow: { name: string; draft?: FlowDocument }) => answered(workspaceId, send('POST', base(workspaceId), flow)),
  save: (workspaceId: string, id: string, change: { expected_version: number; name?: string; draft?: FlowDocument }) =>
    answered(workspaceId, send('PUT', one(workspaceId, id), change)),
  remove: (workspaceId: string, id: string) => send<unknown>('DELETE', one(workspaceId, id)),
  publish: (workspaceId: string, id: string, expected_version: number) => answered(workspaceId, send('POST', `${one(workspaceId, id)}/publish`, { expected_version })),
  pause: (workspaceId: string, id: string) => answered(workspaceId, send('POST', `${one(workspaceId, id)}/pause`, {})),
  resume: (workspaceId: string, id: string) => answered(workspaceId, send('POST', `${one(workspaceId, id)}/resume`, {})),
  duplicate: (workspaceId: string, id: string, name: string) => answered(workspaceId, send('POST', `${one(workspaceId, id)}/duplicate`, { name })),
  revisions: async (workspaceId: string, id: string, signal?: AbortSignal): Promise<FlowRevision[]> =>
    (await jsonFetch<{ revisions: FlowRevision[] }>(`${one(workspaceId, id)}/revisions`, { signal })).revisions ?? [],
  restore: (workspaceId: string, id: string, change: { revision: number; expected_version: number }) =>
    answered(workspaceId, send('POST', `${one(workspaceId, id)}/restore`, change)),

  /** A card's picture, sent as the home cards' are; it belongs to the flow once a save names its key. */
  uploadImage: async (workspaceId: string, id: string, file: File): Promise<UploadedFlowImage> => {
    if (!(FLOW_IMAGE_TYPES as readonly string[]).includes(file.type)) throw refused('unsupported_image_type', 415);
    if (file.size > FLOW_LIMITS.imageBytes) throw refused('file_too_large', 413);
    if (!file.size) throw refused('empty_file', 400);
    const bytes = new Uint8Array(await file.arrayBuffer());
    let binary = '';
    for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
    return send('POST', `${one(workspaceId, id)}/images`, { contentType: file.type, data: btoa(binary), fileName: file.name });
  },

  runs: async (workspaceId: string, of: FlowRunsOf, signal?: AbortSignal): Promise<FlowRunView[]> => {
    const query = new URLSearchParams('conversationId' in of ? { conversation_id: of.conversationId } : { contact_id: of.contactId });
    return (await jsonFetch<{ runs: FlowRunView[] }>(`${base(workspaceId)}/runs?${query}`, { signal })).runs ?? [];
  },
};

export const flowErrorCode = (err: unknown): string => (err instanceof AiAgentApiError && err.code) || 'generic';

const PROBLEMS: readonly FlowProblem[] = [...FLOW_DOCUMENT_PROBLEMS, ...FLOW_PUBLISH_PROBLEMS, ...FLOW_WARNINGS, 'image_deleted'];
function issueOf(raw: unknown): FlowDraftIssue {
  const { problem, step, at } = (raw ?? {}) as Record<string, unknown>;
  return {
    problem: PROBLEMS.find((p) => p === problem) ?? 'invalid',
    ...(typeof step === 'string' ? { step } : {}), ...(typeof at === 'string' ? { at } : {}),
  };
}

/** What a 400 `flow_invalid` or a 422 `flow_not_publishable` says is wrong, and where. */
export function refusedIssues(err: unknown): FlowDraftIssue[] | null {
  const code = flowErrorCode(err);
  const body = err instanceof AiAgentApiError ? err.body as { problems?: unknown } | null : null;
  if (code === 'flow_invalid') return [issueOf(body)];
  return code === 'flow_not_publishable' && Array.isArray(body?.problems) ? body.problems.map(issueOf) : null;
}

/** The flow somebody else saved meanwhile (409 `flow_conflict`). */
export function conflictingFlow(err: unknown, workspaceId: string): FlowDetail | null {
  if (flowErrorCode(err) !== 'flow_conflict') return null;
  const flow = ((err as AiAgentApiError).body as { flow?: FlowDetail } | null)?.flow;
  return flow && typeof flow.id === 'string' ? flowOf(flow, workspaceId) : null;
}
