/**
 * Whether a screen may be shown in this workspace's calls, decided when it is
 * asked for (docs/visitor-widget/P7.md §4.2): the Super Admin's switch, then
 * the plan, then the workspace's own switch, all three on. A plan or a row
 * that cannot be read is neither a yes nor a no: 503, never "upgrade".
 *
 * Colleague calls never ask it: they share no screen.
 */
import type { ServerConfig } from '../../config.js';
import { CALL_SWITCHES, type ScreenShareRefusal } from '../../../shared/callScreenShare.js';
import { getPlatformCallCenterSettings } from '../callCenter/settings.js';
import { getWorkspaceWidgetSnapshot } from '../widget/configSnapshot.js';
import type { CallProvider } from './providers/types.js';

export type ScreenShareGateRefusal = Extract<ScreenShareRefusal, 'plan_forbidden' | 'screen_share_disabled' | 'entitlements_unavailable'>;

/** Null when a screen may be shown; else why not. */
export async function screenShareGate(config: ServerConfig, workspaceId: string): Promise<ScreenShareGateRefusal | null> {
  const { column, planKey } = CALL_SWITCHES.share;
  try {
    if ((await getPlatformCallCenterSettings(config)).screen_share_enabled !== true) return 'screen_share_disabled';
    const { entitlements, settings, widgetRowUnreadable } = await getWorkspaceWidgetSnapshot(config, workspaceId);
    if (!entitlements || entitlements.degraded || widgetRowUnreadable) return 'entitlements_unavailable';
    if (entitlements.features[planKey] !== true) return 'plan_forbidden';
    return settings?.[column] === true ? null : 'screen_share_disabled';
  } catch (err) {
    console.warn('[screen-share] the switches could not be read:', err instanceof Error ? err.message : err);
    return 'entitlements_unavailable';
  }
}

/** A media server that can give one participant the right to show, take it back, and say who is there. */
export type ScreenShareProvider = CallProvider & Required<Pick<CallProvider, 'setScreenShareGrant' | 'listRoomParticipants'>>;

export function sharesScreens(provider: CallProvider | null | undefined): provider is ScreenShareProvider {
  return !!provider?.supportsScreenShare() && !!provider.setScreenShareGrant && !!provider.listRoomParticipants;
}
