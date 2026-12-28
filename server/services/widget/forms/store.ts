/**
 * The forms a workspace wrote for its widget (`widget_forms`, migration 462;
 * shared/widgetForms.ts), as every reader gets them: checked on the way out,
 * so that a row written by hand is never more than what the editor could save.
 */
import type { ServiceClient } from '../../../supabase.js';
import { isRelationMissing } from '../../billing/entitlementParse.js';
import { FORM_PLACEMENTS, readFormDocument, type FormDocument, type FormPlacement } from '../../../../shared/widgetForms.js';

export interface WidgetForm {
  id: string;
  placement: FormPlacement;
  name: string;
  enabled: boolean;
  revision: number;
  document: FormDocument;
  updatedAt: string | null;
}

export const WIDGET_FORM_COLUMNS = 'id, placement, name, enabled, revision, document, updated_at';

/** 462 is not applied: the workspace has no form. */
export function isFormsTableMissing(error: { code?: string; message?: string } | null | undefined): boolean {
  return isRelationMissing(error, 'widget_forms') || isRelationMissing(error, 'widget_form_submissions');
}

export function widgetFormOf(row: Record<string, unknown>): WidgetForm | null {
  const placement = row.placement as FormPlacement;
  if (typeof row.id !== 'string' || !FORM_PLACEMENTS.includes(placement)) return null;
  return {
    id: row.id,
    placement,
    name: typeof row.name === 'string' ? row.name : '',
    enabled: row.enabled === true,
    revision: Number(row.revision) || 1,
    document: readFormDocument(row.document, placement),
    updatedAt: typeof row.updated_at === 'string' ? row.updated_at : null,
  };
}

/** Every form of the workspace, in the order they were made. None before 462. Throws when they cannot be read. */
export async function readWidgetForms(sb: ServiceClient, workspaceId: string, where: { enabled?: true } = {}): Promise<WidgetForm[]> {
  let query = sb.from('widget_forms').select(WIDGET_FORM_COLUMNS).eq('workspace_id', workspaceId);
  if (where.enabled) query = query.eq('enabled', true);
  const { data, error } = await query.order('created_at').order('id');
  if (error) {
    if (isFormsTableMissing(error)) return [];
    throw new Error(`reading widget forms: ${error.message}`);
  }
  return ((data ?? []) as Array<Record<string, unknown>>).flatMap((row) => widgetFormOf(row) ?? []);
}

/** What a visitor answered goes with them to the contact they turned out to be. */
export async function moveVisitorSubmissions(
  sb: ServiceClient, workspaceId: string, visitorId: string, fromContactId: string, toContactId: string,
): Promise<void> {
  const { error } = await sb.from('widget_form_submissions').update({ contact_id: toContactId })
    .eq('workspace_id', workspaceId).eq('visitor_id', visitorId).eq('contact_id', fromContactId);
  if (error && !isFormsTableMissing(error)) throw new Error(`widget_form_submissions_repoint_failed: ${error.message}`);
}
