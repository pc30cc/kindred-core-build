/**
 * The call channels a workspace's plan leaves its visitors, read once for the
 * two places that name them before anyone asks for a call: the call widget's
 * bootstrap (a button is offered only where the request behind it would be
 * accepted: POST /calls/request and /callbacks/request ask the same composer)
 * and the call center's settings page (a channel the plan does not include
 * says so).
 */
import type { ServerConfig } from '../../config.js';
import { loadEffectiveCallEntitlements } from '../calls/entitlementComposer.js';

export interface CallChannels {
  voice: boolean;
  video: boolean;
  callback: boolean;
}

export interface WorkspaceCallChannels {
  /** What a visitor may ask for now: the plan and the call control plane. */
  visitor: CallChannels;
  /** What the plan includes, whatever is switched off. */
  plan: CallChannels;
}

/**
 * Null when the plan or the switches behind it could not be read: an outage is
 * not a denial, so the caller goes by the platform's and the workspace's own
 * switches (the request itself still refuses what it cannot check).
 */
export async function loadWorkspaceCallChannels(config: ServerConfig, workspaceId: string): Promise<WorkspaceCallChannels | null> {
  try {
    const eff = await loadEffectiveCallEntitlements(config, workspaceId);
    if (eff.unreadable) return null;
    return {
      visitor: { voice: eff.visitor_voice_enabled, video: eff.visitor_video_enabled, callback: eff.callbacks_enabled },
      plan: {
        voice: eff.plan.voice_video && eff.plan.voice,
        video: eff.plan.voice_video && eff.plan.video,
        callback: eff.plan.call_center && eff.plan.call_callbacks,
      },
    };
  } catch {
    return null;
  }
}
