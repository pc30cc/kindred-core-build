/**
 * The guided flows a workspace wrote for its widget (`widget_flows`,
 * `widget_flow_revisions`, `widget_flow_runs`, migration 450b;
 * shared/widgetFlows.ts), as every reader gets them: checked on the way out,
 * so that a row written by hand is never more than what the editor could save.
 */
import type { ServiceClient } from '../../../supabase.js';
import { isRelationMissing } from '../../billing/entitlementParse.js';
import { EMPTY_FLOW_DOCUMENT, readFlowDocument, type FlowDocument } from '../../../../shared/widgetFlows.js';

export const FLOW_STATUSES = ['draft', 'live', 'paused'] as const;
export type FlowStatus = (typeof FLOW_STATUSES)[number];

export interface WidgetFlow {
  id: string;
  name: string;
  status: FlowStatus;
  draft: FlowDocument;
  /** Goes up with every save of the draft or the name: what an editor names in its save. */
  draftVersion: number;
  /** The published revision visitors get; null until the first publish. */
  liveRevision: number | null;
  updatedAt: string | null;
}

export const WIDGET_FLOW_COLUMNS = 'id, workspace_id, name, status, draft, draft_version, live_revision, updated_at';

/** 450b is not applied: the workspace has no flow. */
export function isFlowsTableMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  return ['widget_flows', 'widget_flow_revisions', 'widget_flow_runs'].some((table) => isRelationMissing(error, table));
}

export function widgetFlowOf(row: Record<string, unknown>): WidgetFlow | null {
  if (typeof row.id !== 'string' || !FLOW_STATUSES.includes(row.status as FlowStatus)) return null;
  return {
    id: row.id,
    name: typeof row.name === 'string' ? row.name : '',
    status: row.status as FlowStatus,
    draft: readFlowDocument(row.draft, String(row.workspace_id)) ?? { ...EMPTY_FLOW_DOCUMENT, steps: [] },
    draftVersion: Number(row.draft_version) || 1,
    liveRevision: Number(row.live_revision) || null,
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
  };
}

/** Every flow of the workspace, in the order they were made. None before 450b. Throws when they cannot be read. */
export async function readWidgetFlows(sb: ServiceClient, workspaceId: string): Promise<WidgetFlow[]> {
  const { data, error } = await sb.from('widget_flows').select(WIDGET_FLOW_COLUMNS).eq('workspace_id', workspaceId).order('created_at').order('id');
  if (error) {
    if (isFlowsTableMissing(error)) return [];
    throw new Error(`reading widget flows: ${error.message}`);
  }
  return ((data ?? []) as Array<Record<string, unknown>>).flatMap((row) => widgetFlowOf(row) ?? []);
}

/** The ids of the flows a visitor can start now. None before 450b. Throws when they cannot be read. */
export async function readLiveFlowIds(sb: ServiceClient, workspaceId: string): Promise<string[]> {
  const { data, error } = await sb.from('widget_flows').select('id').eq('workspace_id', workspaceId).eq('status', 'live')
    .not('live_revision', 'is', null).order('created_at').order('id');
  if (error) {
    if (isFlowsTableMissing(error)) return [];
    throw new Error(`reading live widget flows: ${error.message}`);
  }
  return ((data ?? []) as Array<{ id: unknown }>).flatMap((row) => (typeof row.id === 'string' ? [row.id] : []));
}
