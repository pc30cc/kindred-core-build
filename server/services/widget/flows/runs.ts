/**
 * One visitor's way through a guided flow (`widget_flow_runs`, migration
 * 450b): read, begun and moved. Every move is one statement of the database
 * (widget_flow_start, widget_flow_advance), so that two taps, a retry and a
 * second tab make one. Where a step leads is shared/widgetFlows.ts' to say.
 */
import type { ServiceClient } from '../../../supabase.js';
import { FLOW_LIMITS, FLOW_OUTCOMES, readFlowDocument, readFlowPath, type FlowDocument, type FlowOutcome, type FlowPath } from '../../../../shared/widgetFlows.js';
import { isFlowsTableMissing } from './store.js';

export interface FlowRun {
  id: string;
  workspaceId: string;
  flowId: string;
  revision: number;
  visitorId: string;
  /** The language it began in: what it leaves in a conversation is said in it. */
  language: string;
  status: 'active' | 'ended';
  outcome: FlowOutcome | null;
  /** Counts every move. */
  step: number;
  /** The step it stands on. */
  node: string;
  path: FlowPath;
  /** What the rounds before a restart led to (flowEarlier). */
  earlier: FlowPath;
  departmentId: string | null;
  /** The newest acts it took. */
  actions: string[];
  /** The move whose conversation and messages are written (settle.ts). */
  settledStep: number;
  conversationId: string | null;
  summaryMessageId: string | null;
  updatedAt: string;
}

export const FLOW_RUN_COLUMNS = 'id, workspace_id, flow_id, revision, visitor_id, language, status, outcome, step, node, path, earlier, department_id, actions, settled_step, conversation_id, summary_message_id, updated_at';

export function flowRunOf(row: unknown): FlowRun {
  const r = row as Record<string, unknown>;
  const text = (value: unknown) => (typeof value === 'string' && value ? value : null);
  return {
    id: String(r.id),
    workspaceId: String(r.workspace_id),
    flowId: String(r.flow_id),
    revision: Number(r.revision),
    visitorId: String(r.visitor_id),
    language: String(r.language),
    status: r.status === 'active' ? 'active' : 'ended',
    outcome: FLOW_OUTCOMES.find((o) => o === r.outcome) ?? null,
    step: Number(r.step) || 0,
    node: String(r.node ?? ''),
    path: readFlowPath(r.path),
    earlier: readFlowPath(r.earlier),
    departmentId: text(r.department_id),
    actions: Array.isArray(r.actions) ? r.actions.map(String) : [],
    settledStep: Number(r.settled_step) || 0,
    conversationId: text(r.conversation_id),
    summaryMessageId: text(r.summary_message_id),
    updatedAt: String(r.updated_at),
  };
}

type ReadError = { code?: string; message?: string } | null;
/** The rows that were read; none before 450b. Throws when they cannot be read. */
function rowOrNone<T>(what: string, { data, error }: { data: T | null; error: ReadError }): T | null {
  if (!error) return data;
  if (isFlowsTableMissing(error)) return null;
  throw new Error(`reading ${what}: ${error.message}`);
}

/** This visitor's run, by its id or by the id its start was asked under. */
export async function readFlowRun(
  sb: ServiceClient, workspaceId: string, visitorId: string, by: { id: string } | { startId: string },
): Promise<FlowRun | null> {
  const query = sb.from('widget_flow_runs').select(FLOW_RUN_COLUMNS).eq('workspace_id', workspaceId).eq('visitor_id', visitorId);
  const row = rowOrNone('a flow run', await ('id' in by ? query.eq('id', by.id) : query.eq('start_id', by.startId)).maybeSingle());
  return row ? flowRunOf(row) : null;
}

/** The run of this visitor that is still going on, or the one touched last. */
export async function readNewestFlowRun(sb: ServiceClient, workspaceId: string, visitorId: string): Promise<FlowRun | null> {
  const rows = rowOrNone('flow runs', await sb.from('widget_flow_runs').select(FLOW_RUN_COLUMNS)
    .eq('workspace_id', workspaceId).eq('visitor_id', visitorId)
    // 'active' before 'ended'; one at most is.
    .order('status', { ascending: true }).order('updated_at', { ascending: false }).limit(1));
  return rows?.[0] ? flowRunOf(rows[0]) : null;
}

/** What was published under this number, or null. */
export async function readFlowRevision(sb: ServiceClient, workspaceId: string, flowId: string, revision: number): Promise<FlowDocument | null> {
  const row = rowOrNone('a flow revision', await sb.from('widget_flow_revisions').select('document')
    .eq('workspace_id', workspaceId).eq('flow_id', flowId).eq('revision', revision).maybeSingle());
  return row ? readFlowDocument((row as { document?: unknown }).document, workspaceId.toLowerCase()) : null;
}

export interface FlowRevisionRow { flowId: string; revision: number; document: FlowDocument; createdBy: string | null; createdAt: string }

const revisionRows = (sb: ServiceClient, workspaceId: string) =>
  sb.from('widget_flow_revisions').select('flow_id, revision, document, created_by, created_at').eq('workspace_id', workspaceId)
    .order('revision', { ascending: false });
function revisionsOf(workspaceId: string, read: { data: unknown; error: ReadError }): FlowRevisionRow[] {
  return ((rowOrNone('flow revisions', read) ?? []) as Array<Record<string, unknown>>).flatMap((r) => {
    const document = readFlowDocument(r.document, workspaceId.toLowerCase());
    return document ? [{
      flowId: String(r.flow_id), revision: Number(r.revision), document,
      createdBy: typeof r.created_by === 'string' ? r.created_by : null, createdAt: String(r.created_at),
    }] : [];
  });
}

/** A flow's published revisions, newest first. */
export async function readFlowRevisions(sb: ServiceClient, workspaceId: string, flowId: string, limit = 1_000): Promise<FlowRevisionRow[]> {
  return revisionsOf(workspaceId, await revisionRows(sb, workspaceId).eq('flow_id', flowId).limit(limit));
}

/** What was published under each of these numbers, by `<flow>:<revision>`. */
export async function readRevisionDocuments(
  sb: ServiceClient, workspaceId: string, which: ReadonlyArray<{ flowId: string; revision: number }>,
): Promise<ReadonlyMap<string, FlowDocument>> {
  const named = [...new Set(which.map((w) => `and(flow_id.eq.${w.flowId},revision.eq.${w.revision})`))];
  const out = new Map<string, FlowDocument>();
  for (let i = 0; i < named.length; i += 25) {
    const rows = revisionsOf(workspaceId, await revisionRows(sb, workspaceId).or(named.slice(i, i + 25).join(',')));
    for (const row of rows) out.set(`${row.flowId}:${row.revision}`, row.document);
  }
  return out;
}

/** Which revision visitors start now; null when the flow is not theirs to start. */
export async function readLiveRevision(sb: ServiceClient, workspaceId: string, flowId: string): Promise<number | null> {
  const row = rowOrNone('a live flow', await sb.from('widget_flows').select('live_revision')
    .eq('workspace_id', workspaceId).eq('id', flowId).eq('status', 'live').maybeSingle());
  return Number((row as { live_revision?: unknown } | null)?.live_revision) || null;
}

/** Where a run is put: `node` and `path` null leave it standing. */
export interface FlowMove {
  node: string | null;
  path: FlowPath | null;
  status: FlowRun['status'];
  outcome: FlowOutcome | null;
  departmentId: string | null;
  /** Absent: as they were. */
  earlier?: FlowPath;
}
export type StartResult = { result: 'started' | 'resumed' | 'duplicate'; run: FlowRun } | { result: 'gone' };
export type AdvanceResult = { result: 'advanced' | 'duplicate' | 'stale' | 'ended'; run: FlowRun } | { result: 'not_found' };

function resultOf<T>(what: string, { data, error }: { data: unknown; error: ReadError }): T {
  const said = data as { result?: string; run?: unknown } | null;
  if (error || !said?.result) throw new Error(`${what}: ${error?.message ?? 'no answer'}`);
  return (said.run ? { result: said.result, run: flowRunOf(said.run) } : { result: said.result }) as T;
}

export async function startFlowRun(sb: ServiceClient, input: {
  workspaceId: string; visitorId: string; flowId: string; revision: number; startId: string; language: string; move: FlowMove;
}): Promise<StartResult> {
  const { move } = input;
  return resultOf('starting a flow', await sb.rpc('widget_flow_start', {
    p_workspace_id: input.workspaceId, p_visitor_id: input.visitorId, p_flow_id: input.flowId, p_revision: input.revision,
    p_start_id: input.startId, p_language: input.language, p_node: move.node, p_path: move.path as never, p_status: move.status,
    p_outcome: move.outcome, p_department_id: move.departmentId, p_idle_hours: FLOW_LIMITS.idleHours,
  }));
}

/** `on`: the step the act was made on; without it the run is moved wherever it stands. */
export async function advanceFlowRun(
  sb: ServiceClient, run: Pick<FlowRun, 'id' | 'workspaceId' | 'visitorId'>, actionId: string, on: { step: number; node: string } | null, move: FlowMove,
): Promise<AdvanceResult> {
  return resultOf('moving a flow', await sb.rpc('widget_flow_advance', {
    p_workspace_id: run.workspaceId, p_visitor_id: run.visitorId, p_run_id: run.id, p_action_id: actionId,
    p_expected_step: on?.step ?? null, p_expected_node: on?.node ?? null, p_node: move.node, p_path: move.path as never,
    p_status: move.status, p_outcome: move.outcome, p_department_id: move.departmentId,
    ...(move.earlier ? { p_earlier: move.earlier as never } : {}),
  }));
}

/** Every answer the team reads: those of earlier rounds, then this one's. */
export const saidPath = (run: Pick<FlowRun, 'earlier' | 'path'>): FlowPath => [...run.earlier, ...run.path];

/**
 * A run that was handed over, and no conversation could be opened for it (the
 * month's last one was taken in between): the leave-a-message form instead.
 */
export async function unhandFlowRun(sb: ServiceClient, run: FlowRun): Promise<FlowRun> {
  const write = (status: FlowRun['status']) => sb.from('widget_flow_runs')
    .update({ status, outcome: 'offline', settled_step: run.step }).eq('id', run.id).eq('step', run.step).eq('outcome', 'human')
    .select(FLOW_RUN_COLUMNS).maybeSingle();
  let { data, error } = await write('active');
  // They began another one meanwhile: this one is over.
  if (error?.code === '23505') ({ data, error } = await write('ended'));
  if (error) throw new Error(`taking a hand-over back: ${error.message}`);
  return data ? flowRunOf(data) : (await readFlowRun(sb, run.workspaceId, run.visitorId, { id: run.id })) ?? run;
}

/** What a run learnt of its conversation. Throws when it could not be written: whoever asks again finishes it. */
export async function noteFlowRun(
  sb: ServiceClient, run: FlowRun, note: Partial<Pick<FlowRun, 'conversationId' | 'summaryMessageId' | 'settledStep'>>,
): Promise<FlowRun> {
  const { error } = await sb.from('widget_flow_runs').update({
    ...('conversationId' in note ? { conversation_id: note.conversationId } : {}),
    ...('summaryMessageId' in note ? { summary_message_id: note.summaryMessageId } : {}),
    ...('settledStep' in note ? { settled_step: note.settledStep } : {}),
  }).eq('id', run.id);
  if (error) throw new Error(`noting a flow run: ${error.message}`);
  return { ...run, ...note };
}
