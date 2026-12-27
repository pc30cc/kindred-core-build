/**
 * Whether visitors have tickets now (docs/visitor-widget/P5.md §5).
 *
 * ticketGate     a request that lists or opens them: the chat, the workspace's
 *                setting and the plan as they are in the database
 * ticketsAreOn   what only goes with them (`ticket` of GET /history, the
 *                visitor on a conversation): as the widget's config has it,
 *                kept for a moment
 *
 * A ticket that is there needs neither: it stays an ordinary conversation.
 */
import type { ServerConfig } from '../../../config.js';
import type { ServiceClient } from '../../../supabase.js';
import { ticketMode, type TicketFormSetting } from '../../../../shared/visitorTickets.js';
import { WIDGET_TICKETS_KEY } from '../../../../shared/visitorWidgetPlanKeys.js';
import { CHAT_NOT_ENABLED, widgetChatOpen } from '../chatGate.js';
import { getWorkspaceWidgetSnapshot } from '../configSnapshot.js';
import { resolveWidgetCapability } from '../entitlements.js';
import type { Refusal } from '../forms/submissions.js';
import { readTicketSettings } from './settings.js';

/** With a `code`: a 403 without one makes the widget renew its session and ask again (runtime.js, fetchWith). */
export const TICKETS_DISABLED: Refusal = { status: 403, body: { error: 'tickets_disabled', code: 'tickets_disabled' } };
const PLAN_UNREADABLE: Refusal = { status: 503, body: { error: 'entitlements_unavailable', retryable: true } };

/** What the workspace's form asks, or why there are no tickets. Throws when the setting cannot be read. */
export async function ticketGate(
  config: ServerConfig, sb: ServiceClient, workspaceId: string,
): Promise<{ setting: TicketFormSetting } | { refused: Refusal }> {
  let planUnread = false;
  const [open, setting, planned] = await Promise.all([
    widgetChatOpen(config, sb, workspaceId),
    readTicketSettings(sb, workspaceId),
    resolveWidgetCapability(config, workspaceId, WIDGET_TICKETS_KEY, () => { planUnread = true; }),
  ]);
  if (!open) return { refused: { status: 403, body: CHAT_NOT_ENABLED } };
  if (setting.mode === 'off') return { refused: TICKETS_DISABLED };
  // A plan that could not be read is no "no": they ask again.
  if (planUnread) return { refused: PLAN_UNREADABLE };
  return ticketMode({ [WIDGET_TICKETS_KEY]: planned }, { ticket_mode: setting.mode }) === 'off'
    ? { refused: TICKETS_DISABLED } : { setting: setting.form };
}

/** Never throws: what cannot be read is off. */
export async function ticketsAreOn(config: ServerConfig, workspaceId: string): Promise<boolean> {
  try {
    const { entitlements, settings } = await getWorkspaceWidgetSnapshot(config, workspaceId);
    return ticketMode(entitlements?.features, settings) !== 'off';
  } catch {
    return false;
  }
}
