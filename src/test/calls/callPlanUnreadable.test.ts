/**
 * A plan that could not be read is an outage to try again, not a plan to
 * upgrade: the call composer says which of the two its "no" is, both of the
 * plan's call limits do too, and the operator's routes answer it 503. It
 * stays a refusal: nothing is started on an unread plan.
 */
import { beforeEach, describe, expect, it, vi } from 'vitest';

type Answer = { allowed: boolean; limit?: number; reason?: string; plan?: string };
const h = vi.hoisted(() => ({
  /** By module, channel or feature key; everything else is in the plan. */
  answers: {} as Record<string, Answer>,
  channels: null as null | (() => Promise<unknown>),
}));
const answerOf = (key: string): Answer => h.answers[key] ?? { allowed: true, limit: -1, plan: 'pro' };
vi.mock('../../../server/middleware/featureGating.js', () => ({
  checkModuleAccess: async (_u: string, _k: string, _ws: string, key: string) => answerOf(key),
  checkChannelAccess: async (_u: string, _k: string, _ws: string, key: string) => answerOf(key),
  checkEntitlementFromDB: async (_u: string, _k: string, _ws: string, key: string) => answerOf(key),
}));
const ALL_ON = {
  voice_enabled: true, video_enabled: true, recording_enabled: true, queue_enabled: true,
  visitor_initiated_audio: true, visitor_initiated_video: true,
};
vi.mock('../../../server/services/calls/controlPlane.js', () => ({
  loadEffectiveCallChannels: async () => (h.channels ? h.channels() : ALL_ON),
}));
vi.mock('../../../server/services/billing/usageResolvers.js', () => ({
  resolveUsage: async () => ({ value: 0, supported: true }),
}));

import { loadEffectiveCallEntitlements } from '../../../server/services/calls/entitlementComposer';
import { checkPlanConcurrencyCeiling, planConcurrencyDenialBody } from '../../../server/services/calls/concurrencyLimit';
import { checkPlanMonthlyMinutesCeiling, planMinutesDenialBody } from '../../../server/services/calls/monthlyMinutesLimit';

const config = { supabaseUrl: 'http://x', supabaseServiceRoleKey: 'k' } as never;
const WS = '11111111-1111-4111-8111-111111111111';

beforeEach(() => { h.answers = {}; h.channels = null; });

describe('a plan that could not be read', () => {
  it.each([
    ['voice_video', 'exception'], ['voice', 'rpc_error'], ['video', 'exception'], ['call_center', 'rpc_error'],
    ['call_recording', 'invalid_entitlement_response'], ['call_queue', 'exception'], ['call_callbacks', 'exception'],
  ])('the composer: %s unread (%s) is said to be unread', async (key, reason) => {
    h.answers[key] = { allowed: false, reason };
    expect(await loadEffectiveCallEntitlements(config, WS)).toMatchObject({ unreadable: true });
  });

  it('the composer: a plan without voice is read, and says no', async () => {
    h.answers.voice = { allowed: false, reason: 'not_in_plan', plan: 'free' };
    expect(await loadEffectiveCallEntitlements(config, WS)).toMatchObject({
      unreadable: false, voice_enabled: false, video_enabled: true,
    });
  });

  it('the composer: the Voice & Video switches unread are a refusal to try again, not an error', async () => {
    h.channels = async () => { throw new Error('call settings unreadable'); };
    expect(await loadEffectiveCallEntitlements(config, WS)).toMatchObject({
      unreadable: true, voice_enabled: false, video_enabled: false, recording_enabled: false, queue_enabled: false,
      callbacks_enabled: false, visitor_voice_enabled: false, visitor_video_enabled: false,
      plan: { voice_video: true, voice: true, video: true },
    });
  });

  it.each([
    ['max_concurrent_calls', checkPlanConcurrencyCeiling, planConcurrencyDenialBody],
    ['max_call_minutes_per_month', checkPlanMonthlyMinutesCeiling, planMinutesDenialBody],
  ] as const)('%s unread is "could not be checked", with nothing to upgrade', async (key, check, body) => {
    h.answers[key] = { allowed: false, reason: 'exception' };
    const unread = await check(config, WS);
    expect(unread).toMatchObject({ allowed: false, reason: 'usage_unavailable' });
    expect(body(unread)).toMatchObject({ error: 'usage_unavailable', upgrade_required: false });

    h.answers[key] = { allowed: false, reason: 'not_in_plan', plan: 'free' };
    const absent = await check(config, WS);
    expect(body(absent)).toMatchObject({ error: 'plan_forbidden', upgrade_required: true });
  });
});
