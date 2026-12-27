/** The workspace's ticket setting, read fresh (docs/visitor-widget/P5.md §3). */
import type { ServiceClient } from '../../../supabase.js';
import { readTicketForm, TICKET_MODES, type TicketFormSetting, type TicketMode } from '../../../../shared/visitorTickets.js';

/** Off with the default form before migration 452. Throws when the row cannot be read. */
export async function readTicketSettings(sb: ServiceClient, workspaceId: string): Promise<{ mode: TicketMode; form: TicketFormSetting }> {
  const { data, error } = await sb.from('widget_settings').select('ticket_mode, ticket_form').eq('workspace_id', workspaceId).maybeSingle();
  if (error && !['42703', 'PGRST204'].includes(String(error.code))) throw new Error(`reading the ticket setting: ${error.message}`);
  const row = (error ? null : data) as { ticket_mode?: unknown; ticket_form?: unknown } | null;
  return { mode: TICKET_MODES.find((mode) => mode === row?.ticket_mode) ?? 'off', form: readTicketForm(row?.ticket_form) };
}
