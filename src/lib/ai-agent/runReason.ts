/**
 * Why an AI run ended as it did, in words: the one place the Activity page
 * and the Analytics page read `ai_agent_runs.skip_reason` from (the codes are
 * the engine's: server/services/ai-agent/runtimePolicy.ts, limitHandoff.ts,
 * freshness.ts, answerStrategy.ts, platformGuards.ts).
 */
import type { TranslationKey } from '@/i18n';

const RUN_REASON: Record<string, TranslationKey> = {
  disabled_or_off: 'aiAgent.codes.handoffReason.disabled_or_off',
  mode_suggest_only: 'aiAgent.codes.handoffReason.mode_suggest_only',
  operators_online: 'aiAgent.codes.handoffReason.operators_online',
  human_already_joined: 'aiAgent.codes.handoffReason.human_already_joined',
  pending_handoff: 'aiAgent.codes.handoffReason.pending_handoff',
  max_replies_reached: 'aiAgent.codes.handoffReason.max_replies_reached',
  max_replies: 'aiAgent.codes.handoffReason.max_replies_reached',
  rate_limited: 'aiAgent.codes.handoffReason.rate_limited',
  human_request: 'aiAgent.codes.handoffReason.human_request',
  ok: 'aiAgent.codes.handoffReason.ok',
  explicit_human_request: 'aiAgent.codes.handoffReason.explicit_human_request',
  routing_rule: 'aiAgent.codes.handoffReason.routing_rule',
  routing_handoff: 'aiAgent.codes.handoffReason.routing_rule',
  trigger_handoff: 'aiAgent.codes.handoffReason.trigger_handoff',
  workflow_handoff: 'aiAgent.codes.handoffReason.workflow_handoff',
  model_handoff: 'aiAgent.codes.handoffReason.model_handoff',
  human_only_action: 'aiAgent.codes.handoffReason.human_only_action',
  owner_policy: 'aiAgent.codes.handoffReason.owner_policy',
  owner_policy_low_confidence: 'aiAgent.adv.testRun.reason.owner_policy_low_confidence',
  insufficient_verified_info_requires_human: 'aiAgent.codes.handoffReason.insufficient_verified_info_requires_human',
  unspecified: 'aiAgent.codes.handoffReason.unspecified',
  // The model, the credit, the plan and the platform.
  no_ai_provider: 'aiAgent.codes.handoffReason.no_ai_provider',
  no_ai_provider_configured: 'aiAgent.codes.handoffReason.no_ai_provider',
  model_failed: 'aiAgent.codes.handoffReason.model_failed',
  engine_error: 'aiAgent.codes.handoffReason.model_failed',
  no_credits: 'aiAgent.codes.handoffReason.no_credits',
  plan_limit_reached: 'aiAgent.codes.handoffReason.plan_limit_reached',
  ai_assistant_plan_required: 'aiAgent.codes.handoffReason.plan_without_ai',
  ai_agent_platform_disabled: 'aiAgent.codes.handoffReason.platform_off',
  customer_ai_agent_hidden_by_platform: 'aiAgent.codes.handoffReason.platform_off',
  auto_answer_disabled_by_platform: 'aiAgent.codes.handoffReason.platform_off',
  // The chat moved on while the answer was being written.
  stale_human_takeover: 'aiAgent.codes.handoffReason.taken_over',
  stale_human_public_reply: 'aiAgent.codes.handoffReason.taken_over',
  not_ai_managed: 'aiAgent.codes.handoffReason.taken_over',
  stale_handoff_in_progress: 'aiAgent.codes.handoffReason.pending_handoff',
  stale_superseded: 'aiAgent.codes.handoffReason.newer_message',
  stale_superseded_by_newer_visitor_message: 'aiAgent.codes.handoffReason.newer_message',
  superseded_by_newer_message: 'aiAgent.codes.handoffReason.newer_message',
  stale_conversation_closed: 'aiAgent.codes.handoffReason.conversation_closed',
  spam: 'aiAgent.codes.handoffReason.spam',
  topic_decline: 'aiAgent.codes.handoffReason.topic_decline',
  topic_decline_semantic: 'aiAgent.codes.handoffReason.topic_decline',
  // What the knowledge held, and what the model made of it.
  low_confidence: 'aiAgent.codes.handoffReason.low_confidence',
  model_unsure: 'aiAgent.codes.handoffReason.low_confidence',
  empty: 'aiAgent.codes.handoffReason.model_failed',
  conflicting_sources: 'aiAgent.adv.testRun.reason.conflicting_sources',
  weak_evidence_only: 'aiAgent.adv.testRun.reason.weak_evidence_only',
  no_verified_evidence: 'aiAgent.adv.testRun.reason.no_verified_evidence',
  no_kb_match: 'aiAgent.codes.handoffReason.insufficient_verified_info_requires_human',
  no_verified_info_silent: 'aiAgent.adv.testRun.reason.no_verified_info_silent',
  commit_failed: 'aiAgent.codes.handoffReason.handoff_failed',
  handoff_state_commit_failed: 'aiAgent.codes.handoffReason.handoff_failed',
};

/** The words of a run's reason code, undefined for a code without any. */
export function runReasonKey(code: string | null | undefined): TranslationKey | undefined {
  return code && Object.prototype.hasOwnProperty.call(RUN_REASON, code) ? RUN_REASON[code] : undefined;
}

/**
 * Why this run gave no answer: its own reason first. A failed run without one
 * keeps the model's error: no model was there, or none answered.
 */
export function runWhyKey(run: { status?: string | null; skip_reason?: string | null; error_message?: string | null }): TranslationKey | undefined {
  if (run.skip_reason) return runReasonKey(run.skip_reason);
  if (run.status !== 'failed' || !run.error_message) return undefined;
  return runReasonKey(run.error_message) ?? RUN_REASON.model_failed;
}

/**
 * What the Inbox says of a chat the AI handed to the team, in the list and in
 * its header: why, in the panel's language. A code without words is never
 * printed; the plain "the AI handed off" stands for it.
 */
export function handoffTip(t: (key: TranslationKey) => string, code: string | null | undefined): string {
  const key = runReasonKey(code);
  return key ? `${t('inbox.handoffReason')}: ${t(key)}` : t('inbox.needsHumanTip');
}
