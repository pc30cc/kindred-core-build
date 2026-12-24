/**
 * Whether the month's call minutes are used up for a workspace: the two
 * ceilings a call request is refused by (callWidget.ts `/calls/request`), the
 * plan's `max_call_minutes_per_month` and the platform's own. The widget then
 * reads as nobody available (publicPresence.ts) and the Call Center page says
 * why. Null while there are minutes left, and when it cannot be read: the
 * request itself still decides.
 */
import type { ServerConfig } from '../../config.js';
import { resolveUsage } from '../billing/usageResolvers.js';
import { checkPlanMonthlyMinutesCeiling } from '../calls/monthlyMinutesLimit.js';
import { getPlatformCallCenterSettings } from './settings.js';

export async function usedUpCallMinutes(config: ServerConfig, workspaceId: string): Promise<{ limit: number } | null> {
  try {
    const plan = await checkPlanMonthlyMinutesCeiling(config, workspaceId);
    if (plan.reason === 'usage_unavailable') return null;
    if (!plan.allowed) return { limit: Math.max(0, plan.limit ?? 0) };
    const limit = (await getPlatformCallCenterSettings(config)).max_monthly_call_minutes_per_workspace;
    if (typeof limit !== 'number') return null;
    const usage = plan.used ?? (await resolveUsage(config, workspaceId, 'max_call_minutes_per_month')).value;
    return usage >= limit ? { limit } : null;
  } catch (e) {
    console.warn('[call-center] the month\'s call minutes could not be read:', e instanceof Error ? e.message : e);
    return null;
  }
}
