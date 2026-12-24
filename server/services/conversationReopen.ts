import type { ServerConfig } from '../config.js';
import { getServiceClient } from '../supabase.js';
import { clearedClosedMarkers } from '../../shared/inactivityClose.js';
import { recordAuditAndEvent } from './conversationEvents.js';
import { continueConversationThread } from './conversationLifecycle.js';
import { patchConversationMetadata } from './conversationMetadata.js';
import { onSupportConversationChanged } from './platformSupport/changes.js';
import { publishOperatorEvent } from './realtime/publish.js';

/**
 * An operator continues a finished conversation, which reopens it:
 *   - a reply into a closed one (send-message; reason operator_replied,
 *     source composer);
 *   - reaching out from the Visitors page to a visitor whose live
 *     conversation is resolved (start-from-visitor; reason and source
 *     visitor_outreach): resolved is still live for the visitor, so it is
 *     the one the operator writes in, back in the Open lists;
 *   - inviting the visitor to a call in one that is closed or resolved
 *     (calls/invitations.ts; reason manually_reopened, source
 *     call_invitation): only a live conversation's invitation can be joined.
 * Only while it still has that status, on the timeline (`reopened`) and in
 * every inbox. The operator continues the thread, so routing does not
 * re-examine who has it when the visitor answers — unless `continueThread`
 * is false (the outreach, which decides that once it knows who holds it).
 * Never throws (a reply already went out). True when it reopened it.
 */
export async function reopenForOperator(
  config: ServerConfig,
  a: {
    workspaceId: string; conversationId: string; actorId: string; messageId: string | null;
    from: 'closed' | 'resolved'; reason: 'operator_replied' | 'visitor_outreach' | 'manually_reopened'; source: 'composer' | 'visitor_outreach' | 'call_invitation';
    continueThread?: boolean;
  },
): Promise<boolean> {
  try {
    const { data } = await getServiceClient(config)
      .from('conversations')
      .update({ status: 'open', updated_at: new Date().toISOString() })
      .eq('id', a.conversationId)
      .eq('workspace_id', a.workspaceId)
      .eq('status', a.from)
      .select('id, updated_at')
      .maybeSingle();
    if (!data) return false;
    // Out of `closed`: the close it was in is over (shared/inactivityClose.ts).
    if (a.from === 'closed') {
      await patchConversationMetadata(config, a.conversationId, clearedClosedMarkers(), a.workspaceId);
    }
    void recordAuditAndEvent(config, {
      workspaceId: a.workspaceId,
      conversationId: a.conversationId,
      actorType: 'agent',
      actorId: a.actorId,
      eventType: 'reopened',
      auditAction: 'conversation.status_changed',
      oldValue: { status: a.from },
      newValue: { status: 'open' },
      payload: { from: a.from, to: 'open', reason: a.reason, source: a.source, message_id: a.messageId },
    });
    void publishOperatorEvent(config, {
      kind: 'conversation_reopened',
      conversation_id: a.conversationId,
      workspace_id: a.workspaceId,
      actor_id: a.actorId,
      changes: { status: { from: a.from, to: 'open' } },
      updated_at: (data as { updated_at?: string }).updated_at,
    });
    if (a.continueThread !== false) {
      await continueConversationThread(config, { workspaceId: a.workspaceId, conversationId: a.conversationId });
    }
    void onSupportConversationChanged(config, { workspaceId: a.workspaceId, conversationId: a.conversationId });
    return true;
  } catch (err) {
    console.warn(`[conversationReopen] reopening a ${a.from} conversation failed:`, err?.message || err);
    return false;
  }
}
