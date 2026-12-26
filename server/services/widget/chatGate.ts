/**
 * Whether the workspace's chat takes anything from a visitor now: the widget
 * and its chat switched on, and the plan's chat. A widget token outlives all
 * three (bootstrap issues one with chat off, /session/refresh never
 * re-checks), so every route that writes into a conversation asks here first
 * (audit widgetapi-6): POST /message, POST /offline-messages and the forms in
 * a chat (forms/threadAnswers.ts).
 */
import type { ServerConfig } from '../../config.js';
import type { ServiceClient } from '../../supabase.js';
import { widgetPlanDenied, WIDGET_PLAN_CHAT } from './planGate.js';

export interface ChatSwitches { enabled?: boolean | null; chat_enabled?: boolean | null }

/** What each of them answers a request it does not take (403). */
export const CHAT_NOT_ENABLED = { error: 'Chat not enabled' } as const;

/** `row`: the workspace's switches, for a caller that reads them anyway. */
export async function widgetChatOpen(
  config: ServerConfig, sb: ServiceClient, workspaceId: string, row?: () => PromiseLike<ChatSwitches | null>,
): Promise<boolean> {
  const read = row ?? (async () => (await sb.from('widget_settings').select('enabled, chat_enabled').eq('workspace_id', workspaceId).maybeSingle()).data as ChatSwitches | null);
  const [switches, denied] = await Promise.all([read(), widgetPlanDenied(config, workspaceId, [WIDGET_PLAN_CHAT])]);
  return !!switches?.enabled && switches.chat_enabled !== false && !denied.has(WIDGET_PLAN_CHAT);
}
